import TasmotaDriverBase, { type TasmotaPairDevice } from '../TasmotaDriverBase.js';
import type TasmotaMqttApp from '../../app.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';

export default class TasmotaShutterDriver extends TasmotaDriverBase {
  // eslint-disable-next-line class-methods-use-this
  override outputsOf(): string[] {
    return ['shutter'];
  }

  protected filterDevice(config: TasmotaDiscoveryPayload): TasmotaPairDevice | null {
    if (!config.hasShutter()) return null;

    return {
      name: config.displayName,
      data: { id: config.mac },
      // The shutter shows the device's sensor readings (#115)
      capabilities: config.getShutterCapabilities((this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(config.mac)?.sensors),
      settings: config.getBaseSettings(),
    };
  }
}

module.exports = TasmotaShutterDriver;
