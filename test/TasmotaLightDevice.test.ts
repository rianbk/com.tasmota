import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';
import { createDeviceUnderTest } from './helpers/homey.js';
import { loadFixture } from './helpers/fixtures.js';

/**
 * Tests for TasmotaLightDevice capability listener logic, on the real device
 * (test/helpers/homey.ts). The handler is called directly, without the 500 ms debounce.
 */

/**
 * The real TasmotaLightDevice on the test harness. `capabilities` and `settings`
 * write through to the device, so tests can set up state before calling the handler.
 */
async function createMockDevice(opts?: {
  capabilities?: string[];
  capabilityValues?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}) {
  const dut = await createDeviceUnderTest(TasmotaLightDriver, TasmotaLightDevice, {
    capabilities: opts?.capabilities ?? [
      'onoff', 'dim', 'light_temperature', 'light_hue', 'light_saturation', 'light_mode',
      'measure_signal_strength', 'measure_wifi_percent',
    ],
    capabilityValues: {
      onoff: true,
      dim: 0.5,
      light_temperature: 0.5,
      light_hue: 0,
      light_saturation: 0,
      light_mode: 'color',
      ...opts?.capabilityValues,
    },
    settings: { ct_min: 153, ct_max: 500, ...opts?.settings },
  });
  const { device } = dut;
  return {
    dut,
    get commands() {
      return dut.commands;
    },
    capabilities: new Proxy({} as Record<string, unknown>, {
      get: (_t, cap: string) => device.getCapabilityValue(cap),
      set: (_t, cap: string, value) => {
        device.setCapabilityValue(cap, value).catch(() => {});
        return true;
      },
    }),
    settings: new Proxy({} as Record<string, unknown>, {
      get: (_t, key: string) => device.getSetting(key),
      set: (_t, key: string, value) => {
        device.setSettings({ [key]: value }).catch(() => {});
        return true;
      },
    }),
    handler: dut.multiListener(),
    onSettings: (args: Parameters<TasmotaLightDevice['onSettings']>[0]) => device.onSettings(args),
    onTasmotaState: dut.state,
    setSettingsSpy: vi.spyOn(device, 'setSettings'),
  };
}

type MockDevice = Awaited<ReturnType<typeof createMockDevice>>;

// --- Tests ---

