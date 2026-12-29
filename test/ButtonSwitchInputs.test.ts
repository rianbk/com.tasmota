/**
 * Buttons with SetOption73 and switch inputs with SetOption114 as Flow cards (#124). Tasmota's
 * messages come from the simulator, which follows support_button_v4.ino and support_switch_v4.ino.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey, type TestHomey } from './helpers/homey.js';
import { loadFixture, message } from './helpers/fixtures.js';
import type { StubFlowCard } from './helpers/homey-stub.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import { TasmotaDiscoveryPayload, type TasmotaConfigRaw } from '../lib/TasmotaDiscoveryPayload.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const fixture = loadFixture('16.1.0', 'wall-inputs');
const trigger = (t: TestHomey, id: string) => t.homey.flow.getDeviceTriggerCard(id) as StubFlowCard;

/** The wall module with three buttons and two switch inputs, both relays paired */
async function paired(fx = fixture) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(TasmotaSwitchDriver);
  const candidates = await driver.onPairListDevices();
  const relay1 = await t.addDevice(driver, TasmotaSwitchDevice as never, candidates[0]);
  const relay2 = await t.addDevice(driver, TasmotaSwitchDevice as never, candidates[1]);
  const sim = new SimulatedTasmota(fx);
  const send = async (msgs: Array<{ topic: string; payload: string }>) => {
    for (const m of msgs) t.receive(m.topic, m.payload);
    await settle();
  };
  return {
    t, relay1, relay2, sim, send,
  };
}

describe('discovery (#124)', () => {
  const config = (fx = fixture) => new TasmotaDiscoveryPayload(JSON.parse(message(fx, '/config').payload) as TasmotaConfigRaw);

  it('lists buttons with SetOption73 and switch inputs with SetOption114', () => {
    expect(config().buttons).toEqual([1, 2, 3]);
    expect(config().switchInputs).toEqual([{ index: 1, mode: 1, name: 'Door' }, { index: 2, mode: 5, name: 'Switch2' }]);
  });

  it('lists none without them, as on every other fixture', () => {
    expect(config(loadFixture('16.1.0', 'dual-relay')).buttons).toEqual([]);
    expect(config(loadFixture('16.1.0', 'dual-relay')).switchInputs).toEqual([]);
    const raw = JSON.parse(message(fixture, '/config').payload) as TasmotaConfigRaw;
    const off = new TasmotaDiscoveryPayload({ ...raw, so: { ...raw.so, 73: 0, 114: 0 } });
    expect(off.buttons).toEqual([]);
    expect(off.switchInputs).toEqual([]);
  });

  it('reads presses and actions, with custom state texts, and leaves out what a mode does not report', () => {
    const raw = JSON.parse(message(fixture, '/config').payload) as TasmotaConfigRaw;
    const c = new TasmotaDiscoveryPayload({ ...raw, state: ['AUS', 'AN', 'UM', 'HALTEN'] });
    expect(c.inputEvents({ Button2: { Action: 'TRIPLE' } })).toEqual([{ input: 'button2', action: 'triple' }]);
    expect(c.inputEvents({ Button1: { Action: 'HALTEN' } })).toEqual([{ input: 'button1', action: 'hold' }]);
    expect(c.inputEvents({ Button1: { Action: 'CLEAR' } })).toEqual([]);
    expect(c.inputEvents({ Button4: { Action: 'SINGLE' } })).toEqual([]); // not in use
    expect(c.inputEvents({ Door: { Action: 'AN' } })).toEqual([{ input: 'switch1', action: 'on' }]);
    expect(c.inputEvents({ Door: { Action: 'UM' } })).toEqual([]); // SwitchMode 1 reports on and off only
    expect(c.inputEvents({ Switch2: { Action: 'HALTEN' } })).toEqual([{ input: 'switch2', action: 'hold' }]);
    expect(c.inputEvents({ POWER1: 'ON' })).toEqual([]);
  });
});

