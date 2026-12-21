/**
 * Tasmota discovery fixtures (test/fixtures/tasmota/<version>/<device>.json), derived from
 * the firmware source at each release tag. Each fixture records its Tasmota version, the
 * source file it follows, and the messages a device publishes (topic, retain, QoS, payload).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FixtureMessage {
  topic: string;
  retain: boolean;
  qos: 0 | 1 | 2;
  /** Objects are sent as JSON; strings as-is */
  payload: Record<string, unknown> | string;
}

export interface TasmotaFixture {
  tasmota: string;
  device: string;
  source: string;
  messages: FixtureMessage[];
}

const ROOT = join(__dirname, '..', 'fixtures', 'tasmota');

export const FIXTURE_VERSIONS = readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

export function loadFixture(version: string, name: string): TasmotaFixture {
  return JSON.parse(readFileSync(join(ROOT, version, `${name}.json`), 'utf-8')) as TasmotaFixture;
}

export function listFixtures(): { version: string; name: string }[] {
  return FIXTURE_VERSIONS.flatMap((version) => readdirSync(join(ROOT, version))
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ version, name: f.replace(/\.json$/, '') })));
}

/** The message on a topic ending in `suffix` (e.g. '/config'), with its payload as the wire string */
export function message(fixture: TasmotaFixture, suffix: string): { topic: string; payload: string; retain: boolean; qos: 0 | 1 | 2 } {
  const msg = fixture.messages.find((m) => m.topic.endsWith(suffix));
  if (!msg) throw new Error(`${fixture.device} ${fixture.tasmota} fixture has no ${suffix} message`);
  return { ...msg, payload: typeof msg.payload === 'string' ? msg.payload : JSON.stringify(msg.payload) };
}
