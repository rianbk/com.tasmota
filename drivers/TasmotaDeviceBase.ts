import Homey from 'homey';
import type TasmotaMqttApp from '../app.js';
import type TasmotaDriverBase from './TasmotaDriverBase.js';
import {
  TasmotaDiscoveryPayload, type SensorsPayload, type ReadingOwners, SENSOR_READINGS, readingBase, READING_OWNERS,
  type InputEvent, switchActions,
} from '../lib/TasmotaDiscoveryPayload.js';
import {
  buildTopic, buildBaseTopic, type TopicParts, PREFIX_CMND, PREFIX_STAT, PREFIX_TELE,
} from '../lib/TopicBuilder.js';

/** Store key: Tasmota's own discovery was turned off for this device */
const DISCOVERY_OFF = 'discovery_off';
const DISCOVERY_OFF_WARNING = 'Tasmota discovery is off on this device (SetOption19 1), so changes made in Tasmota no longer reach Homey. '
  + 'It still works. To turn it back on, run SetOption19 0 in its console.';

/**
 * Base class for all Tasmota devices.
 * Handles MQTT message registration, LWT availability, and command sending.
 */
export default class TasmotaDeviceBase extends Homey.Device {
  private topicParts!: TopicParts;
  private boundHandleMessage!: (topic: string, payload: string) => void;
  private boundOnDiscovery?: (mac: string, config: TasmotaDiscoveryPayload) => void;
  /** Discovery says DeepSleep is configured, so an Offline LWT means asleep (#123) */
  private deepSleep = false;
  /** Switch input states by input id (`switch1`), from actions and SENSOR telemetry (#124) */
  private switchStates = new Map<string, boolean>();
  private boundOnReadingsDiscovered?: (mac: string, sensors: SensorsPayload) => void;
  /** Set when discovery no longer describes this kind of device (#112) */
  private typeWarning: string | null = null;
  /** Tasmota's own discovery turned off (SetOption19 1): an empty retained config, kept in the store */
  private discoveryWarning: string | null = null;
  /** Another Tasmota device on the same Topic */
  private topicWarning: string | null = null;
  private boundOnAnyDiscovery?: () => void;
  private boundOnRemoved?: (mac: string) => void;
  private shownWarning?: string | null;

  async onInit(): Promise<void> {
    const settings = this.getSettings();
    this.topicParts = {
      ft: settings.ft,
      tp: settings.tp,
      t: settings.t,
      hn: settings.hn,
      mac: settings.mac,
    };

    this.boundHandleMessage = this.handleMessage.bind(this);
    const app = this.homey.app as TasmotaMqttApp;
    // The app subscribes where stat/# and tele/# don't cover these, and the
    // retained LWT then tells us whether the device is online
    app.registerMessageHandler(this.baseTopics(), this.boundHandleMessage);

    // Start unavailable until we hear from the device via LWT or state response
    await this.setUnavailable('Waiting for device...');

    // Request current state — if device is online it will respond and LWT will mark it available
    this.requestState();

    this.log(`Tasmota device initialized: ${this.getName()} (${settings.mac})`);

    // Keep IP, firmware, model and topics in step with the device's discovery
    // message (#57). On app start the retained message arrives as
    // device_discovered; later changes arrive as device_updated.
    this.boundOnDiscovery = (mac, config) => {
      if (mac === settings.mac) this.applyDiscovery(config).catch(this.error);
    };
    app.discoveryManager.on('device_discovered', this.boundOnDiscovery);
    app.discoveryManager.on('device_updated', this.boundOnDiscovery);
    // A sensor's readings, also on the relay or shutter that shows them (#115)
    this.boundOnReadingsDiscovered = (mac) => {
      if (mac === settings.mac) this.addMissingReadings().catch(this.error);
    };
    app.discoveryManager.on('sensors_discovered', this.boundOnReadingsDiscovered);
    // Discovery turned off, and other devices on the same Topic (any device's discovery can change that)
    if (this.getStoreValue(DISCOVERY_OFF) === true) this.discoveryWarning = DISCOVERY_OFF_WARNING;
    this.boundOnRemoved = (mac) => {
      if (mac === settings.mac) this.onDiscoveryRemoved().catch(this.error);
    };
    this.boundOnAnyDiscovery = () => this.checkTopic();
    app.discoveryManager.on('device_removed', this.boundOnRemoved);
    for (const event of ['device_discovered', 'device_updated', 'device_removed']) app.discoveryManager.on(event, this.boundOnAnyDiscovery);
    this.checkTopic();
    this.refreshWarning();
    const known = app.discoveryManager.getDevice(settings.mac)?.config;
    if (known) await this.applyDiscovery(known).catch(this.error);
  }

