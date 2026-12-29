import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import { type TasmotaDiscoveryPayload, DURATION_CAPABILITIES } from '../../lib/TasmotaDiscoveryPayload.js';
import type TasmotaMqttApp from '../../app.js';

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

    this.registerMultipleCapabilityListener(lightCaps, async (values, options) => {
      const onoff = values.onoff ?? this.getCapabilityValue('onoff');
      // A Flow that turns the light on and dims it to 0 conflicts: onoff leads,
      // so turn on and disregard the dim value (Homey lights best practice, #90)
      const dimIgnored = values.onoff === true && values.dim === 0;
      // A Flow card's duration ("in 5 seconds", #136): a one-off fade before each change
      const speed = this.fadeSpeed(values, options, dimIgnored);
      const send = (command: string, payload: string) => {
        if (speed !== null) this.sendCommand('Speed2', String(speed));
        this.sendCommand(command, payload);
      };

      // onoff takes precedence
      if ('onoff' in values) {
        if (!values.onoff) {
          send(this.powerCommand, 'OFF');
          return;
        }
        send(this.powerCommand, 'ON');
      }

      // If device is off and only color/temp/mode changed (no onoff/dim), don't turn on
      if (!onoff && !('onoff' in values) && !('dim' in values)) {
        return;
      }

      // dim to 0 = off, dim from 0 = on
      if (dimIgnored) {
        // Homey stores dim 0 when this listener returns, though the light is on.
        // Ask for the real level once it has: the reply resets the slider.
        this.homey.setTimeout(() => this.sendCommand(this.dimmerKey, ''), 1000);
      } else if ('dim' in values) {
        if (values.dim === 0) {
          send(this.powerCommand, 'OFF');
          return;
        }
        if (!onoff) {
          send(this.powerCommand, 'ON');
        }
        send(this.dimmerKey, String(Math.round(values.dim * 100)));
      }

      // CT
      if ('light_temperature' in values) {
        const settings = this.getSettings();
        const ctMin = settings.ct_min as number ?? 153;
        const ctMax = settings.ct_max as number ?? 500;
        const ct = Math.round(ctMin + values.light_temperature * (ctMax - ctMin));
        send('CT', String(ct));
      }

      // HSBColor
      if ('light_hue' in values || 'light_saturation' in values) {
        const hue = values.light_hue ?? this.getCapabilityValue('light_hue') ?? 0;
        const sat = values.light_saturation ?? this.getCapabilityValue('light_saturation') ?? 0;
        const d = (dimIgnored ? undefined : values.dim) ?? this.getCapabilityValue('dim') ?? 1;
        send('HSBColor', `${Math.round(hue * 360)},${Math.round(sat * 100)},${Math.round(d * 100)}`);
      }

      // light_mode: no command needed — mode is implicit from the last CT or HSBColor sent
    }, 500);
  }

  /**
   * The `Speed2` for a Flow card's duration, or null without one (#136). Tasmota's Speed is in half
   * seconds for a 0 to 100% fade, so it's scaled to the brightness change, as Home Assistant does
   * (hatasmota/light.py); with SetOption117 it's the time of any fade. 1 to 40 (20 s for a full
   * fade); 0, no fade, for a duration of 0. A colour or temperature change counts as a full one.
   */
  private fadeSpeed(values: Record<string, unknown>, options: Record<string, { duration?: unknown } | undefined> | undefined, dimIgnored: boolean): number | null {
    const durations = Object.values(options ?? {}).map((o) => o?.duration).filter((d): d is number => typeof d === 'number');
    const config = this.discoveryConfig();
    if (durations.length === 0 || !config?.fadesOnRequest) return null;
    const duration = Math.max(...durations);
    if (duration <= 0) return 0;
    const halfSeconds = duration / 500;
    if (config.fadeFixedDuration) return Math.min(40, Math.max(1, Math.round(halfSeconds)));
    const level = (this.getCapabilityValue('dim') as number | null) ?? 1;
    const from = this.getCapabilityValue('onoff') ? level : 0;
    let to = values.onoff === false ? 0 : level;
    if (values.onoff !== false && typeof values.dim === 'number' && !dimIgnored) to = values.dim;
    if (values.onoff === undefined && values.dim === undefined && !this.getCapabilityValue('onoff')) to = 0;
    const change = Math.abs(to - from) >= 0.01 ? Math.abs(to - from) : 1;
    return Math.min(40, Math.max(1, Math.round(halfSeconds / change)));
  }

  private discoveryConfig(): TasmotaDiscoveryPayload | undefined {
    return (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string)?.config;
  }

  /**
   * Give the light capabilities a duration on their Flow cards when the light can fade (#136),
   * for lights paired before; take it away if it no longer can (older firmware).
   */
  private async applyDurations(config: TasmotaDiscoveryPayload): Promise<void> {
    for (const cap of DURATION_CAPABILITIES) {
      if (!this.hasCapability(cap)) continue;
      let options: Record<string, unknown> = {};
      try {
        options = this.getCapabilityOptions(cap) ?? {};
      } catch {
        // No options set yet: Homey throws "Invalid Capability"
      }
      if (Boolean(options.duration) === config.fadesOnRequest) continue;
      const { duration: _duration, ...rest } = options;
      await this.setCapabilityOptions(cap, config.fadesOnRequest ? { ...rest, duration: true } : rest);
    }
  }

  /**
   * A PWM light paired before #86 on a device with relays has no relay_index,
   * so it sent Power (relay 1). Pick up the light's output from discovery.
   */
  protected async onDiscovery(config: TasmotaDiscoveryPayload): Promise<void> {
    await this.applyDurations(config);
    await this.applyLightPart(config);
    const index = config.lightPowerIndex;
    if (this.relayIndex !== null || this.getSetting('lt_st') === 0 || index === null || index === 1) return;
    this.log(`Light is power output ${index}: sending Power${index}`);
    await this.setSettings({ relay_index: index });
  }

  /**
   * Which part of an unlinked light this is (#133): `rgb` or `white`, null for a whole light.
   * A light paired before #133 on an unlinked light switched the first output, the RGB part, so
   * it becomes that; it keeps its temperature capability, which still works through `CT`.
   * Linked again, the RGB light is a whole light again.
   */
  private async applyLightPart(config: TasmotaDiscoveryPayload): Promise<void> {
    const part = this.getSetting('light_part');
    if (part === 'white' || this.getSetting('lt_st') === 0) return;
    if (config.unlinkedLight && part !== 'rgb') {
      this.log('Colour and white are unlinked: this is the RGB light');
      await this.setSettings({ light_part: 'rgb' });
    } else if (!config.unlinkedLight && part === 'rgb') {
      this.log('Colour and white are linked again: this is the whole light');
      await this.setSettings({ light_part: null });
    }
  }

  /**
   * Colour or white, from a light state. A linked RGBW or RGBCW light is one or the other, and
   * reports `White` 0 in colour (ResponseLightState, xdrv_04_light.ino), as Home Assistant reads
   * it. The RGB part of an unlinked light (#133) runs alongside its white, so it, and firmware
   * without `White`, go by whether `Color`'s RGB channels are off. `Color` is hex ("FF8000") or,
   * with SetOption17, decimal ("255,128,0").
   */
  private lightMode(data: Record<string, unknown>): 'color' | 'temperature' | undefined {
    const white = data['White'];
    if (typeof white === 'number' && this.getSetting('light_part') !== 'rgb') return white > 0 ? 'temperature' : 'color';
    const color = data['Color'];
    if (typeof color !== 'string') return undefined;
    const rgb = color.includes(',')
      ? color.split(',').slice(0, 3).map(Number)
      : [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16));
    if (rgb.length < 3 || rgb.some((c) => Number.isNaN(c))) return undefined;
    return rgb.every((c) => c === 0) ? 'temperature' : 'color';
  }

  /** `Dimmer1` and `Dimmer2` for the RGB and white parts of an unlinked light (#133), else `Dimmer` */
  private get dimmerKey(): string {
    const part = this.getSetting('light_part');
    if (part === 'rgb') return 'Dimmer1';
    if (part === 'white') return 'Dimmer2';
    return 'Dimmer';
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
    const on = this.isOnText(power);
    if (on !== undefined) this.setCapabilityValueIfChanged('onoff', on);

    // Dimmer (Dimmer1 or Dimmer2 for a part of an unlinked light, #133)
    const dimmer = data[this.dimmerKey] as number | undefined;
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

    if (this.hasCapability('light_mode')) {
      const mode = this.lightMode(data);
      if (mode) this.setCapabilityValueIfChanged('light_mode', mode);
    }

    const settingsUpdate: Record<string, unknown> = {};
    const fade = this.isOnText(data['Fade']);
    if (fade !== undefined && settings.fade !== fade) settingsUpdate.fade = fade;
    if (typeof data['Speed'] === 'number') {
      if (settings.speed !== data['Speed']) settingsUpdate.speed = data['Speed'];
    }
    if (Object.keys(settingsUpdate).length > 0) {
      this.setSettings(settingsUpdate).catch(this.error);
    }
  }
}

module.exports = TasmotaLightDevice;
