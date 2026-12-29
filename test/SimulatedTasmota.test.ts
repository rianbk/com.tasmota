/**
 * The simulated device (test/helpers/simulated-tasmota.ts) against the firmware
 * behaviour it models. Firmware references are in that file's header.
 */
import { describe, it, expect } from 'vitest';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import { listFixtures, loadFixture } from './helpers/fixtures.js';

const sim = (name: string, version = '16.1.0') => new SimulatedTasmota(loadFixture(version, name));
const json = (payload: string) => JSON.parse(payload);

describe('startup', () => {
  it.each(listFixtures())('$version $name publishes the fixture discovery, sensors and Online', ({ version, name }) => {
    const fixture = loadFixture(version, name);
    const messages = new SimulatedTasmota(fixture).startupMessages();
    expect(messages.map((m) => [m.topic, m.retain])).toEqual(fixture.messages.map((m) => [m.topic, true]));
    expect(json(messages[0].payload)).toEqual(fixture.messages[0].payload);
    expect(messages[2].payload).toBe('Online');
  });

  it('changes discovery (IP, firmware) and returns the retained config', () => {
    const device = sim('plug-energy');
    const msg = device.updateDiscovery({ ip: '192.0.2.99', sw: '16.2.0' });
    expect(msg.retain).toBe(true);
    expect(json(msg.payload)).toMatchObject({ ip: '192.0.2.99', sw: '16.2.0', mac: 'DC4F22A1B2C3' });
  });
});

describe('power (GetPowerDevice, MqttPublishPowerState)', () => {
  it('one output uses POWER and publishes RESULT then the plain stat topic', () => {
    expect(sim('plug-energy').command('Power', 'ON')).toEqual([
      { topic: 'stat/tasmota_A1B2C3/RESULT', payload: '{"POWER":"ON"}' },
      { topic: 'stat/tasmota_A1B2C3/POWER', payload: 'ON' },
    ]);
  });

  it('several outputs use POWER<n>; unindexed Power is output 1', () => {
    const device = sim('dual-relay');
    expect(device.command('Power', 'ON')[0].payload).toBe('{"POWER1":"ON"}');
    expect(device.command('Power2', 'TOGGLE')[0].payload).toBe('{"POWER2":"ON"}');
    expect(json(device.command('STATE', '')[0].payload)).toMatchObject({ POWER1: 'ON', POWER2: 'ON' });
  });

  it('a physical button press toggles and reports like a command', () => {
    const device = sim('dual-relay-so30');
    expect(device.pressButton(2).map((m) => m.payload)).toEqual(['{"POWER2":"ON"}', 'ON']);
    expect(device.pressButton(2)[0].payload).toBe('{"POWER2":"OFF"}');
  });

  it('answers State on stat/<t>/RESULT', () => {
    expect(sim('plug-energy').command('State', '')[0].topic).toBe('stat/tasmota_A1B2C3/RESULT');
  });

  it('PowerOnState sets and queries', () => {
    const device = sim('plug-energy');
    expect(device.command('PowerOnState', '')[0].payload).toBe('{"PowerOnState":3}');
    expect(device.command('PowerOnState', '1')[0].payload).toBe('{"PowerOnState":1}');
  });

  it('unknown commands reply Command Unknown', () => {
    expect(sim('plug-energy').command('Dimmer', '50')).toEqual([]);
    expect(sim('plug-energy').command('Bogus', '1')[0].payload).toBe('{"Command":"Unknown"}');
  });
});

