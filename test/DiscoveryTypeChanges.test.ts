/**
 * A paired device whose discovery message changes type, e.g. a light whose
 * template isn't active reports the default Sonoff Basic relay: other drivers
 * don't offer it again (#111), and the device warns until it matches (#112).
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey, type TestHomey } from './helpers/homey.js';
import { loadFixture, message } from './helpers/fixtures.js';
import type TasmotaDriverBase from '../drivers/TasmotaDriverBase.js';
import type TasmotaDeviceBase from '../drivers/TasmotaDeviceBase.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaFanDriver from '../drivers/tasmota_fan/driver.js';
import TasmotaFanDevice from '../drivers/tasmota_fan/device.js';

/** Let the device handle the discovery message */
const settle = () => new Promise((r) => {
  setImmediate(r);
});

type DeviceClass = new (...args: never[]) => TasmotaDeviceBase;

/** Pair everything the driver offers */
async function pairAll(t: TestHomey, driver: TasmotaDriverBase, cls: DeviceClass) {
  const devices = [];
  for (const candidate of await driver.onPairListDevices()) {
    devices.push(await t.addDevice(driver, cls as never, candidate));
  }
  return devices;
}

/** Send the fixture's discovery config again, changed */
function rediscover(t: TestHomey, fixture: string, change: (config: Record<string, unknown>) => void) {
  const msg = message(loadFixture('16.1.0', fixture), '/config');
  const config = JSON.parse(msg.payload) as Record<string, unknown>;
  change(config);
  t.receive(msg.topic, config);
}

/** As Tasmota reports a device running the default Sonoff Basic module */
const asSonoffBasic = (config: Record<string, unknown>) => {
  config.md = 'Sonoff Basic';
  config.rl = [1, 0, 0, 0, 0, 0, 0, 0];
  config.lt_st = 0;
};

describe('a light whose discovery turns into a plain relay (#111, #112)', () => {
  async function pairedBulb() {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'rgbcw-bulb'));
    const lightDriver = await t.driver(TasmotaLightDriver);
    const [light] = await pairAll(t, lightDriver, TasmotaLightDevice);
    const switchDriver = await t.driver(TasmotaSwitchDriver);
    return { t, light, switchDriver };
  }

  it("isn't offered by the Switch driver: the light already controls Power1", async () => {
    const { t, switchDriver } = await pairedBulb();
    rediscover(t, 'rgbcw-bulb', asSonoffBasic);
    expect(await switchDriver.onPairListDevices()).toEqual([]);
  });

  it('warns on the light, and clears the warning when discovery matches again', async () => {
    const { t, light } = await pairedBulb();
    expect(light.warning).toBeNull();

    rediscover(t, 'rgbcw-bulb', asSonoffBasic);
    await settle();
    expect(light.warning).toBe('Tasmota now reports this device differently (model: Sonoff Basic). '
      + 'Check its module or template in Tasmota, or remove it and add it again.');

    rediscover(t, 'rgbcw-bulb', () => {});
    await settle();
    expect(light.warning).toBeNull();
  });

  it('is offered by the Switch driver once the light is deleted', async () => {
    const { t, light, switchDriver } = await pairedBulb();
    rediscover(t, 'rgbcw-bulb', asSonoffBasic);
    const lights = (light.driver as unknown as { devices: unknown[] }).devices;
    lights.splice(lights.indexOf(light), 1);
    expect((await switchDriver.onPairListDevices()).map((d) => d.settings.relay_index)).toEqual([1]);
  });
});

describe('devices that share a MAC still all pair (#111)', () => {
  it("an iFan's light is offered after its fan is paired, and the fan after the light", async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'ifan03'));
    const fanDriver = await t.driver(TasmotaFanDriver);
    const lightDriver = await t.driver(TasmotaLightDriver);
    expect(await pairAll(t, fanDriver, TasmotaFanDevice)).toHaveLength(1);
    expect(await pairAll(t, lightDriver, TasmotaLightDevice)).toHaveLength(1);

    const t2 = await createTestHomey();
    t2.receiveFixture(loadFixture('16.1.0', 'ifan03'));
    const lightDriver2 = await t2.driver(TasmotaLightDriver);
    const fanDriver2 = await t2.driver(TasmotaFanDriver);
    expect(await pairAll(t2, lightDriver2, TasmotaLightDevice)).toHaveLength(1);
    expect(await pairAll(t2, fanDriver2, TasmotaFanDevice)).toHaveLength(1);
  });

  it('a PWM light with relays pairs the light and every relay, none with a warning', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'relay-dimmer'));
    const lights = await pairAll(t, await t.driver(TasmotaLightDriver), TasmotaLightDevice);
    const switches = await pairAll(t, await t.driver(TasmotaSwitchDriver), TasmotaSwitchDevice);
    expect(lights.length + switches.length).toBeGreaterThan(1);
    expect([...lights, ...switches].map((d) => d.warning)).toEqual([...lights, ...switches].map(() => null));
  });
});

describe('the type warning and the energy warning (#106, #112)', () => {
  it('a type mismatch shows over the energy warning, which comes back afterwards', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'dual-relay-energy'));
    const [relay1] = await pairAll(t, await t.driver(TasmotaSwitchDriver), TasmotaSwitchDevice);
    for (const msg of loadFixture('16.1.0', 'dual-relay-energy').messages.filter((m) => m.topic.endsWith('/SENSOR'))) {
      t.receive(msg.topic, msg.payload);
    }
    const energyWarning = relay1.warning;
    expect(energyWarning).toMatch(/^Energy isn't counted per relay/);

    rediscover(t, 'dual-relay-energy', (config) => {
      config.rl = [0, 0, 0, 0, 0, 0, 0, 0];
    });
    await settle();
    expect(relay1.warning).toMatch(/^Tasmota now reports this device differently/);

    rediscover(t, 'dual-relay-energy', () => {});
    await settle();
    expect(relay1.warning).toBe(energyWarning);
  });
});
