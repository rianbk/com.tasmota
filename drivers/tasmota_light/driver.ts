import TasmotaDriverBase, { type TasmotaPairDevice } from '../TasmotaDriverBase.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';

export default class TasmotaLightDriver extends TasmotaDriverBase {
  protected filterDevice(config: TasmotaDiscoveryPayload): TasmotaPairDevice | TasmotaPairDevice[] | null {
    if (!config.hasLight()) return null;

    // Several on/off relay lights (SetOption30): one Homey device per relay (#81).
    // Relay 1 keeps the MAC as its id, so a device paired before this is still
    // relay 1 and isn't offered again.
    const relayLights = config.relayLightIndices;
    if (relayLights.length > 1) {
      return relayLights.map((relayIndex) => ({
        name: config.friendlyNames[relayIndex - 1] || `${config.deviceName} CH${relayIndex}`,
        data: { id: relayIndex === 1 ? config.mac : `${config.mac}_relay${relayIndex}` },
        capabilities: config.getLightCapabilities(),
        settings: {
          ...config.getBaseSettings(),
          lt_st: config.lightSubtype,
          relay_index: relayIndex,
        },
      }));
    }

    return {
      // An iFan also pairs as a Fan device under the same name (#80)
      name: config.isIfan ? `${config.displayName} Light` : config.displayName,
      data: { id: config.mac },
      capabilities: config.getLightCapabilities(),
      settings: {
        ...config.getBaseSettings(),
        lt_st: config.lightSubtype,
        ct_min: config.ctRange.min,
        ct_max: config.ctRange.max,
      },
    };
  }
}

module.exports = TasmotaLightDriver;
