/**
 * Several sensors with the same reading on one device (#122), e.g. two DS18B20s: the first keeps
 * the plain capability, each other gets a sub-capability titled with its name, and the reading
 * Flow cards pick a reading by sensor.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey, type TestHomey } from './helpers/homey.js';
import { loadFixture, message } from './helpers/fixtures.js';
import type { StubFlowCard } from './helpers/homey-stub.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaSensorDriver from '../drivers/tasmota_sensor/driver.js';
import TasmotaSensorDevice from '../drivers/tasmota_sensor/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const fixture = loadFixture('16.1.0', 'th-ds18b20x2');
const sensorTopic = message(fixture, '/LWT').topic.replace(/LWT$/, 'SENSOR');
// Keyed by serial (Id), which doesn't change when Tasmota renumbers
const SECOND = 'measure_temperature.ds18b20_0316a2795b5c';

const card = (t: TestHomey, id: string) => t.homey.flow.getDeviceTriggerCard(id) as StubFlowCard;

/** The TH with two DS18B20s, paired as the current version pairs it */
async function paired() {
  const t = await createTestHomey();
  t.receiveFixture(fixture);
  const driver = await t.driver(TasmotaSwitchDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, TasmotaSwitchDevice as never, candidate);
  // Telemetry carries the same readings as the sensors discovery
  t.receive(sensorTopic, (JSON.parse(message(fixture, '/sensors').payload) as { sn: object }).sn);
  await settle();
  return { t, device, candidate };
}

