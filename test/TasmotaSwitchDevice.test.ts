import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import { createDeviceUnderTest } from './helpers/homey.js';

/**
 * Tests for TasmotaSwitchDevice logic.
 * Runs the real device on the test harness (test/helpers/homey.ts).
 */

/** The real TasmotaSwitchDevice on the test harness, with spies for state writes */
async function createMockDevice(opts?: {
  relayIndex?: number;
  capabilities?: string[];
  capabilityValues?: Record<string, unknown>;
}) {
  const dut = await createDeviceUnderTest(TasmotaSwitchDriver, TasmotaSwitchDevice, {
    capabilities: opts?.capabilities ?? ['onoff', 'measure_power', 'meter_power', 'measure_signal_strength', 'measure_wifi_percent'],
    capabilityValues: { onoff: false, ...opts?.capabilityValues },
    settings: { relay_index: opts?.relayIndex ?? 1 },
  });
  return {
    get commands() {
      return dut.commands;
    },
    onoffListener: dut.listener('onoff'),
    onTasmotaState: dut.state,
    onTasmotaSensor: dut.sensor,
    onSettings: (args: Parameters<TasmotaSwitchDevice['onSettings']>[0]) => dut.device.onSettings(args),
    setCapabilityValueSpy: vi.spyOn(dut.device, 'setCapabilityValue'),
    setSettingsSpy: vi.spyOn(dut.device, 'setSettings'),
  };
}

type MockDevice = Awaited<ReturnType<typeof createMockDevice>>;

describe('TasmotaSwitchDevice capability listener', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  it('onoff true sends Power ON', async () => {
    await device.onoffListener(true);
    expect(device.commands).toEqual([{ command: 'Power', payload: 'ON' }]);
  });

  it('onoff false sends Power OFF', async () => {
    await device.onoffListener(false);
    expect(device.commands).toEqual([{ command: 'Power', payload: 'OFF' }]);
  });
});

describe('TasmotaSwitchDevice multi-relay', () => {
  it('relay_index 2 sends Power2 ON', async () => {
    const device = await createMockDevice({ relayIndex: 2 });
    await device.onoffListener(true);
    expect(device.commands).toEqual([{ command: 'Power2', payload: 'ON' }]);
  });

  it('relay_index 3 sends Power3 OFF', async () => {
    const device = await createMockDevice({ relayIndex: 3 });
    await device.onoffListener(false);
    expect(device.commands).toEqual([{ command: 'Power3', payload: 'OFF' }]);
  });
});

describe('TasmotaSwitchDevice state sync', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  it('STATE POWER ON sets onoff true', async () => {
    device.onTasmotaState({ POWER: 'ON' });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', true);
  });

  it('STATE POWER OFF sets onoff false', async () => {
    device = await createMockDevice({ capabilityValues: { onoff: true } });
    device.onTasmotaState({ POWER: 'OFF' });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', false);
  });

  it('STATE POWER1 ON sets onoff true (indexed key)', async () => {
    device.onTasmotaState({ POWER1: 'ON' });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', true);
  });

  it('relay_index 2 reads POWER2 and ignores POWER1', async () => {
    const dev = await createMockDevice({ relayIndex: 2, capabilityValues: { onoff: true } });
    dev.onTasmotaState({ POWER1: 'ON', POWER2: 'OFF' });
    expect(dev.setCapabilityValueSpy).toHaveBeenCalledWith('onoff', false);
  });

  it('relay_index 2 ignores unindexed POWER', async () => {
    const dev = await createMockDevice({ relayIndex: 2 });
    dev.onTasmotaState({ POWER: 'ON' });
    expect(dev.setCapabilityValueSpy).not.toHaveBeenCalled();
  });

  it('PowerOnState syncs setting', async () => {
    device.onTasmotaState({ PowerOnState: 2 });
    expect(device.setSettingsSpy).toHaveBeenCalledWith({ power_on_state: '2' });
  });

  it('PowerOnState 5 (on after PulseTime) is sent; values outside 0-5 are not', async () => {
    const change = (value: string) => device.onSettings({
      oldSettings: { power_on_state: '3' }, newSettings: { power_on_state: value }, changedKeys: ['power_on_state'],
    });
    await change('5');
    await change('6');
    expect(device.commands).toEqual([{ command: 'PowerOnState', payload: '5' }]);
  });

  it('every power-on dropdown offers all of Tasmota\'s PowerOnState values (0-5)', () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'app.json'), 'utf-8')) as {
      drivers: { id: string; settings?: { children?: { id: string; values?: { id: string }[] }[] }[] }[];
    };
    const dropdowns = manifest.drivers.flatMap((d) => (d.settings ?? [])
      .flatMap((g) => g.children ?? [])
      .filter((c) => c.id === 'power_on_state')
      .map((c) => [d.id, c.values?.map((v) => v.id)]));
    expect(dropdowns.length).toBe(4);
    for (const [, ids] of dropdowns) expect(ids).toEqual(['0', '1', '2', '3', '4', '5']);
  });
});

describe('TasmotaSwitchDevice energy monitoring', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  it('SENSOR with ENERGY updates measure_power and meter_power', async () => {
    device.onTasmotaSensor({ ENERGY: { Power: 45, Total: 123.4 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_power', 45);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('meter_power', 123.4);
  });

  it('SENSOR with partial ENERGY (only Power)', async () => {
    device.onTasmotaSensor({ ENERGY: { Power: 10 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('measure_power', 10);
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalledWith('meter_power', expect.anything());
  });

  it('SENSOR without ENERGY does nothing', async () => {
    device.onTasmotaSensor({ AM2301: { Temperature: 22 } });
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalled();
  });

  it('SENSOR ENERGY ignored if capability not present', async () => {
    const dev = await createMockDevice({ capabilities: ['onoff'] });
    dev.onTasmotaSensor({ ENERGY: { Power: 45, Total: 123.4 } });
    expect(dev.setCapabilityValueSpy).not.toHaveBeenCalled();
  });
});

describe('TasmotaSwitchDevice settings', () => {
  it('power_on_state change sends PowerOnState command', async () => {
    const device = await createMockDevice();
    await device.onSettings({
      oldSettings: { power_on_state: '3' },
      newSettings: { power_on_state: '0' },
      changedKeys: ['power_on_state'],
    });
    expect(device.commands).toEqual([{ command: 'PowerOnState', payload: '0' }]);
  });
});
