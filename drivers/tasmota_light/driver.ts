import TasmotaDriverBase, { type TasmotaPairDevice } from '../TasmotaDriverBase.js';
import type { TasmotaDiscoveryPayload } from '../../lib/TasmotaDiscoveryPayload.js';

export default class TasmotaLightDriver extends TasmotaDriverBase {
  protected filterDevice(config: TasmotaDiscoveryPayload): TasmotaPairDevice | TasmotaPairDevice[] | null {
    if (!config.hasLight()) return null;

    // On/off relay lights (SetOption30): one Homey device per relay (#81).
    // Without a PWM light, relay 1 keeps the MAC as its id, so a device paired
    // before #81 is still relay 1 and isn't offered again.
    const relayLights = config.relayLightIndices;
    const pwmIndex = config.lightPowerIndex;
    const relayLight = (relayIndex: number): TasmotaPairDevice => ({
      name: config.friendlyNames[relayIndex - 1] || `${config.deviceName} CH${relayIndex}`,
      data: { id: relayIndex === 1 && pwmIndex === null ? config.mac : `${config.mac}_relay${relayIndex}` },
      capabilities: config.getRelayLightCapabilities(),
      settings: {
        ...config.getBaseSettings(),
        lt_st: 0,
        relay_index: relayIndex,
      },
    });
    if (pwmIndex === null && relayLights.length > 1) return relayLights.map(relayLight);

    // The PWM light (or a single relay light) keeps the MAC as its id. With
    // relays before it, it is Power<n>, not Power (#86).
    const lightName = pwmIndex !== null && pwmIndex > 1 ? config.friendlyNames[pwmIndex - 1] : undefined;
    const capabilities = config.getLightCapabilities();
    const durations = config.durationOptions(capabilities);
    const light: TasmotaPairDevice = {
      // An iFan also pairs as a Fan device under the same name (#80)
      name: lightName || (config.isIfan ? `${config.displayName} Light` : config.displayName),
      data: { id: config.mac },
      capabilities,
      ...(Object.keys(durations).length > 0 ? { capabilitiesOptions: durations } : {}),
      settings: {
        ...config.getBaseSettings(),
        lt_st: config.lightSubtype,
        ct_min: config.ctRange.min,
        ct_max: config.ctRange.max,
        ...(pwmIndex !== null && pwmIndex > 1 ? { relay_index: pwmIndex } : {}),
      },
    };
    return pwmIndex === null ? light : [light, ...relayLights.map(relayLight)];
  }
}

module.exports = TasmotaLightDriver;
