import { describe, it, expect } from 'vitest';
import {
  TasmotaDiscoveryPayload, sensorKey,
  LIGHT_DIMMER, LIGHT_CW, LIGHT_RGB, LIGHT_RGBCW,
  RELAY_LIGHT, RELAY_RELAY, RELAY_NONE, RELAY_SHUTTER,
  type SensorsPayload,
} from '../lib/TasmotaDiscoveryPayload.js';

function makeRaw(overrides: Record<string, unknown> = {}) {
  return {
    dn: 'Test Light',
    fn: ['Test Light'],
    t: 'tasmota_test',
    ft: '%prefix%/%topic%/',
    tp: ['cmnd', 'stat', 'tele'] as [string, string, string],
    mac: 'AABBCCDDEEFF',
    ip: '192.168.1.50',
    md: 'Sonoff Basic',
    sw: '14.4.1',
    rl: [RELAY_LIGHT],
    lt_st: LIGHT_RGBCW,
    ofln: 'Offline',
    onln: 'Online',
    state: ['OFF', 'ON', 'TOGGLE', 'HOLD'],
    ver: 1,
    ...overrides,
  };
}

describe('TasmotaDiscoveryPayload.parse', () => {
  it('parses valid JSON', () => {
    const payload = TasmotaDiscoveryPayload.parse(JSON.stringify(makeRaw()));
    expect(payload).not.toBeNull();
    expect(payload!.deviceName).toBe('Test Light');
    expect(payload!.mac).toBe('AABBCCDDEEFF');
  });

  it('returns null for invalid JSON', () => {
    expect(TasmotaDiscoveryPayload.parse('not json')).toBeNull();
  });

  it('returns null for wrong version', () => {
    expect(TasmotaDiscoveryPayload.parse(JSON.stringify(makeRaw({ ver: 2 })))).toBeNull();
  });

  it('returns null for missing mac', () => {
    expect(TasmotaDiscoveryPayload.parse(JSON.stringify(makeRaw({ mac: '' })))).toBeNull();
  });

  it('returns null for missing topic', () => {
    expect(TasmotaDiscoveryPayload.parse(JSON.stringify(makeRaw({ t: undefined })))).toBeNull();
  });

  it('returns null for missing full template', () => {
    expect(TasmotaDiscoveryPayload.parse(JSON.stringify(makeRaw({ ft: undefined })))).toBeNull();
  });

  it('returns null for incorrect prefix count', () => {
    expect(TasmotaDiscoveryPayload.parse(JSON.stringify(makeRaw({ tp: ['cmnd', 'stat'] })))).toBeNull();
  });
});

describe('lightPowerIndex (#86)', () => {
  it('is null without a PWM light', () => {
    expect(new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_LIGHT], lt_st: 0 })).lightPowerIndex).toBeNull();
  });

  it('is 1 for a bulb', () => {
    expect(new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_LIGHT], lt_st: LIGHT_RGBCW })).lightPowerIndex).toBe(1);
  });

  it('is the last output after relays', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_RELAY, RELAY_LIGHT, RELAY_NONE], lt_st: 1 }));
    expect(p.lightPowerIndex).toBe(3);
  });

  it('is the first of the last two for an unlinked RGBCW light (lk 0)', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({
      rl: [RELAY_RELAY, RELAY_LIGHT, RELAY_LIGHT], lt_st: LIGHT_RGBCW, lk: 0,
    }));
    expect(p.lightPowerIndex).toBe(2);
  });
});

describe('relayLightIndices (#81)', () => {
  it('lists SetOption30 relays', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_RELAY, RELAY_NONE], lt_st: 0, so: { 30: 1 } }));
    expect(p.relayLightIndices).toEqual([1, 2]);
  });

  it('leaves out the PWM light\'s output (#86)', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_LIGHT], lt_st: LIGHT_RGBCW, so: { 30: 1 } }));
    expect(p.relayLightIndices).toEqual([1]);
  });

  it('is empty without SetOption30', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_RELAY], lt_st: 0 }));
    expect(p.relayLightIndices).toEqual([]);
  });
});

