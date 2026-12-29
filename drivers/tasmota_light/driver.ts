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
    // Colour and white unlinked: an RGB light and a white light, on consecutive outputs (#133)
    const unlinked = config.unlinkedLight;
    const capabilities = unlinked ? config.getLightPartCapabilities('rgb') : config.getLightCapabilities();
    const withDurations = (caps: string[]) => {
      const durations = config.durationOptions(caps);
      return Object.keys(durations).length > 0 ? { capabilitiesOptions: durations } : {};
    };
    const lightSettings = {
      ...config.getBaseSettings(),
      lt_st: config.lightSubtype,
      ct_min: config.ctRange.min,
      ct_max: config.ctRange.max,
    };
    const name = lightName || (config.isIfan ? `${config.displayName} Light` : config.displayName);
    const light: TasmotaPairDevice = {
      // An iFan also pairs as a Fan device under the same name (#80)
      name,
      data: { id: config.mac },
      capabilities,
      ...withDurations(capabilities),
      settings: {
        ...lightSettings,
        ...(pwmIndex !== null && pwmIndex > 1 ? { relay_index: pwmIndex } : {}),
        ...(unlinked ? { light_part: 'rgb' } : {}),
      },
    };
    const parts = [light];
    if (unlinked && pwmIndex !== null) {
      const whiteCaps = config.getLightPartCapabilities('white');
      // Its own friendly name, unless it's Tasmota's default ("Tasmota2")
      const ownName = config.friendlyNames[pwmIndex];
      parts.push({
        name: ownName && !/^Tasmota\d*$/.test(ownName) ? ownName : `${name} White`,
        data: { id: `${config.mac}_white` },
        capabilities: whiteCaps,
        ...withDurations(whiteCaps),
        settings: { ...lightSettings, relay_index: pwmIndex + 1, light_part: 'white' },
      });
    }
    return pwmIndex === null ? light : [...parts, ...relayLights.map(relayLight)];
  }
}

module.exports = TasmotaLightDriver;
