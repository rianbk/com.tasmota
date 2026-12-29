import {
  type TopicParts, buildTopic,
} from './TopicBuilder.js';

/** Light subtype values */
export const LIGHT_DIMMER = 1;
export const LIGHT_CW = 2;
export const LIGHT_RGB = 3;
export const LIGHT_RGBW = 4;
export const LIGHT_RGBCW = 5;

/** WiFi monitoring capabilities shared by all device types */
const WIFI_CAPABILITIES = ['measure_signal_strength', 'measure_wifi_percent'];
const POWER_CAPABILITIES = ['measure_power', 'meter_power'];
/** ENERGY readings with a Homey system capability, beyond power (#103) */
const ENERGY_READINGS: ReadonlyArray<[key: string, capability: string]> = [
  ['Voltage', 'measure_voltage'],
  ['Current', 'measure_current'],
  ['Frequency', 'measure_frequency'], // Hz, usually one value for all channels
];

/** Energy sent back to the grid (solar, battery), shown beside meter_power for Homey Energy */
export const EXPORT_CAPABILITY = 'meter_power.exported';
export const EXPORT_TITLE = { en: 'Energy exported' };

/**
 * Sensor readings with a Homey system capability (#104): Tasmota JSON key (tasmota/include/i18n.h),
 * capability, and the factor from Tasmota's unit to Homey's. Readings are nested under the
 * sensor's name: {"SCD30":{"CarbonDioxide":612,...}}.
 */
export const SENSOR_READINGS: ReadonlyArray<{ key: string; capability: string; title: string; factor?: number }> = [
  { key: 'Temperature', capability: 'measure_temperature', title: 'Temperature' },
  { key: 'Humidity', capability: 'measure_humidity', title: 'Humidity' },
  { key: 'Pressure', capability: 'measure_pressure', title: 'Pressure' },
  { key: 'Illuminance', capability: 'measure_luminance', title: 'Light level' }, // lx (TSL2561, MAX44009, ...)
  { key: 'CarbonDioxide', capability: 'measure_co2', title: 'CO2' }, // ppm (SCD30, SCD40, MH-Z19, ...)
  { key: 'PM1', capability: 'measure_pm1', title: 'PM1' }, // μg/m³ (PMS5003, SPS30, ...)
  { key: 'PM2.5', capability: 'measure_pm25', title: 'PM2.5' }, // μg/m³ (PMS5003, SDS011, SPS30, ...)
  { key: 'PM10', capability: 'measure_pm10', title: 'PM10' }, // μg/m³
  { key: 'UvIndex', capability: 'measure_ultraviolet', title: 'UV index' }, // UV index (VEML6070, VEML6075)
  {
    key: 'Distance', capability: 'measure_distance', title: 'Distance', factor: 0.01,
  }, // cm (SR04, VL53L0X) to m
  { key: 'Moisture', capability: 'measure_moisture', title: 'Moisture' }, // % (soil sensors, Mi Flora)
  {
    key: 'Weight', capability: 'measure_weight', title: 'Weight', factor: 1000,
  }, // kg (HX711 load cell) to g
];

/**
 * Readings a sensor reports in another unit than its key suggests: the Chirp soil sensor's
 * Moisture is its raw capacitance reading, not % (xsns_48_chirp.ino), unlike seesaw and Mi.
 */
const RAW_READINGS: ReadonlyArray<{ sensor: RegExp; key: string }> = [
  { sensor: /^CHIRP\d*$/, key: 'Moisture' },
];

const isRawReading = (name: string, key: string) => RAW_READINGS.some((r) => r.key === key && r.sensor.test(name));

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * A sensor's lasting identity on a device (#122). Tasmota numbers several DS18B20s in order of
 * their serial (DS18B20-1, DS18B20-2, xsns_05_ds18x20.ino), so adding one can renumber the rest;
 * each reports its serial as `Id`, which doesn't change: DS18B20-2 with Id 0316A2795B5C is
 * `ds18b20_0316a2795b5c`. A sensor without an `Id` (BME280, SHT3X) has a fixed name: `bme280`.
 */
export function sensorKey(name: string, sensor: Record<string, unknown>): string {
  const id = typeof sensor.Id === 'string' && sensor.Id !== '' ? sensor.Id : undefined;
  return id ? `${slug(name.replace(/[-_]\d+$/, ''))}_${slug(id)}` : slug(name);
}

/** The sub-capability for a sensor's reading: measure_temperature.ds18b20_0316a2795b5c (#122) */
export function readingSubCapability(capability: string, key: string): string {
  return `${capability}.${key}`;
}

/** Which sensor (by `sensorKey()`) shows each plain reading capability on a device (#122) */
export type ReadingOwners = Record<string, string>;

/** The device store key for its ReadingOwners */
export const READING_OWNERS = 'reading_sensors';

/** A reading capability without its sub-capability suffix */
export function readingBase(capability: string): string {
  return capability.split('.')[0];
}