  /**
   * Add the reading capabilities this device's sensors report but it lacks: devices
   * paired before #104 (sensors) or #115 (relays and shutters). Only on the device
   * that shows the readings (`readingsOutput()`). Nothing is removed.
   */
  private async addMissingReadings(): Promise<void> {
    const entry = (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string);
    const output = entry?.config?.readingsOutput();
    const driver = this.driver as unknown as TasmotaDriverBase;
    if (!output || !driver.outputsOf(this.getSettings()).includes(output)) return;
    // Remember which sensor shows each plain reading, so a renumbered or newly found sensor
    // can't take it over; an owner stays when its sensor is missing for a while (#122)
    const stored = this.readingOwners();
    const owners = { ...TasmotaDiscoveryPayload.readingOwners(entry?.sensors, stored), ...stored };
    if (JSON.stringify(owners) !== JSON.stringify(stored)) await this.setStoreValue(READING_OWNERS, owners);
    const options = TasmotaDiscoveryPayload.sensorReadingOptions(entry?.sensors, owners);
    for (const cap of TasmotaDiscoveryPayload.missingSensorReadingCapabilities(entry?.sensors, this.getCapabilities(), owners)) {
      this.log(`Sensor reports ${cap}, adding it`);
      await this.addCapability(cap);
    }
    // Title each sub-capability with its sensor's current name, which Tasmota can renumber
    for (const [cap, option] of Object.entries(options)) {
      if (this.hasCapability(cap) && this.capabilityTitle(cap) !== option.title.en) await this.setCapabilityOptions(cap, option);
    }
  }

  /**
   * Show the battery level of a battery device (`bat` 1) on the device that shows its readings
   * (#141). Homey wants battery devices to name their batteries; Tasmota doesn't say which, and
   * the drivers also pair mains devices, so the device sets it, not the driver. Nothing is removed.
   */
  private async addBattery(config: TasmotaDiscoveryPayload): Promise<void> {
    const output = config.readingsOutput();
    const driver = this.driver as unknown as TasmotaDriverBase;
    if (!config.battery || !output || !driver.outputsOf(this.getSettings()).includes(output)) return;
    if (!this.hasCapability('measure_battery')) {
      this.log('Device runs on a battery, adding its level');
      await this.addCapability('measure_battery');
    }
    const energy = this.getEnergy() ?? {};
    if (!Array.isArray(energy.batteries)) await this.setEnergy({ ...energy, batteries: ['OTHER'] });
  }

  /** Which sensor shows each plain reading capability (#122), as stored at pairing or discovery */
  private readingOwners(): ReadingOwners {
    return (this.getStoreValue(READING_OWNERS) as ReadingOwners | null) ?? {};
  }

  /** Update settings (and MQTT routing, if the topic changed) from a discovery message. */
  private async applyDiscovery(config: TasmotaDiscoveryPayload): Promise<void> {
    // A sleeping device can't answer the state query, and its retained Offline can arrive
    // before discovery or before the device registers on app start, so don't wait for it (#123)
    this.deepSleep = config.deepSleep;
    if (this.deepSleep && !this.getAvailable()) await this.setAvailable();
    await this.onDiscovery(config);
    if (this.discoveryWarning) {
      this.log('Tasmota announces this device again');
      this.discoveryWarning = null;
      await this.unsetStoreValue(DISCOVERY_OFF);
      this.refreshWarning();
    }
    this.checkType(config);
    await this.addMissingReadings();
    await this.addBattery(config);
    const changes = config.changedSettings(this.getSettings());
    if (Object.keys(changes).length === 0) return;

    this.log(`Discovery changed: ${Object.keys(changes).join(', ')}`);
    await this.setSettings(changes);

    if (TasmotaDiscoveryPayload.changesTopic(changes)) {
      const app = this.homey.app as TasmotaMqttApp;
      const settings = this.getSettings();
      app.unregisterMessageHandler(this.baseTopics(), this.boundHandleMessage);
      this.topicParts = {
        ft: settings.ft, tp: settings.tp, t: settings.t, hn: settings.hn, mac: settings.mac,
      };
      app.registerMessageHandler(this.baseTopics(), this.boundHandleMessage);
      this.requestState();
    }
  }

