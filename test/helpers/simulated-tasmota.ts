/**
 * A simulated Tasmota device built from a discovery fixture (test/fixtures/tasmota/).
 * Pure state machine: it returns the MQTT messages a real device would publish and
 * never touches the network. scripts/simulate-devices.ts and the tests run it over
 * MQTT with test/helpers/simulated-connection.ts.
 *
 * Message formats follow the firmware source (tasmota/ at the tag in
 * reference/sources/tasmota-src):
 * - Power keys: POWER for one output, POWER<n> for more (GetPowerDevice, support.ino).
 *   A power change publishes stat/<t>/RESULT {"POWERn":"ON"} then stat/<t>/POWERn ON
 *   (MqttPublishPowerState, xdrv_02_9_mqtt.ino).
 * - Light state: POWER, Dimmer, Color, HSBColor, White, CT, Channel; STATE adds Scheme,
 *   Fade, Speed, LedTable (ResponseLightState, xdrv_04_light.ino). Dimmer +/- steps 10.
 *   On and off are reported with the device's state texts (`state` in discovery), as GetStateText does.
 * - iFan: STATE reports POWER1 and FanSpeed only; FanSpeed +/- wraps 0-3 (xdrv_22_sonoff_ifan.ino).
 * - Shutter: {"Shutter<n>":{"Position","Direction","Target","Tilt"}} per shutter, commands indexed by shutter (xdrv_27_shutter.ino).
 * - State command: reply on stat/<t>/RESULT (CmndState, support_command.ino).
 * - Status command (CmndStatus, support_command.ino): Status 1-11 publish stat/<t>/STATUS<n>,
 *   Status with no argument publishes stat/<t>/STATUS. Status 0 publishes every section in one
 *   stat/<t>/STATUS0 from 9.4.0.4 (CHANGELOG), and as separate STATUS, STATUS1 ... STATUS11 before.
 *   Sections 9 (energy margins), 12 (crash dump) and 13 (shutters) are not modelled.
 * - Energy on a multi-channel meter (xdrv_03_energy.ino, EnergyFmt): Total, Today and Yesterday are
 *   summed over the channels unless SetOption129 is on, when they are one value per channel;
 *   PowerTotal is only sent while it is off. Per-channel totals start from the fixture's Total, split
 *   by its Power readings; useEnergy() runs the loads for a while.
 * - GroupTopic: the device also takes commands on the FullTopic with %topic% set to the
 *   GroupTopic, default "tasmotas" (GetGroupTopic_P, support_tasmota.ino; my_user_config.h).
 * Shutters and fans change instantly; there are no timers.
 */
import type { TasmotaFixture } from './fixtures.js';

export interface SimMessage {
  topic: string;
  payload: string;
  retain?: boolean;
}

const LIGHT_SUBTYPE = {
  NONE: 0, SINGLE: 1, CW: 2, RGB: 3, RGBW: 4, RGBCW: 5,
} as const;

function hsvToRgb(hue: number, sat: number, value: number): number[] {
  const c = value * (sat / 100);
  const h = (hue % 360) / 60;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = value - c;
  const sectors = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]];
  return sectors[Math.min(5, Math.floor(h))].map((v) => v + m);
}
const MAX_FAN_SPEED = 3;
const DIMMER_STEP = 10;
const CT_MIN = 153;
const CT_MAX = 500;

type Json = Record<string, unknown>;

/** Default GroupTopic (MQTT_GRPTOPIC, my_user_config.h) */
export const GROUP_TOPIC = 'tasmotas';

/** Status 0 sends one STATUS0 message from this version on (CHANGELOG 9.4.0.4) */
const STATUS0_SINCE = [9, 4, 0, 4];

function versionAtLeast(version: string, min: number[]): boolean {
  const parts = version.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < min.length; i++) {
    if ((parts[i] ?? 0) !== min[i]) return (parts[i] ?? 0) > min[i];
  }
  return true;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const hex = (n: number) => Math.round(n).toString(16).toUpperCase().padStart(2, '0');