/**
 * hPa per unit of the pressure units Tasmota can report (`PressureUnit`): mmHg with SetOption24,
 * inHg with SetOption24 and SetOption139. Inverse of ConvertPressure (tasmota_support/support.ino).
 * An unknown unit is taken as hPa.
 */
const HPA_PER_PRESSURE_UNIT: Record<string, number> = { mmhg: 1 / 0.7500637, inhg: 1 / 0.0295299 };

/** Relay type values */
export const RELAY_NONE = 0;
export const RELAY_RELAY = 1;
export const RELAY_LIGHT = 2;
export const RELAY_SHUTTER = 3;

/** Objects in a SENSOR message that aren't sensors with readings (#115) */
const NOT_SENSORS = new Set(['ENERGY', 'ESP32']);

export interface TasmotaConfigRaw {
  dn: string; // Device name
  fn: string[]; // Friendly names
  t: string; // MQTT topic
  ft: string; // Full topic template
  tp: [string, string, string]; // Prefixes [cmnd, stat, tele]
  mac: string; // MAC address
  ip: string; // IP address
  hn?: string; // Hostname
  md: string; // Model name
  sw: string; // Firmware version
  rl: number[]; // Relay types
  lt_st?: number; /* eslint-disable-line camelcase */ // Light subtype
  lk?: number; // Link RGB+CT
  if?: number; // iFan flag
  ty?: number; // TuyaMCU (9.1+)
  so?: Record<string, number>; // SetOptions
  sho?: number[]; // Shutter options
  sht?: number[][]; // Shutter tilt config
  bat?: number; // Battery operated (Tasmota 13+)
  dslp?: number; // DeepSleep configured (Tasmota 13+)
  btn?: number[]; // Buttons decoupled with SetOption73: 1 per button in use
  swc?: number[]; // SwitchMode per switch input with SetOption114, else -1
  swn?: (string | null)[]; // Switch input names (SwitchText), null when not in use (9.0+)
  ofln: string; // LWT offline payload
  onln: string; // LWT online payload
  state: string[]; // State strings [OFF, ON, TOGGLE, HOLD]
  ver: number; // Protocol version
}

/** A switch input detached from the relays with SetOption114 (#124) */
export interface SwitchInput {
  index: number; // 1-based
  mode: number; // SwitchMode 0-16
  name: string; // SwitchText, the key Tasmota reports it under
}

/** A button press or switch input action: input `button<n>` or `switch<n>` (#124) */
export interface InputEvent {
  input: string;
  action: string;
}

/** Button presses Tasmota reports with SetOption73: kMultiPress, then hold (support_button_v4.ino) */
export const BUTTON_PRESSES = ['single', 'double', 'triple', 'quad', 'penta'] as const;

export type SwitchAction = 'on' | 'off' | 'toggle' | 'hold';

/**
 * The actions a switch input reports in each SwitchMode with SetOption114, from
 * support_switch_v4.ino: FOLLOW modes report ON and OFF, push and toggle modes TOGGLE, hold modes
 * HOLD (in the MULTI modes HOLD means changed twice within half a second), PUSHON only ON.
 * PUSH_IGNORE (15, 16) sends no action, only its state in SENSOR telemetry.
 */
export function switchActions(mode: number): SwitchAction[] {
  switch (mode) {
    case 1: case 2: return ['on', 'off']; // FOLLOW, FOLLOW_INV
    case 5: case 6: return ['toggle', 'hold']; // PUSHBUTTONHOLD
    case 8: return ['toggle', 'hold']; // TOGGLEMULTI
    case 9: case 10: return ['on', 'off', 'hold']; // FOLLOWMULTI
    case 13: case 14: return ['on']; // PUSHON (PIR)
    case 15: case 16: return ['on', 'off']; // PUSH_IGNORE, from SENSOR
    default: return ['toggle']; // TOGGLE, PUSHBUTTON, PUSHBUTTON_TOGGLE, PUSHHOLDMULTI
  }
}

/**
 * SwitchModes whose input has a state worth showing as a sensor device (#130): the FOLLOW modes
 * (1, 2, 9, 10) report ON and OFF as they change, PUSH_IGNORE (15, 16) reports its state in SENSOR
 * at once, and PUSHON (13, 14) reports ON for a PIR. Home Assistant also shows the pushbutton modes
 * 3 to 6, but those report only TOGGLE or HOLD, so their state would wait for the TelePeriod.
 */
export const SENSOR_SWITCH_MODES: readonly number[] = [1, 2, 9, 10, 13, 14, 15, 16];

/** PUSHON (13, 14): Tasmota reports only ON, so the sensor turns off by itself, as in Home Assistant */
export const PIR_SWITCH_MODES: readonly number[] = [13, 14];

/** How a switch input device shows its state (#130) */
export type InputType = 'contact' | 'motion' | 'generic';

export const INPUT_CAPABILITIES: Record<InputType, string> = {
  contact: 'alarm_contact',
  motion: 'alarm_motion',
  generic: 'alarm_generic',
};

