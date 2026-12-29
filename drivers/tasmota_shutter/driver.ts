import TasmotaDriverBase, { type TasmotaPairDevice } from '../TasmotaDriverBase.js';
import type TasmotaMqttApp from '../../app.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';

/** The shutter (from 1) a device with these settings controls: shutters paired before #135 have no index */
export function shutterIndex(settings: Record<string, unknown>): number {
  const index = settings.shutter_index;
  return typeof index === 'number' && index >= 1 ? index : 1;
}

export default class TasmotaShutterDriver extends TasmotaDriverBase {
  /** `shutter` for shutter 1, the output that shows the sensor readings (#115), `shutter<n>` for the others */
  // eslint-disable-next-line class-methods-use-this
  override outputsOf(settings: Record<string, unknown>): string[] {
    const index = shutterIndex(settings);
    return [index === 1 ? 'shutter' : `shutter${index}`];
  }

  /** One device per shutter (#135); shutter 1 keeps the MAC as its id, so shutters paired earlier stay shutter 1 */
  protected filterDevice(config: TasmotaDiscoveryPayload): TasmotaPairDevice | TasmotaPairDevice[] | null {
    if (!config.hasShutter()) return null;
    const sensors = (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(config.mac)?.sensors;
    const count = config.shutterCount;
    const devices: TasmotaPairDevice[] = [];
    for (let n = 1; n <= count; n++) {
      devices.push({
        // A shutter's first relay names it (relays 1, 3, 5, ...)
        name: count > 1 ? config.friendlyNames[2 * (n - 1)] || `${config.deviceName} Shutter ${n}` : config.displayName,
        data: { id: n === 1 ? config.mac : `${config.mac}_shutter${n}` },
        capabilities: config.getShutterCapabilities(sensors, n - 1),
        settings: { ...config.getBaseSettings(), shutter_index: n },
      });
    }
    return devices.length === 1 ? devices[0] : devices;
  }
}

module.exports = TasmotaShutterDriver;
