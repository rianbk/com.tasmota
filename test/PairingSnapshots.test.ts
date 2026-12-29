/**
 * For every Tasmota fixture (test/fixtures/tasmota/), run the real app, drivers
 * and devices on the test harness and snapshot:
 * - what each driver offers when pairing (name, id, capabilities, key settings)
 * - the commands each paired device sends for typical Homey actions
 * - capability values after the fixture's sensor readings arrive
 *
 * A change in any of these shows up as a snapshot diff. Review it: update the
 * snapshot (`npx vitest run -u test/PairingSnapshots.test.ts`) only when the
 * change is intended.
 */
import { describe, it, expect } from 'vitest';
import { createTestHomey, type TestHomey } from './helpers/homey.js';
import { listFixtures, loadFixture, message } from './helpers/fixtures.js';
import type TasmotaDriverBase from '../drivers/TasmotaDriverBase.js';
import type { TasmotaPairDevice } from '../drivers/TasmotaDriverBase.js';
import type TasmotaDeviceBase from '../drivers/TasmotaDeviceBase.js';
import TasmotaLightDriver from '../drivers/tasmota_light/driver.js';
import TasmotaLightDevice from '../drivers/tasmota_light/device.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import TasmotaShutterDriver from '../drivers/tasmota_shutter/driver.js';
import TasmotaShutterDevice from '../drivers/tasmota_shutter/device.js';
import TasmotaFanDriver from '../drivers/tasmota_fan/driver.js';
import TasmotaFanDevice from '../drivers/tasmota_fan/device.js';
import TasmotaSensorDriver from '../drivers/tasmota_sensor/driver.js';
import TasmotaSensorDevice from '../drivers/tasmota_sensor/device.js';
import TasmotaInputDriver from '../drivers/tasmota_input/driver.js';
import TasmotaInputDevice from '../drivers/tasmota_input/device.js';

type Action = { label: string; run: (t: TestHomey, device: TasmotaDeviceBase) => Promise<void> };

const user = (values: Record<string, unknown>): Action => ({
  label: JSON.stringify(values),
  run: (t, device) => t.setFromUser(device, values),
});

const DRIVERS = [
  {
    id: 'light',
    driver: TasmotaLightDriver,
    device: TasmotaLightDevice,
    actions: (caps: string[]) => [
      user({ onoff: true }),
      ...(caps.includes('dim') ? [user({ dim: 0.5 })] : []),
      ...(caps.includes('light_temperature') ? [user({ light_temperature: 0.25 })] : []),
      ...(caps.includes('light_hue') ? [user({ light_hue: 0.5, light_saturation: 1 })] : []),
      user({ onoff: false }),
    ],
  },
  {
    id: 'switch',
    driver: TasmotaSwitchDriver,
    device: TasmotaSwitchDevice,
    actions: () => [user({ onoff: true }), user({ onoff: false })],
  },
  {
    id: 'shutter',
    driver: TasmotaShutterDriver,
    device: TasmotaShutterDevice,
    actions: (caps: string[]) => [
      user({ windowcoverings_set: 0.4 }),
      user({ windowcoverings_state: 'up' }),
      user({ windowcoverings_state: 'down' }),
      user({ windowcoverings_state: 'idle' }),
      ...(caps.includes('windowcoverings_tilt_set') ? [user({ windowcoverings_tilt_set: 0.5 })] : []),
    ],
  },
  {
    id: 'fan',
    driver: TasmotaFanDriver,
    device: TasmotaFanDevice,
    actions: () => [
      user({ onoff: true }),
      user({ fan_speed: 0.67 }),
      {
        label: 'Flow: Set fan speed to high',
        run: (_t: TestHomey, device: TasmotaDeviceBase) => (device as TasmotaFanDevice).setFanPreset('high'),
      },
      user({ onoff: false }),
      user({ onoff: true }),
    ],
  },
  {
    id: 'sensor',
    driver: TasmotaSensorDriver,
    device: TasmotaSensorDevice,
    actions: () => [],
  },
  {
    id: 'input',
    driver: TasmotaInputDriver,
    device: TasmotaInputDevice,
    actions: () => [],
  },
] as const;

/** Settings worth snapshotting: the ones that change behaviour, not discovery labels */
function keySettings(settings: Record<string, unknown>) {
  const keep = ['relay_index', 'sensor_keys', 'ct_min', 'ct_max', 'input_index', 'input_type', 'shutter_index', 'light_part'];
  return Object.fromEntries(Object.entries(settings).filter(([k]) => keep.includes(k)));
}

describe.each(listFixtures())('Tasmota $version $name', ({ version, name }) => {
  it('pairing and commands', async () => {
    const fixture = loadFixture(version, name);
    const t = await createTestHomey();
    t.receiveFixture(fixture);
    const sensors = JSON.parse(message(fixture, '/sensors').payload).sn as Record<string, unknown>;

    const result: Record<string, unknown> = {};
    for (const spec of DRIVERS) {
      const driver = await t.driver(spec.driver as never as new () => TasmotaDriverBase);
      const offered: TasmotaPairDevice[] = await driver.onPairListDevices();
      if (offered.length === 0) continue;

      const paired = [];
      // One at a time: devices share the harness's published-message log
      for (const candidate of offered) {
        const device = await t.addDevice(driver, spec.device as never, candidate);
        t.clearPublished();
        // In the order they ran: Homey action → commands sent
        const commands: string[] = [];
        for (const action of spec.actions(candidate.capabilities)) {
          await action.run(t, device);
          commands.push(`${action.label} → ${t.commands().join(', ') || '(none)'}`);
          t.clearPublished();
        }
        t.receive(`tele/${candidate.settings.t}/SENSOR`, sensors);
        const values = Object.fromEntries(device.getCapabilities()
          .map((cap) => [cap, device.getCapabilityValue(cap)])
          .filter(([, v]) => v !== null));
        paired.push({
          name: candidate.name,
          id: candidate.data.id,
          capabilities: candidate.capabilities,
          settings: keySettings(candidate.settings),
          commands,
          valuesAfterSensors: values,
          ...((device as never as { warning: string | null }).warning ? { warning: (device as never as { warning: string }).warning } : {}),
          errors: (device as never as { errors: unknown[] }).errors,
        });
      }
      result[spec.id] = paired;
    }

    expect(result).toMatchSnapshot();
  });
});
