import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import type TasmotaMqttApp from '../../app.js';
import { SENSOR_READINGS, TasmotaDiscoveryPayload, type SensorsPayload } from '../../lib/TasmotaDiscoveryPayload.js';

/**
 * Tasmota sensor device.
 * Maps SENSOR telemetry readings (temperature, humidity, pressure, light level, CO2,
 * particulates, UV index, distance) to Homey capabilities (SENSOR_READINGS).
 */
export default class TasmotaSensorDevice extends TasmotaDeviceBase {
  private sensorKeys!: string[];
  private boundOnSensorsDiscovered?: (mac: string, sensors: SensorsPayload) => void;

  async onInit(): Promise<void> {
    await super.onInit();
    this.sensorKeys = this.getSetting('sensor_keys') as string[] ?? [];

    // Devices paired before #104 only have temperature, humidity and pressure: add the other
    // readings their sensors report. Discovery can arrive after onInit, so also on discovery.
    const app = this.homey.app as TasmotaMqttApp;
    const mac = this.getSetting('mac') as string;
    this.boundOnSensorsDiscovered = (discoveredMac: string, sensors: SensorsPayload) => {
      if (discoveredMac === mac) this.addMissingReadings(sensors).catch(this.error);
    };
    app.discoveryManager.on('sensors_discovered', this.boundOnSensorsDiscovered);
    await this.addMissingReadings(app.discoveryManager.getDevice(mac)?.sensors).catch(this.error);
  }

  private async addMissingReadings(sensors: SensorsPayload | undefined): Promise<void> {
    for (const cap of TasmotaDiscoveryPayload.missingSensorReadingCapabilities(sensors, this.getCapabilities())) {
      this.log(`Sensor reports ${cap}, adding it`);
      await this.addCapability(cap);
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

  protected override onTasmotaSensor(data: Record<string, unknown>): void {
    for (const key of this.sensorKeys) {
      const reading = data[key] as Record<string, unknown> | undefined;
      if (!reading || typeof reading !== 'object') continue;

      for (const { key: field, capability, factor } of SENSOR_READINGS) {
        const value = reading[field];
        if (typeof value !== 'number' || !this.hasCapability(capability)) continue;
        // Round away float noise from the unit conversion (123.4 cm -> 1.234 m)
        this.setCapabilityValueIfChanged(capability, factor ? Number((value * factor).toFixed(6)) : value);
      }
    }
  }
}

module.exports = TasmotaSensorDevice;
