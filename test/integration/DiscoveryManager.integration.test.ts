/**
 * DiscoveryManager and MqttClient against a real in-process broker, with
 * simulated Tasmota devices publishing retained discovery and LWT the way
 * firmware does (see test/helpers/broker.ts).
 */
import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest';
import type { MqttClient as MqttJsClient } from 'mqtt';
import { MqttClient } from '../../lib/MqttClient.js';
import { DiscoveryManager } from '../../lib/DiscoveryManager.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';
import {
  startBroker, connectDevice, dropConnection, nextEvent, type TestBroker,
} from '../helpers/broker.js';

const MAC = 'AABBCCDDEEFF';
const TOPIC = 'tasmota_AABBCC';
const CONFIG_TOPIC = `tasmota/discovery/${MAC}/config`;
const SENSORS_TOPIC = `tasmota/discovery/${MAC}/sensors`;
const LWT_TOPIC = `tele/${TOPIC}/LWT`;

/** Current firmware: a single-relay plug */
function currentConfig(overrides: Record<string, unknown> = {}) {
  return {
    ip: '10.0.0.5',
    dn: 'Tasmota',
    fn: ['Plug', null, null, null, null, null, null, null],
    hn: 'tasmota-AABBCC-1234',
    mac: MAC,
    md: 'Sonoff Basic',
    ty: 0,
    if: 0,
    cam: 0,
    ofln: 'Offline',
    onln: 'Online',
    state: ['OFF', 'ON', 'TOGGLE', 'HOLD'],
    sw: '16.1.0',
    t: TOPIC,
    ft: '%prefix%/%topic%/',
    tp: ['cmnd', 'stat', 'tele'],
    rl: [1, 0, 0, 0, 0, 0, 0, 0],
    swc: [-1, -1, -1, -1, -1, -1, -1, -1],
    swn: [null, null, null, null, null, null, null, null],
    btn: [0, 0, 0, 0, 0, 0, 0, 0],
    so: {
      4: 0, 11: 0, 13: 0, 17: 0, 20: 0, 30: 0, 68: 0, 73: 0, 82: 0, 114: 0, 117: 0,
    },
    lk: 1,
    lt_st: 0,
    bat: 0,
    dslp: 0,
    sho: [],
    sht: [],
    ver: 1,
    ...overrides,
  };
}

/**
 * Tasmota 8.5.1, the first release with native discovery
 * (xdrv_12_home_assistant.ino at v8.5.1): no ty, if, swn or sho, and no so 4 or 82.
 */
function v851Config() {
  return {
    ip: '10.0.0.5',
    dn: 'Tasmota',
    fn: ['Plug', null, null, null, null, null, null, null],
    hn: 'tasmota-AABBCC-1234',
    mac: MAC,
    md: 'Sonoff Basic',
    ofln: 'Offline',
    onln: 'Online',
    state: ['OFF', 'ON', 'TOGGLE', 'HOLD'],
    sw: '8.5.1',
    t: TOPIC,
    ft: '%prefix%/%topic%/',
    tp: ['cmnd', 'stat', 'tele'],
    rl: [1, 0, 0, 0, 0, 0, 0, 0],
    swc: [-1, -1, -1, -1, -1, -1, -1, -1],
    btn: [0, 0, 0, 0],
    so: {
      11: 0, 13: 0, 17: 1, 20: 0, 30: 0, 68: 0, 73: 0, 80: 0,
    },
    lk: 1,
    lt_st: 0,
    ver: 1,
  };
}

