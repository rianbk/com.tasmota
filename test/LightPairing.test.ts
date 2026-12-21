/**
 * Light driver pairing for SetOption30 multi-relay devices (#81), on the real
 * app and driver (test/helpers/homey.ts).
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture } from './helpers/fixtures.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';

describe.each(['9.1.0', '16.1.0'])('Tasmota %s SetOption30 dual relay', (version) => {
  it('pairs one light per relay and nothing as a switch', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture(version, 'dual-relay-so30'));
    const lights = await (await t.driver(TasmotaLightDriver)).onPairListDevices();
    const switches = await (await t.driver(TasmotaSwitchDriver)).onPairListDevices();
    expect(lights.map((d) => [d.name, d.data.id, d.settings.relay_index])).toEqual([
      ['Hall Light', 'DC4F22A1B2C9', 1],
      ['Stair Light', 'DC4F22A1B2C9_relay2', 2],
    ]);
    expect(switches).toEqual([]);
  });

  it('a light paired before #81 counts as relay 1: only relay 2 is offered', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture(version, 'dual-relay-so30'));
    const driver = await t.driver(TasmotaLightDriver);
    const { config } = t.app.discoveryManager.getDevice('DC4F22A1B2C9')!;
    // As the driver paired it before #81: id = MAC, no relay_index
    await t.addDevice(driver, TasmotaLightDevice, {
      name: 'Hall Light',
      data: { id: 'DC4F22A1B2C9' },
      capabilities: ['onoff', 'measure_signal_strength', 'measure_wifi_percent'],
      settings: { ...config.getBaseSettings(), lt_st: 0 },
    });
    const offered = await driver.onPairListDevices();
    expect(offered.map((d) => d.data.id)).toEqual(['DC4F22A1B2C9_relay2']);
  });
});

describe('Light pairing outside #81', () => {
  it('an iFan light (one relay light) stays a single device with the MAC as id', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'ifan03'));
    const lights = await (await t.driver(TasmotaLightDriver)).onPairListDevices();
    expect(lights.map((d) => [d.data.id, d.settings.relay_index])).toEqual([['DC4F22A1B2C7', undefined]]);
  });
});
