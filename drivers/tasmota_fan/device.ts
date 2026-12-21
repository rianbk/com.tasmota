import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import {
  FAN_PRESETS, fanSpeedToLevel, legacyFanSpeedToNumber, levelToFanSpeed,
} from '../../lib/FanSpeed.js';

/** Speed to resume when the fan is turned on with no earlier speed known (Home Assistant uses the same). */
const DEFAULT_ON_LEVEL = FAN_PRESETS.medium;

/**
 * Tasmota iFan device: the fan motor only. On an iFan, relay 1 (Power1) is the
 * built-in light, paired separately with the Light driver; the motor is relays
 * 2-4, driven by FanSpeed 0-3 (#80).
 * - onoff: off sends FanSpeed 0, on resumes the last speed (medium if none)
 * - fan_speed: Homey's system capability (0-1) mapped to FanSpeed 0-3
 */
export default class TasmotaFanDevice extends TasmotaDeviceBase {
  async onInit(): Promise<void> {
    // Before super.onInit(): that starts MQTT handling, and a STATE message
    // arriving while fan_speed is removed and re-added fails with
    // "Invalid Capability" (seen upgrading from v1.1.0).
    await this.migrateLegacyFanSpeed().catch(this.error);
    await this.migrateLightOnoffTitle().catch(this.error);
    await super.onInit();

    this.registerCapabilityListener('onoff', async (value: boolean) => {
      await this.setLevel(value ? this.lastOnLevel() : 0);
    });

    this.registerCapabilityListener('fan_speed', async (value: number) => {
      await this.setLevel(fanSpeedToLevel(value));
    });
  }

  /** Send FanSpeed and keep onoff and the remembered speed in step */
  private async setLevel(level: number): Promise<void> {
    this.sendCommand('FanSpeed', String(level));
    this.setCapabilityValueIfChanged('onoff', level > 0);
    await this.rememberLevel(level);
  }

  private lastOnLevel(): number {
    const stored = this.getStoreValue('last_on_level');
    return typeof stored === 'number' && stored > 0 ? stored : DEFAULT_ON_LEVEL;
  }

  private async rememberLevel(level: number): Promise<void> {
    if (level > 0 && level !== this.getStoreValue('last_on_level')) {
      await this.setStoreValue('last_on_level', level);
    }
  }

  /** Run listener for the "Set fan speed to off/low/medium/high" Flow action. */
  async setFanPreset(preset: string): Promise<void> {
    const level = FAN_PRESETS[preset];
    if (level === undefined) throw new Error(`Unknown fan speed: ${preset}`);
    await this.setLevel(level);
    await this.setCapabilityValue('fan_speed', levelToFanSpeed(level));
  }

  /**
   * Before #80 onoff switched the iFan's light and was titled "Light". It
   * now runs the fan, so drop the title from devices paired then (#80).
   */
  private async migrateLightOnoffTitle(): Promise<void> {
    if (!this.hasCapability('onoff')) return;
    const options = this.getCapabilityOptions('onoff') as Record<string, unknown> | undefined;
    if (!options || !('title' in options)) return;
    this.log('Migrating onoff from the light to the fan');
    const { title, ...rest } = options;
    await this.setCapabilityOptions('onoff', rest);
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

    // POWER1 is the light (its own device), so only FanSpeed counts here
    const fanSpeed = data['FanSpeed'] as number | undefined;
    if (typeof fanSpeed === 'number') {
      this.setCapabilityValueIfChanged('fan_speed', levelToFanSpeed(fanSpeed));
      this.setCapabilityValueIfChanged('onoff', fanSpeed > 0);
      this.rememberLevel(fanSpeed).catch(this.error);
    }
  }
}

module.exports = TasmotaFanDevice;
