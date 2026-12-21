import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import Homey from 'homey';
import TasmotaFanDriver from '../drivers/tasmota_fan/driver.js';
import TasmotaFanDevice from '../drivers/tasmota_fan/device.js';
import { createDeviceUnderTest } from './helpers/homey.js';
import {
  FAN_PRESETS, fanSpeedToLevel, legacyFanSpeedToNumber, levelToFanSpeed,
} from '../lib/FanSpeed.js';

/**
 * Tests for TasmotaFanDevice logic. The speed mapping is the real lib/FanSpeed;
 * the device tests run the real drivers/tasmota_fan/device.ts on the test harness.
 */

describe('FanSpeed mapping (#55)', () => {
  it('maps Tasmota levels 0-3 to Homey 0-1', () => {
    expect([0, 1, 2, 3].map(levelToFanSpeed)).toEqual([0, 0.33, 0.67, 1]);
  });

  it('clamps out-of-range levels', () => {
    expect(levelToFanSpeed(-1)).toBe(0);
    expect(levelToFanSpeed(4)).toBe(1);
  });

  it('maps Homey values to the nearest Tasmota level', () => {
    expect([0, 0.1, 0.2, 0.33, 0.5, 0.67, 0.84, 1].map(fanSpeedToLevel)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it('clamps and guards invalid Homey values', () => {
    expect(fanSpeedToLevel(-0.5)).toBe(0);
    expect(fanSpeedToLevel(2)).toBe(3);
    expect(fanSpeedToLevel(Number.NaN)).toBe(0);
  });

  it('round-trips every level', () => {
    for (const level of [0, 1, 2, 3]) expect(fanSpeedToLevel(levelToFanSpeed(level))).toBe(level);
  });

  it('converts legacy enum values and ignores everything else', () => {
    expect(legacyFanSpeedToNumber('off')).toBe(0);
    expect(legacyFanSpeedToNumber('low')).toBe(0.33);
    expect(legacyFanSpeedToNumber('medium')).toBe(0.67);
    expect(legacyFanSpeedToNumber('high')).toBe(1);
    expect(legacyFanSpeedToNumber(0.67)).toBeNull();
    expect(legacyFanSpeedToNumber(null)).toBeNull();
    expect(legacyFanSpeedToNumber('turbo')).toBeNull();
  });

  it('has presets for off, low, medium and high', () => {
    expect(FAN_PRESETS).toEqual({
      off: 0, low: 1, medium: 2, high: 3,
    });
  });
});

/** The real TasmotaFanDevice on the test harness, with a spy for capability writes */
async function createMockDevice(opts?: {
  capabilityValues?: Record<string, unknown>;
  capabilitiesOptions?: Record<string, Record<string, unknown>>;
  store?: Record<string, unknown>;
}) {
  const dut = await createDeviceUnderTest(TasmotaFanDriver, TasmotaFanDevice, {
    capabilities: ['onoff', 'fan_speed', 'measure_signal_strength', 'measure_wifi_percent'],
    ...opts,
  });
  return {
    dut,
    get commands() {
      return dut.commands;
    },
    onoffListener: dut.listener('onoff'),
    fanSpeedListener: dut.listener('fan_speed'),
    setFanPreset: (preset: string) => dut.device.setFanPreset(preset),
    onTasmotaState: dut.state,
    setCapabilityValueSpy: vi.spyOn(dut.device, 'setCapabilityValue'),
  };
}

type MockDevice = Awaited<ReturnType<typeof createMockDevice>>;

describe('TasmotaFanDevice capability listeners', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  // On an iFan, Power1 is the light: the fan device must never send it (#80)
  it('onoff false sends FanSpeed 0', async () => {
    await device.onoffListener(false);
    expect(device.commands).toEqual([{ command: 'FanSpeed', payload: '0' }]);
  });

  it('onoff true with no earlier speed resumes medium', async () => {
    await device.onoffListener(true);
    expect(device.commands).toEqual([{ command: 'FanSpeed', payload: '2' }]);
  });

  it('onoff true resumes the last speed set from Homey', async () => {
    await device.fanSpeedListener(1);
    await device.onoffListener(false);
    await device.onoffListener(true);
    expect(device.commands.map((c) => c.payload)).toEqual(['3', '0', '3']);
  });

  it('onoff true resumes the last speed reported by the device', async () => {
    device.onTasmotaState({ FanSpeed: 1 });
    device.onTasmotaState({ FanSpeed: 0 });
    await Promise.resolve();
    await device.onoffListener(true);
    expect(device.commands).toEqual([{ command: 'FanSpeed', payload: '1' }]);
  });

  it('the last speed survives an app restart (device store)', async () => {
    const restarted = await createMockDevice({ store: { last_on_level: 3 } });
    await restarted.onoffListener(true);
    expect(restarted.commands).toEqual([{ command: 'FanSpeed', payload: '3' }]);
  });

  it.each([[0, '0'], [0.33, '1'], [0.67, '2'], [1, '3'], [0.5, '2']])('fan_speed %s sends FanSpeed %s', async (value, payload) => {
    await device.fanSpeedListener(value);
    expect(device.commands).toEqual([{ command: 'FanSpeed', payload }]);
  });

  it('fan_speed 0 turns onoff off, a speed turns it on', async () => {
    await device.fanSpeedListener(0.67);
    expect(device.dut.device.getCapabilityValue('onoff')).toBe(true);
    await device.fanSpeedListener(0);
    expect(device.dut.device.getCapabilityValue('onoff')).toBe(false);
  });

  it('preset action sends FanSpeed and updates fan_speed and onoff', async () => {
    await device.setFanPreset('medium');
    expect(device.commands).toEqual([{ command: 'FanSpeed', payload: '2' }]);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('fan_speed', 0.67);
    expect(device.dut.device.getCapabilityValue('onoff')).toBe(true);
  });

  it('preset action rejects unknown presets', async () => {
    await expect(device.setFanPreset('turbo')).rejects.toThrow('Unknown fan speed');
    expect(device.commands).toEqual([]);
  });
});

describe('TasmotaFanDevice state sync', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice({ capabilityValues: { onoff: false, fan_speed: 0 } });
  });

  it('STATE with FanSpeed 2 sets fan_speed and onoff on', async () => {
    device.onTasmotaState({ POWER1: 'OFF', FanSpeed: 2 });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('fan_speed', 0.67);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', true);
  });

  it('STATE with FanSpeed 0 sets onoff off, whatever the light (POWER1) is doing', async () => {
    const on = await createMockDevice({ capabilityValues: { onoff: true, fan_speed: 1 } });
    on.onTasmotaState({ POWER1: 'ON', FanSpeed: 0 });
    expect(on.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', false);
    expect(on.setCapabilityValueSpy).toHaveBeenCalledWith('fan_speed', 0);
  });

  it('POWER1 alone (the light) changes nothing on the fan', async () => {
    device.onTasmotaState({ POWER1: 'ON' });
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalled();
  });

  it('STATE without FanSpeed does nothing', async () => {
    device.onTasmotaState({ Uptime: '10:00:00' });
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalled();
  });
});