export default class SimulatedTasmota {
  readonly version: string;
  readonly mac: string;
  readonly topic: string;
  readonly name: string;
  /** Discovery config as published; change it with updateDiscovery() */
  config: Json;
  private readonly sensors: Json;
  private readonly outputs: number;
  private power: boolean[];
  private fanSpeed = 0;
  private speedOnce = 0;
  /** BatteryPercentage: 101 is not set (settings.ino), so STATE leaves it out */
  private batteryPercent = 101;
  private dimmer = 100;
  /** Dimmer2, the white part of an unlinked light (SetOption37, lk 0); `dimmer` is then Dimmer1, the RGB part */
  private whiteDimmer = 100;
  private hsb: [number, number, number] = [0, 0, 100];
  private ct = CT_MIN;
  private colorMode: 'rgb' | 'white' = 'white';
  private fade = false;
  private speed = 1;
  private powerOnState = 3;
  /** SetOption17: Color in decimal instead of hex */
  private decimalColor = false;
  /** SetOption129: energy per channel instead of summed */
  private energyPerChannel = false;
  /** Total, Today and Yesterday per channel (kWh), on a multi-channel meter */
  private channelEnergy?: Record<'Total' | 'Today' | 'Yesterday', number[]>;
  /** One per shutter (ShutterRelay1, ShutterRelay2, ...: two relays each) */
  private shutters: { position: number; direction: number; target: number; tilt: number }[] = [];

  private readonly startedAt = Date.now();

  constructor(fixture: TasmotaFixture) {
    const config = fixture.messages.find((m) => m.topic.endsWith('/config'))?.payload;
    const sensors = fixture.messages.find((m) => m.topic.endsWith('/sensors'))?.payload;
    if (!config || typeof config !== 'object') throw new Error(`${fixture.device} fixture has no discovery config`);
    this.version = fixture.tasmota;
    this.config = structuredClone(config);
    this.sensors = typeof sensors === 'object' ? structuredClone(sensors) : { sn: {}, ver: 1 };
    this.mac = this.config.mac as string;
    this.topic = this.config.t as string;
    this.name = ((this.config.fn as (string | null)[])[0] ?? this.config.dn) as string;
    this.decimalColor = (this.config.so as Json | undefined)?.['17'] === 1;

    // devices_present: friendly names are filled up to it (and to at least one);
    // a device that reports no outputs at all has none
    const anyOutput = (this.config.rl as number[]).some((r) => r !== 0);
    this.outputs = anyOutput ? (this.config.fn as (string | null)[]).filter((n) => n !== null).length : 0;
    this.power = Array(this.outputs).fill(false);

    const sn = this.sensors.sn as Json;
    const energy = sn.ENERGY as Json | undefined;
    if (energy && Array.isArray(energy.Power) && typeof energy.Total === 'number') {
      const power = energy.Power as number[];
      const sum = power.reduce((a, b) => a + b, 0);
      const split = (v: unknown) => power.map((p) => (typeof v === 'number' && sum > 0 ? (v * p) / sum : 0));
      this.channelEnergy = { Total: split(energy.Total), Today: split(energy.Today), Yesterday: split(energy.Yesterday) };
    }
    const shutterCount = Math.floor((this.config.rl as number[]).filter((r) => r === 3).length / 2);
    for (let i = 0; i < shutterCount; i++) {
      const shutter = sn[`Shutter${i + 1}`] as Json | undefined;
      // The fixture shows the position as reported, so flipped with ShutterInvert
      const reported = (shutter?.Position as number | undefined) ?? 0;
      const position = this.shutterInverted(i) ? 100 - reported : reported;
      this.shutters.push({
        position, direction: 0, target: position, tilt: (shutter?.Tilt as number) ?? 0,
      });
    }
  }

  get isIfan(): boolean {
    return this.config.if === 1;
  }

  get lightSubtype(): number {
    return (this.config.lt_st as number) ?? 0;
  }

  /** Colour and white unlinked (lk 0) on an RGBW or RGBCW light: two power outputs, RGB then white */
  private get unlinked(): boolean {
    return this.config.lk === 0 && this.lightSubtype >= LIGHT_SUBTYPE.RGBW;
  }

  /** 1-based output the PWM light uses (the last one, or the last two when unlinked), or 0 */
  private get lightDevice(): number {
    if (this.lightSubtype === LIGHT_SUBTYPE.NONE) return 0;
    return this.unlinked ? this.outputs - 1 : this.outputs;
  }

  /** The shutter a command addresses: `ShutterPosition2` is shutter 2, unindexed is 1 */
  private shutterAt(index: string): number | null {
    const n = index === '' ? 1 : Number(index);
    return n >= 1 && n <= this.shutters.length ? n - 1 : null;
  }

  private powerKey(index: number): string {
    return this.outputs > 1 ? `POWER${index}` : 'POWER';
  }