  /**
   * Warn when this device's driver wouldn't pair it from its discovery any
   * more, e.g. a light whose template isn't active reports a plain relay.
   * The device isn't changed: that's often temporary (#112).
   */
  private checkType(config: TasmotaDiscoveryPayload): void {
    const driver = this.driver as unknown as TasmotaDriverBase;
    const matches = driver.stillPairs(config, this.getSettings());
    if (matches === (this.typeWarning === null)) return;
    this.log(matches ? 'Discovery matches this device again' : `Discovery no longer matches this device (model ${config.model})`);
    this.typeWarning = matches ? null
      : `Tasmota now reports this device differently (model: ${config.model}). Check its module or template in Tasmota, or remove it and add it again.`;
    this.refreshWarning();
  }

  /**
   * Tasmota published an empty discovery config: its own discovery is off (SetOption19 1, or
   * Discover 0, xdrv_12_discovery.ino). The device keeps working over its topics, but changes
   * in Tasmota no longer reach Homey. The empty message clears the retained one, so nothing
   * arrives on the next app start: the store keeps the warning until discovery comes back.
   */
  private async onDiscoveryRemoved(): Promise<void> {
    if (this.discoveryWarning) return;
    this.log('Tasmota stopped announcing this device (discovery off)');
    this.discoveryWarning = DISCOVERY_OFF_WARNING;
    await this.setStoreValue(DISCOVERY_OFF, true);
    this.refreshWarning();
  }

  /** Warn when another Tasmota device uses the same Topic, naming it */
  private checkTopic(): void {
    const app = this.homey.app as TasmotaMqttApp;
    const mac = this.getSetting('mac') as string;
    const others = app.discoveryManager.sharingTopic(mac);
    const names = others.map((d) => `${d.config.displayName} (${d.config.mac})`).join(', ');
    const topic = app.discoveryManager.getDevice(mac)?.config.topicParts.t;
    const warning = others.length === 0 ? null
      : `${names} uses the same MQTT topic as this device (${topic}), so both act on Homey's commands and their states mix. `
        + 'Give one a different Topic in Tasmota.';
    if (warning === this.topicWarning) return;
    this.log(warning ? 'Another Tasmota device has the same topic' : 'No other Tasmota device has this topic now');
    this.topicWarning = warning;
    this.refreshWarning();
  }

  /** A warning of the subclass's own, shown when discovery matches (#106) */
  // eslint-disable-next-line class-methods-use-this
  protected deviceWarning(): string | null {
    return null;
  }

  /** Show the one warning a Homey device has: a type mismatch first, then the subclass's */
  protected refreshWarning(): void {
    const warning = this.typeWarning ?? this.topicWarning ?? this.discoveryWarning ?? this.deviceWarning();
    if (warning === this.shownWarning) return;
    this.shownWarning = warning;
    (warning ? this.setWarning(warning) : this.unsetWarning()).catch(this.error);
  }

  /** Called with each discovery message for this device, before settings are synced */
  // eslint-disable-next-line class-methods-use-this, @typescript-eslint/no-unused-vars, no-empty-function
  protected async onDiscovery(_config: TasmotaDiscoveryPayload): Promise<void> {}

  /** The topics this device publishes under, from its FullTopic (stat and tele) */
  private baseTopics(): string[] {
    return [buildBaseTopic(this.topicParts, PREFIX_STAT), buildBaseTopic(this.topicParts, PREFIX_TELE)];
  }

  /** Send a Tasmota command via MQTT */
  protected sendCommand(command: string, payload: string): void {
    const topic = buildTopic(this.topicParts, PREFIX_CMND, command);
    const app = this.homey.app as TasmotaMqttApp;
    app.mqttClient.publish(topic, payload);
    this.log(`CMD: ${topic} = ${payload}`);
  }

  /** Send a query that only reads state: once for all Homey devices of a Tasmota device (#140) */
  protected sendQuery(command: string, payload = ''): void {
    const topic = buildTopic(this.topicParts, PREFIX_CMND, command);
    if ((this.homey.app as TasmotaMqttApp).publishQuery(topic, payload)) this.log(`QUERY: ${topic} = ${payload}`);
  }

