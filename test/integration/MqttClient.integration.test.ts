/**
 * MqttClient against a real in-process broker (see test/helpers/broker.ts).
 * test/MqttClient.test.ts keeps the mocked-mqtt tests for options and error paths.
 */
import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest';
import mqtt from 'mqtt';
import { MqttClient } from '../../lib/MqttClient.js';
import {
  startBroker, refuseFirstLogins, nextEvent, type TestBroker,
} from '../helpers/broker.js';

describe('MqttClient (real broker)', () => {
  let broker: TestBroker;
  let client: MqttClient;

  beforeEach(async () => {
    broker = await startBroker();
    client = new MqttClient();
  });

  afterEach(async () => {
    client.disconnect();
    await broker.close();
  });

  async function connect(): Promise<void> {
    const connected = nextEvent(client, 'connected');
    client.connect({ host: '127.0.0.1', port: broker.port });
    await connected;
  }

  it('connects and reports connected', async () => {
    await connect();
    expect(client.connected).toBe(true);
  });

  it('receives subscribed messages as UTF-8 strings', async () => {
    await connect();
    const other = await mqtt.connectAsync(broker.url);
    client.subscribe('stat/tasmota_test/RESULT');
    await broker.subscribed('stat/tasmota_test/RESULT');

    const message = nextEvent<[string, string]>(client, 'message');
    await other.publishAsync('stat/tasmota_test/RESULT', '{"POWER":"ON","Température":21.5}');
    const [topic, payload] = await message;

    expect(topic).toBe('stat/tasmota_test/RESULT');
    expect(payload).toBe('{"POWER":"ON","Température":21.5}');
    await other.endAsync();
  });

  it('delivers retained messages on subscribe', async () => {
    const device = await mqtt.connectAsync(broker.url);
    await device.publishAsync('tele/tasmota_test/LWT', 'Online', { retain: true, qos: 1 });
    await connect();

    const message = nextEvent<[string, string]>(client, 'message');
    client.subscribe('tele/+/LWT');
    expect(await message).toEqual(['tele/tasmota_test/LWT', 'Online']);
    await device.endAsync();
  });

  it('publishes commands with QoS 0 and no retain by default', async () => {
    await connect();
    client.publish('cmnd/tasmota_test/POWER', 'ON');
    await expect.poll(() => broker.published.find((p) => p.topic === 'cmnd/tasmota_test/POWER')).toBeDefined();

    const packet = broker.published.find((p) => p.topic === 'cmnd/tasmota_test/POWER')!;
    expect(packet.payload.toString()).toBe('ON');
    expect(packet.qos).toBe(0);
    expect(packet.retain).toBe(false);
  });

  it('honours explicit QoS and retain', async () => {
    await connect();
    client.publish('cmnd/tasmota_test/POWER', 'OFF', { qos: 1, retain: true });
    await expect.poll(() => broker.published.find((p) => p.topic === 'cmnd/tasmota_test/POWER')).toBeDefined();

    const packet = broker.published.find((p) => p.topic === 'cmnd/tasmota_test/POWER')!;
    expect(packet.qos).toBe(1);
    expect(packet.retain).toBe(true);
  });

  it('reports disconnected when the broker goes away', async () => {
    await connect();
    const disconnected = nextEvent(client, 'disconnected');
    await broker.close();
    await disconnected;
    expect(client.connected).toBe(false);
    broker = await startBroker(); // afterEach closes it
  });

  it('after an unplanned drop, reconnects and gets retained messages again (#95)', async () => {
    await connect();
    const lwt = mqtt.connect(`mqtt://127.0.0.1:${broker.port}`);
    await new Promise((resolve) => {
      lwt.on('connect', resolve);
    });
    await lwt.publishAsync('tele/plug/LWT', 'Online', { retain: true });
    await lwt.endAsync();
    client.subscribe('tele/#');
    await nextEvent(client, 'message');

    const disconnected = nextEvent(client, 'disconnected');
    broker.disconnect('homey_tasmota_');
    await disconnected;
    const again = nextEvent<[string, string]>(client, 'message', 9000);
    await nextEvent(client, 'connected', 9000); // MqttClient retries every 5 s
    expect(await again).toEqual(['tele/plug/LWT', 'Online']);
  }, 15000);

  it('retries after the broker refuses a login, e.g. while it restarts (#116)', async () => {
    await broker.close();
    broker = await startBroker({ authenticate: refuseFirstLogins(1) });
    const refused = nextEvent<[Error]>(client, 'error');
    client.connect({ host: '127.0.0.1', port: broker.port });
    expect((await refused)[0].message).toBe('Connection refused: Not authorized');
    // once() rejects on 'error', so wait for the retry only after the refusal
    await nextEvent(client, 'connected', 9000); // MqttClient retries every 5 s
    expect(client.connected).toBe(true);
  }, 15000);
});