  /** A topic as the firmware builds it from FullTopic (GetTopic_P, support_tasmota.ino) */
  topicFor(prefix: 'cmnd' | 'stat' | 'tele', suffix: string, deviceTopic = this.topic): string {
    const index = { cmnd: 0, stat: 1, tele: 2 }[prefix];
    let topic = this.config.ft as string;
    if (index === 0 && !topic.includes('%prefix%')) topic += '/%prefix%';
    topic = topic.replaceAll('%prefix%', (this.config.tp as string[])[index])
      .replaceAll('%topic%', deviceTopic)
      .replaceAll('%hostname%', this.config.hn as string)
      .replaceAll('%id%', this.mac)
      .replaceAll('#', '')
      .replaceAll('//', '/');
    return (topic.endsWith('/') ? topic : `${topic}/`) + suffix;
  }

  /** Commands sent to the GroupTopic (SetOption75 0): the FullTopic with %topic% = GroupTopic */
  get groupCommandTopic(): string {
    return this.topicFor('cmnd', '#', GROUP_TOPIC);
  }

  private result(payload: Json): SimMessage {
    return { topic: this.topicFor('stat', 'RESULT'), payload: JSON.stringify(payload) };
  }

  // --- What the device publishes on its own ---

  /** Retained discovery config and sensors, and the Online LWT, as at boot */
  startupMessages(): SimMessage[] {
    return [
      this.discoveryMessage(),
      { topic: `tasmota/discovery/${this.mac}/sensors`, payload: JSON.stringify(this.sensorsDiscovery()), retain: true },
      { topic: this.lwtTopic, payload: this.config.onln as string, retain: true },
    ];
  }

  get lwtTopic(): string {
    return this.topicFor('tele', 'LWT');
  }

  get offlinePayload(): string {
    return this.config.ofln as string;
  }

  discoveryMessage(): SimMessage {
    return { topic: `tasmota/discovery/${this.mac}/config`, payload: JSON.stringify(this.config), retain: true };
  }

  /** Change discovery fields (ip, sw, ...) and return the retained config to republish */
  updateDiscovery(changes: Json): SimMessage {
    this.config = { ...this.config, ...changes };
    return this.discoveryMessage();
  }

  stateTelemetry(): SimMessage {
    return { topic: this.topicFor('tele', 'STATE'), payload: JSON.stringify(this.state()) };
  }

  sensorTelemetry(): SimMessage | null {
    const sn = { ...this.sensorsDiscovery().sn as Json };
    if (Object.keys(sn).length <= 1) return null; // Time only: no sensors
    return { topic: this.topicFor('tele', 'SENSOR'), payload: JSON.stringify(sn) };
  }

  private sensorsDiscovery(): Json {
    const sn: Json = { ...this.sensors.sn as Json, Time: new Date().toISOString().slice(0, 19) };
    const energy = sn.ENERGY as Json | undefined;
    if (energy) {
      // A switched-off channel reads 0; per-channel arrays follow their own relay (#103)
      const off = (v: unknown, i = 0) => (this.power[i] ? v : 0);
      const loads = ['Power', 'ApparentPower', 'ReactivePower', 'Current'];
      const next: Json = { ...energy };
      for (const key of loads) {
        const v = energy[key];
        if (Array.isArray(v)) next[key] = v.map((x, i) => off(x, i));
        else if (v !== undefined) next[key] = off(v);
      }
      if (Array.isArray(next.Power) && typeof energy.PowerTotal === 'number') {
        next.PowerTotal = (next.Power as number[]).reduce((a, b) => a + b, 0);
      }
      if (this.channelEnergy) {
        const kwh = (v: number) => Math.round(v * 1000) / 1000; // EnergyRes 3
        for (const key of ['Total', 'Today', 'Yesterday'] as const) {
          if (energy[key] === undefined) continue;
          const values = this.channelEnergy[key];
          next[key] = this.energyPerChannel ? values.map(kwh) : kwh(values.reduce((a, b) => a + b, 0));
        }
        if (this.energyPerChannel) delete next.PowerTotal;
      }
      sn.ENERGY = next;
    }
    this.shutters.forEach((_s, i) => {
      if (sn[`Shutter${i + 1}`]) sn[`Shutter${i + 1}`] = this.shutterJson(i);
    });
    return { ...this.sensors, sn };
  }

  /**
   * On or off as Tasmota reports it: StateText2 or StateText1 (GetStateText, support_tasmota.ino),
   * for POWER, Fade, LedTable and SetOption replies. Commands still take ON and OFF (kOptions).
   */
  private onOff(on: boolean): string {
    const texts = (this.config.state as string[] | undefined) ?? [];
    return on ? texts[1] ?? 'ON' : texts[0] ?? 'OFF';
  }