describe('two DS18B20s on one device (#122)', () => {
  it('pairs the second sensor as a sub-capability titled with its name', async () => {
    const { candidate } = await paired();
    expect(candidate.capabilities).toEqual(['onoff', 'measure_temperature', SECOND, 'measure_signal_strength', 'measure_wifi_percent']);
    expect(candidate.capabilitiesOptions).toEqual({ [SECOND]: { title: { en: 'Temperature (DS18B20-2)' } } });
  });

  it('writes each sensor to its own capability and runs the trigger for each change', async () => {
    const { t, device } = await paired();
    const { triggered } = card(t, 'sensor_reading_changed');
    triggered.length = 0;

    t.receive(sensorTopic, { 'DS18B20-1': { Id: '01144A0CB2AA', Temperature: 21.5 }, 'DS18B20-2': { Id: '0316A2795B5C', Temperature: 56.0 }, TempUnit: 'C' });
    await settle();
    expect(device.getCapabilityValue('measure_temperature')).toBe(21.5);
    expect(device.getCapabilityValue(SECOND)).toBe(56);
    expect(triggered.map((e) => [e.state.capability, e.tokens])).toEqual([
      ['measure_temperature', { value: 21.5, sensor: 'DS18B20-1' }],
      [SECOND, { value: 56, sensor: 'DS18B20-2' }],
    ]);

    // The same values again: nothing changed, nothing runs
    t.receive(sensorTopic, { 'DS18B20-1': { Id: '01144A0CB2AA', Temperature: 21.5 }, 'DS18B20-2': { Id: '0316A2795B5C', Temperature: 56.0 }, TempUnit: 'C' });
    await settle();
    expect(triggered).toHaveLength(2);
  });

  it('a message without the first sensor leaves the plain capability alone', async () => {
    const { t, device } = await paired();
    t.receive(sensorTopic, { 'DS18B20-2': { Id: '0316A2795B5C', Temperature: 57.0 }, TempUnit: 'C' });
    await settle();
    expect(device.getCapabilityValue('measure_temperature')).toBe(21);
    expect(device.getCapabilityValue(SECOND)).toBe(57);
  });

  it('a device paired before #122 gains the second sensor, titled, and stops alternating', async () => {
    const t = await createTestHomey();
    t.receiveFixture(fixture);
    const driver = await t.driver(TasmotaSwitchDriver);
    const [candidate] = await driver.onPairListDevices();
    const old = {
      ...candidate, capabilities: candidate.capabilities.filter((c) => c !== SECOND), capabilitiesOptions: undefined, store: undefined,
    };
    const device = await t.addDevice(driver, TasmotaSwitchDevice as never, old);
    await settle();

    expect(device.getCapabilities()).toContain(SECOND);
    expect(device.getCapabilityOptions(SECOND)).toEqual({ title: { en: 'Temperature (DS18B20-2)' } });
    t.receive(sensorTopic, { 'DS18B20-1': { Id: '01144A0CB2AA', Temperature: 22.0 }, 'DS18B20-2': { Id: '0316A2795B5C', Temperature: 58.0 }, TempUnit: 'C' });
    await settle();
    expect(device.getCapabilityValue('measure_temperature')).toBe(22);
    expect(device.getCapabilityValue(SECOND)).toBe(58);
  });

  it('a sensor added later and renumbering the others moves no reading (#122)', async () => {
    const { t, device } = await paired();
    // A new DS18B20 whose serial sorts first becomes DS18B20-1; the others become -2 and -3
    const config = message(fixture, '/config');
    const sensors = {
      sn: {
        Time: '2026-12-22T08:05:00',
        'DS18B20-1': { Id: '00000A0C0001', Temperature: 30.0 },
        'DS18B20-2': { Id: '01144A0CB2AA', Temperature: 21.0 },
        'DS18B20-3': { Id: '0316A2795B5C', Temperature: 55.0 },
        TempUnit: 'C',
      },
      ver: 1,
    };
    t.receive(config.topic, config.payload);
    t.receive(message(fixture, '/sensors').topic, sensors);
    await settle();

    const NEW = 'measure_temperature.ds18b20_00000a0c0001';
    expect(device.getCapabilities().filter((c) => c.startsWith('measure_temperature'))).toEqual(['measure_temperature', SECOND, NEW]);
    expect(device.getCapabilityOptions(SECOND)).toEqual({ title: { en: 'Temperature (DS18B20-3)' } });
    expect(device.getCapabilityOptions(NEW)).toEqual({ title: { en: 'Temperature (DS18B20-1)' } });

    t.receive(sensorTopic, sensors.sn);
    await settle();
    // The plain reading stays with the sensor it showed at pairing (serial 01144A0CB2AA)
    expect(device.getCapabilityValue('measure_temperature')).toBe(21);
    expect(device.getCapabilityValue(SECOND)).toBe(55);
    expect(device.getCapabilityValue(NEW)).toBe(30);
  });

  it('the Flow cards list each sensor by name, and run for the reading picked', async () => {
    const { t, device } = await paired();
    const trigger = card(t, 'sensor_reading_changed');
    const choices = await trigger.autocomplete.reading('', { device } as never);
    expect(choices).toEqual([
      { name: 'Temperature (DS18B20-1)', id: 'measure_temperature' },
      { name: 'Temperature (DS18B20-2)', id: SECOND },
    ]);
    expect(await trigger.autocomplete.reading('-2', { device } as never)).toEqual([{ name: 'Temperature (DS18B20-2)', id: SECOND }]);

    expect(await trigger.runListener!({ device, reading: { id: SECOND } } as never, { capability: SECOND } as never)).toBe(true);
    expect(await trigger.runListener!({ device, reading: { id: SECOND } } as never, { capability: 'measure_temperature' } as never)).toBe(false);

    const above = t.homey.flow.getConditionCard('sensor_reading_above') as StubFlowCard;
    expect(await above.runListener!({ device, reading: { id: SECOND }, value: 50 } as never)).toBe(true);
    expect(await above.runListener!({ device, reading: { id: 'measure_temperature' }, value: 50 } as never)).toBe(false);
    expect(await above.runListener!({ device, reading: { id: 'measure_temperature.gone' }, value: 0 } as never)).toBe(false);
  });

  it('a device with one sensor per reading lists plain names', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'sensor-bme280'));
    const driver = await t.driver(TasmotaSensorDriver);
    const [candidate] = await driver.onPairListDevices();
    expect(candidate.capabilitiesOptions).toBeUndefined();
    const device = await t.addDevice(driver, TasmotaSensorDevice as never, candidate);
    const choices = await card(t, 'sensor_reading_changed').autocomplete.reading('', { device } as never);
    expect(choices).toEqual([
      { name: 'Temperature', id: 'measure_temperature' },
      { name: 'Humidity', id: 'measure_humidity' },
      { name: 'Pressure', id: 'measure_pressure' },
    ]);
  });
});