describe('TasmotaFanDevice upgrade: onoff moves from the light to the fan (#80)', () => {
  it('drops the old "Light" title from onoff', async () => {
    const device = await createMockDevice({ capabilitiesOptions: { onoff: { title: { en: 'Light' } } } });
    expect(device.dut.device.getCapabilityOptions('onoff')).toEqual({});
    expect(device.dut.device.errors).toEqual([]);
  });

  it('leaves devices without the old title alone', async () => {
    const spy = vi.spyOn(Homey.Device.prototype, 'setCapabilityOptions');
    try {
      const device = await createMockDevice({ capabilitiesOptions: { onoff: { setOnDim: false } } });
      expect(spy).not.toHaveBeenCalled();
      expect(device.dut.device.getCapabilityOptions('onoff')).toEqual({ setOnDim: false });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('TasmotaFanDevice upgrade from the custom enum fan_speed (#55)', () => {
  it('converts a legacy enum value to the system capability number on init', async () => {
    const device = await createMockDevice({ capabilityValues: { fan_speed: 'medium' } });
    expect(device.dut.device.getCapabilityValue('fan_speed')).toBe(0.67);
    expect(device.dut.device.errors).toEqual([]);
  });

  it('handles STATE after the migration without capability errors', async () => {
    const device = await createMockDevice({ capabilityValues: { fan_speed: 'high' } });
    device.onTasmotaState({ POWER1: 'ON', FanSpeed: 1 });
    await Promise.resolve();
    expect(device.dut.device.getCapabilityValue('fan_speed')).toBe(0.33);
    expect(device.dut.device.errors).toEqual([]);
  });

  it('leaves a numeric fan_speed alone', async () => {
    const device = await createMockDevice({ capabilityValues: { fan_speed: 0.33 } });
    expect(device.dut.device.getCapabilityValue('fan_speed')).toBe(0.33);
    expect(device.dut.device.logs.flat().join(' ')).not.toContain('Migrating');
  });

  it('a STATE arriving mid-migration does not hit the removed capability (#68)', async () => {
    // Deliver a STATE while fan_speed is removed, as happened upgrading from v1.1.0
    const original = Homey.Device.prototype.removeCapability;
    const spy = vi.spyOn(TasmotaFanDevice.prototype, 'removeCapability').mockImplementation(async function removeAndReceive(
      this: TasmotaFanDevice,
      cap: string,
    ) {
      await original.call(this, cap);
      (this.homey.app as unknown as { mqttClient: NodeJS.EventEmitter }).mqttClient
        .emit('message', 'stat/tasmota_test/RESULT', JSON.stringify({ FanSpeed: 2 }));
    });
    try {
      const device = await createMockDevice({ capabilityValues: { fan_speed: 'high' } });
      await Promise.resolve();
      expect(device.dut.device.errors).toEqual([]);
      expect(device.dut.device.getCapabilityValue('fan_speed')).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