  /** STATE payload (MqttShowState): power, fan or light state, Wi-Fi */
  state(): Json {
    const uptime = Math.floor((Date.now() - this.startedAt) / 1000);
    const state: Json = {
      Time: new Date().toISOString().slice(0, 19),
      Uptime: `0T${new Date(uptime * 1000).toISOString().slice(11, 19)}`,
      UptimeSec: uptime,
      Heap: 25,
      SleepMode: 'Dynamic',
      Sleep: 50,
      LoadAvg: 19,
      MqttCount: 1,
    };
    if (this.batteryPercent !== 101) state.BatteryPercentage = this.batteryPercent;
    for (let i = 1; i <= this.outputs; i++) {
      if (this.lightDevice && i >= this.lightDevice) {
        Object.assign(state, this.lightState(true));
        break;
      }
      state[this.powerKey(i)] = this.onOff(this.power[i - 1]);
      if (this.isIfan) {
        state.FanSpeed = this.fanSpeed;
        break;
      }
    }
    state.Wifi = {
      AP: 1, SSId: 'HomeNet', BSSId: '00:00:5E:00:53:01', Channel: 6, Mode: '11n', RSSI: 80, Signal: -60, LinkCount: 1, Downtime: '0T00:00:03',
    };
    return state;
  }

  private lightState(telemetry: boolean): Json {
    const st = this.lightSubtype;
    const d = this.lightDevice;
    // Unlinked: POWER<d>, Dimmer1, POWER<d+1>, Dimmer2, always indexed (ResponseLightState)
    const light: Json = this.unlinked
      ? {
        [`POWER${d}`]: this.onOff(this.power[d - 1]), Dimmer1: this.dimmer, [`POWER${d + 1}`]: this.onOff(this.power[d]), Dimmer2: this.whiteDimmer,
      }
      : { [this.powerKey(d)]: this.onOff(this.power[d - 1]), Dimmer: this.dimmer };
    if (st > LIGHT_SUBTYPE.SINGLE) {
      const channels = this.channels();
      // SetOption17: decimal 0-255 per channel, else hex (LightGetColor)
      light.Color = this.decimalColor
        ? channels.map((c) => Math.round(c * 2.55)).join(',')
        : channels.map((c) => hex(c * 2.55)).join('');
      if (st >= LIGHT_SUBTYPE.RGB) light.HSBColor = this.hsb.join(',');
      if (st === LIGHT_SUBTYPE.CW || st >= LIGHT_SUBTYPE.RGBW) light.White = this.unlinked || this.colorMode === 'white' ? this.whiteLevel : 0;
      if (st === LIGHT_SUBTYPE.CW || st === LIGHT_SUBTYPE.RGBCW) light.CT = this.ct;
      light.Channel = channels.map(Math.round);
    }
    if (telemetry) {
      if (st >= LIGHT_SUBTYPE.RGB) light.Scheme = 0;
      Object.assign(light, { Fade: this.onOff(this.fade), Speed: this.speed, LedTable: this.onOff(true) });
    }
    return light;
  }

  /** The white channels' level: Dimmer2 when unlinked, else the one dimmer */
  private get whiteLevel(): number {
    return this.unlinked ? this.whiteDimmer : this.dimmer;
  }

  /** Channel levels 0-100 in Tasmota's order (R, G, B, then white channels) */
  private channels(): number[] {
    const st = this.lightSubtype;
    const level = this.dimmer;
    // Unlinked, both parts shine at once, each with its own power and dimmer
    const rgbOn = this.unlinked ? this.power[this.lightDevice - 1] : this.colorMode === 'rgb';
    const rgb = rgbOn ? hsvToRgb(this.hsb[0], this.hsb[1], level) : [0, 0, 0];
    const warm = (this.ct - CT_MIN) / (CT_MAX - CT_MIN);
    const whiteOn = this.unlinked ? this.power[this.lightDevice] : this.colorMode === 'white';
    const white = whiteOn ? this.whiteLevel : 0;
    switch (st) {
      case LIGHT_SUBTYPE.CW: return [white * (1 - warm), white * warm];
      case LIGHT_SUBTYPE.RGB: return rgb;
      case LIGHT_SUBTYPE.RGBW: return [...rgb, white];
      case LIGHT_SUBTYPE.RGBCW: return [...rgb, white * (1 - warm), white * warm];
      default: return [level];
    }
  }

  // --- Commands ---

