import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import TasmotaShutterDriver from '../drivers/tasmota_shutter/driver.js';
import TasmotaShutterDevice from '../drivers/tasmota_shutter/device.js';
import { createDeviceUnderTest } from './helpers/homey.js';

/**
 * Tests for TasmotaShutterDevice logic.
 */

/** The real TasmotaShutterDevice on the test harness, with a spy for capability writes */
async function createMockDevice(opts?: {
  capabilities?: string[];
}) {
  const dut = await createDeviceUnderTest(TasmotaShutterDriver, TasmotaShutterDevice, {
    capabilities: opts?.capabilities ?? ['windowcoverings_set', 'windowcoverings_state', 'windowcoverings_tilt_set', 'measure_signal_strength', 'measure_wifi_percent'],
  });
  return {
    get commands() {
      return dut.commands;
    },
    coveringsSetListener: dut.listener('windowcoverings_set'),
    coveringsStateListener: dut.listener('windowcoverings_state'),
    coveringsTiltListener: dut.device.hasCapability('windowcoverings_tilt_set') ? dut.listener('windowcoverings_tilt_set') : undefined,
    onTasmotaState: dut.state,
    setCapabilityValueSpy: vi.spyOn(dut.device, 'setCapabilityValue'),
  };
}

type MockDevice = Awaited<ReturnType<typeof createMockDevice>>;

describe('TasmotaShutterDevice capability listeners', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  it('windowcoverings_set 0.5 sends ShutterPosition 50', async () => {
    await device.coveringsSetListener(0.5);
    expect(device.commands).toEqual([{ command: 'ShutterPosition', payload: '50' }]);
  });

  it('windowcoverings_set 0 sends ShutterPosition 0', async () => {
    await device.coveringsSetListener(0);
    expect(device.commands).toEqual([{ command: 'ShutterPosition', payload: '0' }]);
  });

  it('windowcoverings_set 1 sends ShutterPosition 100', async () => {
    await device.coveringsSetListener(1);
    expect(device.commands).toEqual([{ command: 'ShutterPosition', payload: '100' }]);
  });

  it('windowcoverings_state up sends ShutterOpen', async () => {
    await device.coveringsStateListener('up');
    expect(device.commands).toEqual([{ command: 'ShutterOpen', payload: '' }]);
  });

  it('windowcoverings_state down sends ShutterClose', async () => {
    await device.coveringsStateListener('down');
    expect(device.commands).toEqual([{ command: 'ShutterClose', payload: '' }]);
  });

  it('windowcoverings_state idle sends ShutterStop', async () => {
    await device.coveringsStateListener('idle');
    expect(device.commands).toEqual([{ command: 'ShutterStop', payload: '' }]);
  });

  it('windowcoverings_tilt_set 0.75 sends ShutterTilt 75', async () => {
    await device.coveringsTiltListener!(0.75);
    expect(device.commands).toEqual([{ command: 'ShutterTilt', payload: '75' }]);
  });
});

describe('TasmotaShutterDevice state sync', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  it('Shutter1 position and idle direction', async () => {
    device.onTasmotaState({ Shutter1: { Position: 90, Direction: 0 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('windowcoverings_set', 0.9);
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('windowcoverings_state', 'idle');
  });

  it('Direction 1 means opening (up)', async () => {
    device.onTasmotaState({ Shutter1: { Position: 50, Direction: 1 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('windowcoverings_state', 'up');
  });

  it('Direction -1 means closing (down)', async () => {
    device.onTasmotaState({ Shutter1: { Position: 50, Direction: -1 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('windowcoverings_state', 'down');
  });

  it('Tilt value is parsed when capability present', async () => {
    device.onTasmotaState({ Shutter1: { Position: 0, Direction: 0, Tilt: 45 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('windowcoverings_tilt_set', 0.45);
  });

  it('Tilt is ignored when capability not present', async () => {
    const dev = await createMockDevice({ capabilities: ['windowcoverings_set', 'windowcoverings_state'] });
    dev.onTasmotaState({ Shutter1: { Position: 0, Direction: 0, Tilt: 45 } });
    expect(dev.setCapabilityValueSpy).not.toHaveBeenCalledWith('windowcoverings_tilt_set', expect.anything());
  });

  it('ignores state without Shutter1 key', async () => {
    device.onTasmotaState({ POWER: 'ON' });
    expect(device.setCapabilityValueSpy).not.toHaveBeenCalled();
  });

  it('position 0 maps to 0, position 100 maps to 1', async () => {
    device.onTasmotaState({ Shutter1: { Position: 0, Direction: 0 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('windowcoverings_set', 0);

    device.setCapabilityValueSpy.mockClear();
    device.onTasmotaState({ Shutter1: { Position: 100, Direction: 0 } });
    expect(device.setCapabilityValueSpy).toHaveBeenCalledWith('windowcoverings_set', 1);
  });
});