describe('Flow cards (#124)', () => {
  it('a button press runs "A button was pressed" on each device, for the button and press picked', async () => {
    const {
      t, relay1, relay2, sim, send,
    } = await paired();
    const card = trigger(t, 'button_pressed');
    await send(sim.pressButton(2, 'DOUBLE'));
    expect(card.triggered.map((e) => [e.device, e.state])).toEqual([
      [relay1, { input: 'button2', action: 'double' }],
      [relay2, { input: 'button2', action: 'double' }],
    ]);
    // A detached button reports the press and switches nothing, and the app sends nothing back
    expect(sim.pressButton(2, 'DOUBLE').map((m) => m.topic)).toEqual(['stat/tasmota_A1B2D4/RESULT']);
    expect(t.commands().filter((c) => /^power/i.test(c))).toEqual([]);

    const args = { device: relay2, button: { id: 'button2' }, press: 'double' };
    expect(await card.runListener!(args as never, { input: 'button2', action: 'double' } as never)).toBe(true);
    expect(await card.runListener!(args as never, { input: 'button2', action: 'single' } as never)).toBe(false);
    expect(await card.runListener!(args as never, { input: 'button1', action: 'double' } as never)).toBe(false);

    await send(sim.pressButton(1, 'HOLD'));
    expect(card.triggered.at(-1)!.state).toEqual({ input: 'button1', action: 'hold' });
  });

  it('lists the buttons with the one matching the relay first', async () => {
    const { t, relay1, relay2 } = await paired();
    const card = trigger(t, 'button_pressed');
    expect(await card.autocomplete.button('', { device: relay1 } as never)).toEqual([
      { id: 'button1', name: 'Button 1' }, { id: 'button2', name: 'Button 2' }, { id: 'button3', name: 'Button 3' },
    ]);
    expect(await card.autocomplete.button('', { device: relay2 } as never)).toEqual([
      { id: 'button2', name: 'Button 2' }, { id: 'button1', name: 'Button 1' }, { id: 'button3', name: 'Button 3' },
    ]);
    expect(await card.autocomplete.button('3', { device: relay1 } as never)).toEqual([{ id: 'button3', name: 'Button 3' }]);
  });

  it('with SetOption13 the buttons say only a single press works, and that is all Tasmota reports', async () => {
    const so13 = structuredClone(fixture);
    (so13.messages[0].payload as { so: Record<string, number> }).so['13'] = 1;
    const {
      t, relay1, sim, send,
    } = await paired(so13);
    const card = trigger(t, 'button_pressed');
    const description = 'Only "pressed once" works: SetOption13 is on in Tasmota';
    expect(await card.autocomplete.button('', { device: relay1 } as never)).toEqual([
      { id: 'button1', name: 'Button 1', description },
      { id: 'button2', name: 'Button 2', description },
      { id: 'button3', name: 'Button 3', description },
    ]);
    expect(sim.pressButton(1, 'DOUBLE')).toEqual([]);
    await send(sim.pressButton(1, 'SINGLE'));
    expect(card.triggered.some((r) => r.state.action === 'single')).toBe(true);

    // Without it, no description
    const plain = await paired();
    const choices = await trigger(plain.t, 'button_pressed').autocomplete.button('', { device: plain.relay1 } as never);
    expect((choices as unknown[])[0]).toEqual({ id: 'button1', name: 'Button 1' });
  });

  it('switch inputs: named choices, the actions their mode reports, the trigger and the condition', async () => {
    const {
      t, relay1, sim, send,
    } = await paired();
    const card = trigger(t, 'switch_input_changed');
    expect(await card.autocomplete.input('', { device: relay1 } as never)).toEqual([
      { id: 'switch1', name: 'Door (switch 1)' }, { id: 'switch2', name: 'Switch 2' },
    ]);
    expect(await card.autocomplete.action('', { device: relay1, input: { id: 'switch1' } } as never)).toEqual([
      { id: 'on', name: 'turned on' }, { id: 'off', name: 'turned off' },
    ]);
    expect(await card.autocomplete.action('', { device: relay1, input: { id: 'switch2' } } as never)).toEqual([
      { id: 'toggle', name: 'pressed' }, { id: 'hold', name: 'held' },
    ]);

    const isOn = t.homey.flow.getConditionCard('switch_input_on') as StubFlowCard;
    const door = { device: relay1, input: { id: 'switch1' } };
    // From the SENSOR telemetry: "Door":"OFF"
    await send([sim.sensorTelemetry()!]);
    expect(await isOn.runListener!(door as never)).toBe(false);

    await send(sim.switchInput(1, 'ON'));
    expect(card.triggered.at(-1)!.state).toEqual({ input: 'switch1', action: 'on' });
    expect(await isOn.runListener!(door as never)).toBe(true);
    expect(await card.runListener!({ ...door, action: { id: 'on' } } as never, { input: 'switch1', action: 'on' } as never)).toBe(true);
    expect(await card.runListener!({ ...door, action: { id: 'off' } } as never, { input: 'switch1', action: 'on' } as never)).toBe(false);

    await send(sim.switchInput(2, 'HOLD'));
    expect(card.triggered.at(-1)!.state).toEqual({ input: 'switch2', action: 'hold' });
  });

  it('SetOption4: presses on BUTTON<n> and SWITCH<n> instead of RESULT', async () => {
    const so4 = structuredClone(fixture);
    const cfg = so4.messages.find((m) => m.topic.endsWith('/config'))!;
    (cfg.payload as { so: Record<string, number> }).so['4'] = 1;
    const { t, sim, send } = await paired(so4);
    expect(sim.pressButton(3, 'SINGLE')[0].topic).toBe('stat/tasmota_A1B2D4/BUTTON3');
    await send(sim.pressButton(3, 'SINGLE'));
    await send(sim.switchInput(1, 'OFF'));
    expect(trigger(t, 'button_pressed').triggered.at(-1)!.state).toEqual({ input: 'button3', action: 'single' });
    expect(trigger(t, 'switch_input_changed').triggered.at(-1)!.state).toEqual({ input: 'switch1', action: 'off' });
  });

  it('SwitchMode 15 reports changes only in SENSOR telemetry, and those run the trigger', async () => {
    const push = structuredClone(fixture);
    const cfg = push.messages.find((m) => m.topic.endsWith('/config'))!;
    (cfg.payload as { swc: number[] }).swc[0] = 15;
    const { t, sim, send } = await paired(push);
    const card = trigger(t, 'switch_input_changed');
    await send([sim.sensorTelemetry()!]); // first state known: nothing runs
    expect(card.triggered).toEqual([]);
    await send(sim.switchInput(1, 'ON'));
    expect(card.triggered.map((e) => e.state)).toEqual([{ input: 'switch1', action: 'on' }, { input: 'switch1', action: 'on' }]);
    await send([sim.sensorTelemetry()!]); // the same state again
    expect(card.triggered).toHaveLength(2);
  });

  it('a device without inputs lists none, so the cards offer nothing', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'rgbcw-bulb'));
    const driver = await t.driver(TasmotaLightDriver);
    const [candidate] = await driver.onPairListDevices();
    const device = await t.addDevice(driver, TasmotaLightDevice as never, candidate);
    expect(await trigger(t, 'button_pressed').autocomplete.button('', { device } as never)).toEqual([]);
    expect(await trigger(t, 'switch_input_changed').autocomplete.input('', { device } as never)).toEqual([]);
  });
});
