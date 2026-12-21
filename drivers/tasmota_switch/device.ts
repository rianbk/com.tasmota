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
    this.boundOnSensorsDiscovered = (discoveredMac: string, sensors: SensorsPayload) => {
      if (discoveredMac === mac) this.removeUnusedPowerCapabilities(sensors).catch(this.error);
    };
    app.discoveryManager.on('sensors_discovered', this.boundOnSensorsDiscovered);
    await this.removeUnusedPowerCapabilities(app.discoveryManager.getDevice(mac)?.sensors).catch(this.error);
  }

  private async removeUnusedPowerCapabilities(sensors: SensorsPayload | undefined): Promise<void> {
    for (const cap of TasmotaDiscoveryPayload.unusedPowerCapabilities(sensors, this.getCapabilities())) {
      this.log(`No energy monitor reported, removing ${cap}`);
      await this.removeCapability(cap);
    }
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

    if (typeof energy['Power'] === 'number' && this.hasCapability('measure_power')) {
      this.setCapabilityValueIfChanged('measure_power', energy['Power']);
    }
    if (typeof energy['Total'] === 'number' && this.hasCapability('meter_power')) {
      this.setCapabilityValueIfChanged('meter_power', energy['Total']);
    }
  }
}

module.exports = TasmotaSwitchDevice;
