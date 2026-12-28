/**
 * Simulated Tasmota devices on a real MQTT broker, built from the test fixtures
 * (test/fixtures/tasmota/<version>/<device>.json) so the simulator, the tests and
 * the firmware agree. Device behaviour: test/helpers/simulated-tasmota.ts.
 * See docs/testing-on-homey.md for the end-to-end process.
 *
 * Usage:
 *   npm run sim                                    # every fixture device, latest Tasmota version
 *   npm run sim -- --version 9.1.0                 # every device as Tasmota 9.1.0
 *   npm run sim -- --devices ifan03,plug-energy@9.1.0
 *   npm run sim -- --do "press dual-relay 2"       # send a scenario to a running simulator
 *   npm run sim -- --list                          # list fixture devices and their versions
 *   npm run sim:clear                              # remove the simulator's retained messages
 *   npm run sim:watch                              # print commands to and replies from the devices
 *
 * While it runs, type scenarios (or send them from another terminal with --do):
 *   press <device> [button] [press]  physical button press (toggles that output; with SetOption73 reports
 *                                    the press: single, double, triple, quad, penta or hold)
 *   switch <device> <input> <action> switch input with SetOption114: on, off, toggle or hold
 *   local <device> <Command> [arg]   a change made on the device itself, e.g. "local ifan03 FanSpeed +"
 *   drop <device>                    unclean disconnect: the broker publishes the Offline last will
 *   reconnect <device>               come back online
 *   ip <device> <address>            republish retained discovery with a new IP
 *   firmware <device> <version>      republish retained discovery with a new firmware version
 *   energy <device> <hours>          run its loads for that many hours (multi-channel meters) and send SENSOR
 *   list                             show the devices
 * <device> is a fixture name (dual-relay), MQTT topic or friendly name.
 *
 * Broker URL: the argument, else MQTT_URL from the environment or .env, else mqtt://localhost:1883.
 * Credentials are never printed. Ctrl+C removes the retained messages.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import mqtt from 'mqtt';
import { FIXTURE_VERSIONS, listFixtures, loadFixture } from '../test/helpers/fixtures.js';
import SimulatedTasmota from '../test/helpers/simulated-tasmota.js';
import SimulatedConnection from '../test/helpers/simulated-connection.js';

const CONTROL_TOPIC = 'tasmota-sim/control';
/** [mac, topic] of the devices the simulator had before it used fixtures; --clear still removes them */
const LEGACY = [
  ['AABB01010101', 'tasmota_kitchen_light'], ['AABB02020202', 'tasmota_plug'], ['AABB03030303', 'tasmota_dual'],
  ['AABB04040404', 'tasmota_temp'], ['AABB05050505', 'tasmota_blind'], ['AABB06060606', 'tasmota_fan'],
  ['AABB07070707', 'tasmota_so30'],
];

function loadDotEnv(): void {
  if (!existsSync('.env')) return;
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

loadDotEnv();
const args = process.argv.slice(2);
const VALUE_OPTIONS = ['--version', '--devices', '--do', '--interval'];
const option = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const brokerUrl = args.find((a, i) => !a.startsWith('--') && !VALUE_OPTIONS.includes(args[i - 1]))
  || process.env.MQTT_URL || 'mqtt://localhost:1883';
const safeBrokerUrl = brokerUrl.replace(/(mqtts?:\/\/)[^@/]*@/, '$1***@');

/** Versions in release order (directory names sort as text, so 16 before 8) */
const versionKey = (v: string) => v.split('.').map((n) => n.padStart(4, '0')).join('.');
const VERSIONS = [...FIXTURE_VERSIONS].sort((a, b) => versionKey(a).localeCompare(versionKey(b)));
const LATEST = VERSIONS[VERSIONS.length - 1];

interface SimDevice {
  fixture: string;
  device: SimulatedTasmota;
}

/** Fixture name → versions it exists for */
function fixtureNames(): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const { version, name } of listFixtures()) names.set(name, [...(names.get(name) ?? []), version]);
  for (const versions of names.values()) versions.sort((a, b) => versionKey(a).localeCompare(versionKey(b)));
  return names;
}

function selectDevices(): SimDevice[] {
  const version = option('--version') ?? LATEST;
  if (!VERSIONS.includes(version)) throw new Error(`No fixtures for Tasmota ${version}. Versions: ${VERSIONS.join(', ')}`);
  const names = fixtureNames();
  const wanted = option('--devices')?.split(',').map((d) => d.trim()).filter(Boolean)
    ?? [...names.keys()].filter((n) => names.get(n)!.includes(version));
  return wanted.map((entry) => {
    const [fixture, v = version] = entry.split('@');
    if (!names.get(fixture)?.includes(v)) throw new Error(`No fixture ${fixture} for Tasmota ${v}. Run with --list.`);
    return { fixture, device: new SimulatedTasmota(loadFixture(v, fixture)) };
  });
}

interface DeviceTopics {
  mac: string;
  lwt: string;
  /** Wildcards for --watch: commands and stat replies */
  watch: string[];
}

/** Topics of every device the simulator can run, from each fixture's FullTopic, plus the legacy ones */
function allDeviceIds(): DeviceTopics[] {
  const ids = new Map<string, DeviceTopics>(LEGACY.map(([mac, topic]) => [mac, {
    mac, lwt: `tele/${topic}/LWT`, watch: [`cmnd/${topic}/#`, `stat/${topic}/#`],
  }]));
  for (const { version, name } of listFixtures()) {
    const device = new SimulatedTasmota(loadFixture(version, name));
    ids.set(device.mac, { mac: device.mac, lwt: device.lwtTopic, watch: [device.topicFor('cmnd', '#'), device.topicFor('stat', '#')] });
  }
  return [...ids.values()];
}

