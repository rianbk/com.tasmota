import Homey from 'homey';
import type TasmotaMqttApp from '../app.js';
import { TasmotaDiscoveryPayload, READING_OWNERS } from '../lib/TasmotaDiscoveryPayload.js';

export interface TasmotaPairDevice {
  name: string;
  data: { id: string };
  capabilities: string[];
  /** Titles for the sub-capabilities of extra sensors, e.g. "Temperature (DS18B20-2)" (#122) */
  capabilitiesOptions?: Record<string, { title?: { en: string }; duration?: boolean }>;
  settings: Record<string, unknown>;
  /** Which sensor shows each plain reading capability (#122) */
  store?: Record<string, unknown>;
}

/**
 * Base driver with shared pairing logic using discovery cache.
 */
export default class TasmotaDriverBase extends Homey.Driver {
  async onInit(): Promise<void> {
    this.log(`${this.constructor.name} initialized`);
  }

  /**
   * Override in subclass to filter discovery results to this driver's device type.
   * Return null to skip, a single device, or an array (e.g. for multi-relay).
   */
  protected filterDevice(_config: TasmotaDiscoveryPayload): TasmotaPairDevice | TasmotaPairDevice[] | null {
    return null;
  }

  /**
   * What a device of this driver controls on its Tasmota device, from its
   * settings: `Power<n>` for lights and switches. Two Homey devices with the
   * same MAC and output would control the same thing (#111).
   */
  outputsOf(settings: Record<string, unknown>): string[] {
    const index = settings.relay_index;
    return [`Power${typeof index === 'number' && index >= 1 ? index : 1}`];
  }

  /** The devices this driver would pair from a discovery message */
  candidatesFor(config: TasmotaDiscoveryPayload): TasmotaPairDevice[] {
    const result = this.filterDevice(config);
    if (!result) return [];
    const candidates = Array.isArray(result) ? result : [result];
    // Name the sensor on each sub-capability a candidate has (#122)
    const app = this.homey.app as TasmotaMqttApp;
    const sensors = app.discoveryManager.getDevice(config.mac)?.sensors;
    const options = TasmotaDiscoveryPayload.sensorReadingOptions(sensors);
    const owners = TasmotaDiscoveryPayload.readingOwners(sensors);
    for (const candidate of candidates) {
      const own = Object.fromEntries(Object.entries(options).filter(([cap]) => candidate.capabilities.includes(cap)));
      if (Object.keys(own).length > 0) candidate.capabilitiesOptions = { ...candidate.capabilitiesOptions, ...own };
      const shown = Object.fromEntries(Object.entries(owners).filter(([cap]) => candidate.capabilities.includes(cap)));
      if (Object.keys(shown).length > 0) candidate.store = { [READING_OWNERS]: shown };
    }
    return candidates;
  }

  /** Whether this driver would still pair a device with these settings from a discovery message (#112) */
  stillPairs(config: TasmotaDiscoveryPayload, settings: Record<string, unknown>): boolean {
    const outputs = this.outputsOf(settings).join();
    return this.candidatesFor(config).some((c) => this.outputsOf(c.settings).join() === outputs);
  }

  /** `<mac>:<output>` for every device any driver of this app has paired */
  private claimedOutputs(): Set<string> {
    const claimed = new Set<string>();
    for (const driver of Object.values(this.homey.drivers.getDrivers())) {
      if (!(driver instanceof TasmotaDriverBase)) continue;
      for (const device of driver.getDevices()) {
        const settings = device.getSettings();
        for (const output of driver.outputsOf(settings)) claimed.add(`${settings.mac}:${output}`);
      }
    }
    return claimed;
  }

  async onPairListDevices(): Promise<TasmotaPairDevice[]> {
    const app = this.homey.app as TasmotaMqttApp;
    const discovered = app.discoveryManager.getDiscoveredDevices();
    const devices: TasmotaPairDevice[] = [];

    // Get already-paired device IDs
    const pairedIds = new Set(this.getDevices().map((d) => d.getData().id as string));
    // and outputs another driver already controls, e.g. a light whose
    // discovery now says it's a plain relay (#111)
    const claimed = this.claimedOutputs();

    const showOffline = this.homey.settings.get('show_offline_devices') ?? false;

    for (const [, entry] of discovered) {
      // A deep-sleep device is offline between wake-ups, so list it anyway (#123)
      if (!showOffline && !entry.online && !entry.config.deepSleep) continue;

      for (const device of this.candidatesFor(entry.config)) {
        const taken = this.outputsOf(device.settings).some((o) => claimed.has(`${entry.config.mac}:${o}`));
        if (!pairedIds.has(device.data.id) && !taken) {
          devices.push(device);
        }
      }
    }

    return devices;
  }
}

module.exports = TasmotaDriverBase;
