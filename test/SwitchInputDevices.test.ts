/**
 * Switch inputs as contact, motion or generic sensor devices (#130). Tasmota's messages come from
 * the simulator, which follows support_switch_v4.ino.
 */
import {
  describe, it, expect, vi, afterEach,
} from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, type TasmotaFixture } from './helpers/fixtures.js';
import type { StubFlowCard } from './helpers/homey-stub.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import { guessInputType } from '../lib/TasmotaDiscoveryPayload.js';
import TasmotaInputDriver from '../drivers/tasmota_input/driver.js';
import TasmotaInputDevice, { PIR_OFF_DELAY_MS } from '../drivers/tasmota_input/device.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const fixture = loadFixture('16.1.0', 'wall-inputs');

/** The wall module with its switch inputs in other SwitchModes or with other names */
function variant(modes: number[], names?: (string | null)[]): TasmotaFixture {
  const fx = structuredClone(fixture);
  const cfg = fx.messages.find((m) => m.topic.endsWith('/config'))!.payload as { swc: number[]; swn: (string | null)[] };
  cfg.swc = modes;
  if (names) cfg.swn = names;
  return fx;
}

/** The input devices pairing offers, and the first one paired */
async function paired(fx = fixture) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(TasmotaInputDriver);
  const candidates = await driver.onPairListDevices();
  const device = candidates.length > 0
    ? await t.addDevice(driver, TasmotaInputDevice as never, candidates[0]) as unknown as TasmotaInputDevice
    : undefined;
  const sim = new SimulatedTasmota(fx);
  const send = async (msgs: Array<{ topic: string; payload: string }>) => {
    for (const m of msgs) t.receive(m.topic, m.payload);
    await settle();
  };
  return {
    t, driver, candidates, device: device!, sim, send,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('pairing (#130)', () => {
  it('offers each switch input whose state Tasmota reports as it changes, guessing its type from its name', async () => {
    const { candidates } = await paired();
    // Switch 2 is a pushbutton with hold (SwitchMode 5): it reports only TOGGLE and HOLD
    expect(candidates.map((c) => [c.name, c.data.id, c.capabilities, c.settings.input_index, c.settings.input_type]))
      .toEqual([['Hall Door', 'DC4F22A1B2D4_switch1', ['alarm_contact'], '1', 'contact']]);
  });

  it('offers the FOLLOW, PIR and PUSH_IGNORE modes, not the toggle and pushbutton ones', async () => {
    const all = Array.from({ length: 17 }, (_, mode) => mode);
    const { candidates } = await paired(variant(all, all.map(() => null)));
    expect(candidates.map((c) => Number(c.settings.input_index) - 1)).toEqual([1, 2, 9, 10, 13, 14, 15, 16]);
    expect(candidates[0].name).toBe('Hall Switch 2');
    expect(candidates.find((c) => c.settings.input_index === '14')!.settings.input_type).toBe('motion'); // PUSHON: a PIR
  });

  it('guesses contact or motion from the name, else generic', () => {
    expect(guessInputType('Front door', 1)).toBe('contact');
    expect(guessInputType('Garage', 2)).toBe('contact');
    expect(guessInputType('Hall PIR', 1)).toBe('motion');
    expect(guessInputType('Switch1', 13)).toBe('motion');
    expect(guessInputType('Switch1', 1)).toBe('generic');
  });

  it('pairs alongside the relays, which still pair and keep the Flow cards', async () => {
    const { t, device } = await paired();
    const relays = await t.driver(TasmotaSwitchDriver);
    expect((await relays.onPairListDevices()).map((c) => c.settings.relay_index)).toEqual([1, 2]);
    const inputs = await t.driver(TasmotaInputDriver);
    expect(await inputs.onPairListDevices()).toEqual([]); // already paired
    expect(device.getCapabilities()).toEqual(['alarm_contact']);
  });
});

describe('state (#130)', () => {
  it('follows the input from its actions and its telemetry, and ignores other inputs', async () => {
    const { device, sim, send } = await paired();
    await send([sim.sensorTelemetry()!]);
    expect(device.getCapabilityValue('alarm_contact')).toBe(false);
    await send(sim.switchInput(1, 'ON'));
    expect(device.getCapabilityValue('alarm_contact')).toBe(true);
    await send(sim.switchInput(2, 'HOLD'));
    await send(sim.switchInput(1, 'OFF'));
    expect(device.getCapabilityValue('alarm_contact')).toBe(false);
    await send(sim.switchInput(1, 'ON'));
    await send([sim.sensorTelemetry()!]); // the input is still on
    expect(device.getCapabilityValue('alarm_contact')).toBe(true);
    expect((device as never as { errors: unknown[] }).errors).toEqual([]);
  });

  it('does not run the switch input Flow cards: its own capability has Homey\'s', async () => {
    const {
      t, device, sim, send,
    } = await paired();
    const relays = await t.driver(TasmotaSwitchDriver);
    const [relay1] = await relays.onPairListDevices();
    const relay = await t.addDevice(relays, TasmotaSwitchDevice as never, relay1);
    await send(sim.switchInput(1, 'ON'));
    const card = t.homey.flow.getDeviceTriggerCard('switch_input_changed') as StubFlowCard;
    expect(card.triggered.map((e) => e.device)).toEqual([relay]);
    expect(device.getCapabilityValue('alarm_contact')).toBe(true);
  });

  it('a PIR input (SwitchMode 13) shows motion for a second, and its telemetry pin state is ignored', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { device, sim, send } = await paired(variant([13, 5], ['Hall motion', null]));
    expect(device.getCapabilities()).toEqual(['alarm_motion']);
    await send(sim.switchInput(1, 'ON'));
    expect(device.getCapabilityValue('alarm_motion')).toBe(true);
    await send([sim.sensorTelemetry()!]); // "ON" from the pin
    vi.advanceTimersByTime(PIR_OFF_DELAY_MS - 100);
    await send(sim.switchInput(1, 'ON')); // motion again: the second starts over
    vi.advanceTimersByTime(PIR_OFF_DELAY_MS - 100);
    expect(device.getCapabilityValue('alarm_motion')).toBe(true);
    vi.advanceTimersByTime(100);
    expect(device.getCapabilityValue('alarm_motion')).toBe(false);
    await send([sim.sensorTelemetry()!]);
    expect(device.getCapabilityValue('alarm_motion')).toBe(false);
  });

  it('a PUSH_IGNORE input (SwitchMode 15) follows its SENSOR telemetry', async () => {
    const { device, sim, send } = await paired(variant([15, 5]));
    await send(sim.switchInput(1, 'ON'));
    expect(device.getCapabilityValue('alarm_contact')).toBe(true);
    await send(sim.switchInput(1, 'OFF'));
    expect(device.getCapabilityValue('alarm_contact')).toBe(false);
  });
});

describe('settings (#130)', () => {
  it('"Shows as" swaps the capability and keeps the state', async () => {
    const { device, sim, send } = await paired();
    await send(sim.switchInput(1, 'ON'));
    await device.onSettings({ oldSettings: { input_type: 'contact' }, newSettings: { input_type: 'motion' }, changedKeys: ['input_type'] });
    expect(device.getCapabilities()).toEqual(['alarm_motion']);
    expect(device.getCapabilityValue('alarm_motion')).toBe(true);
    await send(sim.switchInput(1, 'OFF'));
    expect(device.getCapabilityValue('alarm_motion')).toBe(false);
  });

  it('warns when the input\'s SwitchMode no longer reports a state', async () => {
    const { t, device } = await paired();
    t.receiveFixture(variant([5, 5]));
    await settle();
    expect((device as never as { warning: string | null }).warning).toMatch(/reports this device differently/);
  });
});