describe('getLightCapabilities', () => {
  it('returns onoff without dim when lt_st is 0 (iFan light, SetOption30 relay: no Dimmer in Tasmota, #80)', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_LIGHT], lt_st: 0, if: 1 }));
    expect(p.getLightCapabilities()).toEqual(['onoff', 'measure_signal_strength', 'measure_wifi_percent']);
  });

  it('returns onoff + dim for DIMMER', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ lt_st: LIGHT_DIMMER }));
    const caps = p.getLightCapabilities();
    expect(caps).toContain('onoff');
    expect(caps).toContain('dim');
    expect(caps).not.toContain('light_temperature');
    expect(caps).not.toContain('light_hue');
  });

  it('adds light_temperature for CW', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ lt_st: LIGHT_CW }));
    const caps = p.getLightCapabilities();
    expect(caps).toContain('light_temperature');
    expect(caps).not.toContain('light_hue');
  });

  it('adds hue/sat/mode for RGB', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ lt_st: LIGHT_RGB }));
    const caps = p.getLightCapabilities();
    expect(caps).toContain('light_hue');
    expect(caps).toContain('light_saturation');
    expect(caps).toContain('light_mode');
    expect(caps).toContain('light_temperature');
  });

  it('includes all capabilities for RGBCW', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ lt_st: LIGHT_RGBCW }));
    const caps = p.getLightCapabilities();
    expect(caps).toContain('light_temperature');
    expect(caps).toContain('light_hue');
    expect(caps).toContain('light_saturation');
    expect(caps).toContain('light_mode');
    expect(caps).toContain('measure_signal_strength');
    expect(caps).toContain('measure_wifi_percent');
  });

  it('always includes wifi metrics', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ lt_st: LIGHT_DIMMER }));
    const caps = p.getLightCapabilities();
    expect(caps).toContain('measure_signal_strength');
    expect(caps).toContain('measure_wifi_percent');
  });
});

describe('isLight / hasLight', () => {
  it('returns true for RELAY_LIGHT type', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_LIGHT] }));
    expect(p.isLight(0)).toBe(true);
    expect(p.hasLight()).toBe(true);
  });

  it('returns true for RELAY_RELAY with so.30', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY], so: { 30: 1 } }));
    expect(p.isLight(0)).toBe(true);
  });

  it('returns false for RELAY_RELAY without so.30', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY] }));
    expect(p.isLight(0)).toBe(false);
  });
});

describe('ctRange', () => {
  it('returns standard range by default', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw());
    expect(p.ctRange).toEqual({ min: 153, max: 500 });
  });

  it('returns narrow range with so.82', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ so: { 82: 1 } }));
    expect(p.ctRange).toEqual({ min: 200, max: 380 });
    expect(p.hasNarrowCtRange).toBe(true);
  });
});

describe('buildTopic', () => {
  it('builds topic from payload parts', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw());
    expect(p.buildTopic(0, 'POWER')).toBe('cmnd/tasmota_test/POWER');
  });
});

describe('hasRelay', () => {
  it('returns true for plain relay', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_NONE], lt_st: 0 }));
    expect(p.hasRelay()).toBe(true);
  });

  it('returns false for relay that is a light (RELAY_LIGHT)', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_LIGHT], lt_st: LIGHT_RGBCW }));
    expect(p.hasRelay()).toBe(false);
  });

  it('returns false for relay with so.30 (makes it a light)', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY], so: { 30: 1 } }));
    expect(p.hasRelay()).toBe(false);
  });

  it('returns false when all relays are NONE', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_NONE, RELAY_NONE], lt_st: 0 }));
    expect(p.hasRelay()).toBe(false);
  });

  it('returns false for iFan devices', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY], lt_st: 0, if: 1 }));
    expect(p.hasRelay()).toBe(false);
  });

  it('returns false for shutter relays', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_SHUTTER, RELAY_SHUTTER], lt_st: 0 }));
    expect(p.hasRelay()).toBe(false);
  });
});

describe('relayCount', () => {
  it('counts plain relays', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_RELAY, RELAY_NONE], lt_st: 0 }));
    expect(p.relayCount).toBe(2);
  });

  it('excludes light relays', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_LIGHT], lt_st: 0 }));
    expect(p.relayCount).toBe(1);
  });

  it('returns 0 for sensor-only device', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_NONE], lt_st: 0 }));
    expect(p.relayCount).toBe(0);
  });
});