  /** Handle cmnd/<topic>/<command>, as the app (or anyone) sends it */
  command(command: string, payload: string): SimMessage[] {
    const cmd = command.toLowerCase();
    const arg = payload.trim();
    const powerMatch = cmd.match(/^power(\d*)$/);
    if (powerMatch) return this.cmndPower(powerMatch[1] ? Number(powerMatch[1]) : 1, arg);
    const shutterMatch = cmd.match(/^shutter(position|open|close|stop|tilt)(\d*)$/);
    if (shutterMatch) return this.cmndShutter(shutterMatch[1], shutterMatch[2], arg);

    switch (cmd) {
      case 'state':
        return [this.result(this.state())];
      case 'status':
        return this.cmndStatus(arg);
      case 'setoption17':
        if (/^(1|on)$/i.test(arg)) this.decimalColor = true;
        else if (/^(0|off)$/i.test(arg)) this.decimalColor = false;
        return [this.result({ SetOption17: this.onOff(this.decimalColor) })];
      case 'setoption129':
        if (/^(1|on)$/i.test(arg)) this.energyPerChannel = true;
        else if (/^(0|off)$/i.test(arg)) this.energyPerChannel = false;
        return [this.result({ SetOption129: this.onOff(this.energyPerChannel) })];
      case 'batterypercentage': {
        // UpdateBatteryPercent (support_command.ino): above 101 means 100, 101 unsets it
        const n = Number(arg);
        if (arg !== '' && Number.isInteger(n) && n >= 0) this.batteryPercent = Math.min(n > 101 ? 100 : n, 101);
        return [this.result({ BatteryPercentage: this.batteryPercent })];
      }
      case 'poweronstate':
        if (/^[0-5]$/.test(arg)) this.powerOnState = Number(arg);
        return [this.result({ PowerOnState: this.powerOnState })];
      case 'fanspeed':
        return this.isIfan ? this.cmndFanSpeed(arg) : [];
      case 'dimmer':
      case 'dimmer0':
      case 'dimmer1':
      case 'dimmer2':
        // Unindexed is Dimmer1; unlinked, 1 is RGB, 2 white and 0 both (CmndDimmer)
        return this.lightDevice ? this.cmndDimmer(arg, cmd === 'dimmer' ? 1 : Number(cmd.slice(-1))) : [];
      case 'ct':
        if (!this.lightDevice || !/^\d+$/.test(arg)) return this.lightDevice ? [this.result(this.lightState(false))] : [];
        this.ct = clamp(Number(arg), CT_MIN, CT_MAX);
        this.colorMode = 'white';
        return this.lightChanged(this.unlinked ? 1 : 0);
      case 'hsbcolor': {
        if (!this.lightDevice) return [];
        const parts = arg.split(',').map(Number);
        if (parts.length === 3 && parts.every(Number.isFinite)) {
          this.hsb = [clamp(parts[0], 0, 360), clamp(parts[1], 0, 100), clamp(parts[2], 0, 100)];
          this.dimmer = this.hsb[2];
          this.colorMode = 'rgb';
          return this.lightChanged();
        }
        return [this.result(this.lightState(false))];
      }
      case 'speed2':
        // A one-off fade for the next change, stored nowhere (CmndSpeed, index 2): no fade here
        if (/^\d+$/.test(arg) && Number(arg) <= 40) this.speedOnce = Number(arg);
        return [this.result({ Speed2: this.speedOnce })];
      case 'fade':
        if (!this.lightDevice) return [];
        if (/^(0|1|on|off)$/i.test(arg)) this.fade = /^(1|on)$/i.test(arg);
        return [this.result({ Fade: this.onOff(this.fade) })];
      case 'speed':
        if (!this.lightDevice) return [];
        if (/^\d+$/.test(arg)) this.speed = clamp(Number(arg), 1, 40);
        return [this.result({ Speed: this.speed })];
      default:
        return [this.result({ Command: 'Unknown' })];
    }
  }

  // --- Status (CmndStatus, support_command.ino) ---

  private cmndStatus(arg: string): SimMessage[] {
    const payload = arg === '' ? -99 : Number(arg);
    if (!Number.isInteger(payload)) return this.statusSection(-99);
    if (payload !== 0) return this.statusSection(payload);
    const sections = [0, 1, 2, 3, 4, 5, 6, 7, 10, 11].flatMap((n) => this.statusSection(n));
    if (!versionAtLeast(this.version, STATUS0_SINCE)) return sections;
    // One message: the sections' objects joined ("}{" replaced by ",")
    const all = Object.assign({}, ...sections.map((m) => JSON.parse(m.payload)));
    return [{ topic: this.topicFor('stat', 'STATUS0'), payload: JSON.stringify(all) }];
  }

  /** One section as its own STATUS<n> message; -99 (no argument) is the STATUS section alone */
  private statusSection(n: number): SimMessage[] {
    const body = this.statusBody(n === -99 ? 0 : n);
    if (!body) return [];
    const suffix = n === 0 || n === -99 ? 'STATUS' : `STATUS${n}`;
    return [{ topic: this.topicFor('stat', suffix), payload: JSON.stringify(body) }];
  }

