import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import type TasmotaMqttApp from '../../app.js';
import { TasmotaDiscoveryPayload, type SensorsPayload } from '../../lib/TasmotaDiscoveryPayload.js';

/**
 * Tasmota switch/relay device.
 * Handles on/off power control and optional energy monitoring.
 */
export default class TasmotaSwitchDevice extends TasmotaDeviceBase {
  private relayIndex!: number;
  private powerKey!: string;
  private boundOnSensorsDiscovered?: (mac: string, sensors: SensorsPayload) => void;

  async onInit(): Promise<void> {
    await super.onInit();

    this.relayIndex = this.getSetting('relay_index') as number ?? 1;
    this.powerKey = this.relayIndex === 1 ? 'Power' : `Power${this.relayIndex}`;

    this.registerCapabilityListener('onoff', async (value: boolean) => {
      this.sendCommand(this.powerKey, value ? 'ON' : 'OFF');
    });

    // Devices paired before #56 got power capabilities even without an energy monitor.
    // Remove them once sensors discovery confirms there is none. Discovery messages can
    // arrive after onInit on app start, so also check when they come in.
    const app = this.homey.app as TasmotaMqttApp;
    const mac = this.getSetting('mac') as string;
    // Devices paired before #103 lack voltage and current: add them the same way.
    this.boundOnSensorsDiscovered = (discoveredMac: string, sensors: SensorsPayload) => {
      if (discoveredMac === mac) this.syncEnergyCapabilities(sensors).catch(this.error);
    };
    app.discoveryManager.on('sensors_discovered', this.boundOnSensorsDiscovered);
    await this.syncEnergyCapabilities(app.discoveryManager.getDevice(mac)?.sensors).catch(this.error);
  }

  private async syncEnergyCapabilities(sensors: SensorsPayload | undefined): Promise<void> {
    for (const cap of TasmotaDiscoveryPayload.unusedPowerCapabilities(sensors, this.getCapabilities())) {
      this.log(`No energy monitor reported, removing ${cap}`);
      await this.removeCapability(cap);
    }
    const missing = TasmotaDiscoveryPayload.missingEnergyReadingCapabilities(sensors, this.perRelay(), this.getCapabilities());
    for (const cap of missing) {
      this.log(`Energy monitor reports ${cap}, adding it`);
      await this.addCapability(cap);
    }
  }

  /**
   * Whether ENERGY arrays are per relay (several relays, e.g. Shelly 2.5) rather than per phase
   * (one relay on a multi-phase meter). From discovery; until it arrives, a relay other than 1
   * can only be on a multi-relay device, and relay 1 is assumed to be too.
   */
  private perRelay(): boolean {
    const config = (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string)?.config;
    return config ? config.relayCount > 1 : true;
  }

  private stopListening(): void {
    if (!this.boundOnSensorsDiscovered) return;
    (this.homey.app as TasmotaMqttApp).discoveryManager.off('sensors_discovered', this.boundOnSensorsDiscovered);
    this.boundOnSensorsDiscovered = undefined;
  }

  override async onUninit(): Promise<void> {
    this.stopListening();
    await super.onUninit();
  }

  override onDeleted(): void {
    this.stopListening();
    super.onDeleted();
  }

  protected override onTasmotaState(data: Record<string, unknown>): void {
    super.onTasmotaState(data);

    // Power state — check indexed key first, then unindexed for single-relay devices
    const power = data[`POWER${this.relayIndex}`] as string | undefined
      ?? (this.relayIndex === 1 ? data['POWER'] as string | undefined : undefined);
    if (power != null) {
      this.setCapabilityValueIfChanged('onoff', power === 'ON');
    }
  }

  protected override onTasmotaSensor(data: Record<string, unknown>): void {
    const energy = data['ENERGY'] as Record<string, unknown> | undefined;
    if (!energy) return;

    // Readings are a number, or an array per channel (relay) or per phase (#103)
    const perRelay = this.perRelay();
    const value = (key: string) => TasmotaDiscoveryPayload.energyValue(energy[key], this.relayIndex, perRelay);
    const update = (cap: string, v: number | undefined) => {
      if (v !== undefined && this.hasCapability(cap)) this.setCapabilityValueIfChanged(cap, v);
    };

    update('measure_power', value('Power') ?? this.totalPower(energy, perRelay));
    // Total is summed over channels unless SetOption129 is on, when it is per channel
    update('meter_power', value('Total'));
    update('measure_voltage', value('Voltage'));
    update('measure_current', value('Current'));
  }

  /** A single relay on a multi-phase meter: the device's power is the sum of the phases */
  private totalPower(energy: Record<string, unknown>, perRelay: boolean): number | undefined {
    const power = energy['Power'];
    if (perRelay || !Array.isArray(power)) return undefined;
    if (typeof energy['PowerTotal'] === 'number') return energy['PowerTotal'];
    return power.every((p) => typeof p === 'number') ? (power as number[]).reduce((a, b) => a + b, 0) : undefined;
  }
}

module.exports = TasmotaSwitchDevice;