describe('hasShutter', () => {
  it('returns true when shutter relay present', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_SHUTTER, RELAY_SHUTTER], lt_st: 0 }));
    expect(p.hasShutter()).toBe(true);
  });

  it('returns false for plain relays', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY], lt_st: 0 }));
    expect(p.hasShutter()).toBe(false);
  });
});

describe('hasSensorOnly', () => {
  it('returns true when all relays are NONE and no light', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_NONE, RELAY_NONE], lt_st: 0 }));
    expect(p.hasSensorOnly()).toBe(true);
  });

  it('returns false when relay present', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY], lt_st: 0 }));
    expect(p.hasSensorOnly()).toBe(false);
  });

  it('returns false when light present', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_LIGHT], lt_st: LIGHT_DIMMER }));
    expect(p.hasSensorOnly()).toBe(false);
  });

  it('returns false for iFan', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_NONE], lt_st: 0, if: 1 }));
    expect(p.hasSensorOnly()).toBe(false);
  });
});

describe('getShutterCapabilities', () => {
  it('returns base capabilities without tilt', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_SHUTTER, RELAY_SHUTTER], lt_st: 0 }));
    const caps = p.getShutterCapabilities();
    expect(caps).toContain('windowcoverings_set');
    expect(caps).toContain('windowcoverings_state');
    expect(caps).not.toContain('windowcoverings_tilt_set');
    expect(caps).toContain('measure_signal_strength');
  });

  it('includes tilt only when sht sets up a range and duration (#134)', () => {
    const shutter = (sht: number[][]) => new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_SHUTTER, RELAY_SHUTTER], lt_st: 0, sht }));
    expect(shutter([[0, 0, 0]]).getShutterCapabilities()).not.toContain('windowcoverings_tilt_set'); // Tasmota's default
    expect(shutter([[-90, 90, 0]]).getShutterCapabilities()).not.toContain('windowcoverings_tilt_set');
    expect(shutter([[-90, 90, 24]]).getShutterCapabilities()).toContain('windowcoverings_tilt_set');
    expect(shutter([[-90, 90, 24]]).shutterTilt()).toEqual({ min: -90, max: 90 });
  });

  it('reads ShutterInvert from sho bit 0 (#134)', () => {
    const shutter = (sho: number[]) => new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_SHUTTER, RELAY_SHUTTER], lt_st: 0, sho }));
    expect(shutter([0]).shutterInverted()).toBe(false);
    expect(shutter([1]).shutterInverted()).toBe(true);
    expect(shutter([3]).shutterInverted()).toBe(true);
    expect(shutter([2]).shutterInverted()).toBe(false);
  });
});

describe('getFanCapabilities', () => {
  it('returns onoff, fan_speed, and wifi metrics', () => {
    const p = new TasmotaDiscoveryPayload(makeRaw({ if: 1 }));
    const caps = p.getFanCapabilities();
    expect(caps).toEqual(['onoff', 'fan_speed', 'measure_signal_strength', 'measure_wifi_percent']);
  });
});

describe('getSensorCapabilities', () => {
  it('detects temperature and humidity from AM2301', () => {
    const sensors: SensorsPayload = { sn: { Time: '', AM2301: { Temperature: '', Humidity: '' }, TempUnit: '' }, ver: 1 };
    const caps = TasmotaDiscoveryPayload.getSensorCapabilities(sensors);
    expect(caps).toContain('measure_temperature');
    expect(caps).toContain('measure_humidity');
    expect(caps).not.toContain('measure_pressure');
  });

  it('detects pressure from BME280', () => {
    const sensors: SensorsPayload = { sn: { Time: '', BME280: { Temperature: '', Humidity: '', Pressure: '' } }, ver: 1 };
    const caps = TasmotaDiscoveryPayload.getSensorCapabilities(sensors);
    expect(caps).toContain('measure_temperature');
    expect(caps).toContain('measure_humidity');
    expect(caps).toContain('measure_pressure');
  });

  it('detects temperature-only from DS18B20', () => {
    const sensors: SensorsPayload = { sn: { Time: '', DS18B20: { Temperature: '' } }, ver: 1 };
    const caps = TasmotaDiscoveryPayload.getSensorCapabilities(sensors);
    expect(caps).toContain('measure_temperature');
    expect(caps).not.toContain('measure_humidity');
  });

  it('returns only wifi metrics for null sensors', () => {
    const caps = TasmotaDiscoveryPayload.getSensorCapabilities(null);
    expect(caps).toEqual(['measure_signal_strength', 'measure_wifi_percent']);
  });

  it('always includes wifi metrics', () => {
    const sensors: SensorsPayload = { sn: { Time: '', AM2301: { Temperature: '' } }, ver: 1 };
    const caps = TasmotaDiscoveryPayload.getSensorCapabilities(sensors);
    expect(caps).toContain('measure_signal_strength');
    expect(caps).toContain('measure_wifi_percent');
  });
});