describe('DiscoveryManager (real broker)', () => {
  let broker: TestBroker;
  let client: MqttClient;
  let discovery: DiscoveryManager;
  let device: MqttJsClient;

  beforeEach(async () => {
    broker = await startBroker();
    device = await connectDevice(broker, TOPIC);
    client = new MqttClient();
    discovery = new DiscoveryManager(client);
  });

  afterEach(async () => {
    client.disconnect();
    if (device.connected) await device.endAsync();
    await broker.close();
  });

  /** Connect the app and start discovery, the way app.ts does after `connected` */
  async function startApp(): Promise<void> {
    const connected = nextEvent(client, 'connected');
    client.connect({ host: '127.0.0.1', port: broker.port });
    await connected;
    discovery.start();
    await broker.subscribed('tasmota/discovery/#', 'tele/+/LWT');
  }

  async function announce(config: object): Promise<void> {
    await device.publishAsync(CONFIG_TOPIC, JSON.stringify(config), { retain: true, qos: 1 });
    await device.publishAsync(LWT_TOPIC, 'Online', { retain: true, qos: 1 });
  }

  it('discovers a device whose retained discovery was published before the app connected', async () => {
    await announce(currentConfig());
    const discovered = nextEvent<[string, TasmotaDiscoveryPayload]>(discovery, 'device_discovered');
    await startApp();

    const [mac, config] = await discovered;
    expect(mac).toBe(MAC);
    expect(config.topic).toBe(TOPIC);
    await expect.poll(() => discovery.getDevice(MAC)?.online).toBe(true);
  });

  it('discovers a Tasmota 8.5.1 device', async () => {
    await announce(v851Config());
    const discovered = nextEvent<[string, TasmotaDiscoveryPayload]>(discovery, 'device_discovered');
    await startApp();

    const [mac, config] = await discovered;
    expect(mac).toBe(MAC);
    expect(config.hasRelay()).toBe(true);
    expect(config.isIfan).toBe(false);
  });

  it('discovers a device that announces itself after the app connected', async () => {
    await startApp();
    const discovered = nextEvent<[string]>(discovery, 'device_discovered');
    await announce(currentConfig());
    expect((await discovered)[0]).toBe(MAC);
  });

  it('picks up a changed IP in a newer retained discovery message', async () => {
    await announce(currentConfig());
    const discovered = nextEvent(discovery, 'device_discovered');
    await startApp();
    await discovered;

    const updated = nextEvent<[string, TasmotaDiscoveryPayload]>(discovery, 'device_updated');
    await device.publishAsync(CONFIG_TOPIC, JSON.stringify(currentConfig({ ip: '10.0.0.6' })), { retain: true, qos: 1 });
    const [, config] = await updated;
    expect(config.ip).toBe('10.0.0.6');
  });

  it('records the sensors discovery message', async () => {
    await announce(currentConfig());
    const discovered = nextEvent(discovery, 'device_discovered');
    await startApp();
    await discovered;

    const sensors = nextEvent<[string, { sn: Record<string, unknown> }]>(discovery, 'sensors_discovered');
    await device.publishAsync(SENSORS_TOPIC, JSON.stringify({
      sn: { Time: '2026-12-22T08:00:00', ENERGY: { Power: 12 } }, ver: 1,
    }), { retain: true, qos: 1 });
    const [mac, payload] = await sensors;
    expect(mac).toBe(MAC);
    expect(payload.sn.ENERGY).toEqual({ Power: 12 });
  });

  it('removes a device when its retained discovery is cleared', async () => {
    await announce(currentConfig());
    const discovered = nextEvent(discovery, 'device_discovered');
    await startApp();
    await discovered;

    const removed = nextEvent<[string]>(discovery, 'device_removed');
    await device.publishAsync(CONFIG_TOPIC, '', { retain: true, qos: 1 });
    expect((await removed)[0]).toBe(MAC);
    expect(discovery.getDevice(MAC)).toBeUndefined();
  });

  it('ignores discovery whose payload MAC does not match the topic', async () => {
    await device.publishAsync(CONFIG_TOPIC, JSON.stringify(currentConfig({ mac: '112233445566' })), { retain: true, qos: 1 });
    await startApp();
    // A second, valid device proves messages were processed before we check
    const other = nextEvent<[string]>(discovery, 'device_discovered');
    await device.publishAsync('tasmota/discovery/0A0B0C0D0E0F/config', JSON.stringify(currentConfig({ mac: '0A0B0C0D0E0F', t: 'tasmota_other' })), { retain: true, qos: 1 });
    expect((await other)[0]).toBe('0A0B0C0D0E0F');
    expect(discovery.getDevice(MAC)).toBeUndefined();
  });

  it('marks a device offline when it drops off without a clean disconnect', async () => {
    await announce(currentConfig());
    const discovered = nextEvent(discovery, 'device_discovered');
    await startApp();
    await discovered;
    await expect.poll(() => discovery.getDevice(MAC)?.online).toBe(true);

    const lwt = nextEvent<[string, boolean]>(discovery, 'device_lwt');
    dropConnection(device);
    expect(await lwt).toEqual([MAC, false]);
  });

  it('round-trips a command to the device and its RESULT back to the app', async () => {
    await device.subscribeAsync(`cmnd/${TOPIC}/#`);
    device.on('message', (topic, payload) => {
      if (topic === `cmnd/${TOPIC}/POWER`) {
        device.publish(`stat/${TOPIC}/RESULT`, JSON.stringify({ POWER: payload.toString() }));
      }
    });
    await startApp();
    client.subscribe(`stat/${TOPIC}/RESULT`);
    await broker.subscribed(`stat/${TOPIC}/RESULT`);

    const result = nextEvent<[string, string]>(client, 'message');
    client.publish(`cmnd/${TOPIC}/POWER`, 'ON');
    const [topic, payload] = await result;
    expect(topic).toBe(`stat/${TOPIC}/RESULT`);
    expect(JSON.parse(payload)).toEqual({ POWER: 'ON' });
  });
});
