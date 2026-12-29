/**
 * Several shutters on one Tasmota device (#135): one Homey device per shutter, with
 * `shutter_index`; commands indexed (`ShutterPosition2`), state from `Shutter<n>`. Shutter 1
 * keeps the MAC id and unindexed commands, so shutters paired earlier carry on. Tasmota's
 * replies come from the simulator, which follows xdrv_27_shutter.ino.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, type TasmotaFixture } from './helpers/fixtures.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import TasmotaShutterDriver from '../drivers/tasmota_shutter/driver.js';
import TasmotaShutterDevice from '../drivers/tasmota_shutter/device.js';
import type { TasmotaPairDevice } from '../drivers/TasmotaDriverBase.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const TILT = 'windowcoverings_tilt_set';
const fixture = loadFixture('16.1.0', 'dual-shutter');

/** Both shutters paired, with the simulator answering the app's commands */
async function pairedBoth(fx: TasmotaFixture = fixture, firstCandidate?: (c: TasmotaPairDevice) => TasmotaPairDevice) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(TasmotaShutterDriver);
  const candidates = await driver.onPairListDevices();
  const first = await t.addDevice(driver, TasmotaShutterDevice as never, firstCandidate ? firstCandidate(candidates[0]) : candidates[0]);
  const second = await t.addDevice(driver, TasmotaShutterDevice as never, candidates[1]);
  await settle();
  const sim = new SimulatedTasmota(fx);
  const relay = async () => {
    for (const command of t.commands()) {
      const [name, ...rest] = command.split(' ');
      for (const m of sim.command(name, rest.join(' '))) t.receive(m.topic, m.payload);
    }
    t.clearPublished();
    await settle();
  };
  t.clearPublished();
  return {
    t, driver, first, second, sim, relay,
  };
}

describe('several shutters (#135)', () => {
  it('pairing offers one device per shutter, named after its first relay, with tilt only where it\'s set up', async () => {
    const t = await createTestHomey();
    t.receiveFixture(fixture);
    const candidates = await (await t.driver(TasmotaShutterDriver)).onPairListDevices();
    expect(candidates.map((c) => [c.name, c.data.id, c.settings.shutter_index])).toEqual([
      ['Kitchen Blind', 'DC4F22A1B2D5', 1],
      ['Office Blind', 'DC4F22A1B2D5_shutter2', 2],
    ]);
    expect(candidates[0].capabilities).not.toContain(TILT);
    expect(candidates[1].capabilities).toContain(TILT);
  });

  it('a single shutter still pairs as one device with the device\'s name', async () => {
    const t = await createTestHomey();
    t.receiveFixture(loadFixture('16.1.0', 'shutter'));
    const candidates = await (await t.driver(TasmotaShutterDriver)).onPairListDevices();
    expect(candidates.map((c) => [c.name, c.data.id])).toEqual([['Blind', 'DC4F22A1B2C6']]);
  });

  it('each device follows only its own shutter', async () => {
    const { t, first, second } = await pairedBoth();
    t.receive('tele/tasmota_A1B2D5/SENSOR', JSON.stringify({
      Shutter1: {
        Position: 10, Direction: 0, Target: 10, Tilt: 0,
      },
      Shutter2: {
        Position: 90, Direction: 1, Target: 100, Tilt: 45,
      },
    }));
    expect(first.getCapabilityValue('windowcoverings_set')).toBe(0.1);
    expect(first.getCapabilityValue('windowcoverings_state')).toBe('idle');
    expect(second.getCapabilityValue('windowcoverings_set')).toBe(0.9);
    expect(second.getCapabilityValue('windowcoverings_state')).toBe('up');
    expect(second.getCapabilityValue(TILT)).toBe(0.75);
    t.receive('stat/tasmota_A1B2D5/RESULT', JSON.stringify({
      Shutter2: {
        Position: 30, Direction: 0, Target: 30, Tilt: 45,
      },
    }));
    expect(first.getCapabilityValue('windowcoverings_set')).toBe(0.1);
    expect(second.getCapabilityValue('windowcoverings_set')).toBe(0.3);
  });

  it('shutter 2 sends indexed commands, which move only shutter 2', async () => {
    const {
      t, first, second, relay,
    } = await pairedBoth();
    await t.setFromUser(second, { windowcoverings_set: 0.4 });
    expect(t.commands()).toEqual(['ShutterPosition2 40']);
    await relay();
    expect(second.getCapabilityValue('windowcoverings_set')).toBe(0.4);
    await t.setFromUser(second, { [TILT]: 1 });
    expect(t.commands()).toEqual(['ShutterTilt2 90']);
    await relay();
    expect(second.getCapabilityValue(TILT)).toBe(1);
    await t.setFromUser(second, { windowcoverings_state: 'down' });
    expect(t.commands()).toEqual(['ShutterClose2']);
    await relay();
    expect(second.getCapabilityValue('windowcoverings_set')).toBe(0);
    expect(first.getCapabilityValue('windowcoverings_set')).toBe(null); // shutter 1's reply never came
  });

  it('shutter 1 sends unindexed commands, as before', async () => {
    const { t, first, relay } = await pairedBoth();
    await t.setFromUser(first, { windowcoverings_set: 0.6 });
    expect(t.commands()).toEqual(['ShutterPosition 60']);
    await relay();
    expect(first.getCapabilityValue('windowcoverings_set')).toBe(0.6);
  });

  it('a shutter paired before #135 has no index and stays shutter 1; pairing then offers only shutter 2', async () => {
    const { t, driver, first } = await pairedBoth(fixture, (c) => {
      const { shutter_index: _index, ...settings } = c.settings;
      return { ...c, settings };
    });
    expect(first.getSetting('shutter_index')).toBe(null);
    await t.setFromUser(first, { windowcoverings_set: 0.5 });
    expect(t.commands()).toEqual(['ShutterPosition 50']);
    expect((first as never as { getWarning?: () => unknown }).getWarning?.() ?? null).toBe(null);
    // Both are paired now: nothing left to offer
    expect(await driver.onPairListDevices()).toEqual([]);
  });

  it('ShutterInvert is per shutter', async () => {
    const fx = structuredClone(fixture);
    const cfg = fx.messages.find((m) => m.topic.endsWith('/config'))!.payload as Record<string, unknown>;
    cfg.sho = [0, 1];
    const {
      t, first, second, relay,
    } = await pairedBoth(fx);
    await t.setFromUser(second, { windowcoverings_set: 0.25 });
    expect(t.commands()).toEqual(['ShutterPosition2 75']);
    await relay();
    expect(second.getCapabilityValue('windowcoverings_set')).toBe(0.25);
    await t.setFromUser(first, { windowcoverings_set: 0.25 });
    expect(t.commands()).toEqual(['ShutterPosition 25']);
  });
});
