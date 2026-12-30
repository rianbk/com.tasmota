/* eslint-disable max-classes-per-file, no-empty-function -- mirrors the SDK's classes and no-op lifecycle hooks */
/**
 * Minimal stand-in for the `homey` module, which only exists inside Homey's
 * app runtime. vitest.config.ts aliases `homey` to this file, so tests can load
 * the real app.ts, drivers and devices. It covers what this app uses; add to it
 * when the app starts using more of the SDK. See test/helpers/homey.ts for the
 * harness that wires the pieces together.
 *
 * Behaviour copied from Homey where tests depend on it:
 * - setCapabilityValue() rejects for a capability the device doesn't have
 *   ("Invalid Capability", the error behind #55).
 * - setSettings() from code does not call onSettings().
 * - getCapabilityOptions() throws for a capability with no options set, as Homey's does
 *   (seen on a real Homey right after addCapability(), #122).
 * - Capability listeners only run for changes made by the user (see
 *   TestDevice.setFromUser in the harness), not for setCapabilityValue().
 */
import { EventEmitter } from 'node:events';

type Listener = (value: unknown, opts: Record<string, unknown>) => Promise<void> | void;
type MultiListener = (values: Record<string, unknown>, opts: Record<string, unknown>) => Promise<void> | void;

/** A Flow card: records its listeners, and the triggers it was asked to run */
export interface StubFlowCard {
  id: string;
  runListener?: (args: never, state?: never) => Promise<unknown>;
  autocomplete: Record<string, (query: string, args: never) => Promise<unknown>>;
  triggered: Array<{ device: unknown; tokens: Record<string, unknown>; state: Record<string, unknown> }>;
  registerRunListener(fn: (args: never, state?: never) => Promise<unknown>): StubFlowCard;
  registerArgumentAutocompleteListener(arg: string, fn: (query: string, args: never) => Promise<unknown>): StubFlowCard;
  trigger(device: unknown, tokens: Record<string, unknown>, state: Record<string, unknown>): Promise<void>;
}

/** The parts of `this.homey` the app uses */
export interface StubHomey {
  app: unknown;
  settings: EventEmitter & {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  flow: {
    getActionCard(id: string): StubFlowCard;
    getConditionCard(id: string): StubFlowCard;
    getDeviceTriggerCard(id: string): StubFlowCard;
  };
  notifications: { created: string[]; createNotification(options: { excerpt: string | undefined }): Promise<void> };
  // eslint-disable-next-line no-use-before-define -- Driver is declared below, as in the SDK
  drivers: { getDrivers(): Record<string, Driver> };
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
}

class SimpleClass extends EventEmitter {
  // Assigned by the harness, as Homey's runtime does
  homey!: StubHomey;
  logs: unknown[][] = [];
  errors: unknown[][] = [];

  log = (...args: unknown[]): void => {
    this.logs.push(args);
  };

  error = (...args: unknown[]): void => {
    this.errors.push(args);
  };
}

class App extends SimpleClass {
  async onInit(): Promise<void> {}
  async onUninit(): Promise<void> {}
}

class Driver extends SimpleClass {
  // eslint-disable-next-line no-use-before-define -- Device is declared below, as in the SDK
  devices: Device[] = [];
  manifest: Record<string, unknown> = {};

  // eslint-disable-next-line no-use-before-define
  getDevices(): Device[] {
    return this.devices;
  }

  async onInit(): Promise<void> {}
}

interface DeviceInit {
  name: string;
  data: Record<string, unknown>;
  settings?: Record<string, unknown>;
  capabilities?: string[];
  capabilityValues?: Record<string, unknown>;
  capabilitiesOptions?: Record<string, Record<string, unknown>>;
  store?: Record<string, unknown>;
}

class Device extends SimpleClass {
  driver!: Driver;
  private name: string;
  private data: Record<string, unknown>;
  private settings: Record<string, unknown>;
  private capabilities: string[];
  private values: Record<string, unknown>;
  store: Record<string, unknown>;
  private available = true;
  unavailableMessage: string | null = null;
  capabilityListeners = new Map<string, Listener>();
  multipleListeners: { capabilities: string[]; listener: MultiListener; debounce: number }[] = [];