describe('getSensorKeys', () => {
  it('extracts sensor keys excluding metadata', () => {
    const sensors: SensorsPayload = { sn: { Time: '', AM2301: { Temperature: '' }, TempUnit: '' }, ver: 1 };
    const keys = TasmotaDiscoveryPayload.getSensorKeys(sensors);
    expect(keys).toEqual(['AM2301']);
  });

  it('extracts multiple sensor keys', () => {
    const sensors: SensorsPayload = { sn: { Time: '', BME280: { Temperature: '' }, SHT3X: { Humidity: '' } }, ver: 1 };
    const keys = TasmotaDiscoveryPayload.getSensorKeys(sensors);
    expect(keys).toContain('BME280');
    expect(keys).toContain('SHT3X');
  });

  it('returns empty for null sensors', () => {
    expect(TasmotaDiscoveryPayload.getSensorKeys(null)).toEqual([]);
  });
});

describe('sensorKey (#122)', () => {
  it('uses the serial for sensors that report one, without the index Tasmota adds', () => {
    expect(sensorKey('DS18B20-2', { Id: '0316A2795B5C', Temperature: 55 })).toBe('ds18b20_0316a2795b5c');
    expect(sensorKey('DS18B20', { Id: '0316A2795B5C', Temperature: 55 })).toBe('ds18b20_0316a2795b5c');
    expect(sensorKey('DS18B20_2', { Id: '0316A2795B5C' })).toBe('ds18b20_0316a2795b5c'); // SetOption64 1
    expect(sensorKey('Outside1', { Id: '0316A2795B5C' })).toBe('outside1_0316a2795b5c'); // DS18Alias
  });

  it('uses the name for sensors without a serial', () => {
    expect(sensorKey('BME280', { Temperature: 21 })).toBe('bme280');
    expect(sensorKey('SHT3X-0x45', { Temperature: 21 })).toBe('sht3x_0x45');
    expect(sensorKey('DS18B20', { Id: '', Temperature: 21 })).toBe('ds18b20');
  });
});

/** sensorReadings as [capability, value] pairs, without the sensor name */
const readings = (data: Record<string, unknown>, capabilities?: string[]) => TasmotaDiscoveryPayload
  .sensorReadings(data, capabilities).map(([capability, value]) => [capability, value]);