describe('light (ResponseLightState)', () => {
  it('Dimmer replies with the light state for an RGBCW bulb', () => {
    const reply = json(sim('rgbcw-bulb').command('Dimmer', '40')[0].payload);
    expect(Object.keys(reply)).toEqual(['POWER', 'Dimmer', 'Color', 'HSBColor', 'White', 'CT', 'Channel']);
    expect(reply).toMatchObject({ POWER: 'ON', Dimmer: 40 });
  });

  it('Dimmer +/- step by 10', () => {
    const device = sim('rgbcw-bulb');
    device.command('Dimmer', '50');
    expect(json(device.command('Dimmer', '+')[0].payload).Dimmer).toBe(60);
    expect(json(device.command('Dimmer', '-')[0].payload).Dimmer).toBe(50);
  });

  it('HSBColor switches to colour (Color starts non-zero), CT back to white (Color starts 000000)', () => {
    const device = sim('rgbcw-bulb');
    const color = json(device.command('HSBColor', '180,100,50')[0].payload);
    expect(color.HSBColor).toBe('180,100,50');
    expect(color.Color.slice(0, 6)).not.toBe('000000');
    const white = json(device.command('CT', '300')[0].payload);
    expect(white.CT).toBe(300);
    expect(white.Color.slice(0, 6)).toBe('000000');
  });

  it('STATE adds Scheme, Fade, Speed and LedTable', () => {
    const device = sim('rgbcw-bulb');
    device.command('Fade', '1');
    device.command('Speed', '20');
    expect(json(device.command('STATE', '')[0].payload)).toMatchObject({
      POWER: 'OFF', Scheme: 0, Fade: 'ON', Speed: 20, LedTable: 'ON',
    });
  });

  it('an on/off-only light (lt_st 0) has no Dimmer', () => {
    expect(sim('dual-relay-so30').command('Dimmer', '50')).toEqual([]);
  });
});

describe('iFan (xdrv_22_sonoff_ifan)', () => {
  it('STATE has POWER1 and FanSpeed only', () => {
    const state = json(sim('ifan03').command('STATE', '')[0].payload);
    expect(state).toMatchObject({ POWER1: 'OFF', FanSpeed: 0 });
    expect(state).not.toHaveProperty('POWER2');
  });

  it('FanSpeed +/- wraps between 0 and 3', () => {
    const device = sim('ifan03');
    expect(device.command('FanSpeed', '-')[0].payload).toBe('{"FanSpeed":3}');
    expect(device.command('FanSpeed', '+')[0].payload).toBe('{"FanSpeed":0}');
    expect(device.command('FanSpeed', '2')[0].payload).toBe('{"FanSpeed":2}');
    expect(device.command('FanSpeed', '9')[0].payload).toBe('{"FanSpeed":2}');
  });
});

describe('shutter', () => {
  it('position, open, close, stop and tilt reply with Shutter1', () => {
    const device = sim('shutter');
    expect(json(device.command('ShutterPosition', '40')[0].payload).Shutter1).toEqual({
      Position: 40, Direction: 0, Target: 40, Tilt: 0,
    });
    expect(json(device.command('ShutterOpen', '')[0].payload).Shutter1.Position).toBe(100);
    expect(json(device.command('ShutterClose', '')[0].payload).Shutter1.Position).toBe(0);
    // Tilt is clamped to the configured range: [0,0] when tilt isn't set up (CmndShutterSetTilt, #134)
    expect(json(device.command('ShutterTilt', '50')[0].payload).Shutter1.Tilt).toBe(0);
    expect(json(device.command('ShutterStop', '')[0].payload).Shutter1.Direction).toBe(0);
  });
});