  private statusBody(n: number): Json | null {
    const now = new Date().toISOString().slice(0, 19);
    const macColons = this.mac.match(/../g)!.join(':');
    const friendly = (this.config.fn as (string | null)[]).filter((f) => f !== null);
    const names = this.isIfan ? friendly.slice(0, 1) : friendly.slice(0, Math.max(1, this.outputs));
    switch (n) {
      case 0:
        return {
          Status: {
            Module: 0,
            DeviceName: this.config.dn,
            FriendlyName: names,
            Topic: this.topic,
            ButtonTopic: '0',
            Power: this.power.map((p) => (p ? '1' : '0')).reverse().join('') || '0',
            PowerLock: '0'.repeat(Math.max(1, this.outputs)),
            PowerOnState: this.powerOnState,
            LedState: 1,
            LedMask: 'FFFF',
            SaveData: 1,
            SaveState: 1,
            SwitchTopic: '0',
            SwitchMode: Array(8).fill(0),
            ButtonRetain: 0,
            SwitchRetain: 0,
            SensorRetain: 0,
            PowerRetain: 0,
            InfoRetain: 0,
            StateRetain: 0,
            StatusRetain: 0,
          },
        };
      case 1:
        return {
          StatusPRM: {
            Baudrate: 115200,
            SerialConfig: '8N1',
            GroupTopic: GROUP_TOPIC,
            OtaUrl: 'http://ota.tasmota.com/tasmota/release/tasmota.bin.gz',
            RestartReason: 'Software/System restart',
            Uptime: this.state().Uptime,
            StartupUTC: new Date(this.startedAt).toISOString().slice(0, 19),
            Sleep: 50,
            CfgHolder: 4617,
            BootCount: 1,
            BCResetTime: now,
            SaveCount: 1,
          },
        };
      case 2:
        return {
          StatusFWR: {
            Version: `${this.config.sw}(release-tasmota)`,
            BuildDateTime: now,
            Core: '2_7_8',
            SDK: '2.2.2-dev(38a443e)',
            CpuFrequency: 80,
            Hardware: 'ESP8266EX',
          },
        };
      case 3:
        return {
          StatusLOG: {
            SerialLog: 2,
            WebLog: 2,
            MqttLog: 0,
            SysLog: 0,
            LogHost: '',
            LogPort: 514,
            SSId: ['HomeNet', ''],
            TelePeriod: 300,
            Resolution: '558180C0',
            SetOption: ['00008009', '2805C80001000600003C5A0A192800000000', '00000080', '00006000', '00004000', '00000000'],
          },
        };
      case 4:
        return {
          StatusMEM: {
            ProgramSize: 640,
            Free: 360,
            Heap: 25,
            ProgramFlashSize: 1024,
            FlashSize: 4096,
            FlashChipId: '1640EF',
            FlashFrequency: 40,
            FlashMode: 'DOUT',
            Features: ['00000809', '8FDAC787', '04368001', '000000CF', '010013C0', 'C000F989', '00004004', '00001000', '04000020'],
            Drivers: '1,2,3,4,5,6,7,8,9,10,12,16,18,19,20,21,22,24,26,27,29,30,35,37,45,62',
            Sensors: '1,2,3,4,5,6',
          },
        };
      case 5:
        return {
          StatusNET: {
            Hostname: this.config.hn,
            IPAddress: this.config.ip,
            Gateway: '192.0.2.1',
            Subnetmask: '255.255.255.0',
            DNSServer1: '192.0.2.1',
            DNSServer2: '0.0.0.0',
            Mac: macColons,
            Webserver: 2,
            HTTP_API: 1,
            WifiConfig: 4,
            WifiPower: 17.0,
          },
        };
      case 6:
        // MqttClient: MQTT_CLIENT_ID "DVES_%06X" with the chip id, the last three MAC bytes
        return {
          StatusMQT: {
            MqttHost: 'broker.example',
            MqttPort: 1883,
            MqttClientMask: 'DVES_%06X',
            MqttClient: `DVES_${this.mac.slice(-6)}`,
            MqttUser: 'DVES_USER',
            MqttCount: 1,
            MqttTLS: 0,
            MAX_PACKET_SIZE: 1200,
            KEEPALIVE: 30,
            SOCKET_TIMEOUT: 4,
          },
        };
      case 7:
        return {
          StatusTIM: {
            UTC: now, Local: now, StartDST: '2026-03-29T02:00:00', EndDST: '2026-10-25T03:00:00', Timezone: '+00:00',
          },
        };
      case 8:
      case 10:
        return { StatusSNS: this.sensorsDiscovery().sn };
      case 11:
        return { StatusSTS: this.state() };
      default:
        return null;
    }
  }