  /**
   * Request current device state: `STATE` for power, lights, fans and Wi-Fi, and `STATUS 10` for
   * what STATE leaves out (sensor readings, switch input states, shutter positions), which would
   * otherwise wait for the next telemetry (#138)
   */
  protected requestState(): void {
    this.sendQuery('STATE');
    this.sendQuery('STATUS', '10');
  }

  /** Handle an incoming MQTT message routed to this device */
  private handleMessage(topic: string, payload: string): void {
    // The app routes by base topic, so the suffix is the last level
    const suffix = topic.slice(topic.lastIndexOf('/') + 1);

    // LWT handling
    if (suffix === 'LWT') {
      const settings = this.getSettings();
      const lwtPayload = payload.trim().toLowerCase();
      if (lwtPayload === (settings.ofln as string).toLowerCase()) {
        // A deep-sleep device is asleep, not gone: keep it and its last readings (#123)
        if (this.deepSleep) this.setAvailable().catch(this.error);
        else this.setUnavailable('Device offline').catch(this.error);
      } else if (lwtPayload === (settings.onln as string).toLowerCase()) {
        this.setAvailable().catch(this.error);
        this.requestState();
        this.sendQuery('PowerOnState');
        this.onOnline();
      }
      return;
    }

    // Button and switch input actions on their own topic, with SetOption4 (#124)
    if (/^(BUTTON|SWITCH)\d+$/.test(suffix)) {
      try {
        this.onTasmotaInputs(JSON.parse(payload));
      } catch {
        // Ignore invalid JSON
      }
      return;
    }

    // STATE or RESULT — parse and forward to subclass
    if (suffix === 'STATE' || suffix === 'RESULT') {
      try {
        const data = JSON.parse(payload);
        if (suffix === 'RESULT') this.onTasmotaInputs(data);
        // Receiving a state response proves the device is online
        if (!this.getAvailable()) {
          this.setAvailable().catch(this.error);
        }
        this.log(`State update: ${suffix}`);
        this.onTasmotaState(data);
      } catch {
        // Ignore invalid JSON
      }
      return;
    }

    // The reply to STATUS 10: SENSOR's content under StatusSNS (#138)
    if (suffix === 'STATUS10') {
      try {
        const data = (JSON.parse(payload) as { StatusSNS?: unknown }).StatusSNS;
        if (typeof data !== 'object' || data === null) return;
        if (!this.getAvailable()) this.setAvailable().catch(this.error);
        this.onSwitchStates(data as Record<string, unknown>);
        this.onTasmotaSensor(data as Record<string, unknown>);
      } catch {
        // Ignore invalid JSON
      }
      return;
    }

    // SENSOR telemetry
    if (suffix === 'SENSOR') {
      try {
        const data = JSON.parse(payload);
        this.onSwitchStates(data);
        this.onTasmotaSensor(data);
      } catch {
        // Ignore invalid JSON
      }
      return;
    }

    // Forward any other messages
    this.onMqttMessage(topic, suffix, payload);
  }

  /** Set a capability value only if it has changed, to avoid unnecessary I/O */
  protected setCapabilityValueIfChanged(cap: string, value: unknown): void {
    if (this.hasCapability(cap) && this.getCapabilityValue(cap) !== value) {
      this.setCapabilityValue(cap, value).catch(this.error);
    }
  }

  /**
   * Whether an on/off value Tasmota reported (`POWER`, `Fade`, a `SetOption` reply) means on:
   * Tasmota reports them with the device's state texts, `StateText2` for on and `StateText1` for
   * off (GetStateText), which a user can change (#137). Undefined for anything else.
   */
  protected isOnText(value: unknown): boolean | undefined {
    const [off, on] = this.inputConfig()?.stateTexts ?? ['OFF', 'ON'];
    if (value === on) return true;
    if (value === off) return false;
    return undefined;
  }

  /** Override in subclass to handle STATE/RESULT data */
  protected onTasmotaState(data: Record<string, unknown>): void {
    const wifi = data['Wifi'] as Record<string, unknown> | undefined;
    if (wifi) {
      if (typeof wifi['Signal'] === 'number') {
        this.setCapabilityValueIfChanged('measure_signal_strength', wifi['Signal']);
      }
      if (typeof wifi['RSSI'] === 'number' && this.hasCapability('measure_wifi_percent')) {
        this.setCapabilityValueIfChanged('measure_wifi_percent', wifi['RSSI']);
      }
    }

    // Battery level, in STATE once set; 101 means not set (support_tasmota.ino, #141)
    const battery = data['BatteryPercentage'];
    if (typeof battery === 'number' && battery >= 0 && battery <= 100) this.setCapabilityValueIfChanged('measure_battery', battery);

    if (typeof data['PowerOnState'] === 'number') {
      const val = String(data['PowerOnState']);
      if (this.getSetting('power_on_state') !== val) {
        this.setSettings({ power_on_state: val }).catch(this.error);
      }
    }
  }