describe('sensor readings on relay devices (#115)', () => {
  const payload = (overrides: Record<string, unknown>) => new TasmotaDiscoveryPayload(makeRaw({ lt_st: 0, ...overrides }));

  it('leaves ENERGY and the ESP32 chip temperature out of the sensors', () => {
    const sn = {
      Time: '', SI7021: { Temperature: 20.6 }, ENERGY: { Voltage: 230 }, ESP32: { Temperature: 48.3 }, Switch1: 'ON', TempUnit: 'C',
    };
    expect(TasmotaDiscoveryPayload.getSensorKeys({ sn, ver: 1 })).toEqual(['SI7021']);
    expect(readings(sn)).toEqual([['measure_temperature', 20.6]]);
  });

  it('reads each sensor in message order, converting units', () => {
    expect(readings({
      SI7021: { Temperature: 20.6, Humidity: 55.4, DewPoint: 11.2 }, SR04: { Distance: 123.4 },
    })).toEqual([['measure_temperature', 20.6], ['measure_humidity', 55.4], ['measure_distance', 1.234]]);
  });

  it('converts °F (SetOption8) to °C and mmHg or inHg (SetOption24) to hPa (#121)', () => {
    expect(readings({
      BME280: { Temperature: 70.7, Humidity: 45.2, Pressure: 760.0 }, PressureUnit: 'mmHg', TempUnit: 'F',
    })).toEqual([['measure_temperature', 21.5], ['measure_humidity', 45.2], ['measure_pressure', 1013.2]]);
    expect(readings({
      BME280: { Pressure: 29.92 }, PressureUnit: 'inHg',
    })).toEqual([['measure_pressure', 1013.2]]);
  });

  it('leaves °C and hPa as they are, and an unknown pressure unit as hPa', () => {
    expect(readings({
      BME280: { Temperature: 21.5, Pressure: 1013.2 }, PressureUnit: 'hPa', TempUnit: 'C',
    })).toEqual([['measure_temperature', 21.5], ['measure_pressure', 1013.2]]);
    expect(readings({ BME280: { Pressure: 1013.2 }, PressureUnit: 'xyz' }))
      .toEqual([['measure_pressure', 1013.2]]);
  });

  it('readingsOutput: the shutter, else the lowest plain relay, else the sensor', () => {
    expect(payload({ rl: [RELAY_SHUTTER, RELAY_SHUTTER, RELAY_RELAY] }).readingsOutput()).toBe('shutter');
    expect(payload({ rl: [RELAY_RELAY, RELAY_RELAY] }).readingsOutput()).toBe('Power1');
    expect(payload({ rl: [RELAY_LIGHT, RELAY_RELAY] }).readingsOutput()).toBe('Power2');
    expect(payload({ rl: [RELAY_NONE] }).readingsOutput()).toBe('sensor');
  });

  it('readingsOutput is null for lights and fans', () => {
    expect(payload({ rl: [RELAY_LIGHT], lt_st: LIGHT_RGBCW }).readingsOutput()).toBeNull();
    expect(payload({ rl: [RELAY_RELAY, RELAY_RELAY], so: { 30: 1 } }).readingsOutput()).toBeNull();
    expect(payload({ rl: [RELAY_LIGHT, RELAY_NONE, RELAY_NONE, RELAY_NONE], if: 1 }).readingsOutput()).toBeNull();
  });
});

describe('energy monitor detection (#56)', () => {
  // Shapes follow Tasmota's sensors discovery: {"sn": <tele/SENSOR JSON>, "ver": 1}
  const withEnergy: SensorsPayload = {
    sn: {
      Time: '2026-12-21T10:00:00',
      ENERGY: {
        TotalStartTime: '2026-01-01T00:00:00', Total: 12.3, Yesterday: 0.1, Today: 0.05, Power: 42, Voltage: 230, Current: 0.2,
      },
    },
    ver: 1,
  };
  const plainRelay: SensorsPayload = { sn: { Time: '2026-12-21T10:00:00' }, ver: 1 };
  const relayWithClimateSensor: SensorsPayload = {
    sn: { Time: '2026-12-21T10:00:00', SI7021: { Temperature: 21.1, Humidity: 55.2, DewPoint: 11.7 }, TempUnit: 'C' },
    ver: 1,
  };
  const relay = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY], lt_st: 0 }));

  it('hasEnergyMonitor: true with ENERGY, false without, undefined when unknown', () => {
    expect(TasmotaDiscoveryPayload.hasEnergyMonitor(withEnergy)).toBe(true);
    expect(TasmotaDiscoveryPayload.hasEnergyMonitor(plainRelay)).toBe(false);
    expect(TasmotaDiscoveryPayload.hasEnergyMonitor(relayWithClimateSensor)).toBe(false);
    expect(TasmotaDiscoveryPayload.hasEnergyMonitor(undefined)).toBeUndefined();
    expect(TasmotaDiscoveryPayload.hasEnergyMonitor(null)).toBeUndefined();
  });

  it('getRelayCapabilities includes power, voltage and current with an energy monitor', () => {
    expect(relay.getRelayCapabilities(withEnergy)).toEqual([
      'onoff', 'measure_power', 'meter_power', 'measure_voltage', 'measure_current', 'measure_signal_strength', 'measure_wifi_percent',
    ]);
  });

  it('getRelayCapabilities omits power capabilities without an energy monitor', () => {
    expect(relay.getRelayCapabilities(plainRelay)).toEqual(['onoff', 'measure_signal_strength', 'measure_wifi_percent']);
    expect(relay.getRelayCapabilities(relayWithClimateSensor)).not.toContain('measure_power');
  });

  it('getRelayCapabilities keeps power capabilities when sensors discovery is unknown', () => {
    expect(relay.getRelayCapabilities()).toContain('measure_power');
    expect(relay.getRelayCapabilities(null)).toContain('meter_power');
  });

  it('unusedPowerCapabilities lists only power capabilities present on a non-metering device', () => {
    const caps = ['onoff', 'measure_power', 'meter_power', 'measure_signal_strength'];
    expect(TasmotaDiscoveryPayload.unusedPowerCapabilities(plainRelay, caps)).toEqual(['measure_power', 'meter_power']);
    expect(TasmotaDiscoveryPayload.unusedPowerCapabilities(plainRelay, ['onoff', 'meter_power'])).toEqual(['meter_power']);
    expect(TasmotaDiscoveryPayload.unusedPowerCapabilities(withEnergy, caps)).toEqual([]);
    expect(TasmotaDiscoveryPayload.unusedPowerCapabilities(undefined, caps)).toEqual([]);
  });
});

