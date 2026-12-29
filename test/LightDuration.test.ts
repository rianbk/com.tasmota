/**
 * Light transitions from a Flow card's duration (#136): "Dim to 50% in 5 seconds" sends Tasmota's
 * one-off `Speed2` before the change, scaled to the brightness change as Speed is (Commands docs),
 * and leaves the Fade and Speed settings alone.
 */
import {
  describe, it, expect, vi,
} from 'vitest';
import { createTestHomey, createDeviceUnderTest } from './helpers/homey.js';
import { loadFixture, type TasmotaFixture } from './helpers/fixtures.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';
import { firmwareAtLeast } from '../lib/TasmotaDiscoveryPayload.js';

const ALL = ['onoff', 'dim', 'light_temperature', 'light_hue', 'light_saturation'];

function withConfig(name: string, change: Record<string, unknown>, version = '16.1.0'): TasmotaFixture {
  const fx = structuredClone(loadFixture(version, name));
  Object.assign(fx.messages.find((m) => m.topic.endsWith('/config'))!.payload as Record<string, unknown>, change);
  return fx;
}

async function candidates(fx: TasmotaFixture) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  return (await t.driver(TasmotaLightDriver)).onPairListDevices();
}

/** The RGBCW bulb, paired, on at 20% */
async function bulb(fx: TasmotaFixture = loadFixture('16.1.0', 'rgbcw-bulb')) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(TasmotaLightDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, TasmotaLightDevice as never, candidate);
  await device.setCapabilityValue('onoff', true);
  await device.setCapabilityValue('dim', 0.2);
  t.clearPublished();
  return { t, device };
}

describe('Flow card durations on lights (#136)', () => {
  it('a PWM light pairs with a duration on its light capabilities', async () => {
    const [light] = await candidates(loadFixture('16.1.0', 'rgbcw-bulb'));
    for (const cap of ALL) expect(light.capabilitiesOptions?.[cap]).toEqual({ duration: true });
  });

  it('not on relay lights, TuyaMCU dimmers or firmware before 9.3.0 (no Speed2)', async () => {
    const relays = await candidates(loadFixture('16.1.0', 'relay-dimmer-so30'));
    const relayLight = relays.find((c) => c.settings.lt_st === 0)!;
    expect(relayLight.capabilitiesOptions?.onoff).toBeUndefined();
    const [tuya] = await candidates(withConfig('rgbcw-bulb', { ty: 1 }));
    expect(tuya.capabilitiesOptions?.dim).toBeUndefined();
    const [old] = await candidates(loadFixture('9.1.0', 'rgbcw-bulb'));
    expect(old.capabilitiesOptions?.dim).toBeUndefined();
  });

  it('a light paired before gets the durations from discovery', async () => {
    const fx = loadFixture('16.1.0', 'rgbcw-bulb');
    const config = fx.messages[0].payload as { mac: string; t: string; hn: string };
    const dut = await createDeviceUnderTest(TasmotaLightDriver, TasmotaLightDevice, {
      capabilities: ['onoff', 'dim', 'light_temperature'],
      settings: { mac: config.mac, t: config.t, lt_st: 5 },
    });
    dut.t.receiveFixture(fx);
    await vi.waitFor(() => expect(dut.device.getSetting('hn')).toBe(config.hn));
    expect(dut.device.getCapabilityOptions('dim')).toEqual({ duration: true });
    expect(dut.device.getCapabilityOptions('light_temperature')).toEqual({ duration: true });
  });

  it('dims over the duration with a one-off Speed2 scaled to the change', async () => {
    const { t, device } = await bulb();
    // 20% to 70% in 5 s: half the range, so Speed2 20 (20 half seconds for a full fade)
    await t.setFromUser(device, { dim: 0.7 }, { dim: { duration: 5000 } });
    expect(t.commands()).toEqual(['Speed2 20', 'Dimmer 70']);
  });

  it('turns off over the duration', async () => {
    const { t, device } = await bulb();
    await t.setFromUser(device, { onoff: false }, { onoff: { duration: 2000 } });
    expect(t.commands()).toEqual(['Speed2 20', 'Power OFF']); // 20% to 0 in 2 s
  });

  it('a colour change counts as a full fade, and each change gets its own Speed2', async () => {
    const { t, device } = await bulb();
    await t.setFromUser(device, { light_hue: 0.5, dim: 0.2 }, { light_hue: { duration: 3000 } });
    expect(t.commands()).toEqual(['Speed2 6', 'Dimmer 20', 'Speed2 6', 'HSBColor 180,0,20']);
  });

  it('without a duration nothing changes: the device\'s own Fade and Speed apply', async () => {
    const { t, device } = await bulb();
    await t.setFromUser(device, { dim: 0.7 });
    expect(t.commands()).toEqual(['Dimmer 70']);
  });

  it('a duration of 0 means no fade, long ones stop at Speed 40', async () => {
    const { t, device } = await bulb();
    await t.setFromUser(device, { dim: 0.7 }, { dim: { duration: 0 } });
    expect(t.commands()).toEqual(['Speed2 0', 'Dimmer 70']);
    t.clearPublished();
    await t.setFromUser(device, { dim: 0.8 }, { dim: { duration: 60000 } });
    expect(t.commands()).toEqual(['Speed2 40', 'Dimmer 80']);
  });

  it('with SetOption117 Speed is the time of any fade', async () => {
    const { t, device } = await bulb(withConfig('rgbcw-bulb', { so: { ...(loadFixture('16.1.0', 'rgbcw-bulb').messages[0].payload as { so: object }).so, 117: 1 } }));
    await t.setFromUser(device, { dim: 0.7 }, { dim: { duration: 5000 } });
    expect(t.commands()).toEqual(['Speed2 10', 'Dimmer 70']);
  });
});

describe('firmwareAtLeast', () => {
  it('compares versions as Tasmota reports them', () => {
    expect(firmwareAtLeast('9.3.0', '9.3.0')).toBe(true);
    expect(firmwareAtLeast('9.2.0', '9.3.0')).toBe(false);
    expect(firmwareAtLeast('14.4.1(tasmota)', '9.3.0')).toBe(true);
    expect(firmwareAtLeast('10', '9.3.0')).toBe(true);
    expect(firmwareAtLeast(undefined, '9.3.0')).toBe(false);
  });
});
