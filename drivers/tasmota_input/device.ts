import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import type TasmotaMqttApp from '../../app.js';
import { INPUT_CAPABILITIES, PIR_SWITCH_MODES, type InputType } from '../../lib/TasmotaDiscoveryPayload.js';

/** How long a PIR input (SwitchMode 13, 14) shows motion: Tasmota reports only ON (as Home Assistant) */
export const PIR_OFF_DELAY_MS = 1000;

const ALARMS = Object.values(INPUT_CAPABILITIES);

/**
 * A Tasmota switch input as a contact, motion or generic sensor (#130). Its state comes from the
 * input's actions (`{"Switch1":{"Action":"ON"}}`) and SENSOR telemetry (`"Switch1":"ON"`), as
 * TasmotaDeviceBase decodes them. The `input_type` setting picks the capability.
 */
export default class TasmotaInputDevice extends TasmotaDeviceBase {
  private offTimer?: NodeJS.Timeout;

  async onInit(): Promise<void> {
    await super.onInit();
    await this.applyType(this.getSetting('input_type') as InputType);
  }

  private get input(): string {
    return `switch${Number(this.getSetting('input_index')) || 1}`;
  }

  private mode(): number | undefined {
    const config = (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string)?.config;
    return config?.switchInputs.find((s) => `switch${s.index}` === this.input)?.mode;
  }

  private alarm(): string | undefined {
    return this.getCapabilities().find((cap) => ALARMS.includes(cap));
  }

  protected override onSwitchState(input: string, on: boolean, fromTelemetry: boolean): void {
    const alarm = this.alarm();
    if (input !== this.input || !alarm) return;
    const mode = this.mode();
    if (mode === undefined || !PIR_SWITCH_MODES.includes(mode)) {
      this.setCapabilityValueIfChanged(alarm, on);
      return;
    }
    // A PIR's telemetry state is its pin, not the motion Tasmota reported
    if (fromTelemetry || !on) return;
    this.setCapabilityValueIfChanged(alarm, true);
    if (this.offTimer) this.homey.clearTimeout(this.offTimer);
    this.offTimer = this.homey.setTimeout(() => {
      this.offTimer = undefined;
      const current = this.alarm();
      if (current) this.setCapabilityValueIfChanged(current, false);
    }, PIR_OFF_DELAY_MS);
  }

  // The input's own capability has Homey's Flow cards ("The door opened")
  // eslint-disable-next-line class-methods-use-this
  protected override runsInputCards(): boolean {
    return false;
  }

  /** Show the input as the capability for its type, keeping its state */
  private async applyType(type: InputType): Promise<void> {
    const target = INPUT_CAPABILITIES[type] ?? INPUT_CAPABILITIES.generic;
    const previous = this.alarm();
    if (previous === target) return;
    const value = previous ? this.getCapabilityValue(previous) : null;
    await this.addCapability(target);
    for (const cap of ALARMS) if (cap !== target && this.hasCapability(cap)) await this.removeCapability(cap);
    if (typeof value === 'boolean') await this.setCapabilityValue(target, value);
    this.log(`Shown as ${type} (${target})`);
  }

  async onSettings(event: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<void> {
    await super.onSettings(event);
    if (event.changedKeys.includes('input_type')) await this.applyType(event.newSettings.input_type as InputType);
  }

  private clearTimer(): void {
    if (this.offTimer) this.homey.clearTimeout(this.offTimer);
    this.offTimer = undefined;
  }

  async onUninit(): Promise<void> {
    this.clearTimer();
    await super.onUninit();
  }

  onDeleted(): void {
    this.clearTimer();
    super.onDeleted();
  }
}

module.exports = TasmotaInputDevice;
