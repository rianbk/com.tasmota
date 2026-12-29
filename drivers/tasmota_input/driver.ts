import TasmotaDriverBase, { type TasmotaPairDevice } from '../TasmotaDriverBase.js';
import {
  TasmotaDiscoveryPayload, SENSOR_SWITCH_MODES, INPUT_CAPABILITIES, guessInputType, switchLabel,
} from '../../lib/TasmotaDiscoveryPayload.js';

/**
 * Tasmota switch inputs as sensor devices (#130): a door contact or motion sensor wired to a
 * switch input, reported with SetOption114. Each input is its own device, so it can be in its own
 * zone and Homey treats it as any contact or motion sensor. Only SwitchModes whose state is
 * reported as it changes are offered (`SENSOR_SWITCH_MODES`).
 */
export default class TasmotaInputDriver extends TasmotaDriverBase {
  // eslint-disable-next-line class-methods-use-this
  override outputsOf(settings: Record<string, unknown>): string[] {
    return [`Switch${Number(settings.input_index) || 1}`];
  }

  // eslint-disable-next-line class-methods-use-this
  protected filterDevice(config: TasmotaDiscoveryPayload): TasmotaPairDevice[] {
    return config.switchInputs
      .filter((input) => SENSOR_SWITCH_MODES.includes(input.mode))
      .map((input) => {
        const type = guessInputType(input.name, input.mode);
        return {
          name: `${config.displayName} ${switchLabel(input)}`,
          data: { id: `${config.mac}_switch${input.index}` },
          capabilities: [INPUT_CAPABILITIES[type]],
          settings: { ...config.getBaseSettings(), input_index: String(input.index), input_type: type },
        };
      });
  }
}

module.exports = TasmotaInputDriver;
