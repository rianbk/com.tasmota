/**
 * Colour or white (`light_mode`) on an RGBCW bulb. A linked light is one or the other and reports
 * `White` 0 in colour (ResponseLightState, xdrv_04_light.ino). With SetOption17 Tasmota reports
 * `Color` in decimal ("255,0,0,0,0"), which the app used to read as hex, so it always showed
 * colour. Replies come from the simulator.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, type TasmotaFixture } from './helpers/fixtures.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const bulb = loadFixture('16.1.0', 'rgbcw-bulb');

/** The bulb with SetOption17 on, as its discovery reports it */
function decimal(fx: TasmotaFixture): TasmotaFixture {
  const copy = structuredClone(fx);
  const config = copy.messages.find((m) => m.topic.endsWith('/config'))!.payload as { so: Record<string, number> };
  config.so['17'] = 1;
  return copy;
}

async function paired(fx: TasmotaFixture) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(TasmotaLightDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, TasmotaLightDevice as never, candidate);
  await settle();
  const sim = new SimulatedTasmota(fx);
  t.clearPublished();
  /** Send a command to the simulator and pass its replies to the app */
  const tasmota = async (name: string, arg: string) => {
    for (const m of sim.command(name, arg)) t.receive(m.topic, m.payload);
    await settle();
  };
  return { t, device, tasmota };
}

describe('colour or white (light_mode)', () => {
  for (const [label, fx] of [['hex Color', bulb], ['SetOption17, decimal Color', decimal(bulb)]] as const) {
    it(`follows the bulb with ${label}`, async () => {
      const { device, tasmota } = await paired(fx);
      await tasmota('HSBColor', '120,100,100');
      expect(device.getCapabilityValue('light_mode')).toBe('color');
      await tasmota('CT', '300');
      expect(device.getCapabilityValue('light_mode')).toBe('temperature');
      await tasmota('HSBColor', '240,80,60');
      expect(device.getCapabilityValue('light_mode')).toBe('color');
    });
  }

  it('reads a decimal Color without White (an RGB part, or older firmware)', async () => {
    const { t, device } = await paired(bulb);
    const stat = `stat/${(bulb.messages[0].payload as { t: string }).t}/RESULT`;
    t.receive(stat, { POWER: 'ON', Dimmer: 50, Color: '0,0,0,128,127' });
    await settle();
    expect(device.getCapabilityValue('light_mode')).toBe('temperature');
    t.receive(stat, { POWER: 'ON', Dimmer: 50, Color: '255,0,10,0,0' });
    await settle();
    expect(device.getCapabilityValue('light_mode')).toBe('color');
  });
});
