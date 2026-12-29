import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import type TasmotaMqttApp from '../../app.js';
import {
  TasmotaDiscoveryPayload, type SensorsPayload, EXPORT_CAPABILITY, EXPORT_TITLE,
} from '../../lib/TasmotaDiscoveryPayload.js';

type EnergyChoice = 'unset' | 'on' | 'off';

const ENERGY_WARNING = 'Energy isn\'t counted per relay yet. Choose in this device\'s settings, under Energy per relay (On changes a setting on the device).';

/**
 * Tasmota switch/relay device.
 * Handles on/off power control and optional energy monitoring.
 *
 * On a multi-channel meter (e.g. Shelly 2.5) Tasmota sums energy over the channels unless
 * SetOption129 is on, so each relay only gets meter_power with it on; otherwise it would
 * count the whole device's energy once per relay (#106). The per_relay_energy setting turns
 * it on or off; until the user picks one, the device shows a warning.
 */
export default class TasmotaSwitchDevice extends TasmotaDeviceBase {
  private relayIndex!: number;
  private powerKey!: string;
  private boundOnSensorsDiscovered?: (mac: string, sensors: SensorsPayload) => void;
  /** Whether this relay is on a multi-channel meter, from discovery or telemetry */
  private multiChannel = false;
  private energyWarning = false;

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
      if (discoveredMac !== mac) return;
      this.syncEnergyCapabilities(sensors).catch(this.error);
      this.noteEnergyMode(this.energyOf(sensors?.sn));
    };
    app.discoveryManager.on('sensors_discovered', this.boundOnSensorsDiscovered);
    const sensors = app.discoveryManager.getDevice(mac)?.sensors;
    await this.syncEnergyCapabilities(sensors).catch(this.error);
    this.noteEnergyMode(this.energyOf(sensors?.sn));
  }

  // eslint-disable-next-line class-methods-use-this
  private energyOf(data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    const energy = data?.['ENERGY'];
    return energy && typeof energy === 'object' ? energy as Record<string, unknown> : undefined;
  }

  private energyChoice(): EnergyChoice {
    return (this.getSetting('per_relay_energy') as EnergyChoice | null) ?? 'unset';
  }

  /** Record whether this is a multi-channel meter and in which mode, and update the warning */
  private noteEnergyMode(energy: Record<string, unknown> | undefined): 'summed' | 'perChannel' | 'unknown' | undefined {
    const mode = TasmotaDiscoveryPayload.energyMode(energy, this.perRelay());
    // Until discovery says how many relays there are, a per-phase meter looks like a per-channel one
    if (mode && !this.discoveryConfig()) return 'unknown';
    if (mode) this.multiChannel = true;
    // SetOption129 turned on elsewhere (e.g. the Tasmota console) counts as choosing it
    if (mode === 'perChannel') this.setEnergyChoice('on');
    else this.updateWarning();
    return mode;
  }

  /** Set per_relay_energy as the device reports it, without sending anything */
  setEnergyChoice(choice: EnergyChoice): void {
    if (this.energyChoice() !== choice) {
      this.log(`Energy per relay: ${choice}`);
      this.setSettings({ per_relay_energy: choice }).catch(this.error);
    }
    this.updateWarning(choice);
  }

  private updateWarning(choice = this.energyChoice()): void {
    const show = this.multiChannel && choice === 'unset';
    this.energyWarning = show;
    this.refreshWarning();
  }

  protected override deviceWarning(): string | null {
    return this.energyWarning ? ENERGY_WARNING : null;
  }

  protected override onOnline(): void {
    if (this.multiChannel) this.sendQuery('SetOption129');
  }

  /** Send SetOption129, and say so in the Timeline: the app is changing a setting on the user's device */
  private changeDevice(perChannel: boolean): void {
    this.sendCommand('SetOption129', perChannel ? '1' : '0');
    const excerpt = perChannel
      ? `Turned on **SetOption129** on the Tasmota device of **${this.getName()}**, so each of its relays counts its own energy`
      : `Turned off **SetOption129** on the Tasmota device of **${this.getName()}**, so its relays no longer count energy`;
    this.homey.notifications.createNotification({ excerpt }).catch(this.error);
  }

  override async onSettings(event: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<void> {
    const { oldSettings, newSettings, changedKeys } = event;
    if (changedKeys.includes('per_relay_energy') && !this.multiChannel) {
      throw new Error('Energy per relay is only for devices with several relays and an energy meter on each, such as the Shelly 2.5.');
    }
    await super.onSettings(event);
    if (!changedKeys.includes('per_relay_energy')) return;

    const choice = newSettings.per_relay_energy as EnergyChoice;
    if (choice === 'on') this.changeDevice(true);
    else if (oldSettings.per_relay_energy === 'on') this.changeDevice(false);
    this.updateWarning(choice);
    // One choice for the whole device: the other relays follow
    const mac = this.getSetting('mac');
    for (const sibling of this.driver.getDevices()) {
      if (sibling !== this && sibling instanceof TasmotaSwitchDevice && sibling.getSetting('mac') === mac) {
        sibling.setEnergyChoice(choice);
      }
    }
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
    await this.applyExport();
  }

  /**
   * A meter that also measures energy sent back (solar, a battery): Homey Energy counts
   * meter_power as imported and EXPORT_CAPABILITY as exported only when the device names them
   * (apps.developer.homey.app, Energy: meterPowerExportedCapability). Set here, not in the
   * driver, since most relays have no such meter.
   */
  private async applyExport(): Promise<void> {
    if (!this.hasCapability(EXPORT_CAPABILITY)) return;
    let title: unknown;
    try {
      title = this.getCapabilityOptions(EXPORT_CAPABILITY).title;
    } catch { /* no options yet (CLAUDE.md Rules) */ }
    if (!title) await this.setCapabilityOptions(EXPORT_CAPABILITY, { title: EXPORT_TITLE });
    const energy = this.getEnergy() ?? {};
    if (energy.meterPowerExportedCapability !== EXPORT_CAPABILITY) {
      await this.setEnergy({
        ...energy, meterPowerImportedCapability: 'meter_power', meterPowerExportedCapability: EXPORT_CAPABILITY,
      });
    }
  }

  /**
   * Whether ENERGY arrays are per relay (several relays, e.g. Shelly 2.5) rather than per phase
   * (one relay on a multi-phase meter). From discovery; until it arrives, a relay other than 1
   * can only be on a multi-relay device, and relay 1 is assumed to be too.
   */
  private perRelay(): boolean {
    const config = this.discoveryConfig();
    return config ? config.relayCount > 1 : true;
  }

  private discoveryConfig(): TasmotaDiscoveryPayload | undefined {
    return (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string)?.config;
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
    const on = this.isOnText(power);
    if (on !== undefined) this.setCapabilityValueIfChanged('onoff', on);

    // Reply to SetOption129 (a query on coming online, or a change)
    const perChannel = this.isOnText(data['SetOption129']);
    if (perChannel === true) this.setEnergyChoice('on');
    else if (perChannel === false && this.energyChoice() === 'on') this.setEnergyChoice('off');
  }

  protected override onTasmotaSensor(data: Record<string, unknown>): void {
    super.onTasmotaSensor(data);
    const energy = data['ENERGY'] as Record<string, unknown> | undefined;
    if (!energy) return;

    // Readings are a number, or an array per channel (relay) or per phase (#103)
    const perRelay = this.perRelay();
    const value = (key: string) => TasmotaDiscoveryPayload.energyValue(energy[key], this.relayIndex, perRelay);
    const update = (cap: string, v: number | undefined) => {
      if (v !== undefined && this.hasCapability(cap)) this.setCapabilityValueIfChanged(cap, v);
    };

    update('measure_power', value('Power') ?? this.totalPower(energy, perRelay));
    const mode = this.noteEnergyMode(energy);
    if (mode === 'perChannel') this.countChannelEnergy(value('Total'));
    else if (mode === undefined) update('meter_power', value('Total'));
    // 'summed': the device's total, not this relay's; meter_power waits for SetOption129.
    // 'unknown': no discovery yet, so it can't tell which; the next telemetry will
    update('measure_voltage', value('Voltage'));
    update('measure_current', value('Current'));
    update('measure_frequency', value('Frequency'));
    update(EXPORT_CAPABILITY, TasmotaDiscoveryPayload.exportedEnergy(energy, perRelay));
  }

  /**
   * meter_power from this channel's Total. It continues from its current value, adding the
   * channel's increase, so it never drops: before #106 it held the whole device's Total, and
   * it stays put while SetOption129 is off. A fresh relay starts at the channel's Total.
   */
  private countChannelEnergy(total: number | undefined): void {
    if (total === undefined || !this.hasCapability('meter_power')) return;
    const last = this.getStoreValue('channel_total') as number | null;
    const current = this.getCapabilityValue('meter_power') as number | null;
    if (current === null) this.setCapabilityValueIfChanged('meter_power', total);
    else if (last !== null && total > last) {
      this.setCapabilityValueIfChanged('meter_power', Number((current + total - last).toFixed(5)));
    }
    // A lower Total (counter reset) is only remembered
    if (last !== total) this.setStoreValue('channel_total', total).catch(this.error);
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
