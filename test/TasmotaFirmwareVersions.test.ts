/**
 * How com.tasmota sees devices running different Tasmota releases, using the discovery
 * fixtures in test/fixtures/tasmota/ (derived from the firmware source at each tag).
 *
 * - 8.5.1 is the first release with native discovery, but its `rl` marks every power output
 *   as 1 (relay), reports rl[0]=1 even with no outputs, and has no `if` (iFan) field.
 * - 9.1.0 (the next release) marks outputs as relay/light/shutter and adds `if`.
 * - Later releases add fields the app doesn't need (`sho`, `sht`, `bat`, ...) and grow the
 *   arrays to 32 entries.
 */
import { describe, it, expect } from 'vitest';
import { TasmotaDiscoveryPayload, type SensorsPayload } from '../lib/TasmotaDiscoveryPayload.js';
import {
  listFixtures, loadFixture, message, FIXTURE_VERSIONS,
} from './helpers/fixtures.js';

type Driver = 'light' | 'switch' | 'shutter' | 'fan' | 'sensor';

/** Which drivers' pairing lists would offer the device (mirrors each driver's filterDevice) */
function offeredBy(config: TasmotaDiscoveryPayload): Driver[] {
  const drivers: Driver[] = [];
  if (config.hasLight()) drivers.push('light');
  if (config.hasRelay()) drivers.push('switch');
  if (config.hasShutter()) drivers.push('shutter');
  if (config.isIfan) drivers.push('fan');
  if (config.hasSensorOnly()) drivers.push('sensor');
  return drivers;
}

function parse(version: string, name: string) {
  const fixture = loadFixture(version, name);
  const config = TasmotaDiscoveryPayload.parse(message(fixture, '/config').payload);
  const sensors = JSON.parse(message(fixture, '/sensors').payload) as SensorsPayload;
  return { fixture, config, sensors };
}

describe('Tasmota firmware fixtures', () => {
  it('cover 8.5.1, 9.1.0 and current firmware', () => {
    expect(FIXTURE_VERSIONS).toEqual(['16.1.0', '8.5.1', '9.1.0']);
  });

  it.each(listFixtures())('$version $name: config parses and matches the fixture version', ({ version, name }) => {
    const { fixture, config } = parse(version, name);
    expect(config).not.toBeNull();
    expect(config!.firmware).toBe(version);
    expect(fixture.tasmota).toBe(version);
    for (const msg of fixture.messages) {
      expect(msg.retain).toBe(true);
      expect(msg.qos).toBe(0); // Tasmota publishes QoS 0 unless built with USE_MQTT_QOS
    }
  });
});

describe('9.1.0 and later: full support', () => {
  const supported = FIXTURE_VERSIONS.filter((v) => v !== '8.5.1');

  describe.each(supported)('Tasmota %s', (version) => {
    it('energy plug pairs as a switch with power readings', () => {
      const { config, sensors } = parse(version, 'plug-energy');
      expect(offeredBy(config!)).toEqual(['switch']);
      expect(config!.getRelayCapabilities(sensors)).toContain('measure_power');
    });

    it('dual relay pairs as two switches', () => {
      const { config, sensors } = parse(version, 'dual-relay');
      expect(offeredBy(config!)).toEqual(['switch']);
      expect(config!.relayCount).toBe(2);
      expect(config!.getRelayCapabilities(sensors)).not.toContain('measure_power');
    });

    it('RGBCW bulb pairs as a light with colour and temperature', () => {
      const { config } = parse(version, 'rgbcw-bulb');
      expect(offeredBy(config!)).toEqual(['light']);
      expect(config!.getLightCapabilities()).toEqual(expect.arrayContaining(['dim', 'light_temperature', 'light_hue', 'light_saturation']));
    });

    it('shutter pairs as a shutter, not as relays', () => {
      const { config } = parse(version, 'shutter');
      expect(offeredBy(config!)).toEqual(['shutter']);
    });

    it('iFan03 pairs as a fan (its light relay is also offered as a light)', () => {
      const { config } = parse(version, 'ifan03');
      expect(offeredBy(config!)).toEqual(['light', 'fan']);
    });

    it('BME280 sensor pairs as a sensor with temperature, humidity and pressure', () => {
      const { config, sensors } = parse(version, 'sensor-bme280');
      expect(offeredBy(config!)).toEqual(['sensor']);
      expect(TasmotaDiscoveryPayload.getSensorCapabilities(sensors))
        .toEqual(expect.arrayContaining(['measure_temperature', 'measure_humidity', 'measure_pressure']));
    });
  });
});

describe('8.5.1: discovered, but only plain relays pair correctly', () => {
  it('energy plug pairs as a switch with power readings', () => {
    const { config, sensors } = parse('8.5.1', 'plug-energy');
    expect(offeredBy(config!)).toEqual(['switch']);
    expect(config!.getRelayCapabilities(sensors)).toContain('measure_power');
  });

  it('dual relay pairs as two switches', () => {
    const { config } = parse('8.5.1', 'dual-relay');
    expect(offeredBy(config!)).toEqual(['switch']);
    expect(config!.relayCount).toBe(2);
  });

  it('RGBCW bulb is offered only as a switch (rl is 1 without SetOption30)', () => {
    const { config } = parse('8.5.1', 'rgbcw-bulb');
    expect(offeredBy(config!)).toEqual(['switch']);
  });

  it('shutter is offered as two switches (no rl=3 yet)', () => {
    const { config } = parse('8.5.1', 'shutter');
    expect(offeredBy(config!)).toEqual(['switch']);
    expect(config!.relayCount).toBe(2);
  });

  it('iFan03 is offered as four switches (no if field yet)', () => {
    const { config } = parse('8.5.1', 'ifan03');
    expect(offeredBy(config!)).toEqual(['switch']);
    expect(config!.relayCount).toBe(4);
  });

  it('sensor-only device is offered as a switch (rl[0] is 1 with no outputs)', () => {
    const { config } = parse('8.5.1', 'sensor-bme280');
    expect(offeredBy(config!)).toEqual(['switch']);
  });
});
