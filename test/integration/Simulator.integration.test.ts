/**
 * The simulator (test/helpers/simulated-*.ts) on a real in-process broker, seen
 * through the app's MqttClient and DiscoveryManager: the scenarios
 * scripts/simulate-devices.ts offers for testing on a Homey.
 */
import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest';
import { MqttClient } from '../../lib/MqttClient.js';
import { DiscoveryManager } from '../../lib/DiscoveryManager.js';
import { startBroker, nextEvent, type TestBroker } from '../helpers/broker.js';
import { loadFixture } from '../helpers/fixtures.js';
import SimulatedTasmota from '../helpers/simulated-tasmota.js';
import SimulatedConnection from '../helpers/simulated-connection.js';

describe('simulator (real broker)', () => {
  let broker: TestBroker;
  let app: MqttClient;
  let discovery: DiscoveryManager;
  let sim: SimulatedConnection;

  beforeEach(async () => {
    broker = await startBroker();
    sim = new SimulatedConnection(new SimulatedTasmota(loadFixture('16.1.0', 'dual-relay')), broker.url);
    await sim.start();
    app = new MqttClient();
    discovery = new DiscoveryManager(app);
    const connected = nextEvent(app, 'connected');
    app.connect({ host: '127.0.0.1', port: broker.port });
    await connected;
    discovery.start();
    app.subscribe(['stat/#', 'tele/#']);
    await broker.subscribed('tasmota/discovery/#', 'tele/+/LWT', 'stat/#');
  });

  afterEach(async () => {
    app.disconnect();
    await sim.stop();
    await broker.close();
  });

  it('is discovered online from its retained messages', async () => {
    await expect.poll(() => discovery.getDevice('DC4F22A1B2C4')?.online).toBe(true);
    expect(discovery.getDevice('DC4F22A1B2C4')!.config.friendlyNames.slice(0, 2)).toEqual(['Porch', 'Garden']);
  });

  it('answers a command from the app', async () => {
    const replies: string[] = [];
    app.on('message', (topic: string, payload: string) => {
      if (topic.startsWith('stat/tasmota_A1B2C4/')) replies.push(`${topic.split('/').pop()} ${payload}`);
    });
    app.publish('cmnd/tasmota_A1B2C4/Power2', 'ON');
    await expect.poll(() => replies).toEqual(['RESULT {"POWER2":"ON"}', 'POWER2 ON']);
  });

  it('an unclean drop goes offline through the last will, and reconnecting brings it back', async () => {
    await expect.poll(() => discovery.getDevice('DC4F22A1B2C4')?.online).toBe(true);
    sim.drop();
    await expect.poll(() => discovery.getDevice('DC4F22A1B2C4')?.online).toBe(false);
    await sim.start();
    await expect.poll(() => discovery.getDevice('DC4F22A1B2C4')?.online).toBe(true);
  });

  it('a firmware or IP change in retained discovery reaches the app', async () => {
    await expect.poll(() => discovery.getDevice('DC4F22A1B2C4')?.online).toBe(true);
    const updated = nextEvent(discovery, 'device_updated');
    await sim.publish([sim.device.updateDiscovery({ ip: '192.0.2.99', sw: '16.2.0' })]);
    await updated;
    expect(discovery.getDevice('DC4F22A1B2C4')!.config.raw).toMatchObject({ ip: '192.0.2.99', sw: '16.2.0' });
  });

  it('a physical button press reaches the app', async () => {
    const replies: string[] = [];
    app.on('message', (topic: string, payload: string) => {
      if (topic === 'stat/tasmota_A1B2C4/RESULT') replies.push(payload);
    });
    await sim.publish(sim.device.pressButton(1));
    await expect.poll(() => replies).toEqual(['{"POWER1":"ON"}']);
  });

  it('with reconnectMs, comes back by itself after the broker closes the connection', async () => {
    await sim.stop();
    sim = new SimulatedConnection(new SimulatedTasmota(loadFixture('16.1.0', 'dual-relay')), broker.url, { reconnectMs: 50 });
    await sim.start();
    await expect.poll(() => discovery.getDevice('DC4F22A1B2C4')?.online).toBe(true);
    broker.disconnect('sim_tasmota_A1B2C4');
    await expect.poll(() => sim.connected).toBe(false);
    await expect.poll(() => sim.connected, { timeout: 3000 }).toBe(true);
  });
});

describe('simulator with a custom FullTopic (real broker, #91)', () => {
  let broker: TestBroker;
  let app: MqttClient;
  let discovery: DiscoveryManager;
  let sim: SimulatedConnection;

  beforeEach(async () => {
    broker = await startBroker();
    sim = new SimulatedConnection(new SimulatedTasmota(loadFixture('16.1.0', 'plug-custom-topic')), broker.url);
    await sim.start();
    app = new MqttClient();
    discovery = new DiscoveryManager(app);
    const connected = nextEvent(app, 'connected');
    app.connect({ host: '127.0.0.1', port: broker.port });
    await connected;
    discovery.start();
  });

  afterEach(async () => {
    app.disconnect();
    await sim.stop();
    await broker.close();
  });

  it('is discovered online from its LWT outside tele/+/LWT', async () => {
    await expect.poll(() => discovery.getDevice('DC4F22A1B2CC')?.online).toBe(true);
    sim.drop();
    await expect.poll(() => discovery.getDevice('DC4F22A1B2CC')?.online).toBe(false);
  });

  it('answers a command on the topics its FullTopic gives', async () => {
    const config = (await expect.poll(() => discovery.getDevice('DC4F22A1B2CC')).toBeTruthy(), discovery.getDevice('DC4F22A1B2CC')!.config);
    app.subscribe('tasmota_A1B2CC/stat/+');
    await broker.subscribed('tasmota_A1B2CC/stat/+');
    const replies: string[] = [];
    app.on('message', (topic: string, payload: string) => {
      if (topic.startsWith('tasmota_A1B2CC/stat/')) replies.push(`${topic.split('/').pop()} ${payload}`);
    });
    expect(config.buildTopic(0, 'Power')).toBe('tasmota_A1B2CC/cmnd/Power');
    app.publish(config.buildTopic(0, 'Power'), 'ON');
    await expect.poll(() => replies).toEqual(['RESULT {"POWER":"ON"}', 'POWER ON']);
  });
});

describe('simulator with / in its prefixes and Topic (real broker, #99)', () => {
  it('is discovered online and answers a command on its nested topics', async () => {
    const broker = await startBroker();
    const sim = new SimulatedConnection(new SimulatedTasmota(loadFixture('16.1.0', 'plug-nested-topic')), broker.url);
    await sim.start();
    const app = new MqttClient();
    const discovery = new DiscoveryManager(app);
    const connected = nextEvent(app, 'connected');
    app.connect({ host: '127.0.0.1', port: broker.port });
    await connected;
    discovery.start();
    try {
      await expect.poll(() => discovery.getDevice('DC4F22A1B2CD')?.online).toBe(true);
      const { config } = discovery.getDevice('DC4F22A1B2CD')!;
      app.subscribe('home/stat/garage/plug/+');
      await broker.subscribed('home/stat/garage/plug/+');
      const replies: string[] = [];
      app.on('message', (topic: string, payload: string) => {
        if (topic.startsWith('home/stat/garage/plug/')) replies.push(`${topic.split('/').pop()} ${payload}`);
      });
      app.publish(config.buildTopic(0, 'Power'), 'ON');
      await expect.poll(() => replies).toEqual(['RESULT {"POWER":"ON"}', 'POWER ON']);
    } finally {
      app.disconnect();
      await sim.stop();
      await broker.close();
    }
  });
});
