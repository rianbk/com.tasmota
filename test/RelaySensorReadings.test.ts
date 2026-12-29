/**
 * Sensor readings on relay devices (#115): a device with relays and a sensor
 * (Sonoff THR320D, Sonoff TH, a 4CH with a DS18B20) shows the readings on one
 * Homey device, the shutter or the lowest relay, and devices paired before gain them.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey, createDeviceUnderTest, type TestHomey } from './helpers/homey.js';
import { loadFixture, message } from './helpers/fixtures.js';
import type TasmotaDriverBase from '../drivers/TasmotaDriverBase.js';
import type TasmotaDeviceBase from '../drivers/TasmotaDeviceBase.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaShutterDriver from '../drivers/tasmota_shutter/driver.js';
import TasmotaShutterDevice from '../drivers/tasmota_shutter/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const READINGS = ['measure_temperature', 'measure_humidity'];
const WIFI = ['measure_signal_strength', 'measure_wifi_percent'];

type DeviceClass = new (...args: never[]) => TasmotaDeviceBase;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DriverClass = new (...args: any[]) => TasmotaDriverBase;

/** Pair what the driver offers, as an earlier version would have: without the readings */
async function pairWithoutReadings(t: TestHomey, driver: TasmotaDriverBase, cls: DeviceClass) {
  const devices = [];
  for (const candidate of await driver.onPairListDevices()) {
    const capabilities = candidate.capabilities.filter((c) => !READINGS.includes(c));
    devices.push(await t.addDevice(driver, cls as never, { ...candidate, capabilities }));
  }
  return devices;
}

/** Restart the app with the devices paired: discovery arrives again after the devices initialise */
async function restartWith(fixture: string, driverCls: DriverClass, cls: DeviceClass) {
  const before = await createTestHomey();
  before.receiveFixture(loadFixture('16.1.0', fixture));
  const candidates = await (await before.driver(driverCls)).onPairListDevices();

  const t = await createTestHomey();
  const driver = await t.driver(driverCls);
  const devices = [];
  for (const candidate of candidates) {
    const capabilities = candidate.capabilities.filter((c) => !READINGS.includes(c));
    devices.push(await t.addDevice(driver, cls as never, { ...candidate, capabilities }));
  }
  t.receiveFixture(loadFixture('16.1.0', fixture));
  await settle();
  return { t, devices };
}

describe('a relay device with a sensor (THR320D)', () => {
  it('shows the readings on relay 1 only, and updates them from SENSOR', async () => {
    const t = await createTestHomey();
    const fixture = loadFixture('16.1.0', 'thr320d');
    t.receiveFixture(fixture);
    const driver = await t.driver(TasmotaSwitchDriver);
    const devices = [];
    for (const candidate of await driver.onPairListDevices()) devices.push(await t.addDevice(driver, TasmotaSwitchDevice, candidate));
    expect(devices[0].getCapabilities()).toEqual(['onoff', ...READINGS, ...WIFI]);
    expect(devices[1].getCapabilities()).toEqual(['onoff', ...WIFI]);

    const { t: topic } = JSON.parse(message(fixture, '/config').payload) as { t: string };
    t.receive(`tele/${topic}/SENSOR`, { SI7021: { Temperature: 22.1, Humidity: 60.2, DewPoint: 13.9 }, TempUnit: 'C' });
    expect(devices[0].getCapabilityValue('measure_temperature')).toBe(22.1);
    expect(devices[0].getCapabilityValue('measure_humidity')).toBe(60.2);
  });

  it('relays paired before #115 gain the readings on relay 1, when discovery is already known', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'thr320d'));
    const [relay1, relay2] = await pairWithoutReadings(t, await t.driver(TasmotaSwitchDriver), TasmotaSwitchDevice);
    expect(relay1.getCapabilities()).toEqual(['onoff', ...WIFI, ...READINGS]);
    expect(relay2.getCapabilities()).toEqual(['onoff', ...WIFI]);
  });

  it('relays paired before #115 gain the readings on relay 1, when discovery arrives after start', async () => {
    const { devices: [relay1, relay2] } = await restartWith('thr320d', TasmotaSwitchDriver, TasmotaSwitchDevice);
    expect(relay1.getCapabilities()).toEqual(['onoff', ...WIFI, ...READINGS]);
    expect(relay2.getCapabilities()).toEqual(['onoff', ...WIFI]);
  });
});

describe('sensors discovery before the config (#139)', () => {
  it('pairing still offers the readings and keeps the power capabilities out', async () => {
    const fx = loadFixture('16.1.0', 'thr320d');
    const reversed = { ...fx, messages: [...fx.messages].sort((a, b) => Number(b.topic.endsWith('/sensors')) - Number(a.topic.endsWith('/sensors'))) };
    expect(reversed.messages[0].topic).toMatch(/\/sensors$/);
    const t = await createTestHomey();
    t.receiveFixture(reversed);
    const [relay1] = await (await t.driver(TasmotaSwitchDriver)).onPairListDevices();
    expect(relay1.capabilities).toEqual(['onoff', ...READINGS, ...WIFI]);
  });
});

describe('a shutter with a sensor (THR320D in shutter mode)', () => {
  it('shows the readings on the shutter', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'thr320d-shutter'));
    const [candidate] = await (await t.driver(TasmotaShutterDriver)).onPairListDevices();
    expect(candidate.capabilities).toEqual(['windowcoverings_set', 'windowcoverings_state', ...READINGS, ...WIFI]);
  });

  it('a shutter paired before #115 gains the readings', async () => {
    const { devices: [shutter] } = await restartWith('thr320d-shutter', TasmotaShutterDriver, TasmotaShutterDevice);
    expect(shutter.getCapabilities()).toEqual(expect.arrayContaining(READINGS));
  });

  it('a shutter without a sensor gains nothing', async () => {
    const { devices: [shutter] } = await restartWith('shutter', TasmotaShutterDriver, TasmotaShutterDevice);
    expect(shutter.getCapabilities()).toEqual(['windowcoverings_set', 'windowcoverings_state', ...WIFI]); // tilt removed: not set up (#134)
  });
});

describe('energy and sensor readings in one SENSOR message', () => {
  it('a switch with a meter and a sensor updates both, and ignores the ESP32 chip temperature', async () => {
    const dut = await createDeviceUnderTest(TasmotaSwitchDriver, TasmotaSwitchDevice, {
      capabilities: ['onoff', 'measure_power', 'meter_power', 'measure_temperature', ...WIFI],
      settings: { relay_index: 1 },
    });
    dut.sensor({
      ENERGY: { Total: 1.5, Power: 42 }, SI7021: { Temperature: 20.6 }, ESP32: { Temperature: 48.3 }, TempUnit: 'C',
    });
    expect(dut.device.getCapabilityValue('measure_power')).toBe(42);
    expect(dut.device.getCapabilityValue('meter_power')).toBe(1.5);
    expect(dut.device.getCapabilityValue('measure_temperature')).toBe(20.6);
  });
});
