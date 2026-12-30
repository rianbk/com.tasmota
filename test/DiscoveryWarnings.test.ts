/**
 * Warnings from discovery that explain confusing behaviour (docs/home-assistant-comparison.md 1.5,
 * 1.7): Tasmota's own discovery turned off (an empty retained config, SetOption19 1,
 * xdrv_12_discovery.ino), and another Tasmota device on the same Topic.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, message } from './helpers/fixtures.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const plug = loadFixture('16.1.0', 'plug-energy');
const config = message(plug, '/config');

async function paired() {
  const t = await createTestHomey();
  t.receiveFixture(plug);
  const driver = await t.driver(TasmotaSwitchDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, TasmotaSwitchDevice as never, candidate);
  await settle();
  return {
    t, driver, candidate, device,
  };
}

/** Another device (its own MAC) announcing itself, on the plug's Topic unless given another */
function otherDevice(topic?: string) {
  const payload = JSON.parse(config.payload) as Record<string, unknown>;
  Object.assign(payload, {
    mac: 'DC4F22A1B2F9', dn: 'Garage Plug', fn: ['Garage Plug'], ...(topic && { t: topic }),
  });
  return { topic: 'tasmota/discovery/DC4F22A1B2F9/config', payload };
}

describe('Tasmota discovery turned off', () => {
  it('warns on an empty config, keeps working, and clears when discovery is back', async () => {
    const { t, device } = await paired();
    t.receive(message(plug, '/LWT').topic, 'Online');
    await settle();
    expect(device.warning).toBeNull();

    t.receive(config.topic, '');
    await settle();
    expect(device.warning).toMatch(/^Tasmota discovery is off on this device \(SetOption19 1\)/);
    expect(device.getAvailable()).toBe(true);

    t.receive(config.topic, config.payload);
    await settle();
    expect(device.warning).toBeNull();
    expect(device.getStoreValue('discovery_off') ?? null).toBeNull();
  });

  it('still warns after an app restart, when no retained config is left to say so', async () => {
    const { t, candidate, device } = await paired();
    t.receive(config.topic, '');
    await settle();

    const restarted = await createTestHomey();
    const again = await restarted.addDevice(await restarted.driver(TasmotaSwitchDriver), TasmotaSwitchDevice as never, {
      ...candidate, store: { ...candidate.store, discovery_off: device.getStoreValue('discovery_off') },
    });
    await settle();
    expect(again.warning).toMatch(/^Tasmota discovery is off/);
  });
});

describe('two Tasmota devices on the same Topic', () => {
  it('warns, naming the other device, until one changes its Topic', async () => {
    const { t, device } = await paired();
    const other = otherDevice();
    t.receive(other.topic, other.payload);
    await settle();
    expect(device.warning).toBe('Garage Plug (DC4F22A1B2F9) uses the same MQTT topic as this device (tasmota_A1B2C3), '
      + "so both act on Homey's commands and their states mix. Give one a different Topic in Tasmota.");

    const moved = otherDevice('garage_plug');
    t.receive(moved.topic, moved.payload);
    await settle();
    expect(device.warning).toBeNull();
  });

  it('clears when the other device stops announcing itself', async () => {
    const { t, device } = await paired();
    const other = otherDevice();
    t.receive(other.topic, other.payload);
    await settle();
    expect(device.warning).not.toBeNull();
    t.receive(other.topic, '');
    await settle();
    expect(device.warning).toBeNull();
  });

  it('the pairing list still offers the other device', async () => {
    const { t, driver } = await paired();
    const other = otherDevice();
    t.receive(other.topic, other.payload);
    expect((await driver.onPairListDevices()).map((c) => c.name)).toEqual(['Garage Plug']);
  });
});