describe('telemetry', () => {
  it('SENSOR reports the fixture readings; a plug that is off reads 0 W', () => {
    const device = sim('plug-energy');
    expect(json(device.sensorTelemetry()!.payload).ENERGY).toMatchObject({ Power: 0, Total: 12.345 });
    device.command('Power', 'ON');
    expect(json(device.sensorTelemetry()!.payload).ENERGY.Power).toBe(42);
  });

  it('per-channel meter (#103): each channel reads 0 while its own relay is off', () => {
    const device = sim('dual-relay-energy');
    expect(json(device.sensorTelemetry()!.payload).ENERGY).toMatchObject({
      Power: [0, 0], PowerTotal: 0, Current: [0, 0], Voltage: 238,
    });
    device.command('Power2', 'ON');
    expect(json(device.sensorTelemetry()!.payload).ENERGY).toMatchObject({ Power: [0, 85], PowerTotal: 85, Current: [0, 0.39] });
  });

  it('multi-channel meter (#106): Total summed until SetOption129, then per channel; loads add energy', () => {
    const device = sim('dual-relay-energy');
    expect(json(device.sensorTelemetry()!.payload).ENERGY).toMatchObject({ Total: 8.21, PowerTotal: 0 });
    expect(device.command('SetOption129', '1')[0].payload).toBe('{"SetOption129":"ON"}');
    const energy = json(device.sensorTelemetry()!.payload).ENERGY;
    expect(energy).toMatchObject({ Total: [7.667, 0.543] });
    expect(energy).not.toHaveProperty('PowerTotal');
    device.command('Power1', 'ON');
    expect(json(device.useEnergy(0.5)[0].payload).ENERGY.Total).toEqual([8.267, 0.543]);
    expect(device.command('SetOption129', '')[0].payload).toBe('{"SetOption129":"ON"}');
    device.command('SetOption129', '0');
    expect(json(device.sensorTelemetry()!.payload).ENERGY.Total).toBe(8.81);
  });

  it('no SENSOR without sensors', () => {
    expect(sim('dual-relay').sensorTelemetry()).toBeNull();
  });
});

describe('status (CmndStatus) and GroupTopic', () => {
  it('Status 0 from 9.4.0.4 is one STATUS0 message with every section', () => {
    const messages = sim('plug-energy').command('Status', '0');
    expect(messages.map((m) => m.topic)).toEqual(['stat/tasmota_A1B2C3/STATUS0']);
    expect(Object.keys(json(messages[0].payload))).toEqual([
      'Status', 'StatusPRM', 'StatusFWR', 'StatusLOG', 'StatusMEM', 'StatusNET', 'StatusMQT', 'StatusTIM', 'StatusSNS', 'StatusSTS',
    ]);
  });

  it('Status 0 before 9.4.0.4 is separate STATUS ... STATUS11 messages', () => {
    const messages = sim('plug-energy', '9.1.0').command('Status', '0');
    expect(messages.map((m) => m.topic.split('/').pop())).toEqual([
      'STATUS', 'STATUS1', 'STATUS2', 'STATUS3', 'STATUS4', 'STATUS5', 'STATUS6', 'STATUS7', 'STATUS10', 'STATUS11',
    ]);
  });

  it('reports names, MQTT client id, sensors and state from the device', () => {
    const all = json(sim('plug-energy').command('Status', '0')[0].payload);
    expect(all.Status).toMatchObject({ DeviceName: 'Desk Plug', FriendlyName: ['Desk Plug'], Topic: 'tasmota_A1B2C3' });
    expect(all.StatusPRM.GroupTopic).toBe('tasmotas');
    expect(all.StatusMQT.MqttClient).toBe('DVES_A1B2C3');
    expect(all.StatusNET.Mac).toBe('DC:4F:22:A1:B2:C3');
    expect(all.StatusSNS.ENERGY).toBeDefined();
    expect(all.StatusSTS.POWER).toBe('OFF');
  });

  it('one section, or the Status section alone with no argument', () => {
    const device = sim('dual-relay');
    expect(device.command('Status', '11').map((m) => m.topic)).toEqual(['stat/tasmota_A1B2C4/STATUS11']);
    expect(json(device.command('Status', '11')[0].payload).StatusSTS).toMatchObject({ POWER1: 'OFF', POWER2: 'OFF' });
    expect(device.command('Status', '').map((m) => m.topic)).toEqual(['stat/tasmota_A1B2C4/STATUS']);
    expect(device.command('Status', '12')).toEqual([]);
  });

  it('takes group commands on the FullTopic with %topic% set to the GroupTopic', () => {
    expect(sim('plug-energy').groupCommandTopic).toBe('cmnd/tasmotas/#');
    expect(sim('plug-custom-topic').groupCommandTopic).toBe('tasmotas/cmnd/#');
    expect(sim('plug-nested-topic').groupCommandTopic).toBe('home/cmnd/tasmotas/#');
  });
});
