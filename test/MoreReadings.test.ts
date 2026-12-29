/**
 * Readings with a Homey system capability that the comparison with Home Assistant found missing:
 * grid frequency and exported energy from an energy meter, soil moisture and weight from sensors.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, message, type TasmotaFixture } from './helpers/fixtures.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaSensorDriver from '../drivers/tasmota_sensor/driver.js';
import TasmotaSensorDevice from '../drivers/tasmota_sensor/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

/** A copy of a fixture with its sensors discovery's `sn` changed */
function withSensors(fixture: TasmotaFixture, change: (sn: Record<string, unknown>) => void): TasmotaFixture {
  const copy = structuredClone(fixture);
  const sensors = copy.messages.find((m) => m.topic.endsWith('/sensors'))!;
  change((sensors.payload as { sn: Record<string, unknown> }).sn);
  return copy;
}

const plug = loadFixture('16.1.0', 'plug-energy');
const sensorTopic = message(plug, '/LWT').topic.replace(/LWT$/, 'SENSOR');

/** The Pow R2 as a meter that also measures energy sent back (ExportActive) */
const solarPlug = withSensors(plug, (sn) => {
  Object.assign(sn.ENERGY as object, { ExportActive: 1.5, Frequency: 50 });
});

async function pairSwitch(fixture: TasmotaFixture) {
  const t = await createTestHomey();
  t.receiveFixture(fixture);
  const driver = await t.driver(TasmotaSwitchDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, TasmotaSwitchDevice, candidate);
  await settle();
  return { t, candidate, device };
}

describe('energy meter readings', () => {
  it('shows the grid frequency', async () => {
    const { t, device } = await pairSwitch(solarPlug);
    t.receive(sensorTopic, { ENERGY: { Total: 12.4, Power: 40, Frequency: 49.9 } });
    expect(device.getCapabilityValue('measure_frequency')).toBe(49.9);
  });

  it('shows exported energy and names it for Homey Energy', async () => {
    const { t, candidate, device } = await pairSwitch(solarPlug);
    expect(candidate.capabilities).toContain('meter_power.exported');
    expect(candidate.capabilitiesOptions?.['meter_power.exported']?.title).toEqual({ en: 'Energy exported' });
    expect(device.getEnergy()).toMatchObject({
      meterPowerImportedCapability: 'meter_power', meterPowerExportedCapability: 'meter_power.exported',
    });

    t.receive(sensorTopic, { ENERGY: { Total: 12.4, Power: -300, ExportActive: 1.62 } });
    expect(device.getCapabilityValue('meter_power.exported')).toBe(1.62);
    expect(device.getCapabilityValue('meter_power')).toBe(12.4);
  });

  it('takes a multi-phase meter\'s ExportActiveTotal, not one phase', async () => {
    const { t, device } = await pairSwitch(withSensors(plug, (sn) => {
      Object.assign(sn.ENERGY as object, { ExportActive: [0.5, 0.6, 0.7], ExportActiveTotal: 1.8 });
    }));
    t.receive(sensorTopic, { ENERGY: { Total: 12.4, ExportActive: [0.5, 0.6, 0.8], ExportActiveTotal: 1.9 } });
    expect(device.getCapabilityValue('meter_power.exported')).toBe(1.9);
  });

  it('adds exported energy to a relay paired before, once discovery reports it', async () => {
    const { t, device } = await pairSwitch(plug);
    expect(device.hasCapability('meter_power.exported')).toBe(false);
    expect(device.getEnergy()?.meterPowerExportedCapability).toBeUndefined();

    const sensors = message(solarPlug, '/sensors');
    t.receive(sensors.topic, sensors.payload);
    await settle();
    expect(device.hasCapability('meter_power.exported')).toBe(true);
    expect(device.getCapabilityOptions('meter_power.exported').title).toEqual({ en: 'Energy exported' });
    expect(device.getEnergy()?.meterPowerExportedCapability).toBe('meter_power.exported');
  });

  it('leaves exported energy off a meter that only measures one way', async () => {
    const { device } = await pairSwitch(plug);
    expect(device.hasCapability('meter_power.exported')).toBe(false);
  });
});

describe('sensor readings', () => {
  const air = loadFixture('16.1.0', 'sensor-air');
  const airTopic = message(air, '/LWT').topic.replace(/LWT$/, 'SENSOR');
  const garden = withSensors(air, (sn) => {
    for (const k of Object.keys(sn)) if (k !== 'Time') delete sn[k];
    Object.assign(sn, {
      SeeSoil: { Id: '36', Temperature: 18.2, Moisture: 41 },
      CHIRP0: { Moisture: 412, Temperature: 17.9 },
      HX711: { Weight: 2.35, WeightRaw: 123456, AbsRaw: 123456 },
    });
  });

  async function pairSensor() {
    const t = await createTestHomey();
    t.receiveFixture(garden);
    const driver = await t.driver(TasmotaSensorDriver);
    const [candidate] = await driver.onPairListDevices();
    const device = await t.addDevice(driver, TasmotaSensorDevice as never, candidate);
    await settle();
    return { t, candidate, device };
  }

  it('shows soil moisture in %, but not the Chirp\'s raw reading', async () => {
    const { t, candidate, device } = await pairSensor();
    expect(candidate.capabilities.filter((c: string) => c.startsWith('measure_moisture'))).toEqual(['measure_moisture']);

    t.receive(airTopic, { SeeSoil: { Id: '36', Temperature: 18.0, Moisture: 44 }, CHIRP0: { Moisture: 420, Temperature: 17.9 }, TempUnit: 'C' });
    expect(device.getCapabilityValue('measure_moisture')).toBe(44);
  });

  it('shows a load cell\'s weight in grams', async () => {
    const { t, device } = await pairSensor();
    t.receive(airTopic, { HX711: { Weight: 2.351, WeightRaw: 1, AbsRaw: 1 } });
    expect(device.getCapabilityValue('measure_weight')).toBe(2351);
  });
});
