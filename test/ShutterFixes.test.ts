/**
 * Shutter fixes (#134): tilt only when Tasmota has it set up, in its range; ShutterInvert; the
 * position from SENSOR telemetry. Tasmota's replies come from the simulator, which follows
 * xdrv_27_shutter.ino.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey } from './helpers/homey.js';
import { loadFixture, type TasmotaFixture } from './helpers/fixtures.js';
import SimulatedTasmota from './helpers/simulated-tasmota.js';
import TasmotaShutterDriver from '../drivers/tasmota_shutter/driver.js';
import TasmotaShutterDevice from '../drivers/tasmota_shutter/device.js';

const settle = () => new Promise((r) => {
  setImmediate(r);
});

const TILT = 'windowcoverings_tilt_set';

/** The shutter fixture with its `sht` and `sho` changed */
function variant(opts: { sht?: number[][]; sho?: number[] }): TasmotaFixture {
  const fx = structuredClone(loadFixture('16.1.0', 'shutter'));
  const cfg = fx.messages.find((m) => m.topic.endsWith('/config'))!.payload as Record<string, unknown>;
  if (opts.sht) cfg.sht = opts.sht;
  if (opts.sho) cfg.sho = opts.sho;
  return fx;
}

async function paired(fx: TasmotaFixture, capabilities?: string[]) {
  const t = await createTestHomey();
  t.receiveFixture(fx);
  const driver = await t.driver(TasmotaShutterDriver);
  const [candidate] = await driver.onPairListDevices();
  const device = await t.addDevice(driver, TasmotaShutterDevice as never, capabilities ? { ...candidate, capabilities } : candidate);
  await settle();
  const sim = new SimulatedTasmota(fx);
  /** Send the commands the app published to the simulator, and its replies back to the app */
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
    t, candidate, device, sim, relay,
  };
}

describe('tilt (#134)', () => {
  it('a shutter without tilt set up (sht [0,0,0], Tasmota\'s default) pairs without the slider', async () => {
    const { candidate } = await paired(loadFixture('16.1.0', 'shutter'));
    expect(candidate.capabilities).not.toContain(TILT);
  });

  it('with tilt set up, the slider maps Homey 0 to 1 onto Tasmota\'s range both ways', async () => {
    const {
      t, candidate, device, relay,
    } = await paired(variant({ sht: [[-90, 90, 24]] }));
    expect(candidate.capabilities).toContain(TILT);
    await t.setFromUser(device, { [TILT]: 0.75 });
    expect(t.commands()).toEqual(['ShutterTilt 45']);
    await relay();
    expect(device.getCapabilityValue(TILT)).toBe(0.75);
    await t.setFromUser(device, { [TILT]: 0 });
    expect(t.commands()).toEqual(['ShutterTilt -90']);
    await relay();
    expect(device.getCapabilityValue(TILT)).toBe(0);
  });

  it('a shutter paired before #134 loses the slider that did nothing, and gains it when tilt is set up', async () => {
    const before = loadFixture('16.1.0', 'shutter');
    const { t, device } = await paired(before, ['windowcoverings_set', 'windowcoverings_state', TILT]);
    expect(device.getCapabilities()).not.toContain(TILT);

    t.receiveFixture(variant({ sht: [[-90, 90, 24]] })); // tilt set up later: discovery republished
    await settle();
    expect(device.getCapabilities()).toContain(TILT);
    t.clearPublished(); // the republished LWT's state queries
    await t.setFromUser(device, { [TILT]: 1 });
    expect(t.commands()).toEqual(['ShutterTilt 90']);
    expect((device as never as { errors: unknown[] }).errors).toEqual([]);
  });
});

describe('ShutterInvert (#134)', () => {
  it('positions are flipped both ways, the direction is not', async () => {
    const {
      t, device, relay, sim,
    } = await paired(variant({ sho: [1] }));
    await t.setFromUser(device, { windowcoverings_set: 0.3 });
    expect(t.commands()).toEqual(['ShutterPosition 70']); // 100 is closed
    await relay();
    expect(device.getCapabilityValue('windowcoverings_set')).toBe(0.3);
    t.receive(`tele/${sim.topic}/SENSOR`, {
      Shutter1: {
        Position: 100, Direction: 1, Target: 0, Tilt: 0,
      },
    });
    expect(device.getCapabilityValue('windowcoverings_set')).toBe(0); // reported 100: closed
    expect(device.getCapabilityValue('windowcoverings_state')).toBe('up');
  });

  it('without it, positions are as reported', async () => {
    const { t, device, relay } = await paired(loadFixture('16.1.0', 'shutter'));
    await t.setFromUser(device, { windowcoverings_set: 0.3 });
    expect(t.commands()).toEqual(['ShutterPosition 30']);
    await relay();
    expect(device.getCapabilityValue('windowcoverings_set')).toBe(0.3);
  });
});

describe('position from SENSOR (#134)', () => {
  it('Tasmota reports the position in telemetry, not in STATE, so the shutter reads it there', async () => {
    const { t, device, sim } = await paired(loadFixture('16.1.0', 'shutter'));
    sim.command('ShutterPosition', '40');
    t.receive(sim.sensorTelemetry()!.topic, sim.sensorTelemetry()!.payload);
    expect(device.getCapabilityValue('windowcoverings_set')).toBe(0.4);
  });
});
