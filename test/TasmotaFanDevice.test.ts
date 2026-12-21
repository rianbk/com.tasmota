import {
  describe, it, expect, vi, beforeEach, type Mock,
} from 'vitest';
import {
  FAN_PRESETS, fanSpeedToLevel, legacyFanSpeedToNumber, levelToFanSpeed,
} from '../lib/FanSpeed.js';

/**
 * Tests for TasmotaFanDevice logic. The speed mapping is the real lib/FanSpeed;
 * the device wiring below mirrors drivers/tasmota_fan/device.ts.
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

interface MockDevice {
  commands: Array<{ command: string; payload: string }>;
  setCapabilityValueSpy: Mock;
  onoffListener: (value: boolean) => Promise<void>;
  fanSpeedListener: (value: number) => Promise<void>;
  setFanPreset: (preset: string) => Promise<void>;
  onTasmotaState: (data: Record<string, unknown>) => void;
}

function createMockDevice(): MockDevice {
  const commands: Array<{ command: string; payload: string }> = [];
  const setCapabilityValueSpy = vi.fn();

  function sendCommand(command: string, payload: string): void {
    commands.push({ command, payload });
  }

  return {
    commands,
    setCapabilityValueSpy,
    onoffListener: async (value) => sendCommand('Power1', value ? 'ON' : 'OFF'),
    fanSpeedListener: async (value) => sendCommand('FanSpeed', String(fanSpeedToLevel(value))),
    setFanPreset: async (preset) => {
      const level = FAN_PRESETS[preset];
      if (level === undefined) throw new Error(`Unknown fan speed: ${preset}`);
      sendCommand('FanSpeed', String(level));
      setCapabilityValueSpy('fan_speed', levelToFanSpeed(level));
    },
    onTasmotaState: (data) => {
      const power = data['POWER1'] as string | undefined;
      if (power != null) setCapabilityValueSpy('onoff', power === 'ON');
      const fanSpeed = data['FanSpeed'] as number | undefined;
      if (typeof fanSpeed === 'number') setCapabilityValueSpy('fan_speed', levelToFanSpeed(fanSpeed));
    },
  };
}

describe('TasmotaFanDevice capability listeners', () => {
  let device: MockDevice;

  beforeEach(() => {
    device = createMockDevice();
  });

  it('onoff true sends Power1 ON', async () => {
    await device.onoffListener(true);
    expect(device.commands).toEqual([{ command: 'Power1', payload: 'ON' }]);
  });

  it('onoff false sends Power1 OFF', async () => {
    await device.onoffListener(false);
    expect(device.commands).toEqual([{ command: 'Power1', payload: 'OFF' }]);
  });

  it.each([[0, '0'], [0.33, '1'], [0.67, '2'], [1, '3'], [0.5, '2']])('fan_speed %s sends FanSpeed %s', async (value, payload) => {
    await device.fanSpeedListener(value);
    expect(device.commands).toEqual([{ command: 'FanSpeed', payload }]);
  });

  it('preset action sends FanSpeed and updates fan_speed', async () => {
    await device.setFanPreset('medium');
    expect(device.commands).toEqual([{ command: 'FanSpeed', payload: '2' }]);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('fan_speed', 0.67);
  });

  it('preset action rejects unknown presets', async () => {
    await expect(device.setFanPreset('turbo')).rejects.toThrow('Unknown fan speed');
    expect(device.commands).toEqual([]);
  });
});

describe('TasmotaFanDevice state sync', () => {
  let device: MockDevice;

  beforeEach(() => {
    device = createMockDevice();
  });

  it('STATE with POWER1 ON and FanSpeed 2', () => {
    device.onTasmotaState({ POWER1: 'ON', FanSpeed: 2 });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', true);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('fan_speed', 0.67);
  });

  it('STATE with POWER1 OFF and FanSpeed 0', () => {
    device.onTasmotaState({ POWER1: 'OFF', FanSpeed: 0 });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', false);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('fan_speed', 0);
  });

  it('STATE with only FanSpeed 3', () => {
    device.onTasmotaState({ FanSpeed: 3 });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('fan_speed', 1);
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalledWith('onoff', expect.anything());
  });

  it('STATE with only POWER1', () => {
    device.onTasmotaState({ POWER1: 'ON' });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', true);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledTimes(1);
  });

  it('STATE without POWER1 or FanSpeed does nothing', () => {
    device.onTasmotaState({ Uptime: '10:00:00' });
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalled();
  });
});