describe('discovery refresh (#57)', () => {
  const parse = (overrides: Record<string, unknown> = {}) => TasmotaDiscoveryPayload.parse(JSON.stringify(makeRaw(overrides)))!;
  const paired = (): Record<string, unknown> => ({ ...parse().getBaseSettings(), power_on_state: '3', relay_index: 1 });

  it('reports no changes when discovery matches the paired settings', () => {
    expect(parse().changedSettings(paired())).toEqual({});
  });

  it('reports a new IP and firmware', () => {
    expect(parse({ ip: '192.168.1.77', sw: '15.0.0' }).changedSettings(paired())).toEqual({ ip: '192.168.1.77', firmware: '15.0.0' });
  });

  it('compares the topic prefix array by value', () => {
    expect(parse({ tp: ['cmnd', 'stat', 'tele'] }).changedSettings(paired())).toEqual({});
    expect(parse({ tp: ['cmd', 'stat', 'tele'] }).changedSettings(paired())).toEqual({ tp: ['cmd', 'stat', 'tele'] });
  });

  it('never changes the MAC or settings it does not own', () => {
    const changes = parse({ mac: 'AABBCCDDEE00' }).changedSettings(paired());
    expect(changes).not.toHaveProperty('mac');
    expect(changes).not.toHaveProperty('power_on_state');
    expect(changes).not.toHaveProperty('relay_index');
  });

  it('fills in a hostname missing from older pairings', () => {
    const { hn, ...withoutHn } = paired();
    expect(parse({ hn: 'tasmota-1234' }).changedSettings(withoutHn)).toEqual({ hn: 'tasmota-1234' });
  });

  it('detects topic changes', () => {
    expect(TasmotaDiscoveryPayload.changesTopic({ t: 'new_topic' })).toBe(true);
    expect(TasmotaDiscoveryPayload.changesTopic({ ft: '%topic%/%prefix%/' })).toBe(true);
    expect(TasmotaDiscoveryPayload.changesTopic({ ip: '192.168.1.77', firmware: '15.0.0' })).toBe(false);
  });
});