/** A first guess at what a switch input is, from its SwitchMode and SwitchText name (#130) */
export function guessInputType(name: string, mode: number): InputType {
  if (PIR_SWITCH_MODES.includes(mode) || /motion|pir|presence|occupancy|movement/i.test(name)) return 'motion';
  if (/door|window|contact|reed|gate|garage|mailbox|letterbox/i.test(name)) return 'contact';
  return 'generic';
}

/** A switch input's name for people: its SwitchText, or "Switch 1" for Tasmota's default */
export function switchLabel({ index, name }: SwitchInput): string {
  return name === `Switch${index}` ? `Switch ${index}` : name;
}

export interface SensorsPayload {
  sn: Record<string, unknown>;
  ver: number;
}

/**
 * The shutter (from 1) a Tasmota Shutter device controls, from its settings: shutters paired
 * before #135 have no index. Here, not in the driver: a driver file's `module.exports` replaces
 * its named exports at run time.
 */
export function shutterIndex(settings: Record<string, unknown>): number {
  const index = settings.shutter_index;
  return typeof index === 'number' && index >= 1 ? index : 1;
}

/** Light capabilities whose Homey Flow cards can carry a duration ("in 5 seconds", #136) */
export const DURATION_CAPABILITIES = ['onoff', 'dim', 'light_temperature', 'light_hue', 'light_saturation'];

