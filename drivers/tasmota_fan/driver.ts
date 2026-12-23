import TasmotaDriverBase, { type TasmotaPairDevice } from '../TasmotaDriverBase.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';
import type TasmotaFanDevice from './device.js';

export default class TasmotaFanDriver extends TasmotaDriverBase {
  async onInit(): Promise<void> {
    await super.onInit();
    this.homey.flow.getActionCard('set_fan_preset')
      .registerRunListener(async (args: { device: TasmotaFanDevice; speed: string }) => {
        await args.device.setFanPreset(args.speed);
      });
  }

  // eslint-disable-next-line class-methods-use-this
  override outputsOf(): string[] {
    return ['fan'];
  }

  protected filterDevice(config: TasmotaDiscoveryPayload): TasmotaPairDevice | null {
    if (!config.isIfan) return null;

    return {
      name: config.displayName,
      data: { id: config.mac },
      capabilities: config.getFanCapabilities(),
      settings: config.getBaseSettings(),
    };
  }
}

module.exports = TasmotaFanDriver;
