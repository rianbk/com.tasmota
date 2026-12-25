import TasmotaDeviceBase from '../TasmotaDeviceBase.js';

/**
 * Tasmota sensor device: a device with no relays or lights.
 * Its readings (temperature, humidity, pressure, light level, CO2, particulates,
 * UV index, distance) are handled by the base class, as for the relay that shows
 * a relay device's readings (#115).
 */
export default class TasmotaSensorDevice extends TasmotaDeviceBase {}

module.exports = TasmotaSensorDevice;
