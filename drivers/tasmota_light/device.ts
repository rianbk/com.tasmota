import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';

/**
 * Tasmota light device.
 * Handles dimmer, CT, HSBColor control and state parsing.
 */
export default class TasmotaLightDevice extends TasmotaDeviceBase {
  async onInit(): Promise<void> {
    // Before super.onInit(), like the fan's migration: no MQTT handling yet
    await this.migrateOnOffOnlyDim().catch(this.error);
    await super.onInit();

    // All light capabilities in one debounced listener (Homey best practice: coupled & debounced)
    const lightCaps = ['onoff', 'dim', 'light_temperature', 'light_hue', 'light_saturation', 'light_mode']
      .filter((c) => this.hasCapability(c));

    this.registerMultipleCapabilityListener(lightCaps, async (values) => {
      const onoff = values.onoff ?? this.getCapabilityValue('onoff');
      // A Flow that turns the light on and dims it to 0 conflicts: onoff leads,
      // so turn on and disregard the dim value (Homey lights best practice, #90)
      const dimIgnored = values.onoff === true && values.dim === 0;

      // onoff takes precedence
      if ('onoff' in values) {
        if (!values.onoff) {
          this.sendCommand(this.powerCommand, 'OFF');
          return;
        }
        this.sendCommand(this.powerCommand, 'ON');
      }

      // If device is off and only color/temp/mode changed (no onoff/dim), don't turn on
      if (!onoff && !('onoff' in values) && !('dim' in values)) {
        return;
      }

      // dim to 0 = off, dim from 0 = on
      if (dimIgnored) {
        // Homey stores dim 0 when this listener returns, though the light is on.
        // Ask for the real level once it has: the reply resets the slider.
        this.homey.setTimeout(() => this.sendCommand('Dimmer', ''), 1000);
      } else if ('dim' in values) {
        if (values.dim === 0) {
          this.sendCommand(this.powerCommand, 'OFF');
          return;
        }
        if (!onoff) {
          this.sendCommand(this.powerCommand, 'ON');
        }
        this.sendCommand('Dimmer', String(Math.round(values.dim * 100)));
      }

      // CT
      if ('light_temperature' in values) {
        const settings = this.getSettings();
        const ctMin = settings.ct_min as number ?? 153;
        const ctMax = settings.ct_max as number ?? 500;
        const ct = Math.round(ctMin + values.light_temperature * (ctMax - ctMin));
        this.sendCommand('CT', String(ct));
      }

      // HSBColor
      if ('light_hue' in values || 'light_saturation' in values) {
        const hue = values.light_hue ?? this.getCapabilityValue('light_hue') ?? 0;
        const sat = values.light_saturation ?? this.getCapabilityValue('light_saturation') ?? 0;
        const d = (dimIgnored ? undefined : values.dim) ?? this.getCapabilityValue('dim') ?? 1;
        this.sendCommand('HSBColor', `${Math.round(hue * 360)},${Math.round(sat * 100)},${Math.round(d * 100)}`);
      }

      // light_mode: no command needed — mode is implicit from the last CT or HSBColor sent
    }, 500);
  }

  /**
   * A PWM light paired before #86 on a device with relays has no relay_index,
   * so it sent Power (relay 1). Pick up the light's output from discovery.
   */
  protected async onDiscovery(config: TasmotaDiscoveryPayload): Promise<void> {
    const index = config.lightPowerIndex;
    if (this.relayIndex !== null || this.getSetting('lt_st') === 0 || index === null || index === 1) return;
    this.log(`Light is power output ${index}: sending Power${index}`);
    await this.setSettings({ relay_index: index });
  }

  /** Power output this light switches: a SetOption30 relay light (#81), or a PWM light after relays (#86) */
  private get relayIndex(): number | null {
    const index = this.getSetting('relay_index');
    return typeof index === 'number' && index >= 1 ? index : null;
  }

  private get powerCommand(): string {
    return this.relayIndex ? `Power${this.relayIndex}` : 'Power';
  }

  /**
   * Before #80 every light got dim, including on/off-only lights (lt_st 0:
   * an iFan's light, SetOption30 relays), where Tasmota rejects Dimmer (#80).
   */
  private async migrateOnOffOnlyDim(): Promise<void> {
    if (this.getSetting('lt_st') !== 0 || !this.hasCapability('dim')) return;
    this.log('Removing dim from an on/off-only light');
    await this.removeCapability('dim');
  }

  async onSettings({ oldSettings, newSettings, changedKeys }: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<void> {
    await super.onSettings({ oldSettings, newSettings, changedKeys });

    if (changedKeys.includes('fade')) {
      this.sendCommand('Fade', newSettings.fade ? '1' : '0');
    }
    if (changedKeys.includes('speed')) {
      const speed = Number(newSettings.speed);
      if (Number.isInteger(speed) && speed >= 1 && speed <= 40) {
        this.sendCommand('Speed', String(speed));
      }
    }
  }

  protected override onTasmotaState(data: Record<string, unknown>): void {
    super.onTasmotaState(data);

    const settings = this.getSettings();

    // Power state: a relay light reads its own POWER<n> (POWER too for relay 1);
    // otherwise POWER1 (multi-relay) or POWER (single-relay)
    const index = this.relayIndex;
    const power = index
      ? data[`POWER${index}`] as string | undefined ?? (index === 1 ? data['POWER'] as string | undefined : undefined)
      : data['POWER1'] as string | undefined ?? data['POWER'] as string | undefined;
    if (power != null) {
      this.setCapabilityValueIfChanged('onoff', power === 'ON');
    }

    // Dimmer
    const dimmer = data['Dimmer'] as number | undefined;
    if (dimmer != null && this.hasCapability('dim')) {
      this.setCapabilityValueIfChanged('dim', dimmer / 100);
    }

    // CT
    const ct = data['CT'] as number | undefined;
    if (ct != null && this.hasCapability('light_temperature')) {
      const ctMin = settings.ct_min as number ?? 153;
      const ctMax = settings.ct_max as number ?? 500;
      const normalized = (ct - ctMin) / (ctMax - ctMin);
      this.setCapabilityValueIfChanged('light_temperature', Math.max(0, Math.min(1, normalized)));
    }

    // HSBColor
    const hsbColor = data['HSBColor'] as string | undefined;
    if (hsbColor != null) {
      const parts = hsbColor.split(',').map(Number);
      if (parts.length === 3) {
        const [h, s] = parts;
        if (this.hasCapability('light_hue')) {
          this.setCapabilityValueIfChanged('light_hue', h / 360);
        }
        if (this.hasCapability('light_saturation')) {
          this.setCapabilityValueIfChanged('light_saturation', s / 100);
        }
      }
    }

    // Determine light_mode from state
    if (this.hasCapability('light_mode')) {
      const color = data['Color'] as string | undefined;
      if (color != null) {
        // If first 6 hex digits are "000000", it's in CT/white mode
        const rgbPart = color.slice(0, 6);
        const mode = rgbPart === '000000' ? 'temperature' : 'color';
        this.setCapabilityValueIfChanged('light_mode', mode);
      }
    }

    const settingsUpdate: Record<string, unknown> = {};
    if (typeof data['Fade'] === 'string') {
      const fade = data['Fade'] === 'ON';
      if (settings.fade !== fade) settingsUpdate.fade = fade;
    }
    if (typeof data['Speed'] === 'number') {
      if (settings.speed !== data['Speed']) settingsUpdate.speed = data['Speed'];
    }
    if (Object.keys(settingsUpdate).length > 0) {
      this.setSettings(settingsUpdate).catch(this.error);
    }
  }
}

module.exports = TasmotaLightDevice;
