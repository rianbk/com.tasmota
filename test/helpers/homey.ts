/**
 * Test harness that runs the real app.ts, drivers and devices on the `homey`
 * stub (test/helpers/homey-stub.ts). MQTT is not connected: tests inject
 * messages with `receive()` / `receiveFixture()` and read what the app sent
 * from `published`. For real-broker tests see test/helpers/broker.ts.
 */
import { EventEmitter } from 'node:events';
import TasmotaMqttApp from '../../app.js';
import type TasmotaDriverBase from '../../drivers/TasmotaDriverBase.js';
import type { TasmotaPairDevice } from '../../drivers/TasmotaDriverBase.js';
import type TasmotaDeviceBase from '../../drivers/TasmotaDeviceBase.js';
import type {
  Device, Driver, StubHomey, StubFlowCard, DeviceInit,
} from './homey-stub.js';
import type { TasmotaFixture } from './fixtures.js';

export interface Published {
  topic: string;
  payload: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches the SDK's constructor signatures
type DriverClass<T extends TasmotaDriverBase = TasmotaDriverBase> = new (...args: any[]) => T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DeviceClass<T extends TasmotaDeviceBase = TasmotaDeviceBase> = new (...args: any[]) => T;

/** A device with the stub's extra test hooks visible */
export type TestDevice<T extends TasmotaDeviceBase = TasmotaDeviceBase> = T & Device;

export interface TestHomey {
  homey: StubHomey;
  app: TasmotaMqttApp;
  /** Everything the app published, in order */
  published: Published[];
  /** Commands sent to devices (topics with a cmnd level) as `Command payload` strings, in order */
  commands(): string[];
  clearPublished(): void;
  /** Deliver an MQTT message to the app, as if it came from the broker */
  receive(topic: string, payload: string | object): void;
  /** Deliver every message in a fixture (discovery config, sensors, LWT) */
  receiveFixture(fixture: TasmotaFixture): void;
  driver<T extends TasmotaDriverBase>(cls: DriverClass<T>): Promise<T & { getDevices(): Device[] }>;
  /** Create and initialise a paired device, from a pairing candidate or explicit values */
  addDevice<T extends TasmotaDeviceBase>(
    driver: TasmotaDriverBase, cls: DeviceClass<T>, init: TasmotaPairDevice | DeviceInit,
  ): Promise<TestDevice<T>>;
  /** Change capabilities as a user would in the Homey app: runs the device's listeners, then stores the values */
  /** As Homey calls the listeners; `options` per capability, such as a Flow card's `{ duration }` */
  setFromUser(device: TasmotaDeviceBase, values: Record<string, unknown>, options?: Record<string, Record<string, unknown>>): Promise<void>;
}

function createStubHomey(settings: Record<string, unknown>): StubHomey {
  const store = new Map(Object.entries(settings));
  const settingsEmitter = Object.assign(new EventEmitter(), {
    get: (key: string) => store.get(key) ?? null,
    set(key: string, value: unknown) {
      store.set(key, value);
      settingsEmitter.emit('set', key);
    },
  });
  const cards = new Map<string, StubFlowCard>();
  const card = (id: string): StubFlowCard => {
    if (!cards.has(id)) {
      const c: StubFlowCard = {
        id,
        autocomplete: {},
        triggered: [],
        registerRunListener(fn) {
          c.runListener = fn;
          return c;
        },
        registerArgumentAutocompleteListener(arg, fn) {
          c.autocomplete[arg] = fn;
          return c;
        },
        async trigger(device, tokens, state) {
          c.triggered.push({ device, tokens, state });
        },
      };
      cards.set(id, c);
    }
    return cards.get(id)!;
  };
  const drivers: Record<string, Driver> = {};
  return {
    app: undefined as never,
    drivers: { getDrivers: () => drivers },
    notifications: {
      created: [] as string[],
      async createNotification({ excerpt }: { excerpt: string | undefined }) {
        this.created.push(excerpt ?? '');
      },
    },
    settings: settingsEmitter,
    flow: {
      getActionCard: card,
      getConditionCard: card,
      getDeviceTriggerCard: card,
    },
    // Look the timers up on each call, so vi.useFakeTimers() applies. This
    // stands in for Homey's own timers, so the global-timers rule doesn't apply.
    /* eslint-disable homey-app/global-timers */
    setTimeout: ((...args: Parameters<typeof setTimeout>) => setTimeout(...args)) as typeof setTimeout,
    clearTimeout: (id?: Parameters<typeof clearTimeout>[0]) => clearTimeout(id),
    setInterval: ((...args: Parameters<typeof setInterval>) => setInterval(...args)) as typeof setInterval,
    clearInterval: (id?: Parameters<typeof clearInterval>[0]) => clearInterval(id),
    /* eslint-enable homey-app/global-timers */
  };
}

/**
 * Start the real app on a stub Homey. App settings default to showing offline
 * devices when pairing, so fixtures don't need an LWT; pass overrides as needed.
 */
export async function createTestHomey(appSettings: Record<string, unknown> = { show_offline_devices: true }): Promise<TestHomey> {
  const homey = createStubHomey(appSettings);
  const app = new TasmotaMqttApp() as TasmotaMqttApp & { homey: StubHomey };
  app.homey = homey as never;
  homey.app = app;
  await app.onInit(); // no mqtt_host setting, so it doesn't connect

  const published: Published[] = [];
  app.mqttClient.publish = (topic: string, payload: string) => {
    published.push({ topic, payload });
  };
  app.mqttClient.subscribe = () => {};
  app.mqttClient.unsubscribe = () => {};
  // As if the broker connection came up: the app starts discovery and subscribes
  app.mqttClient.emit('connected');

  const receive = (topic: string, payload: string | object) => {
    app.mqttClient.emit('message', topic, typeof payload === 'string' ? payload : JSON.stringify(payload));
  };

  return {
    homey,
    app,
    published,
    commands: () => published
      .filter((p) => p.topic.split('/').includes('cmnd')) // any FullTopic (#91)
      .map((p) => `${p.topic.split('/').pop()} ${p.payload}`.trimEnd()),
    clearPublished: () => {
      published.length = 0;
    },
    receive,
    receiveFixture(fixture) {
      for (const msg of fixture.messages) receive(msg.topic, msg.payload);
    },
    async driver(Cls) {
      const driver = new Cls() as TasmotaDriverBase;
      driver.homey = homey as never;
      homey.drivers.getDrivers()[`driver${Object.keys(homey.drivers.getDrivers()).length}`] = driver as never;
      await driver.onInit();
      return driver as never;
    },
    async addDevice(driver, Cls, init) {
      const device = new Cls(init as DeviceInit) as unknown as TestDevice;
      Object.assign(device, { homey, driver });
      (driver as never as { devices: Device[] }).devices.push(device);
      await device.onInit();
      return device as never;
    },
    async setFromUser(device, values, options = {}) {
      const d = device as TestDevice;
      const multi = d.multipleListeners.find((m) => Object.keys(values).every((k) => m.capabilities.includes(k)));
      if (multi) {
        await multi.listener(values, options);
      } else {
        for (const [cap, value] of Object.entries(values)) {
          const listener = d.capabilityListeners.get(cap);
          if (!listener) throw new Error(`No capability listener for ${cap}`);
          await listener(value, options[cap] ?? {});
        }
      }
      for (const [cap, value] of Object.entries(values)) await d.setCapabilityValue(cap, value);
    },
  };
}

/** Settings every paired Tasmota device has (from discovery at pairing) */
export const BASE_DEVICE_SETTINGS = {
  mac: 'AABBCCDDEEFF',
  ip: '192.0.2.10',
  model: 'Generic',
  firmware: '16.1.0',
  t: 'tasmota_test',
  ft: '%prefix%/%topic%/',
  tp: ['cmnd', 'stat', 'tele'],
  hn: 'tasmota-test',
  ofln: 'Offline',
  onln: 'Online',
};

export interface DeviceUnderTest<T extends TasmotaDeviceBase> {
  t: TestHomey;
  device: TestDevice<T>;
  /** Commands sent since the device finished initialising, as { command, payload } */
  commands: Array<{ command: string; payload: string }>;
  /** Deliver a STATE/RESULT payload to the device the way the broker would (stat/<topic>/RESULT) */
  state(data: object): void;
  /** Deliver a SENSOR payload (tele/<topic>/SENSOR) */
  sensor(data: object): void;
  /** The listener the device registered for a capability */
  listener(cap: string): (value: unknown) => Promise<void>;
  /** The device's registerMultipleCapabilityListener handler, called directly (no debounce) */
  multiListener(): (values: Record<string, unknown>) => Promise<void>;
}

/**
 * One initialised device of the given class on a fresh app, with base settings
 * filled in. Commands sent during onInit (the STATE request) are not included.
 */
export async function createDeviceUnderTest<T extends TasmotaDeviceBase>(
  driverCls: DriverClass, deviceCls: DeviceClass<T>, opts: {
    capabilities: string[];
    capabilityValues?: Record<string, unknown>;
    store?: Record<string, unknown>;
    settings?: Record<string, unknown>;
  },
): Promise<DeviceUnderTest<T>> {
  const t = await createTestHomey();
  const driver = await t.driver(driverCls);
  const settings = { ...BASE_DEVICE_SETTINGS, ...opts.settings };
  const device = await t.addDevice(driver, deviceCls, {
    name: 'Test device',
    data: { id: settings.mac },
    settings,
    capabilities: opts.capabilities,
    capabilityValues: opts.capabilityValues,
    store: opts.store,
  });
  t.clearPublished();
  const prefixOf = (topic: string) => topic.split('/').pop()!;
  return {
    t,
    device,
    get commands() {
      return t.published
        .filter((p) => p.topic.split('/').includes('cmnd')) // any FullTopic (#91)
        .map((p) => ({ command: prefixOf(p.topic), payload: p.payload }));
    },
    state: (data) => t.receive(`stat/${settings.t}/RESULT`, data),
    sensor: (data) => t.receive(`tele/${settings.t}/SENSOR`, data),
    listener(cap) {
      const fn = device.capabilityListeners.get(cap);
      if (!fn) throw new Error(`No capability listener for ${cap}`);
      return (value) => Promise.resolve(fn(value, {}));
    },
    multiListener() {
      const multi = device.multipleListeners[0];
      if (!multi) throw new Error('No multiple capability listener registered');
      return (values) => Promise.resolve(multi.listener(values, {}));
    },
  };
}
