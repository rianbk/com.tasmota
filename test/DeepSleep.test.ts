/**
 * Deep-sleep devices (#123): a battery sensor with DeepSleep publishes Offline on its LWT
 * before every sleep, so Offline means asleep. The device stays available with its last
 * readings, and pairing lists it while it sleeps.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, message } from './helpers/fixtures.js';
import TasmotaSensorDriver from '../drivers/tasmota_sensor/driver.js';
import TasmotaSensorDevice from '../drivers/tasmota_sensor/device.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const fixture = loadFixture('16.1.0', 'sensor-deepsleep');
const lwt = message(fixture, '/LWT').topic;
const sensorTopic = lwt.replace(/LWT$/, 'SENSOR');

/** The deep-sleep sensor, paired from its discovery */
async function paired() {
  const t = await createTestHomey();
  t.receiveFixture(fixture);
  const driver = await t.driver(TasmotaSensorDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, TasmotaSensorDevice as never, candidate);
  t.receive(lwt, 'Offline'); // the retained LWT, as the broker replays it
  await settle();
  return { t, device };
}

describe('a deep-sleep sensor (#123)', () => {
  it('pairing lists it while it sleeps, but not an ordinary offline device', async () => {
    const t = await createTestHomey({ show_offline_devices: false });
    t.receiveFixture(fixture);
    const bme = loadFixture('16.1.0', 'sensor-bme280');
    t.receiveFixture(bme);
    t.receive(message(bme, '/LWT').topic, 'Offline');
    const names = (await (await t.driver(TasmotaSensorDriver)).onPairListDevices()).map((d) => d.name);
    expect(names).toEqual(['Garden Sensor']);
  });

  it('stays available while asleep and shows the readings from each wake-up', async () => {
    const { t, device } = await paired();
    expect(device.getAvailable()).toBe(true);

    t.receive(lwt, 'Online');
    t.receive(sensorTopic, { BME280: { Temperature: 15.1, Humidity: 70.2, Pressure: 1010.4 }, TempUnit: 'C', PressureUnit: 'hPa' });
    t.receive(lwt, 'Offline');
    await settle();

    expect(device.getAvailable()).toBe(true);
    expect(device.getCapabilityValue('measure_temperature')).toBe(15.1);
  });

  it('is available on app start without an LWT, since its retained Offline came before it registered', async () => {
    const before = await createTestHomey();
    before.receiveFixture(fixture);
    const [candidate] = await (await before.driver(TasmotaSensorDriver)).onPairListDevices();

    const t = await createTestHomey();
    t.receive(message(fixture, '/config').topic, message(fixture, '/config').payload);
    const device = await t.addDevice(await t.driver(TasmotaSensorDriver), TasmotaSensorDevice as never, candidate);
    await settle();
    expect(device.getAvailable()).toBe(true);
  });

  it('becomes available when discovery arrives after the retained Offline', async () => {
    const before = await createTestHomey();
    before.receiveFixture(fixture);
    const [candidate] = await (await before.driver(TasmotaSensorDriver)).onPairListDevices();

    // App restart: the device initialises, then the retained LWT arrives before discovery
    const t = await createTestHomey();
    const device = await t.addDevice(await t.driver(TasmotaSensorDriver), TasmotaSensorDevice as never, candidate);
    t.receive(lwt, 'Offline');
    await settle();
    expect(device.getAvailable()).toBe(false);

    t.receive(message(fixture, '/config').topic, message(fixture, '/config').payload);
    await settle();
    expect(device.getAvailable()).toBe(true);
  });

  it('an ordinary device is still unavailable when it goes offline', async () => {
    const t = await createTestHomey();
    const bme = loadFixture('16.1.0', 'sensor-bme280');
    t.receiveFixture(bme);
    const driver = await t.driver(TasmotaSensorDriver);
    const [candidate] = await driver.onPairListDevices();
    const device = await t.addDevice(driver, TasmotaSensorDevice as never, candidate);
    t.receive(message(bme, '/LWT').topic, 'Online');
    await settle();
    expect(device.getAvailable()).toBe(true);

    t.receive(message(bme, '/LWT').topic, 'Offline');
    await settle();
    expect(device.getAvailable()).toBe(false);
  });
});

describe('battery level (#141)', () => {
  const stateTopic = lwt.replace(/LWT$/, 'STATE');
  type Energy = { getEnergy(): { batteries?: string[] } | null };

  it('a battery device gets measure_battery and names its battery for Homey', async () => {
    const { device } = await paired();
    expect(device.hasCapability('measure_battery')).toBe(true);
    expect((device as never as Energy).getEnergy()?.batteries).toEqual(['OTHER']);
  });

  it('shows BatteryPercentage from STATE once the device has it', async () => {
    const { t, device } = await paired();
    const sim = new SimulatedTasmota(fixture);
    t.receive(stateTopic, JSON.stringify(sim.state()));
    expect(device.getCapabilityValue('measure_battery')).toBe(null); // not set: Tasmota leaves it out
    const [reply] = sim.command('BatteryPercentage', '87');
    t.receive(reply.topic, reply.payload); // the command's RESULT
    expect(device.getCapabilityValue('measure_battery')).toBe(87);
    sim.command('BatteryPercentage', '64');
    t.receive(stateTopic, JSON.stringify(sim.state()));
    expect(device.getCapabilityValue('measure_battery')).toBe(64);
  });

  it('ignores 101, which means not set', async () => {
    const { t, device } = await paired();
    t.receive(stateTopic, JSON.stringify({ BatteryPercentage: 50 }));
    t.receive(stateTopic, JSON.stringify({ BatteryPercentage: 101 }));
    expect(device.getCapabilityValue('measure_battery')).toBe(50);
  });

  it('a mains device gets neither', async () => {
    const bme = loadFixture('16.1.0', 'sensor-bme280');
    const t = await createTestHomey();
    t.receiveFixture(bme);
    const driver = await t.driver(TasmotaSensorDriver);
    const [candidate] = await driver.onPairListDevices();
    const device = await t.addDevice(driver, TasmotaSensorDevice as never, candidate);
    await settle();
    expect(device.hasCapability('measure_battery')).toBe(false);
    expect((device as never as Energy).getEnergy()).toBe(null);
  });
});