  async onSettings({ oldSettings, newSettings, changedKeys }: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<void> {
    if (changedKeys.includes('power_on_state')) {
      const val = String(newSettings.power_on_state);
      if (['0', '1', '2', '3', '4', '5'].includes(val)) {
        this.sendCommand('PowerOnState', val);
      }
    }
  }

  /** Called when the device's LWT says it came online, after the state queries */
  // eslint-disable-next-line class-methods-use-this
  protected onOnline(): void {}

  /**
   * SENSOR telemetry: sensor readings, on whichever reading capabilities this device has.
   * Subclasses that override it call super.
   */
  protected onTasmotaSensor(data: Record<string, unknown>): void {
    const app = this.homey.app as TasmotaMqttApp;
    for (const [capability, value, sensor] of TasmotaDiscoveryPayload.sensorReadings(data, this.getCapabilities(), this.readingOwners())) {
      if (!this.hasCapability(capability) || this.getCapabilityValue(capability) === value) continue;
      this.setCapabilityValue(capability, value).catch(this.error);
      app.triggerReadingChanged(this, capability, value, sensor);
    }
  }

  /**
   * The device's sensor readings for the reading Flow cards (#122): "Temperature", or with
   * several sensors "Temperature (BME280)" and "Temperature (SHT3X)".
   */
  /** The discovery config, for its buttons and switch inputs (#124) and state texts (#137) */
  private inputConfig(): TasmotaDiscoveryPayload | undefined {
    return (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string)?.config;
  }

  /** Run the Flow triggers for button presses and switch input actions in a message (#124) */
  private onTasmotaInputs(data: Record<string, unknown>): void {
    const config = this.inputConfig();
    if (!config || typeof data !== 'object' || data === null) return;
    for (const event of config.inputEvents(data)) this.inputEvent(event);
  }

  private inputEvent(event: InputEvent): void {
    if (event.action === 'on' || event.action === 'off') {
      this.switchStates.set(event.input, event.action === 'on');
      this.onSwitchState(event.input, event.action === 'on', false);
    }
    this.log(`Input ${event.input}: ${event.action}`);
    if (this.runsInputCards()) (this.homey.app as TasmotaMqttApp).triggerInput(this, event);
  }

  /**
   * A switch input's state, from its action or (`fromTelemetry`) its SENSOR telemetry: for a
   * subclass that shows it (#130)
   */
  // eslint-disable-next-line class-methods-use-this, @typescript-eslint/no-unused-vars, no-empty-function
  protected onSwitchState(_input: string, _on: boolean, _fromTelemetry: boolean): void {}

  /** Whether this device runs the button and switch input Flow cards (#124) */
  // eslint-disable-next-line class-methods-use-this
  protected runsInputCards(): boolean {
    return true;
  }

  /**
   * Switch input states in SENSOR telemetry (`"Switch1":"ON"`), for the "is on" condition. In
   * SwitchMode 15 and 16 Tasmota reports a change only here, so a change runs the trigger (#124).
   */
  private onSwitchStates(data: Record<string, unknown>): void {
    const config = this.inputConfig();
    if (!config) return;
    const [off, on] = config.stateTexts;
    for (const { index, mode, name } of config.switchInputs) {
      const value = data[name];
      if (value !== on && value !== off) continue;
      const input = `switch${index}`;
      const before = this.switchStates.get(input);
      if ((mode === 15 || mode === 16) && before !== undefined && before !== (value === on)) {
        this.inputEvent({ input, action: value === on ? 'on' : 'off' });
      } else {
        this.switchStates.set(input, value === on);
        this.onSwitchState(input, value === on, true);
      }
    }
  }

  /** Whether a switch input is on, if its state is known yet (#124) */
  isSwitchOn(input: string): boolean | undefined {
    return this.switchStates.get(input);
  }

  /**
   * The device's buttons or switch inputs for the Flow cards (#124). The input with this
   * device's relay number comes first: by default Tasmota's Button<n> and Switch<n> toggle
   * relay <n>, so that's the one a user expects here.
   */
  inputChoices(kind: 'button' | 'switch'): Array<{ name: string; id: string; description?: string }> {
    const config = this.inputConfig();
    if (!config) return [];
    const choices = kind === 'button'
      ? config.buttons.map((n) => ({ index: n, id: `button${n}`, name: `Button ${n}` }))
      : config.switchInputs.map(({ index, name }) => ({
        index, id: `switch${index}`, name: name === `Switch${index}` ? `Switch ${index}` : `${name} (switch ${index})`,
      }));
    const relay = Number(this.getSetting('relay_index')) || 1;
    // The press dropdown is the same for every device, so the button says when only one works
    const description = kind === 'button' && config.singlePressOnly
      ? 'Only "pressed once" works: SetOption13 is on in Tasmota' : undefined;
    return [...choices.filter((c) => c.index === relay), ...choices.filter((c) => c.index !== relay)]
      .map(({ id, name }) => ({ id, name, ...(description && { description }) }));
  }

  /** The actions a switch input reports in its SwitchMode, named for the Flow card (#124) */
  switchActionChoices(input: string): Array<{ name: string; id: string }> {
    const found = this.inputConfig()?.switchInputs.find((s) => `switch${s.index}` === input);
    const mode = found?.mode ?? -1;
    const flipped = [0, 7, 8].includes(mode);
    const names: Record<string, string> = {
      on: 'turned on',
      off: 'turned off',
      toggle: flipped ? 'flipped' : 'pressed',
      hold: [8, 9, 10].includes(mode) ? 'flipped twice' : 'held',
    };
    const actions = found ? switchActions(mode) : (['on', 'off', 'toggle', 'hold'] as const);
    return actions.map((id) => ({ id, name: names[id] }));
  }

  readingChoices(): Array<{ name: string; id: string }> {
    const caps = this.getCapabilities();
    const sensors = (this.homey.app as TasmotaMqttApp).discoveryManager.getDevice(this.getSetting('mac') as string)?.sensors;
    const fromDiscovery = new Map(TasmotaDiscoveryPayload.sensorReadingList(sensors, this.readingOwners()).map((r) => [r.capability, r]));
    return SENSOR_READINGS.flatMap(({ capability, title }) => caps
      .filter((cap) => readingBase(cap) === capability)
      .map((cap) => {
        const several = caps.some((c) => c !== cap && readingBase(c) === capability);
        const sensor = fromDiscovery.get(cap)?.sensor;
        const named = this.capabilityTitle(cap) ?? (several && sensor ? `${title} (${sensor})` : title);
        return { name: named, id: cap };
      }));
  }

  /** The title set on a sub-capability, if any */
  private capabilityTitle(cap: string): string | undefined {
    if (!cap.includes('.')) return undefined;
    try {
      const { title } = this.getCapabilityOptions(cap) as { title?: { en?: string } | string };
      return typeof title === 'string' ? title : title?.en;
    } catch {
      return undefined; // Homey throws for a capability with no options set yet
    }
  }

  /** Override in subclass to handle other MQTT messages */
  protected onMqttMessage(_topic: string, _suffix: string, _payload: string): void {
    // Base: no-op
  }

  private cleanup(): void {
    const app = this.homey.app as TasmotaMqttApp;
    app.unregisterMessageHandler(this.baseTopics(), this.boundHandleMessage);
    if (this.boundOnDiscovery) {
      app.discoveryManager.off('device_discovered', this.boundOnDiscovery);
      app.discoveryManager.off('device_updated', this.boundOnDiscovery);
    }
    if (this.boundOnReadingsDiscovered) {
      app.discoveryManager.off('sensors_discovered', this.boundOnReadingsDiscovered);
      this.boundOnReadingsDiscovered = undefined;
    }
    if (this.boundOnRemoved) app.discoveryManager.off('device_removed', this.boundOnRemoved);
    if (this.boundOnAnyDiscovery) {
      for (const event of ['device_discovered', 'device_updated', 'device_removed']) app.discoveryManager.off(event, this.boundOnAnyDiscovery);
    }
    this.boundOnRemoved = undefined;
    this.boundOnAnyDiscovery = undefined;
  }

  async onUninit(): Promise<void> {
    this.cleanup();
  }

  onDeleted(): void {
    this.cleanup();
  }
}

module.exports = TasmotaDeviceBase;