describe('TasmotaLightDevice capability coupling', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  describe('onoff precedence', () => {
    it('turning off sends Power OFF and ignores other values', async () => {
      await device.handler({ onoff: false, dim: 0.8, light_temperature: 0.3 });
      expect(device.commands).toEqual([{ command: 'Power', payload: 'OFF' }]);
    });

    it('turning on sends Power ON', async () => {
      device.capabilities.onoff = false;
      await device.handler({ onoff: true });
      expect(device.commands).toEqual([{ command: 'Power', payload: 'ON' }]);
    });

    it('turning on and dimming to 0 turns on and disregards dim (#90)', async () => {
      device.capabilities.onoff = false;
      device.capabilities.dim = 0.4;
      vi.useFakeTimers();
      try {
        await device.handler({ onoff: true, dim: 0 });
        expect(device.commands).toEqual([{ command: 'Power', payload: 'ON' }]);
        vi.advanceTimersByTime(1000);
        expect(device.commands).toEqual([
          { command: 'Power', payload: 'ON' },
          { command: 'Dimmer', payload: '' },
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('turning on and dimming to 0 with a colour keeps the current brightness (#90)', async () => {
      device.capabilities.onoff = false;
      device.capabilities.dim = 0.4;
      await device.handler({
        onoff: true, dim: 0, light_hue: 0.5, light_saturation: 1,
      });
      expect(device.commands).toContainEqual({ command: 'HSBColor', payload: '180,100,40' });
      expect(device.commands).not.toContainEqual({ command: 'Power', payload: 'OFF' });
    });

    it('turning off and dimming to 50% turns off and disregards dim', async () => {
      await device.handler({ onoff: false, dim: 0.5 });
      expect(device.commands).toEqual([{ command: 'Power', payload: 'OFF' }]);
    });

    it('turning on with dim sends Power ON then Dimmer', async () => {
      device.capabilities.onoff = false;
      await device.handler({ onoff: true, dim: 0.75 });
      expect(device.commands).toEqual([
        { command: 'Power', payload: 'ON' },
        { command: 'Dimmer', payload: '75' },
      ]);
    });
  });

  describe('dim coupling', () => {
    it('dim to 0 sends Power OFF', async () => {
      await device.handler({ dim: 0 });
      expect(device.commands).toEqual([{ command: 'Power', payload: 'OFF' }]);
    });

    it('dim from 0 (device was off) sends Power ON then Dimmer', async () => {
      device.capabilities.onoff = false;
      await device.handler({ dim: 0.5 });
      expect(device.commands).toEqual([
        { command: 'Power', payload: 'ON' },
        { command: 'Dimmer', payload: '50' },
      ]);
    });

    it('dim while already on sends only Dimmer', async () => {
      await device.handler({ dim: 0.8 });
      expect(device.commands).toEqual([{ command: 'Dimmer', payload: '80' }]);
    });

    it('dim rounds to nearest integer', async () => {
      await device.handler({ dim: 0.333 });
      expect(device.commands).toEqual([{ command: 'Dimmer', payload: '33' }]);
    });
  });

  describe('color/temp while off — must NOT turn on', () => {
    beforeEach(async () => {
      device.capabilities.onoff = false;
    });

    it('light_temperature change while off is ignored', async () => {
      await device.handler({ light_temperature: 0.8 });
      expect(device.commands).toEqual([]);
    });

    it('light_hue change while off is ignored', async () => {
      await device.handler({ light_hue: 0.5 });
      expect(device.commands).toEqual([]);
    });

    it('light_saturation change while off is ignored', async () => {
      await device.handler({ light_saturation: 0.7 });
      expect(device.commands).toEqual([]);
    });

    it('light_mode change while off is ignored', async () => {
      await device.handler({ light_mode: 'temperature' });
      expect(device.commands).toEqual([]);
    });

    it('hue + saturation together while off are ignored', async () => {
      await device.handler({ light_hue: 0.5, light_saturation: 0.8 });
      expect(device.commands).toEqual([]);
    });
  });

  describe('color/temp while on', () => {
    it('light_temperature sends CT command', async () => {
      await device.handler({ light_temperature: 0 });
      expect(device.commands).toEqual([{ command: 'CT', payload: '153' }]);
    });

    it('light_temperature 1.0 sends max CT', async () => {
      await device.handler({ light_temperature: 1 });
      expect(device.commands).toEqual([{ command: 'CT', payload: '500' }]);
    });

    it('light_temperature uses custom ct_min/ct_max from settings', async () => {
      device.settings.ct_min = 200;
      device.settings.ct_max = 400;
      await device.handler({ light_temperature: 0.5 });
      expect(device.commands).toEqual([{ command: 'CT', payload: '300' }]);
    });

    it('light_hue sends HSBColor with current sat and dim', async () => {
      device.capabilities.light_saturation = 0.5;
      device.capabilities.dim = 0.8;
      await device.handler({ light_hue: 0.5 });
      expect(device.commands).toEqual([{ command: 'HSBColor', payload: '180,50,80' }]);
    });

    it('light_saturation sends HSBColor with current hue and dim', async () => {
      device.capabilities.light_hue = 0.25;
      device.capabilities.dim = 1;
      await device.handler({ light_saturation: 0.6 });
      expect(device.commands).toEqual([{ command: 'HSBColor', payload: '90,60,100' }]);
    });

    it('hue + saturation together sends single HSBColor', async () => {
      device.capabilities.dim = 0.5;
      await device.handler({ light_hue: 0.75, light_saturation: 1 });
      expect(device.commands).toEqual([{ command: 'HSBColor', payload: '270,100,50' }]);
    });

    it('dim + hue together sends Dimmer and HSBColor with new dim', async () => {
      await device.handler({ dim: 0.6, light_hue: 0.5 });
      expect(device.commands).toEqual([
        { command: 'Dimmer', payload: '60' },
        { command: 'HSBColor', payload: '180,0,60' },
      ]);
    });
  });

  describe('combined scenarios', () => {
    it('turning on + setting color sends Power ON and HSBColor', async () => {
      device.capabilities.onoff = false;
      await device.handler({ onoff: true, light_hue: 0.5, light_saturation: 1 });
      expect(device.commands).toEqual([
        { command: 'Power', payload: 'ON' },
        { command: 'HSBColor', payload: '180,100,50' },
      ]);
    });

    it('turning on + setting CT sends Power ON and CT', async () => {
      device.capabilities.onoff = false;
      await device.handler({ onoff: true, light_temperature: 0.5 });
      expect(device.commands).toEqual([
        { command: 'Power', payload: 'ON' },
        { command: 'CT', payload: '327' },
      ]);
    });

    it('light_mode alone while on sends no commands (mode is implicit)', async () => {
      await device.handler({ light_mode: 'temperature' });
      expect(device.commands).toEqual([]);
    });
  });
});

describe('TasmotaLightDevice settings', () => {
  let device: MockDevice;

  beforeEach(async () => {
    device = await createMockDevice();
  });

  describe('onSettings sends commands', () => {
    it('PowerOnState change sends PowerOnState command', async () => {
      await device.onSettings({
        oldSettings: { power_on_state: '3' },
        newSettings: { power_on_state: '0' },
        changedKeys: ['power_on_state'],
      });
      expect(device.commands).toEqual([{ command: 'PowerOnState', payload: '0' }]);
    });

    it('Fade enabled sends Fade 1', async () => {
      await device.onSettings({
        oldSettings: { fade: false },
        newSettings: { fade: true },
        changedKeys: ['fade'],
      });
      expect(device.commands).toEqual([{ command: 'Fade', payload: '1' }]);
    });

    it('Fade disabled sends Fade 0', async () => {
      await device.onSettings({
        oldSettings: { fade: true },
        newSettings: { fade: false },
        changedKeys: ['fade'],
      });
      expect(device.commands).toEqual([{ command: 'Fade', payload: '0' }]);
    });

    it('Speed change sends Speed command with value', async () => {
      await device.onSettings({
        oldSettings: { speed: 4 },
        newSettings: { speed: 20 },
        changedKeys: ['speed'],
      });
      expect(device.commands).toEqual([{ command: 'Speed', payload: '20' }]);
    });
  });

  describe('state sync updates settings', () => {
    it('STATE with Fade and Speed updates settings', async () => {
      device.onTasmotaState({ Fade: 'ON', Speed: 10 });
      expect(device.setSettingsSpy).toHaveBeenCalledWith({ fade: true, speed: 10 });
    });

    it('STATE with Fade OFF syncs false', async () => {
      device.onTasmotaState({ Fade: 'OFF', Speed: 4 });
      expect(device.setSettingsSpy).toHaveBeenCalledWith({ fade: false, speed: 4 });
    });

    it('RESULT with PowerOnState updates settings', async () => {
      device.onTasmotaState({ PowerOnState: 2 });
      expect(device.setSettingsSpy).toHaveBeenCalledWith({ power_on_state: '2' });
    });

    it('state without Fade/Speed/PowerOnState does not call setSettings', async () => {
      device.onTasmotaState({ POWER: 'ON', Dimmer: 50 });
      expect(device.setSettingsSpy).not.toHaveBeenCalled();
    });
  });
});

describe('TasmotaLightDevice on/off-only lights (lt_st 0, #80)', () => {
  it('removes dim from a light paired with it before #80', async () => {
    const device = await createMockDevice({ settings: { lt_st: 0 }, capabilities: ['onoff', 'dim', 'measure_signal_strength'] });
    expect(device.dut.device.hasCapability('dim')).toBe(false);
    expect(device.dut.device.errors).toEqual([]);
    await device.handler({ onoff: true });
    expect(device.commands).toEqual([{ command: 'Power', payload: 'ON' }]);
  });

  it('keeps dim on dimmable lights', async () => {
    const device = await createMockDevice({ settings: { lt_st: 1 }, capabilities: ['onoff', 'dim'] });
    expect(device.dut.device.hasCapability('dim')).toBe(true);
  });

  it('keeps dim when lt_st is unknown', async () => {
    const device = await createMockDevice({ settings: { lt_st: undefined }, capabilities: ['onoff', 'dim'] });
    expect(device.dut.device.hasCapability('dim')).toBe(true);
  });
});

describe('TasmotaLightDevice SetOption30 relay lights (#81)', () => {
  it('relay_index 2 sends Power2 and reads POWER2 only', async () => {
    const device = await createMockDevice({
      settings: { lt_st: 0, relay_index: 2 }, capabilities: ['onoff'], capabilityValues: { onoff: false },
    });
    await device.handler({ onoff: true });
    expect(device.commands).toEqual([{ command: 'Power2', payload: 'ON' }]);
    device.onTasmotaState({ POWER1: 'OFF', POWER2: 'ON' });
    expect(device.capabilities.onoff).toBe(true);
    device.onTasmotaState({ POWER1: 'OFF', POWER: 'OFF' });
    expect(device.capabilities.onoff).toBe(true);
  });

  it('relay_index 1 also accepts unindexed POWER', async () => {
    const device = await createMockDevice({
      settings: { lt_st: 0, relay_index: 1 }, capabilities: ['onoff'], capabilityValues: { onoff: false },
    });
    device.onTasmotaState({ POWER: 'ON' });
    expect(device.capabilities.onoff).toBe(true);
  });

  it('a light paired before #81 (no relay_index) still sends Power', async () => {
    const device = await createMockDevice({ settings: { lt_st: 0 }, capabilities: ['onoff'], capabilityValues: { onoff: false } });
    await device.handler({ onoff: true });
    expect(device.commands).toEqual([{ command: 'Power', payload: 'ON' }]);
  });
});

describe('TasmotaLightDevice PWM light after relays (#86)', () => {
  async function pairedBefore86(fixtureName: string) {
    const fixture = loadFixture('16.1.0', fixtureName);
    const config = fixture.messages[0].payload as { mac: string; t: string; hn: string };
    const dut = await createDeviceUnderTest(TasmotaLightDriver, TasmotaLightDevice, {
      capabilities: ['onoff', 'dim'],
      capabilityValues: { onoff: false, dim: 0.5 },
      settings: { mac: config.mac, t: config.t, lt_st: 1 },
    });
    dut.t.receiveFixture(fixture);
    // The hostname is set once discovery is applied, after onDiscovery (the base settings already
    // have an ip and model like the fixture's)
    await vi.waitFor(() => expect(dut.device.getSetting('hn')).toBe(config.hn));
    return dut;
  }

  it('a light paired before #86 picks up its output from discovery and sends Power2', async () => {
    const dut = await pairedBefore86('relay-dimmer');
    expect(dut.device.getSetting('relay_index')).toBe(2);
    await dut.t.setFromUser(dut.device, { onoff: true });
    expect(dut.commands).toContainEqual({ command: 'Power2', payload: 'ON' });
    dut.state({ POWER1: 'OFF', POWER2: 'ON' });
    expect(dut.device.getCapabilityValue('onoff')).toBe(true);
  });

  it('a bulb keeps unindexed Power', async () => {
    const dut = await pairedBefore86('rgbcw-bulb');
    expect(dut.device.getSetting('relay_index') ?? null).toBeNull();
  });
});