/** Whether a firmware version such as `9.3.0` or `14.4.1(tasmota)` is at least `min` */
export function firmwareAtLeast(sw: string | undefined, min: string): boolean {
  const parts = (v: string) => (v.match(/^\d+(\.\d+)*/)?.[0] ?? '0').split('.').map(Number);
  const a = parts(sw ?? '');
  const b = parts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/**
 * Parsed Tasmota discovery config with typed accessors.
 */
export class TasmotaDiscoveryPayload {
  readonly raw: TasmotaConfigRaw;

  constructor(raw: TasmotaConfigRaw) {
    this.raw = raw;
  }

  get deviceName(): string {
    return this.raw.dn;
  }

  get friendlyNames(): string[] {
    return this.raw.fn;
  }

  get topic(): string {
    return this.raw.t;
  }

  get mac(): string {
    return this.raw.mac;
  }

  get ip(): string {
    return this.raw.ip;
  }

  get model(): string {
    return this.raw.md;
  }

  get firmware(): string {
    return this.raw.sw;
  }

  get relays(): number[] {
    return this.raw.rl;
  }

  get lightSubtype(): number {
    return this.raw.lt_st ?? 0;
  }

  get isIfan(): boolean {
    return (this.raw.if ?? 0) > 0;
  }

  /**
   * Whether the light can fade over a duration a Flow asks for (#136): a PWM light, not a TuyaMCU
   * dimmer (`ty` 1, Tasmota fades those itself or not at all), with `Speed2`, a one-off fade that
   * leaves the Fade and Speed settings alone (Tasmota 9.3.0, CHANGELOG 9.2.0.4).
   */
  get fadesOnRequest(): boolean {
    return this.lightSubtype > 0 && this.raw.ty !== 1 && firmwareAtLeast(this.raw.sw, '9.3.0');
  }

  /** SetOption117: Speed is the time of every fade, not of a 0 to 100% one */
  get fadeFixedDuration(): boolean {
    return this.setOptions['117'] === 1;
  }

  /** `capabilitiesOptions` giving these capabilities a duration on their Flow cards, when the light can fade (#136) */
  durationOptions(capabilities: string[]): Record<string, { duration: true }> {
    if (!this.fadesOnRequest) return {};
    return Object.fromEntries(capabilities.filter((c) => DURATION_CAPABILITIES.includes(c)).map((c) => [c, { duration: true }]));
  }

  /**
   * Whether DeepSleep is configured (`dslp`, xdrv_12_discovery.ino). Such a device publishes
   * Offline on its LWT before every sleep, so Offline means asleep, not gone (#123).
   */
  get deepSleep(): boolean {
    return this.raw.dslp === 1;
  }

  /**
   * Whether the device runs on a battery (`bat`, Tasmota 13+). Its level is in STATE as
   * `BatteryPercentage` once set with the `BatteryPercentage` command (#141).
   */
  get battery(): boolean {
    return this.raw.bat === 1;
  }

  /**
   * Buttons that report presses instead of switching a relay (SetOption73, #124): numbers from 1.
   * Tasmota lists a button in `btn` only when it's in use and SetOption73 is on.
   */
  get buttons(): number[] {
    if (this.setOptions['73'] !== 1) return [];
    return (this.raw.btn ?? []).flatMap((used, i) => (used === 1 ? [i + 1] : []));
  }

  /**
   * SetOption13: buttons report a single press at once and nothing else, no multi-press or
   * hold (support_button_v4.ino), so only "pressed once" can run a Flow.
   */
  get singlePressOnly(): boolean {
    return this.setOptions['13'] === 1;
  }

  /**
   * Switch inputs detached from the relays (SetOption114, #124), with their SwitchMode and the
   * name Tasmota reports them under (SwitchText, `Switch<n>` by default).
   */
  get switchInputs(): SwitchInput[] {
    if (this.setOptions['114'] !== 1) return [];
    return (this.raw.swc ?? []).flatMap((mode, i) => (mode >= 0 && mode <= 16
      ? [{ index: i + 1, mode, name: this.raw.swn?.[i] ?? `Switch${i + 1}` }] : []));
  }

  /** The state texts Tasmota sends for off, on, toggle and hold (StateText1-4) */
  get stateTexts(): [string, string, string, string] {
    const [off = 'OFF', on = 'ON', toggle = 'TOGGLE', hold = 'HOLD'] = this.raw.state ?? [];
    return [off, on, toggle, hold];
  }

  /**
   * The button presses and switch input actions in a RESULT message, or a `BUTTON<n>` or
   * `SWITCH<n>` message with SetOption4 (#124). Tasmota sends `{"Button1":{"Action":"DOUBLE"}}`
   * (support_button_v4.ino) and `{"<SwitchText>":{"Action":"ON"}}` (support_switch_v4.ino).
   */
  inputEvents(data: Record<string, unknown>): InputEvent[] {
    const action = (key: string): string | undefined => {
      const value = data[key] as { Action?: unknown } | undefined;
      return typeof value?.Action === 'string' ? value.Action : undefined;
    };
    const [off, on, toggle, hold] = this.stateTexts;
    const events: InputEvent[] = [];
    for (const index of this.buttons) {
      const pressed = action(`Button${index}`);
      if (pressed === undefined) continue;
      const press = pressed === hold ? 'hold' : BUTTON_PRESSES.find((p) => p.toUpperCase() === pressed);
      if (press) events.push({ input: `button${index}`, action: press }); // CLEAR (release after hold) is left out
    }
    for (const input of this.switchInputs) {
      const done = action(input.name);
      const kind = ({
        [off]: 'off', [on]: 'on', [toggle]: 'toggle', [hold]: 'hold',
      } as Record<string, SwitchAction>)[done ?? ''];
      if (kind && switchActions(input.mode).includes(kind)) events.push({ input: `switch${input.index}`, action: kind });
    }
    return events;
  }

  get setOptions(): Record<string, number> {
    return this.raw.so ?? {};
  }

  get offlinePayload(): string {
    return this.raw.ofln;
  }

  get onlinePayload(): string {
    return this.raw.onln;
  }

  get stateStrings(): string[] {
    return this.raw.state;
  }

  get version(): number {
    return this.raw.ver;
  }

  get topicParts(): TopicParts {
    return {
      ft: this.raw.ft,
      tp: this.raw.tp,
      t: this.raw.t,
      hn: this.raw.hn,
      mac: this.raw.mac,
    };
  }

  /** Build an MQTT topic for a given prefix index and command */
  buildTopic(prefixIndex: number, command: string): string {
    return buildTopic(this.topicParts, prefixIndex, command);
  }

  /** Common settings shared by all device types during pairing */
  getBaseSettings(): Record<string, unknown> {
    return {
      t: this.raw.t,
      ft: this.raw.ft,
      tp: this.raw.tp,
      mac: this.raw.mac,
      hn: this.raw.hn ?? '',
      ip: this.raw.ip,
      model: this.raw.md,
      firmware: this.raw.sw,
      ofln: this.raw.ofln,
      onln: this.raw.onln,
    };
  }

  /**
   * Settings from this discovery message that differ from a device's current
   * settings (#57). The MAC is excluded: it identifies the device and never changes.
   * Arrays (tp) are compared by value.
   */
  changedSettings(current: Record<string, unknown>): Record<string, unknown> {
    const changes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this.getBaseSettings())) {
      if (key === 'mac' || value === undefined) continue;
      if (JSON.stringify(current[key]) !== JSON.stringify(value)) changes[key] = value;
    }
    return changes;
  }

  /** Whether a set of setting changes affects the device's MQTT topics. */
  static changesTopic(changes: Record<string, unknown>): boolean {
    return ['t', 'ft', 'tp', 'hn'].some((key) => key in changes);
  }

  /** Display name: first friendly name or device name */
  get displayName(): string {
    return this.raw.fn[0] || this.raw.dn;
  }

  /** Whether relay at given index is a light (type 2, or type 1 with so.30 set) */
  isLight(relayIndex: number = 0): boolean {
    const rl = this.relays[relayIndex];
    if (rl === RELAY_LIGHT) return true;
    if (rl === RELAY_RELAY && this.setOptions['30'] === 1) return true;
    return false;
  }

  /** Whether any relay is a light */
  hasLight(): boolean {
    return this.relays.some((_, i) => this.isLight(i));
  }

  /**
   * 1-based power output of the PWM light (lt_st > 0), or null without one (#86).
   * Tasmota adds the light after the relays (`Light.device = devices_present`,
   * xdrv_04_light.ino), so it is the last output; an unlinked RGBW/RGBCW light
   * (SetOption37, lk 0) takes the last two and is addressed by the first.
   * Unindexed `Power` is `Power1`, so with relays the light needs `Power<n>`.
   */
  get lightPowerIndex(): number | null {
    if (this.lightSubtype === 0) return null;
    const outputs = this.relays.filter((r) => r !== RELAY_NONE).length;
    const unlinked = this.raw.lk === 0 && this.lightSubtype >= LIGHT_RGBW;
    return Math.max(1, outputs - (unlinked ? 1 : 0));
  }

  /**
   * 1-based indices of relays that are on/off lights: SetOption30 relays
   * (rl 1 + so.30; rl 2 on 8.5.1) or an iFan's light (#81). Outputs of a PWM
   * light are not relays and are left out (#86).
   */
  get relayLightIndices(): number[] {
    const pwm = this.lightPowerIndex;
    return this.relays.flatMap((_, i) => (this.isLight(i) && (pwm === null || i + 1 < pwm) ? [i + 1] : []));
  }

  /** Capabilities for a relay shown as a light: on/off only, Tasmota has no Dimmer for it */
  getRelayLightCapabilities(): string[] {
    return ['onoff', ...WIFI_CAPABILITIES];
  }

  /** Whether any relay is a plain relay (not a light, shutter, or iFan) */
  hasRelay(): boolean {
    return !this.isIfan && this.relays.some((r, i) => r === RELAY_RELAY && !this.isLight(i));
  }

  /** Count of plain relays (not lights or shutters) */
  get relayCount(): number {
    return this.relays.filter((r, i) => r === RELAY_RELAY && !this.isLight(i)).length;
  }

  /** Whether any relay is a shutter */
  hasShutter(): boolean {
    return this.relays.some((r) => r === RELAY_SHUTTER);
  }

  /**
   * How many shutters the device runs: each takes two relays (`ShutterRelay1 1`, `ShutterRelay2 3`),
   * marked `rl` 3 (#135). Home Assistant counts them the same way (hatasmota/discovery.py).
   */
  get shutterCount(): number {
    return Math.floor(this.relays.filter((r) => r === RELAY_SHUTTER).length / 2) || (this.hasShutter() ? 1 : 0);
  }

  /** Whether this is a sensor-only device (no relays, no lights) */
  hasSensorOnly(): boolean {
    return this.relays.every((r) => r === RELAY_NONE) && this.lightSubtype === 0 && !this.isIfan;
  }

  /** Whether CT range is non-standard (so.82 set) */
  get hasNarrowCtRange(): boolean {
    return this.setOptions['82'] === 1;
  }

  /** CT range min/max based on so.82 */
  get ctRange(): { min: number; max: number } {
    return this.hasNarrowCtRange
      ? { min: 200, max: 380 }
      : { min: 153, max: 500 };
  }

  /**
   * Get capabilities list for this light based on lt_st. With lt_st 0 (no PWM
   * light: an iFan's light, or relays shown as lights with SetOption30) Tasmota
   * has no Dimmer command, so the light is on/off only (#80).
   */
  /**
   * Colour and white unlinked (SetOption37 128, `lk` 0) on an RGBW or RGBCW light: Tasmota runs
   * them as two lights on consecutive power outputs, RGB (`Dimmer1`) then white (`Dimmer2`),
   * xdrv_04_light.ino `ResponseLightState` (#133)
   */
  get unlinkedLight(): boolean {
    return this.raw.lk === 0 && this.lightSubtype >= LIGHT_RGBW;
  }

  /** Capabilities for the RGB or white part of an unlinked light (#133) */
  getLightPartCapabilities(part: 'rgb' | 'white'): string[] {
    if (part === 'rgb') return ['onoff', 'dim', 'light_hue', 'light_saturation', ...WIFI_CAPABILITIES];
    return ['onoff', 'dim', ...(this.lightSubtype === LIGHT_RGBCW ? ['light_temperature'] : []), ...WIFI_CAPABILITIES];
  }

  getLightCapabilities(): string[] {
    const lt = this.lightSubtype;
    const caps = lt > 0 ? ['onoff', 'dim'] : ['onoff'];
    if (lt >= LIGHT_CW) caps.push('light_temperature');
    if (lt >= LIGHT_RGB) caps.push('light_hue', 'light_saturation', 'light_mode');
    // RGBCW has both temperature and hue/sat (already added)
    caps.push(...WIFI_CAPABILITIES);
    return caps;
  }

  /**
   * Get capabilities list for a relay/switch device.
   * Power capabilities are only added when the device has an energy monitor: Homey uses
   * `measure_power` whenever present, which would bypass the driver's power approximation.
   * If the sensors discovery message hasn't been received (unknown), keep them to be safe.
   */
  getRelayCapabilities(sensors?: SensorsPayload | null, withSensorReadings = false): string[] {
    const power = TasmotaDiscoveryPayload.hasEnergyMonitor(sensors) === false ? [] : POWER_CAPABILITIES;
    const readings = TasmotaDiscoveryPayload.energyReadingCapabilities(sensors, this.relayCount > 1);
    const sensorReadings = withSensorReadings ? TasmotaDiscoveryPayload.sensorReadingCapabilities(sensors) : [];
    return ['onoff', ...power, ...readings, ...sensorReadings, ...WIFI_CAPABILITIES];
  }

  /**
   * Voltage and current capabilities for the readings in the sensors discovery's ENERGY (#103).
   * Tasmota sends a reading as a number, or as an array with one value per channel or phase
   * (EnergyFmt, xdrv_03_energy.ino). On a device with several relays the channels are the
   * relays, so each relay device takes its own; on a single relay they are phases, which
   * don't map to one Homey device, so they are left out.
   */
  static energyReadingCapabilities(sensors: SensorsPayload | null | undefined, perRelay: boolean): string[] {
    const energy = TasmotaDiscoveryPayload.energy(sensors);
    if (!energy) return [];
    const readings = ENERGY_READINGS
      .filter(([key]) => typeof energy[key] === 'number' || (perRelay && Array.isArray(energy[key])))
      .map(([, cap]) => cap);
    if (TasmotaDiscoveryPayload.exportedEnergy(energy, perRelay) !== undefined) readings.push(EXPORT_CAPABILITY);
    return readings;
  }

  /**
   * Energy exported to the grid, in kWh, from a meter that measures both ways (only then does
   * Tasmota report `ExportActive`, xdrv_03_energy.ino). A multi-phase meter adds
   * `ExportActiveTotal`, the phases' sum. Left out on a device with several relays: its
   * per-channel counting waits on SetOption129 (#106), and bidirectional meters there are rare.
   */
  static exportedEnergy(energy: Record<string, unknown> | undefined, perRelay: boolean): number | undefined {
    if (!energy || perRelay) return undefined;
    const total = energy['ExportActiveTotal'] ?? energy['ExportActive'];
    return typeof total === 'number' ? total : undefined;
  }

  /** Energy reading capabilities a paired relay device should have but doesn't (paired before #103) */
  static missingEnergyReadingCapabilities(
    sensors: SensorsPayload | null | undefined, perRelay: boolean, capabilities: string[],
  ): string[] {
    return TasmotaDiscoveryPayload.energyReadingCapabilities(sensors, perRelay).filter((cap) => !capabilities.includes(cap));
  }

  /**
   * One relay's value from an ENERGY reading: a number as it is; from a per-channel array,
   * the relay's own element. Undefined for phase arrays (single relay) and missing values.
   */
  static energyValue(value: unknown, relayIndex: number, perRelay: boolean): number | undefined {
    if (typeof value === 'number') return value;
    if (!Array.isArray(value) || !perRelay) return undefined;
    const v: unknown = value[relayIndex - 1];
    return typeof v === 'number' ? v : undefined;
  }

  private static energy(sensors: SensorsPayload | null | undefined): Record<string, unknown> | undefined {
    const energy = sensors?.sn?.['ENERGY'];
    return typeof energy === 'object' && energy !== null ? energy as Record<string, unknown> : undefined;
  }

  /**
   * Whether the device reports an energy monitor. Tasmota's sensors discovery message is the
   * same JSON as tele/SENSOR, so it includes an `ENERGY` object when an energy driver is active.
   * Returns undefined when the sensors message hasn't been received.
   */
  static hasEnergyMonitor(sensors: SensorsPayload | null | undefined): boolean | undefined {
    if (!sensors?.sn) return undefined;
    const energy = sensors.sn['ENERGY'];
    return typeof energy === 'object' && energy !== null;
  }

  /**
   * Power capabilities a paired relay device has but shouldn't, because its sensors discovery
   * shows no energy monitor. Used to migrate devices paired before this was checked.
   */
  static unusedPowerCapabilities(sensors: SensorsPayload | null | undefined, capabilities: string[]): string[] {
    if (TasmotaDiscoveryPayload.hasEnergyMonitor(sensors) !== false) return [];
    return POWER_CAPABILITIES.filter((cap) => capabilities.includes(cap));
  }

  /**
   * A shutter's tilt range in Tasmota's units (often -90 to 90), or null without tilt (#134).
   * Discovery's `sht` has `[min, max, duration]` for every shutter, `[0,0,0]` when tilt isn't set
   * up (xdrv_12_discovery.ino); like Home Assistant, tilt needs a duration and min other than max.
   */
  shutterTilt(index = 0): { min: number; max: number } | null {
    const [min, max, duration] = this.raw.sht?.[index] ?? [];
    if (typeof min !== 'number' || typeof max !== 'number' || !duration || min === max) return null;
    return { min, max };
  }

  /**
   * Whether a shutter has `ShutterInvert 1` (`sho` bit 0): Tasmota then reports and takes positions
   * as 100 for closed over MQTT (xdrv_27_shutter.ino), so the app flips them (#134)
   */
  shutterInverted(index = 0): boolean {
    return ((this.raw.sho?.[index] ?? 0) & 1) === 1;
  }

  /** Capabilities for shutter `index` (from 0); the device's sensor readings go on shutter 1 (#115, #135) */
  getShutterCapabilities(sensors?: SensorsPayload | null, index = 0): string[] {
    const caps = ['windowcoverings_set', 'windowcoverings_state'];
    if (this.shutterTilt(index)) caps.push('windowcoverings_tilt_set');
    if (index === 0) caps.push(...TasmotaDiscoveryPayload.sensorReadingCapabilities(sensors));
    caps.push(...WIFI_CAPABILITIES);
    return caps;
  }

  /** Get capabilities list for an iFan device */
  getFanCapabilities(): string[] {
    return ['onoff', 'fan_speed', ...WIFI_CAPABILITIES];
  }

  /**
   * Get capabilities list for a sensor device based on the sensors discovery payload.
   * The `sn` field contains keys like "AM2301": {"Temperature":"","Humidity":""}.
   */
  static getSensorCapabilities(sensors: SensorsPayload | null): string[] {
    return [...TasmotaDiscoveryPayload.sensorReadingCapabilities(sensors), ...WIFI_CAPABILITIES];
  }

  /**
   * Reading capabilities for the sensors in the payload, in SENSOR_READINGS order. One sensor
   * per reading gets the plain capability: its owner in `owners`, else the first; each other
   * sensor gets a sub-capability (`readingSubCapability()`), so two DS18B20s don't share one
   * value (#122).
   */
  static sensorReadingCapabilities(sensors: SensorsPayload | null | undefined, owners: ReadingOwners = {}): string[] {
    return TasmotaDiscoveryPayload.sensorReadingList(sensors, owners).map((r) => r.capability);
  }

  /**
   * Capability options for the sub-capabilities: a title naming the sensor, e.g.
   * "Temperature (DS18B20-2)", since Homey would otherwise show two "Temperature" (#122).
   */
  static sensorReadingOptions(sensors: SensorsPayload | null | undefined, owners: ReadingOwners = {}): Record<string, { title: { en: string } }> {
    return Object.fromEntries(TasmotaDiscoveryPayload.sensorReadingList(sensors, owners)
      .filter((r) => r.capability.includes('.'))
      .map((r) => [r.capability, { title: { en: `${r.title} (${r.sensor})` } }]));
  }

  /** The sensor that shows each plain reading capability: the owner in `owners`, else the first (#122) */
  static readingOwners(sensors: SensorsPayload | null | undefined, owners: ReadingOwners = {}): ReadingOwners {
    return Object.fromEntries(TasmotaDiscoveryPayload.sensorReadingList(sensors, owners)
      .filter((r) => !r.capability.includes('.'))
      .map((r) => [r.capability, r.key]));
  }

  /** Each reading capability with the sensor that fills it, in SENSOR_READINGS order (#122) */
  static sensorReadingList(
    sensors: SensorsPayload | null | undefined, owners: ReadingOwners = {},
  ): Array<{ capability: string; title: string; sensor: string; key: string }> {
    const names = TasmotaDiscoveryPayload.getSensorKeys(sensors ?? null);
    return SENSOR_READINGS.flatMap(({ key: field, capability, title }) => {
      const reporting = names
        .filter((name) => field in (sensors!.sn[name] as Record<string, unknown>) && !isRawReading(name, field))
        .map((name) => ({ name, key: sensorKey(name, sensors!.sn[name] as Record<string, unknown>) }));
      const owner = reporting.find((s) => s.key === owners[capability]) ?? reporting[0];
      return reporting.map((s) => ({
        capability: s === owner ? capability : readingSubCapability(capability, s.key), title, sensor: s.name, key: s.key,
      }));
    });
  }

  /**
   * How a multi-channel meter (several relays, a reading per channel) reports energy: Total summed
   * over the channels ('summed', SetOption129 off, the default) or one per channel ('perChannel').
   * Undefined for any other energy monitor. EnergyFmt, xdrv_03_energy.ino.
   */
  static energyMode(energy: Record<string, unknown> | undefined, perRelay: boolean): 'summed' | 'perChannel' | undefined {
    if (!energy || !perRelay) return undefined;
    if (Array.isArray(energy.Total)) return 'perChannel';
    if (Array.isArray(energy.Power) && typeof energy.Total === 'number') return 'summed';
    return undefined;
  }

  /** Reading capabilities a paired sensor device should have but doesn't (paired before #104) */
  static missingSensorReadingCapabilities(
    sensors: SensorsPayload | null | undefined, capabilities: string[], owners: ReadingOwners = {},
  ): string[] {
    return TasmotaDiscoveryPayload.sensorReadingCapabilities(sensors, owners).filter((cap) => !capabilities.includes(cap));
  }

  /**
   * Extract sensor keys from a sensors discovery payload (e.g. ["AM2301", "BME280"]).
   * These are the keys to look for in SENSOR telemetry messages.
   */
  static getSensorKeys(sensors: SensorsPayload | null): string[] {
    if (!sensors?.sn) return [];
    return TasmotaDiscoveryPayload.sensorNames(sensors.sn);
  }

  /**
   * The sensors in a SENSOR message (or the sensors discovery's `sn`, which is one): each is an
   * object keyed by its name. Left out: `ENERGY`, read by the Switch, and `ESP32`, the chip's own
   * temperature with SetOption146 (xsns_127_esp32_sensors.ino), which isn't the room's and would
   * overwrite a real sensor's `measure_temperature` (#115).
   */
  static sensorNames(data: Record<string, unknown>): string[] {
    return Object.keys(data).filter(
      (k) => !NOT_SENSORS.has(k) && typeof data[k] === 'object' && data[k] !== null && !Array.isArray(data[k]),
    );
  }

  /**
   * Capability, value and sensor name for each reading in a SENSOR message, in message order
   * (#104, #115). The plain capability's owner (`owners`) writes to it, and a sensor whose
   * sub-capability is in `capabilities` writes to that. With no owner known, the plain
   * capability takes the first sensor without a sub-capability; other sensors are left out,
   * so one not yet given its own capability can't overwrite another's (#122).
   */
  static sensorReadings(
    data: Record<string, unknown>, capabilities: string[] = [], owners: ReadingOwners = {},
  ): Array<[string, number, string]> {
    const readings: Array<[string, number, string]> = [];
    const plainTaken = new Set<string>();
    for (const name of TasmotaDiscoveryPayload.sensorNames(data)) {
      const sensor = data[name] as Record<string, unknown>;
      for (const { key, capability, factor } of SENSOR_READINGS) {
        const value = sensor[key];
        if (typeof value !== 'number' || isRawReading(name, key)) continue;
        // Round away float noise from the unit conversion (123.4 cm -> 1.234 m)
        const converted = TasmotaDiscoveryPayload.toHomeyUnit(capability, factor ? Number((value * factor).toFixed(6)) : value, data);
        const id = sensorKey(name, sensor);
        const own = readingSubCapability(capability, id);
        if (owners[capability] === id) {
          plainTaken.add(capability);
          readings.push([capability, converted, name]);
        } else if (capabilities.includes(own)) {
          readings.push([own, converted, name]);
        } else if (!owners[capability] && !plainTaken.has(capability)) {
          plainTaken.add(capability);
          readings.push([capability, converted, name]);
        }
      }
    }
    return readings;
  }

  /**
   * A temperature or pressure in Homey's unit (°C, hPa). Tasmota reports °F with SetOption8 and
   * mmHg or inHg with SetOption24, and says so in `TempUnit` and `PressureUnit` beside the
   * sensors (MqttAppendSensorUnits, tasmota_support/support_tasmota.ino) (#121).
   */
  static toHomeyUnit(capability: string, value: number, data: Record<string, unknown>): number {
    if (capability === 'measure_temperature' && String(data.TempUnit).toUpperCase() === 'F') {
      return Number(((value - 32) / 1.8).toFixed(2));
    }
    const hpa = capability === 'measure_pressure' ? HPA_PER_PRESSURE_UNIT[String(data.PressureUnit).toLowerCase()] : undefined;
    return hpa ? Number((value * hpa).toFixed(1)) : value;
  }

  /**
   * The output whose Homey device shows the sensor readings, as `outputsOf()` names outputs:
   * one device per Tasmota device, so readings aren't duplicated (#115). The shutter if there
   * is one, else the lowest plain relay, else `sensor` for a sensor-only device. Null for
   * lights and fans.
   */
  readingsOutput(): string | null {
    if (this.hasShutter()) return 'shutter';
    if (this.hasSensorOnly()) return 'sensor';
    if (this.isIfan) return null;
    const relay = this.relays.findIndex((r, i) => r === RELAY_RELAY && !this.isLight(i));
    return relay >= 0 ? `Power${relay + 1}` : null;
  }

  /** Validate this payload */
  isValid(): boolean {
    return (
      this.version === 1
      && typeof this.raw.mac === 'string'
      && this.raw.mac.length > 0
      && typeof this.raw.t === 'string'
      && typeof this.raw.ft === 'string'
      && Array.isArray(this.raw.tp)
      && this.raw.tp.length === 3
    );
  }

  static parse(json: string): TasmotaDiscoveryPayload | null {
    try {
      const raw = JSON.parse(json) as TasmotaConfigRaw;
      const payload = new TasmotaDiscoveryPayload(raw);
      return payload.isValid() ? payload : null;
    } catch {
      return null;
    }
  }
}
