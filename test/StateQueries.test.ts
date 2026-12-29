/**
 * State queries (#138, #140): one STATE, STATUS 10 and PowerOnState per Tasmota device however
 * many Homey devices it has, and STATUS 10's StatusSNS read like SENSOR telemetry, so readings,
 * switch inputs and shutter positions don't wait for the TelePeriod.
 */
import {
  describe, it, expect, vi, afterEach,
} from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture } from './helpers/fixtures.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import { QUERY_DELAY_MS } from '../app.js';
import type TasmotaDriverBase from '../drivers/TasmotaDriverBase.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaSensorDriver from '../drivers/tasmota_sensor/driver.js';
import TasmotaSensorDevice from '../drivers/tasmota_sensor/device.js';
import TasmotaShutterDriver from '../drivers/tasmota_shutter/driver.js';
import TasmotaShutterDevice from '../drivers/tasmota_shutter/device.js';
import TasmotaInputDriver from '../drivers/tasmota_input/driver.js';
import TasmotaInputDevice from '../drivers/tasmota_input/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Pair every candidate a driver offers for a fixture */
async function pairAll(name: string, driverCls: new () => TasmotaDriverBase, deviceCls: unknown) {
  const fx = loadFixture('16.1.0', name);
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(driverCls as never);
  const devices = [];
  for (const candidate of await driver.onPairListDevices()) devices.push(await t.addDevice(driver, deviceCls as never, candidate));
  await settle();
  const sim = new SimulatedTasmota(fx);
  return { t, devices, sim };
}

describe('one query per Tasmota device (#140)', () => {
  it('both relays of a dual relay ask once when it comes online, after a short wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { t, devices, sim } = await pairAll('dual-relay', TasmotaSwitchDriver, TasmotaSwitchDevice);
    expect(devices).toHaveLength(2);
    vi.advanceTimersByTime(QUERY_DELAY_MS);
    t.clearPublished();
    t.receive(`tele/${sim.topic}/LWT`, 'Online');
    expect(t.commands()).toEqual([]);
    vi.advanceTimersByTime(QUERY_DELAY_MS);
    expect(t.commands()).toEqual(['STATE', 'STATUS 10', 'PowerOnState']);
  });

  it('a device that starts listening after another asked still gets the reply it asked for', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fx = loadFixture('16.1.0', 'wall-inputs');
    const t = await createTestHomey();
    t.receiveFixture(fx);
    const relays = await t.driver(TasmotaSwitchDriver);
    const inputs = await t.driver(TasmotaInputDriver);
    const [relay1] = await relays.onPairListDevices();
    const [door] = await inputs.onPairListDevices();
    t.clearPublished();
    await t.addDevice(relays, TasmotaSwitchDevice as never, relay1);
    vi.advanceTimersByTime(QUERY_DELAY_MS / 2);
    const input = await t.addDevice(inputs, TasmotaInputDevice as never, door); // joins the pending query
    expect(input.getAvailable()).toBe(false);
    vi.advanceTimersByTime(QUERY_DELAY_MS / 2);
    expect(t.commands()).toEqual(['STATE', 'STATUS 10']);
    const sim = new SimulatedTasmota(fx);
    for (const m of [...sim.command('STATE', ''), ...sim.command('STATUS', '10')]) t.receive(m.topic, m.payload);
    expect(input.getAvailable()).toBe(true);
    expect(input.getCapabilityValue('alarm_contact')).toBe(false);
  });

  it('asks again after the query went out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { t, sim } = await pairAll('dual-relay', TasmotaSwitchDriver, TasmotaSwitchDevice);
    vi.advanceTimersByTime(QUERY_DELAY_MS);
    t.receive(`tele/${sim.topic}/LWT`, 'Online');
    vi.advanceTimersByTime(QUERY_DELAY_MS);
    t.clearPublished();
    t.receive(`tele/${sim.topic}/LWT`, 'Online');
    vi.advanceTimersByTime(QUERY_DELAY_MS);
    expect(t.commands()).toEqual(['STATE', 'STATUS 10', 'PowerOnState']);
  });

  it('commands are never held back', async () => {
    const { t, devices } = await pairAll('dual-relay', TasmotaSwitchDriver, TasmotaSwitchDevice);
    t.clearPublished();
    await t.setFromUser(devices[0], { onoff: true });
    await t.setFromUser(devices[0], { onoff: false });
    await t.setFromUser(devices[0], { onoff: true });
    expect(t.commands()).toEqual(['Power ON', 'Power OFF', 'Power ON']);
  });
});

describe('STATUS 10 (#138)', () => {
  /** The simulated device's reply to STATUS 10, passed to the app */
  const status10 = (t: Awaited<ReturnType<typeof pairAll>>['t'], sim: SimulatedTasmota) => {
    const [reply] = sim.command('STATUS', '10');
    expect(reply.topic).toBe(`stat/${sim.topic}/STATUS10`);
    t.receive(reply.topic, reply.payload);
  };

  it('a sensor device shows its readings from the reply, without waiting for telemetry', async () => {
    const { t, devices: [sensor], sim } = await pairAll('sensor-bme280', TasmotaSensorDriver, TasmotaSensorDevice);
    expect(sensor.getCapabilityValue('measure_temperature')).toBe(null);
    status10(t, sim);
    expect(sensor.getCapabilityValue('measure_temperature')).toEqual(expect.any(Number));
    expect(sensor.getCapabilityValue('measure_humidity')).toEqual(expect.any(Number));
    expect((sensor as never as { errors: unknown[] }).errors).toEqual([]);
  });

  it('a shutter shows its position from the reply', async () => {
    const { t, devices: [shutter], sim } = await pairAll('shutter', TasmotaShutterDriver, TasmotaShutterDevice);
    sim.command('ShutterPosition', '40');
    status10(t, sim);
    expect(shutter.getCapabilityValue('windowcoverings_set')).toBe(0.4);
  });

  it('a Tasmota Input shows its switch state from the reply', async () => {
    const { t, devices: [input], sim } = await pairAll('wall-inputs', TasmotaInputDriver, TasmotaInputDevice);
    sim.switchInput(1, 'ON');
    status10(t, sim);
    expect(input.getCapabilityValue('alarm_contact')).toBe(true);
  });

  it('every device asks for it on start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fx = loadFixture('16.1.0', 'sensor-bme280');
    const t = await createTestHomey();
    t.receiveFixture(fx);
    const driver = await t.driver(TasmotaSensorDriver);
    const [candidate] = await driver.onPairListDevices();
    t.clearPublished();
    await t.addDevice(driver, TasmotaSensorDevice as never, candidate);
    vi.advanceTimersByTime(QUERY_DELAY_MS);
    expect(t.commands()).toEqual(expect.arrayContaining(['STATE', 'STATUS 10']));
  });
});