  constructor(init: DeviceInit) {
    super();
    this.name = init.name;
    this.data = init.data;
    this.settings = { ...init.settings };
    this.capabilities = [...(init.capabilities ?? [])];
    this.values = Object.fromEntries(this.capabilities.map((c) => [c, null]));
    Object.assign(this.values, init.capabilityValues);
    this.store = { ...init.store };
    this.capabilitiesOptions = { ...init.capabilitiesOptions };
  }

  async onInit(): Promise<void> {}
  async onUninit(): Promise<void> {}
  onDeleted(): void {}

  getName(): string {
    return this.name;
  }

  getData(): Record<string, unknown> {
    return this.data;
  }

  getSettings(): Record<string, unknown> {
    return { ...this.settings };
  }

  getSetting(key: string): unknown {
    return this.settings[key] ?? null;
  }

  async setSettings(changes: Record<string, unknown>): Promise<void> {
    Object.assign(this.settings, changes);
  }

  getCapabilities(): string[] {
    return [...this.capabilities];
  }

  hasCapability(cap: string): boolean {
    return this.capabilities.includes(cap);
  }

  private energy: Record<string, unknown> | null = null;

  getEnergy(): Record<string, unknown> | null {
    return this.energy;
  }

  async setEnergy(energy: Record<string, unknown>): Promise<void> {
    this.energy = energy;
  }

  async addCapability(cap: string): Promise<void> {
    if (!this.capabilities.includes(cap)) {
      this.capabilities.push(cap);
      this.values[cap] = null;
    }
  }

  async removeCapability(cap: string): Promise<void> {
    this.capabilities = this.capabilities.filter((c) => c !== cap);
    delete this.values[cap];
    this.capabilityListeners.delete(cap);
  }

  warning: string | null = null;

  async setWarning(message?: string | null): Promise<void> {
    this.warning = message ?? null;
  }

  async unsetWarning(): Promise<void> {
    this.warning = null;
  }

  getStoreValue(key: string): unknown {
    return this.store[key] ?? null;
  }

  async setStoreValue(key: string, value: unknown): Promise<void> {
    this.store[key] = value;
  }

  async unsetStoreValue(key: string): Promise<void> {
    delete this.store[key];
  }

  capabilitiesOptions: Record<string, Record<string, unknown>> = {};

  /** Throws for a capability with no options set, such as one just added, as Homey does */
  getCapabilityOptions(cap: string): Record<string, unknown> {
    if (!this.capabilities.includes(cap) || !this.capabilitiesOptions[cap]) throw new Error(`Invalid Capability: ${cap}`);
    return { ...this.capabilitiesOptions[cap] };
  }

  async setCapabilityOptions(cap: string, options: Record<string, unknown>): Promise<void> {
    if (!this.capabilities.includes(cap)) throw new Error(`Invalid Capability: ${cap}`);
    this.capabilitiesOptions[cap] = { ...options };
  }

  getCapabilityValue(cap: string): unknown {
    return this.values[cap] ?? null;
  }

  async setCapabilityValue(cap: string, value: unknown): Promise<void> {
    if (!this.capabilities.includes(cap)) throw new Error(`Invalid Capability: ${cap}`);
    this.values[cap] = value;
  }

  registerCapabilityListener(cap: string, listener: Listener): void {
    this.capabilityListeners.set(cap, listener);
  }

  registerMultipleCapabilityListener(capabilities: string[], listener: MultiListener, debounce: number): void {
    this.multipleListeners.push({ capabilities, listener, debounce });
  }

  getAvailable(): boolean {
    return this.available;
  }

  async setAvailable(): Promise<void> {
    this.available = true;
    this.unavailableMessage = null;
  }

  async setUnavailable(message?: string): Promise<void> {
    this.available = false;
    this.unavailableMessage = message ?? null;
  }
}

export default {
  App, Driver, Device, SimpleClass,
};
export {
  App, Driver, Device, SimpleClass, type DeviceInit,
};