async function clearRetained(): Promise<void> {
  const client = await mqtt.connectAsync(brokerUrl);
  const ids = allDeviceIds();
  for (const { mac, lwt } of ids) {
    for (const t of [`tasmota/discovery/${mac}/config`, `tasmota/discovery/${mac}/sensors`, lwt]) {
      await client.publishAsync(t, '', { retain: true, qos: 1 });
    }
  }
  console.log(`Removed retained discovery, sensors and LWT for ${ids.length} simulated devices.`);
  await client.endAsync();
}

async function watch(): Promise<void> {
  const client = await mqtt.connectAsync(brokerUrl);
  const topics = allDeviceIds().flatMap(({ lwt, watch }) => [...watch, lwt]);
  await client.subscribeAsync([...topics, CONTROL_TOPIC]);
  client.on('message', (topic, payload) => console.log(`${new Date().toISOString()} ${topic} ${payload.toString().slice(0, 300)}`));
  console.log('Watching simulated device topics (cmnd, stat, LWT) and scenarios. Ctrl+C to stop.');
}

async function sendScenario(line: string): Promise<void> {
  const client = await mqtt.connectAsync(brokerUrl);
  await client.publishAsync(CONTROL_TOPIC, line, { qos: 1 });
  console.log(`Sent: ${line}`);
  await client.endAsync();
}

async function run(): Promise<void> {
  const selected = selectDevices();
  const intervalSec = Number(option('--interval') ?? 10);
  const sims = selected.map(({ fixture, device }) => ({
    fixture,
    conn: new SimulatedConnection(device, brokerUrl, {
      telemetryMs: intervalSec * 1000, reconnectMs: 5000, log: (line) => console.log(line),
    }),
  }));
  const find = (key: string) => sims.find(({ fixture, conn: { device } }) => [fixture, device.topic, device.name]
    .some((k) => k.toLowerCase() === key.toLowerCase()))?.conn;

  console.log(`Broker: ${safeBrokerUrl}\n`);
  for (const { fixture, conn } of sims) {
    await conn.start();
    console.log(`  ✓ ${conn.device.name}: ${fixture}@${conn.device.version} (${conn.device.mac}, ${conn.device.topic})`);
  }
  console.log(`\n${sims.length} devices online. Telemetry every ${intervalSec}s. Type "help" for scenarios, Ctrl+C to stop.\n`);

  const scenario = async (line: string): Promise<void> => {
    const [verb, target, ...rest] = line.trim().split(/\s+/);
    if (!verb) return;
    if (verb === 'help') {
      console.log('press <device> [button] [press] | switch <device> <input> <action> | local <device> <Command> [arg] | drop <device> | reconnect <device>'
        + ' | ip <device> <address> | firmware <device> <version> | energy <device> <hours> | list');
      return;
    }
    if (verb === 'list') {
      for (const { fixture, conn } of sims) {
        console.log(`  ${fixture}@${conn.device.version} ${conn.device.name} (${conn.device.topic}) ${conn.connected ? 'online' : 'offline'}`);
      }
      return;
    }
    const conn = target ? find(target) : undefined;
    if (!conn) {
      console.log(`Unknown device "${target ?? ''}". Try "list".`);
      return;
    }
    console.log(`Scenario: ${line.trim()}`);
    switch (verb) {
      case 'press': await conn.publish(conn.device.pressButton(Number(rest[0] ?? 1), rest[1] ?? 'SINGLE')); break;
      case 'switch': await conn.publish(conn.device.switchInput(Number(rest[0] ?? 1), rest[1] ?? 'TOGGLE')); break;
      case 'local': await conn.publish(conn.device.command(rest[0] ?? '', rest.slice(1).join(' '))); break;
      case 'drop': conn.drop(); break;
      case 'reconnect': if (!conn.connected) await conn.start(); break;
      case 'ip': await conn.publish([conn.device.updateDiscovery({ ip: rest[0] })]); break;
      case 'firmware': await conn.publish([conn.device.updateDiscovery({ sw: rest[0] })]); break;
      case 'energy': await conn.publish(conn.device.useEnergy(Number(rest[0] ?? 1))); break;
      default: console.log(`Unknown scenario "${verb}". Type "help".`);
    }
  };
  const runScenario = (line: string) => {
    scenario(line).catch((err) => console.error(`Scenario failed: ${err.message}`));
  };

  const control = await mqtt.connectAsync(brokerUrl);
  await control.subscribeAsync(CONTROL_TOPIC);
  control.on('message', (_topic, payload) => runScenario(payload.toString()));
  if (process.stdin.isTTY) createInterface({ input: process.stdin }).on('line', runScenario);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\nCleaning up: removing discovery, sensors and LWT retained messages...');
    for (const { conn } of sims) await conn.stop(true);
    await control.endAsync();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    stop().catch(() => process.exit(1));
  });
  process.on('SIGTERM', () => {
    stop().catch(() => process.exit(1));
  });
}

async function main(): Promise<void> {
  if (args.includes('--list')) {
    for (const [name, versions] of fixtureNames()) console.log(`  ${name}: ${versions.join(', ')}`);
    return;
  }
  const doLine = option('--do');
  if (doLine) await sendScenario(doLine);
  else if (args.includes('--clear')) await clearRetained();
  else if (args.includes('--watch')) await watch();
  else await run();
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
