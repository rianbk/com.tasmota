/**
 * Custom state texts (#137): Tasmota reports on and off with StateText2 and StateText1
 * (GetStateText, support_tasmota.ino), for POWER, Fade and SetOption replies. The simulator
 * reports them the same way; commands still take ON and OFF.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, type TasmotaFixture } from './helpers/fixtures.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import type TasmotaDeviceBase from '../drivers/TasmotaDeviceBase.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';

const TEXTS = ['AUS', 'AN', 'UM', 'HALTEN'];

/** A fixture whose device has its state texts changed (`StateText1 AUS` and so on) */
function withTexts(name: string): TasmotaFixture {
  const fx = structuredClone(loadFixture('16.1.0', name));
  (fx.messages.find((m) => m.topic.endsWith('/config'))!.payload as { state: string[] }).state = TEXTS;
  return fx;
}

async function paired(name: string, driverCls: typeof TasmotaSwitchDriver | typeof TasmotaLightDriver, deviceCls: unknown) {
  const fx = withTexts(name);
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(driverCls as typeof TasmotaSwitchDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, deviceCls as never, candidate) as unknown as TasmotaDeviceBase;
  const sim = new SimulatedTasmota(fx);
  /** Run a command on the simulated device and pass its replies to the app */
  const run = (command: string, payload = '') => {
    for (const m of sim.command(command, payload)) t.receive(m.topic, m.payload);
  };
  return { t, device, run };
}

describe('custom state texts (#137)', () => {
  it('the simulator reports POWER with them, as Tasmota does', () => {
    const sim = new SimulatedTasmota(withTexts('dual-relay'));
    expect(sim.command('Power1', 'ON').map((m) => m.payload)).toEqual(['{"POWER1":"AN"}', 'AN']);
  });

  it('a relay shows on and off from POWER and STATE', async () => {
    const { device, run } = await paired('dual-relay', TasmotaSwitchDriver, TasmotaSwitchDevice);
    run('Power1', 'ON');
    expect(device.getCapabilityValue('onoff')).toBe(true);
    run('Power1', 'OFF');
    expect(device.getCapabilityValue('onoff')).toBe(false);
    run('Power1', 'ON');
    run('State');
    expect(device.getCapabilityValue('onoff')).toBe(true);
    expect((device as never as { errors: unknown[] }).errors).toEqual([]);
  });

  it('a light shows on and off, and its Fade setting follows', async () => {
    const { device, run } = await paired('rgbcw-bulb', TasmotaLightDriver, TasmotaLightDevice);
    run('Power', 'ON');
    expect(device.getCapabilityValue('onoff')).toBe(true);
    run('Fade', '1');
    expect(device.getSetting('fade')).toBe(true);
    run('Fade', '0');
    run('State');
    expect(device.getSetting('fade')).toBe(false);
    expect(device.getCapabilityValue('onoff')).toBe(true);
  });

  it('a SetOption129 reply sets Energy per relay', async () => {
    const { device, run } = await paired('dual-relay-energy', TasmotaSwitchDriver, TasmotaSwitchDevice);
    run('SetOption129', '1');
    expect(device.getSetting('per_relay_energy')).toBe('on');
    run('SetOption129', '0');
    expect(device.getSetting('per_relay_energy')).toBe('off');
  });

  it('commands still send ON and OFF, which Tasmota always accepts', async () => {
    const { t, device } = await paired('dual-relay', TasmotaSwitchDriver, TasmotaSwitchDevice);
    t.clearPublished();
    await t.setFromUser(device, { onoff: true });
    expect(t.commands()).toEqual(['Power ON']);
  });
});
