import {
  describe, it, expect, vi,
} from 'vitest';
import TasmotaSensorDriver from '../drivers/tasmota_sensor/driver.js';
import TasmotaSensorDevice from '../drivers/tasmota_sensor/device.js';
import { createDeviceUnderTest } from './helpers/homey.js';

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
