/**
 * Colour and white unlinked (SetOption37 128, `lk` 0, #133): Tasmota runs an RGBW or RGBCW light as
 * two lights, RGB on POWER<n>/Dimmer1 and white on POWER<n+1>/Dimmer2 (xdrv_04_light.ino
 * ResponseLightState, CmndDimmer). The app pairs one Homey light for each. Replies come from the
 * simulator.
 */
import {
  describe, it, expect, vi,
} from 'vitest';
import { createTestHomey, createDeviceUnderTest } from './helpers/homey.js';
import { loadFixture, type TasmotaFixture } from './helpers/fixtures.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const fixture = loadFixture('16.1.0', 'rgbcw-unlinked');

async function pairedBoth(fx: TasmotaFixture = fixture) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(TasmotaLightDriver);
  const [rgbCandidate, whiteCandidate] = await driver.onPairListDevices();
  const rgb = await t.addDevice(driver, TasmotaLightDevice as never, rgbCandidate);
  const white = await t.addDevice(driver, TasmotaLightDevice as never, whiteCandidate);
  await settle();
  const sim = new SimulatedTasmota(fx);
  const relay = async () => {
    for (const command of t.commands()) {
      const [name, ...rest] = command.split(' ');
      for (const m of sim.command(name, rest.join(' '))) t.receive(m.topic, m.payload);
    }
    t.clearPublished();
    await settle();
  };
  t.clearPublished();
  return {
    t, driver, rgb, white, sim, relay,
  };
}

describe('unlinked colour and white (#133)', () => {
  it('pairs an RGB light and a white light with colour temperature', async () => {
    const t = await createTestHomey();
    t.receiveFixture(fixture);
    const candidates = await (await t.driver(TasmotaLightDriver)).onPairListDevices();
    expect(candidates.map((c) => [c.name, c.data.id, c.settings.light_part, c.settings.relay_index ?? null])).toEqual([
      ['Patio Lamp', 'DC4F22A1B2D6', 'rgb', null],
      ['Patio Lamp White', 'DC4F22A1B2D6_white', 'white', 2],
    ]);
    expect(candidates[0].capabilities).toEqual(expect.arrayContaining(['light_hue', 'light_saturation']));
    expect(candidates[0].capabilities).not.toContain('light_temperature');
    expect(candidates[1].capabilities).toContain('light_temperature');
    expect(candidates[1].capabilities).not.toContain('light_hue');
  });

  it('an RGBW light\'s white part has no temperature, and a linked light is one light', async () => {
    const rgbw = structuredClone(fixture);
    (rgbw.messages[0].payload as Record<string, unknown>).lt_st = 4;
    const t = await createTestHomey();
    t.receiveFixture(rgbw);
    const [, whitePart] = await (await t.driver(TasmotaLightDriver)).onPairListDevices();
    expect(whitePart.capabilities).not.toContain('light_temperature');

    const t2 = await createTestHomey();
    t2.receiveFixture(loadFixture('16.1.0', 'rgbcw-bulb'));
    expect(await (await t2.driver(TasmotaLightDriver)).onPairListDevices()).toHaveLength(1);
  });

  it('each light follows its own power and dimmer', async () => {
    const { t, rgb, white } = await pairedBoth();
    t.receive('tele/tasmota_A1B2D6/STATE', JSON.stringify({
      POWER1: 'ON', Dimmer1: 40, POWER2: 'OFF', Dimmer2: 80, HSBColor: '120,100,40', CT: 300,
    }));
    expect(rgb.getCapabilityValue('onoff')).toBe(true);
    expect(rgb.getCapabilityValue('dim')).toBe(0.4);
    expect(white.getCapabilityValue('onoff')).toBe(false);
    expect(white.getCapabilityValue('dim')).toBe(0.8);
  });

  it('the white light dims and switches only the white part', async () => {
    const {
      t, rgb, white, relay,
    } = await pairedBoth();
    await t.setFromUser(white, { dim: 0.3 });
    expect(t.commands()).toEqual(['Power2 ON', 'Dimmer2 30']);
    await relay();
    expect(white.getCapabilityValue('dim')).toBe(0.3);
    expect(white.getCapabilityValue('onoff')).toBe(true);
    expect(rgb.getCapabilityValue('onoff')).toBe(false);
    await t.setFromUser(white, { onoff: false });
    expect(t.commands()).toEqual(['Power2 OFF']);
    await relay();
    expect(white.getCapabilityValue('onoff')).toBe(false);
  });

  it('the RGB light dims the RGB part only', async () => {
    const {
      t, rgb, white, relay,
    } = await pairedBoth();
    await t.setFromUser(rgb, { dim: 0.6 });
    expect(t.commands()).toEqual(['Power ON', 'Dimmer1 60']);
    await relay();
    expect(rgb.getCapabilityValue('dim')).toBe(0.6);
    expect(white.getCapabilityValue('onoff')).toBe(false);
  });

  it('a light paired before #133 becomes the RGB light and keeps its temperature, which still works', async () => {
    const config = fixture.messages[0].payload as { mac: string; t: string; hn: string };
    const dut = await createDeviceUnderTest(TasmotaLightDriver, TasmotaLightDevice, {
      capabilities: ['onoff', 'dim', 'light_temperature', 'light_hue', 'light_saturation', 'light_mode'],
      capabilityValues: { onoff: true, dim: 0.5 },
      settings: { mac: config.mac, t: config.t, lt_st: 5 },
    });
    dut.t.receiveFixture(fixture);
    await vi.waitFor(() => expect(dut.device.getSetting('hn')).toBe(config.hn));
    expect(dut.device.getSetting('light_part')).toBe('rgb');
    expect(dut.device.hasCapability('light_temperature')).toBe(true);
    dut.state({
      POWER1: 'ON', Dimmer1: 70, POWER2: 'ON', Dimmer2: 20,
    });
    expect(dut.device.getCapabilityValue('dim')).toBe(0.7);
    dut.t.clearPublished();
    await dut.t.setFromUser(dut.device, { light_temperature: 0.5 });
    expect(dut.t.commands()).toEqual(['CT 327']);
    // The white light is offered for the second output
    const candidates = await (await dut.t.driver(TasmotaLightDriver)).onPairListDevices();
    expect(candidates.map((c) => c.data.id)).toEqual(['DC4F22A1B2D6_white']);
  });

  it('linked again, the RGB light is the whole light', async () => {
    const config = fixture.messages[0].payload as { mac: string; t: string; hn: string };
    const dut = await createDeviceUnderTest(TasmotaLightDriver, TasmotaLightDevice, {
      capabilities: ['onoff', 'dim', 'light_hue', 'light_saturation'],
      settings: {
        mac: config.mac, t: config.t, lt_st: 5, light_part: 'rgb',
      },
    });
    const linked = structuredClone(fixture);
    Object.assign(linked.messages[0].payload as Record<string, unknown>, { lk: 1, rl: [2, 0, 0, 0, 0, 0, 0, 0], fn: ['Patio Lamp', null] });
    dut.t.receiveFixture(linked);
    await vi.waitFor(() => expect(dut.device.getSetting('hn')).toBe(config.hn));
    expect(dut.device.getSetting('light_part')).toBe(null);
    dut.t.clearPublished();
    await dut.t.setFromUser(dut.device, { dim: 0.4 });
    expect(dut.t.commands()).toEqual(['Power ON', 'Dimmer 40']);
  });
});