  /** A press of physical button <n> (toggles output n; on an iFan, button 1 is the light) */
  /**
   * Run the loads for `hours`: each channel's Total and Today grow by its current power
   * (0 when its relay is off). Returns the SENSOR telemetry that would follow.
   */
  useEnergy(hours: number): SimMessage[] {
    const energy = (this.sensors.sn as Json).ENERGY as Json | undefined;
    if (!this.channelEnergy || !energy) return [];
    (energy.Power as number[]).forEach((watts, i) => {
      const kwh = this.power[i] ? (watts * hours) / 1000 : 0;
      this.channelEnergy!.Total[i] += kwh;
      this.channelEnergy!.Today[i] += kwh;
    });
    const telemetry = this.sensorTelemetry();
    return telemetry ? [telemetry] : [];
  }

  /**
   * A press of physical button <n>. Without SetOption73 it toggles output n; with it the button
   * is detached and Tasmota reports the press instead: `{"Button1":{"Action":"DOUBLE"}}` on
   * RESULT, or on BUTTON1 with SetOption4 (MqttButtonTopic, support_button_v4.ino, #124).
   * `press` is SINGLE, DOUBLE, TRIPLE, QUAD, PENTA or HOLD; with SetOption13 only SINGLE reports.
   */
  pressButton(index = 1, press = 'SINGLE'): SimMessage[] {
    const so = this.config.so as Json;
    if (so['73'] === 1 && (this.config.btn as number[] | undefined)?.[index - 1] === 1) {
      // SetOption13: a single press at once, and nothing for multi-press or hold
      if (so['13'] === 1 && press.toUpperCase() !== 'SINGLE') return [];
      const action = press.toUpperCase() === 'HOLD' ? (this.config.state as string[])[3] : press.toUpperCase();
      return [this.statResult(`BUTTON${index}`, { [`Button${index}`]: { Action: action } })];
    }
    if (index < 1 || index > this.outputs) return [];
    return this.cmndPower(index, 'TOGGLE');
  }

  /**
   * Switch input <n> detached with SetOption114 (#124): `action` is ON, OFF, TOGGLE or HOLD, as
   * its SwitchMode reports (support_switch_v4.ino), under its SwitchText name. ON and OFF also
   * set the state SENSOR telemetry shows (`"Switch1":"ON"`); SwitchMode 15 and 16 report only
   * there, as an immediate SENSOR message.
   */
  switchInput(index: number, action: string): SimMessage[] {
    const mode = (this.config.swc as number[] | undefined)?.[index - 1] ?? -1;
    if ((this.config.so as Json)['114'] !== 1 || mode < 0) return [];
    const name = (this.config.swn as (string | null)[] | undefined)?.[index - 1] ?? `Switch${index}`;
    const texts = this.config.state as string[];
    const upper = action.toUpperCase();
    const sn = this.sensors.sn as Json;
    if (upper === 'ON' || upper === 'OFF') sn[name] = texts[upper === 'ON' ? 1 : 0];
    if (mode === 15 || mode === 16) {
      const telemetry = this.sensorTelemetry();
      return telemetry ? [telemetry] : [];
    }
    const text = texts[['OFF', 'ON', 'TOGGLE', 'HOLD'].indexOf(upper)] ?? upper;
    return [this.statResult(`SWITCH${index}`, { [name]: { Action: text } })];
  }

  /** A stat message on RESULT, or on its own topic with SetOption4 (MqttPublishPayloadPrefixTopic_P) */
  private statResult(subtopic: string, payload: Json): SimMessage {
    if ((this.config.so as Json)['4'] === 1) return { topic: this.topicFor('stat', subtopic), payload: JSON.stringify(payload) };
    return this.result(payload);
  }

  private cmndPower(index: number, arg: string): SimMessage[] {
    if (index < 1 || index > this.outputs) return [this.result({ Command: 'Unknown' })];
    const current = this.power[index - 1];
    const upper = arg.toUpperCase();
    let next = current;
    if (['1', 'ON'].includes(upper)) next = true;
    else if (['0', 'OFF'].includes(upper)) next = false;
    else if (['2', 'TOGGLE'].includes(upper)) next = !current;
    this.power[index - 1] = next;
    return this.publishPower(index);
  }

  private publishPower(index: number): SimMessage[] {
    const key = this.powerKey(index);
    return [
      this.result({ [key]: this.onOff(this.power[index - 1]) }),
      { topic: this.topicFor('stat', key), payload: this.onOff(this.power[index - 1]) },
    ];
  }

