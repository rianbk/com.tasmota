import {
  describe, it, expect, vi,
} from 'vitest';
import TasmotaSensorDriver from '../drivers/tasmota_sensor/driver.js';
import TasmotaSensorDevice from '../drivers/tasmota_sensor/device.js';
import { createDeviceUnderTest } from './helpers/homey.js';
import { loadFixture } from './helpers/fixtures.js';

/**
 * Tests for TasmotaSensorDevice logic.
 */

/** The real TasmotaSensorDevice on the test harness, with a spy for capability writes */
async function createMockDevice(opts?: {
  capabilities?: string[];
  sensorKeys?: string[];
}) {
  const dut = await createDeviceUnderTest(TasmotaSensorDriver, TasmotaSensorDevice, {
    capabilities: opts?.capabilities ?? ['measure_temperature', 'measure_humidity', 'measure_pressure', 'measure_signal_strength', 'measure_wifi_percent'],
    settings: { sensor_keys: opts?.sensorKeys ?? ['AM2301'] },
  });
  return {
    t: dut.t,
    device: dut.device,
    onTasmotaSensor: dut.sensor,
    setCapabilityValueSpy: vi.spyOn(dut.device, 'setCapabilityValue'),
  };
}

describe('TasmotaSensorDevice sensor parsing', () => {
  it('AM2301 temperature and humidity', async () => {
    const device = await createMockDevice({ sensorKeys: ['AM2301'] });
    device.onTasmotaSensor({ AM2301: { Temperature: 24.6, Humidity: 58.2 }, TempUnit: 'C' });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_temperature', 24.6);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_humidity', 58.2);
  });

  it('BME280 with temperature, humidity, and pressure', async () => {
    const device = await createMockDevice({ sensorKeys: ['BME280'] });
    device.onTasmotaSensor({ BME280: { Temperature: 21.0, Humidity: 44.1, Pressure: 952.4 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_temperature', 21.0);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_humidity', 44.1);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_pressure', 952.4);
  });

  it('DS18B20 temperature only — no humidity update', async () => {
    const device = await createMockDevice({ sensorKeys: ['DS18B20'] });
    device.onTasmotaSensor({ DS18B20: { Temperature: 22.5 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_temperature', 22.5);
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalledWith('measure_humidity', expect.anything());
  });

  it('ignores unknown sensor keys', async () => {
    const device = await createMockDevice({ sensorKeys: ['AM2301'] });
    device.onTasmotaSensor({ UNKNOWN_SENSOR: { Temperature: 99 } });
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalled();
  });

  it('reads from multiple sensor keys', async () => {
    const device = await createMockDevice({ sensorKeys: ['BME280', 'SHT3X'] });
    device.onTasmotaSensor({
      BME280: { Temperature: 23.1, Humidity: 21.2, Pressure: 1013.6 },
      SHT3X: { Temperature: 20.0, Humidity: 25.0 },
    });
    // Both sensors update — last one wins for overlapping fields
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_pressure', 1013.6);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledTimes(5);
  });

  it('skips sensor if capability not present', async () => {
    const device = await createMockDevice({
      capabilities: ['measure_temperature'],
      sensorKeys: ['AM2301'],
    });
    device.onTasmotaSensor({ AM2301: { Temperature: 24.6, Humidity: 58.2 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_temperature', 24.6);
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalledWith('measure_humidity', expect.anything());
  });

  it('handles empty sensor data gracefully', async () => {
    const device = await createMockDevice({ sensorKeys: ['AM2301'] });
    device.onTasmotaSensor({});
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalled();
  });
});

describe('more sensor readings (#104)', () => {
  const ALL = ['measure_luminance', 'measure_co2', 'measure_pm1', 'measure_pm25', 'measure_pm10', 'measure_ultraviolet', 'measure_distance'];

  it('maps light level, CO2, particulates and UV as reported, and distance from cm to m', async () => {
    const device = await createMockDevice({ capabilities: ALL, sensorKeys: ['SCD30', 'PMS5003', 'TSL2561', 'VEML6070', 'SR04'] });
    device.onTasmotaSensor({
      SCD30: { CarbonDioxide: 700 },
      PMS5003: {
        'CF2.5': 9, PM1: 4, 'PM2.5': 7, PM10: 8,
      },
      TSL2561: { Illuminance: 95.5 },
      VEML6070: { UvIndex: 3.2, UvIndexText: 'Moderate' },
      SR04: { Distance: 87.6 },
    });
    for (const [cap, v] of Object.entries({
      measure_co2: 700, measure_pm1: 4, measure_pm25: 7, measure_pm10: 8, measure_luminance: 95.5, measure_ultraviolet: 3.2, measure_distance: 0.876,
    })) expect(device.setCapabilityValueSpy).toHaveBeenCalledWith(cap, v);
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalledWith('measure_pm25', 9); // CF2.5 is not PM2.5
  });

  it('a sensor paired before #104 gains the readings its sensors report', async () => {
    const device = await createMockDevice({ sensorKeys: ['SCD30', 'PMS5003', 'TSL2561', 'VEML6070', 'SR04'] });
    const settings = (device.device as unknown as { getSettings(): { mac: string; t: string } }).getSettings();
    const fixture = JSON.parse(JSON.stringify(loadFixture('16.1.0', 'sensor-air'))
      .replaceAll('DC4F22A1B2CF', settings.mac).replaceAll('tasmota_A1B2CF', settings.t));
    device.t.receiveFixture(fixture);
    await new Promise((r) => {
      setImmediate(r);
    });
    expect(device.device.getCapabilities()).toEqual(expect.arrayContaining(ALL));
    expect(device.device.getCapabilities()).toContain('measure_pressure'); // nothing removed
  });
});
