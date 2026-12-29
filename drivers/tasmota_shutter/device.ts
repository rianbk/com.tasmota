import TasmotaDeviceBase from '../TasmotaDeviceBase.js';
import type TasmotaMqttApp from '../../app.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';
import { shutterIndex } from './driver.js';

const TILT = 'windowcoverings_tilt_set';

/**
 * Tasmota shutter/blind device: position, direction and, when Tasmota has tilt set up, tilt.
 * With `ShutterInvert 1` Tasmota reports and takes positions as 100 for closed, so they're flipped
 * both ways; the direction isn't (xdrv_27_shutter.ino). Tilt is in Tasmota's range from `sht`,
 * often -90 to 90, mapped to Homey's 0 to 1 (#134). A device with several shutters has one Homey
 * device per shutter, `shutter_index` (#135): commands carry the index (`ShutterPosition2`) and
 * Tasmota reports each as `Shutter<n>`; shutter 1 sends them unindexed, as it did before.
 */
export default class TasmotaShutterDevice extends TasmotaDeviceBase {
  private tiltListening = false;

  async onInit(): Promise<void> {
    await super.onInit();

    this.registerCapabilityListener('windowcoverings_set', async (value: number) => {
      // Homey: 0=closed, 1=open; Tasmota: 0=closed, 100=open (100=closed with ShutterInvert)
      const percent = Math.round(value * 100);
      this.sendCommand(this.command('ShutterPosition'), String(this.inverted() ? 100 - percent : percent));
    });

    this.registerCapabilityListener('windowcoverings_state', async (value: string) => {
      if (value === 'up') this.sendCommand(this.command('ShutterOpen'), '');
      else if (value === 'down') this.sendCommand(this.command('ShutterClose'), '');
      else this.sendCommand(this.command('ShutterStop'), '');
    });

    this.listenToTilt();
  }

  private config(): TasmotaDiscoveryPayload | undefined {
    return (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string)?.config;
  }

  /** This device's shutter, from 1 */
  private get index(): number {
    return shutterIndex(this.getSettings());
  }

  /** A shutter command for this shutter: unindexed for shutter 1, `ShutterPosition2` for shutter 2 */
  private command(name: string): string {
    return this.index === 1 ? name : `${name}${this.index}`;
  }

  private inverted(): boolean {
    return this.config()?.shutterInverted(this.index - 1) ?? false;
  }

  private tiltRange(config = this.config()): { min: number; max: number } | null {
    return config?.shutterTilt(this.index - 1) ?? null;
  }

  private listenToTilt(): void {
    if (this.tiltListening || !this.hasCapability(TILT)) return;
    this.tiltListening = true;
    this.registerCapabilityListener(TILT, async (value: number) => {
      const tilt = this.tiltRange();
      if (!tilt) return;
      this.sendCommand(this.command('ShutterTilt'), String(Math.round(tilt.min + value * (tilt.max - tilt.min))));
    });
  }

  /**
   * Tilt only when Tasmota has it set up. Shutters paired before #134 got the slider whenever
   * discovery had `sht`, which it always has, so it's removed there: Tasmota clamps tilt to a
   * 0 to 0 range, so the slider and its Flow cards did nothing. Added if tilt is set up later.
   */
  protected override async onDiscovery(config: TasmotaDiscoveryPayload): Promise<void> {
    const supported = this.tiltRange(config) !== null;
    if (supported === this.hasCapability(TILT)) return;
    if (supported) {
      this.log('Tilt is set up in Tasmota, adding it');
      await this.addCapability(TILT);
      this.listenToTilt();
    } else {
      this.log('Tilt is not set up in Tasmota, removing it');
      await this.removeCapability(TILT);
    }
  }

  protected override onTasmotaState(data: Record<string, unknown>): void {
    super.onTasmotaState(data);
    this.onShutter(data);
  }

  /** Tasmota reports the position in SENSOR telemetry, not in STATE (#134) */
  protected override onTasmotaSensor(data: Record<string, unknown>): void {
    super.onTasmotaSensor(data);
    this.onShutter(data);
  }

  /** `{"Shutter1":{"Position":90,"Direction":0,"Target":100,"Tilt":0}}` from RESULT or SENSOR */
  private onShutter(data: Record<string, unknown>): void {
    const shutter = data[`Shutter${this.index}`] as Record<string, unknown> | undefined;
    if (!shutter || typeof shutter !== 'object') return;

    if (typeof shutter['Position'] === 'number') {
      const percent = this.inverted() ? 100 - shutter['Position'] : shutter['Position'];
      this.setCapabilityValueIfChanged('windowcoverings_set', percent / 100);
    }

    if (typeof shutter['Direction'] === 'number') {
      const dir = shutter['Direction'] as number;
      let state = 'idle';
      if (dir > 0) state = 'up';
      else if (dir < 0) state = 'down';
      this.setCapabilityValueIfChanged('windowcoverings_state', state);
    }

    const tilt = this.tiltRange();
    if (typeof shutter['Tilt'] === 'number' && tilt && this.hasCapability(TILT)) {
      const value = (shutter['Tilt'] - tilt.min) / (tilt.max - tilt.min);
      this.setCapabilityValueIfChanged(TILT, Math.max(0, Math.min(1, value)));
    }
  }
}

module.exports = TasmotaShutterDevice;
