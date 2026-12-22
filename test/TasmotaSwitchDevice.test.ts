import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import { createDeviceUnderTest, createTestHomey } from './helpers/homey.js';
import { loadFixture } from './helpers/fixtures.js';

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
    t: dut.t,
    device: dut.device,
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

describe('TasmotaSwitchDevice voltage and current (#103)', () => {
  /** Pair every relay of a fixture on a fresh app, as the pairing UI would */
  async function pairFixture(name: string) {
    const t = await createTestHomey();
    const fixture = loadFixture('16.1.0', name);
    t.receiveFixture(fixture);
    const driver = await t.driver(TasmotaSwitchDriver);
    const candidates = await driver.onPairListDevices();
    const devices = [];
    for (const c of candidates) devices.push(await t.addDevice(driver, TasmotaSwitchDevice, c));
    const topic = (fixture.messages[0].payload as { t: string }).t;
    return { t, devices, sensor: (data: object) => t.receive(`tele/${topic}/SENSOR`, data) };
  }
  /** plug-energy's discovery, as if it came from the device createMockDevice makes */
  const plugFor = (dut: { device: TasmotaSwitchDevice }) => {
    const settings = (dut.device as unknown as { getSettings(): { mac: string; t: string } }).getSettings();
    const json = JSON.stringify(loadFixture('16.1.0', 'plug-energy'))
      .replaceAll('DC4F22A1B2C3', settings.mac).replaceAll('tasmota_A1B2C3', settings.t);
    return JSON.parse(json) as ReturnType<typeof loadFixture>;
  };
  const value = (d: TasmotaSwitchDevice, cap: string) => (d as unknown as { getCapabilityValue(c: string): unknown }).getCapabilityValue(cap);

  it('a single-channel plug reads voltage and current', async () => {
    const { devices, sensor } = await pairFixture('plug-energy');
    expect(devices[0].getCapabilities()).toEqual(expect.arrayContaining(['measure_voltage', 'measure_current']));
    sensor({
      ENERGY: {
        Total: 12.4, Power: 41, Voltage: 239, Current: 0.21,
      },
    });
    expect([value(devices[0], 'measure_voltage'), value(devices[0], 'measure_current'), value(devices[0], 'measure_power')])
      .toEqual([239, 0.21, 41]);
  });

  it('each relay of a per-channel meter takes its own power and current, and the common voltage', async () => {
    const { devices, sensor } = await pairFixture('dual-relay-energy');
    expect(devices).toHaveLength(2);
    sensor({
      ENERGY: {
        Total: 8.3, Power: [1150, 80], PowerTotal: 1230, Voltage: 237, Current: [4.9, 0.36],
      },
    });
    expect(devices.map((d) => [value(d, 'measure_power'), value(d, 'measure_current'), value(d, 'measure_voltage')]))
      .toEqual([[1150, 4.9, 237], [80, 0.36, 237]]);
  });

  it('a single relay on a three-phase meter shows total power and no per-phase voltage or current', async () => {
    const dut = await createMockDevice({ capabilities: ['onoff', 'measure_power', 'meter_power', 'measure_voltage', 'measure_current'] });
    dut.t.receiveFixture(plugFor(dut));
    dut.setCapabilityValueSpy.mockClear();
    dut.onTasmotaSensor({
      ENERGY: {
        Total: 30.1, Power: [500, 400, 300], PowerTotal: 1200, Voltage: [231, 229, 230], Current: [2.2, 1.8, 1.3],
      },
    });
    expect(dut.setCapabilityValueSpy).toHaveBeenCalledWith('measure_power', 1200);
    expect(dut.setCapabilityValueSpy).toHaveBeenCalledWith('meter_power', 30.1);
    expect(dut.setCapabilityValueSpy).not.toHaveBeenCalledWith('measure_voltage', expect.anything());
    expect(dut.setCapabilityValueSpy).not.toHaveBeenCalledWith('measure_current', expect.anything());
  });

  it('a plug paired before #103 gains voltage and current from discovery', async () => {
    const dut = await createMockDevice();
    expect(dut.device.hasCapability('measure_voltage')).toBe(false);
    dut.t.receiveFixture(plugFor(dut));
    await new Promise((r) => {
      setImmediate(r);
    });
    expect(dut.device.getCapabilities()).toEqual(expect.arrayContaining(['measure_voltage', 'measure_current']));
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