describe('voltage and current (#103)', () => {
  const sensors = (energy: Record<string, unknown>): SensorsPayload => ({ sn: { Time: '2026-12-22T08:00:00', ENERGY: energy }, ver: 1 });
  // Shelly 2.5 (ADE7953): two channels, common voltage; three-phase meter: one relay, per-phase arrays
  const perChannel = sensors({
    Total: 8.21, Power: [1200, 85], PowerTotal: 1285, Voltage: 238, Current: [5.08, 0.39],
  });
  const threePhase = sensors({
    Total: 30.1, Power: [500, 400, 300], PowerTotal: 1200, Voltage: [231, 229, 230], Current: [2.2, 1.8, 1.3],
  });
  const dual = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY, RELAY_RELAY], lt_st: 0 }));
  const single = new TasmotaDiscoveryPayload(makeRaw({ rl: [RELAY_RELAY], lt_st: 0 }));

  it('only readings that are present', () => {
    expect(TasmotaDiscoveryPayload.energyReadingCapabilities(sensors({ Power: 4, Voltage: 230 }), false)).toEqual(['measure_voltage']);
    expect(TasmotaDiscoveryPayload.energyReadingCapabilities(sensors({ Power: 4 }), false)).toEqual([]);
    expect(TasmotaDiscoveryPayload.energyReadingCapabilities({ sn: { Time: 'x' }, ver: 1 }, false)).toEqual([]);
    expect(TasmotaDiscoveryPayload.energyReadingCapabilities(undefined, false)).toEqual([]);
  });

  it('per-channel arrays on a multi-relay device give each relay voltage and current', () => {
    expect(dual.getRelayCapabilities(perChannel)).toEqual(expect.arrayContaining(['measure_voltage', 'measure_current']));
  });

  it('per-phase arrays on a single relay are left out; a common number is kept', () => {
    expect(single.getRelayCapabilities(threePhase)).not.toContain('measure_voltage');
    expect(single.getRelayCapabilities(threePhase)).not.toContain('measure_current');
    expect(single.getRelayCapabilities(threePhase)).toContain('measure_power');
  });

  it('energyValue: number as is, own element per relay, nothing for phases', () => {
    expect(TasmotaDiscoveryPayload.energyValue(238, 2, true)).toBe(238);
    expect(TasmotaDiscoveryPayload.energyValue([5.08, 0.39], 1, true)).toBe(5.08);
    expect(TasmotaDiscoveryPayload.energyValue([5.08, 0.39], 2, true)).toBe(0.39);
    expect(TasmotaDiscoveryPayload.energyValue([5.08, 0.39], 3, true)).toBeUndefined();
    expect(TasmotaDiscoveryPayload.energyValue([2.2, 1.8, 1.3], 1, false)).toBeUndefined();
    expect(TasmotaDiscoveryPayload.energyValue('5', 1, true)).toBeUndefined();
  });

  it('missingEnergyReadingCapabilities: what a device paired before #103 lacks', () => {
    const old = ['onoff', 'measure_power', 'meter_power', 'measure_signal_strength', 'measure_wifi_percent'];
    expect(TasmotaDiscoveryPayload.missingEnergyReadingCapabilities(perChannel, true, old)).toEqual(['measure_voltage', 'measure_current']);
    expect(TasmotaDiscoveryPayload.missingEnergyReadingCapabilities(perChannel, true, [...old, 'measure_voltage', 'measure_current'])).toEqual([]);
    expect(TasmotaDiscoveryPayload.missingEnergyReadingCapabilities(undefined, true, old)).toEqual([]);
  });
});

describe('sensor readings (#104)', () => {
  const sn = (fields: Record<string, unknown>): SensorsPayload => ({ sn: { Time: 't', ...fields, TempUnit: 'C' }, ver: 1 });

  it('capabilities for every reading any sensor reports, in a fixed order', () => {
    expect(TasmotaDiscoveryPayload.getSensorCapabilities(sn({
      SR04: { Distance: 12 }, SCD30: { CarbonDioxide: 600, Temperature: 21, Humidity: 40 }, SDS0X1: { 'PM2.5': 4, PM10: 6 },
    }))).toEqual([
      'measure_temperature', 'measure_humidity', 'measure_co2', 'measure_pm25', 'measure_pm10', 'measure_distance',
      'measure_signal_strength', 'measure_wifi_percent',
    ]);
  });

  it('ignores readings with no Homey system capability', () => {
    expect(TasmotaDiscoveryPayload.sensorReadingCapabilities(sn({ SGP30: { TVOC: 120, eCO2: 450 }, SonoffSC: { Noise: 3 } }))).toEqual([]);
  });

  it('missingSensorReadingCapabilities lists only what a paired device lacks', () => {
    const sensors = sn({ SCD30: { CarbonDioxide: 600, Temperature: 21, Humidity: 40 } });
    expect(TasmotaDiscoveryPayload.missingSensorReadingCapabilities(sensors, ['measure_temperature', 'measure_humidity'])).toEqual(['measure_co2']);
    expect(TasmotaDiscoveryPayload.missingSensorReadingCapabilities(undefined, [])).toEqual([]);
  });
});
