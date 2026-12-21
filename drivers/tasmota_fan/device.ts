import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import {
  FAN_PRESETS, fanSpeedToLevel, legacyFanSpeedToNumber, levelToFanSpeed,
} from '../../lib/FanSpeed.js';

/**
 * Tasmota iFan device.
 * Handles fan speed control (Homey's system fan_speed, 0-1) and the built-in light relay.
 */
export default class TasmotaFanDevice extends TasmotaDeviceBase {
  async onInit(): Promise<void> {
    // Before super.onInit(): that starts MQTT handling, and a STATE message
    // arriving while fan_speed is removed and re-added fails with
    // "Invalid Capability" (seen upgrading from v1.1.0).
    await this.migrateLegacyFanSpeed().catch(this.error);
    await super.onInit();

    // Power1 controls the light on iFan devices
    this.registerCapabilityListener('onoff', async (value: boolean) => {
      this.sendCommand('Power1', value ? 'ON' : 'OFF');
    });

    this.registerCapabilityListener('fan_speed', async (value: number) => {
      this.sendCommand('FanSpeed', String(fanSpeedToLevel(value)));
    });
  }

  /** Run listener for the "Set fan speed to off/low/medium/high" Flow action. */
  async setFanPreset(preset: string): Promise<void> {
    const level = FAN_PRESETS[preset];
    if (level === undefined) throw new Error(`Unknown fan speed: ${preset}`);
    this.sendCommand('FanSpeed', String(level));
    await this.setCapabilityValue('fan_speed', levelToFanSpeed(level));
  }

  /**
   * Up to v1.1.0 the app defined its own enum `fan_speed` ('off'..'high'), which
   * hid Homey's system fan_speed Flow cards (#55). Devices paired then still
   * hold a string value: convert it to the system capability's number.
   */
  private async migrateLegacyFanSpeed(): Promise<void> {
    if (!this.hasCapability('fan_speed')) return;
    const legacy = legacyFanSpeedToNumber(this.getCapabilityValue('fan_speed'));
    if (legacy === null) return;
    this.log(`Migrating fan_speed from enum to number (${legacy})`);
    await this.removeCapability('fan_speed');
    await this.addCapability('fan_speed');
    await this.setCapabilityValue('fan_speed', legacy);
  }

  protected override onTasmotaState(data: Record<string, unknown>): void {
    super.onTasmotaState(data);

    const power = data['POWER1'] as string | undefined;
    if (power != null) {
      this.setCapabilityValueIfChanged('onoff', power === 'ON');
    }

    const fanSpeed = data['FanSpeed'] as number | undefined;
    if (typeof fanSpeed === 'number') {
      this.setCapabilityValueIfChanged('fan_speed', levelToFanSpeed(fanSpeed));
    }
  }
}

module.exports = TasmotaFanDevice;