  private cmndFanSpeed(arg: string): SimMessage[] {
    let level = Number.NaN;
    if (arg === '+') level = this.fanSpeed + 1 > MAX_FAN_SPEED ? 0 : this.fanSpeed + 1;
    else if (arg === '-') level = this.fanSpeed - 1 < 0 ? MAX_FAN_SPEED : this.fanSpeed - 1;
    else if (/^\d+$/.test(arg)) level = Number(arg);
    if (level >= 0 && level <= MAX_FAN_SPEED) this.fanSpeed = level;
    return [this.result({ FanSpeed: this.fanSpeed })];
  }

  private cmndDimmer(arg: string, index = 1): SimMessage[] {
    const white = this.unlinked && index === 2;
    const current = white ? this.whiteDimmer : this.dimmer;
    let level = Number.NaN;
    if (arg === '+') level = Math.min(100, current + DIMMER_STEP);
    else if (arg === '-') level = Math.max(1, current - DIMMER_STEP);
    else if (/^\d+$/.test(arg)) level = Number(arg);
    if (level >= 0 && level <= 100) {
      const rgbPart = !this.unlinked || index !== 2;
      const whitePart = this.unlinked && index !== 1;
      if (rgbPart) {
        this.dimmer = level;
        this.hsb[2] = level;
        this.power[this.lightDevice - 1] = level > 0;
      }
      if (whitePart) {
        this.whiteDimmer = level;
        this.power[this.lightDevice] = level > 0;
      }
    }
    return [this.result(this.lightState(false))];
  }

  /** A colour or CT change turns the light on, as in Tasmota; `part` 1 is the white part of an unlinked light */
  private lightChanged(part = 0): SimMessage[] {
    if (part === 1) this.power[this.lightDevice] = this.whiteDimmer > 0;
    else this.power[this.lightDevice - 1] = this.dimmer > 0;
    return [this.result(this.lightState(false))];
  }

  /** ShutterPosition, ShutterOpen, ShutterClose, ShutterStop and ShutterTilt, with the shutter as index */
  private cmndShutter(action: string, index: string, arg: string): SimMessage[] {
    const i = this.shutterAt(index);
    if (i === null) return [];
    const shutter = this.shutters[i];
    switch (action) {
      case 'position':
        if (!/^\d+$/.test(arg)) return [];
        // From MQTT, ShutterInvert takes 100 as closed (CmndShutterPosition)
        return this.moveShutter(i, this.shutterInverted(i) ? 100 - clamp(Number(arg), 0, 100) : clamp(Number(arg), 0, 100));
      case 'open':
        return this.moveShutter(i, 100);
      case 'close':
        return this.moveShutter(i, 0);
      case 'stop':
        shutter.direction = 0;
        shutter.target = shutter.position;
        break;
      default: {
        if (!/^-?\d+$/.test(arg)) return [];
        // Clamped to the configured tilt range, [0,0] without tilt (CmndShutterSetTilt)
        const [min, max] = this.tiltRange(i);
        shutter.tilt = clamp(Number(arg), min, max);
      }
    }
    return [this.result({ [`Shutter${i + 1}`]: this.shutterJson(i) })];
  }

  /** ShutterReportPosition for one shutter: `{"Shutter2":{...}}` */
  private moveShutter(i: number, target: number): SimMessage[] {
    this.shutters[i] = {
      ...this.shutters[i], position: target, target, direction: 0,
    };
    return [this.result({ [`Shutter${i + 1}`]: this.shutterJson(i) })];
  }

  /** ShutterInvert 1 (`sho` bit 0): positions over MQTT are 100 for closed (xdrv_27_shutter.ino) */
  private shutterInverted(i: number): boolean {
    return ((((this.config.sho as number[] | undefined) ?? [])[i] ?? 0) & 1) === 1;
  }

  /** The tilt range from `sht` ([min, max, duration]) */
  private tiltRange(i: number): [number, number] {
    const [min = 0, max = 0] = ((this.config.sht as number[][] | undefined) ?? [])[i] ?? [];
    return [min, max];
  }

  /** As JSON_SHUTTER_POS: Position and Target flipped with ShutterInvert, Direction not */
  private shutterJson(i: number): Json {
    const shutter = this.shutters[i];
    const shown = (position: number) => (this.shutterInverted(i) ? 100 - position : position);
    return {
      Position: shown(shutter.position), Direction: shutter.direction, Target: shown(shutter.target), Tilt: shutter.tilt,
    };
  }
}
