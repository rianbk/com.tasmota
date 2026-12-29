import Homey from 'homey';
import { MqttClient, type MqttConnectionOptions } from './lib/MqttClient.js';
import { DiscoveryManager } from './lib/DiscoveryManager.js';
import type { InputEvent } from './lib/TasmotaDiscoveryPayload.js';
import type TasmotaDeviceBase from './drivers/TasmotaDeviceBase.js';

/**
 * How long the broker can be unreachable before every device is marked
 * unavailable (#95). Longer than one reconnect attempt (5 s in MqttClient), so
 * a quick blip doesn't flash every tile.
 */
export const BROKER_GRACE_MS = 15000;

/** What the app always subscribes to: every device with the default FullTopic and prefixes */
const GLOBAL_SUBSCRIPTIONS = ['stat/#', 'tele/#'];

/** Whether stat/# or tele/# already delivers messages under this base topic */
function coveredByGlobal(base: string): boolean {
  return base.startsWith('stat/') || base.startsWith('tele/');
}

type MessageHandler = (topic: string, payload: string) => void;

/** State queries wait this long, and identical ones asked meanwhile go out once (#140) */
export const QUERY_DELAY_MS = 500;

export default class TasmotaMqttApp extends Homey.App {
  mqttClient!: MqttClient;
  discoveryManager!: DiscoveryManager;
  lastMqttError: string | null = null;
  private brokerDownTimer: NodeJS.Timeout | null = null;
  private readingChangedCard!: Homey.FlowCardTriggerDevice;
  private buttonPressedCard!: Homey.FlowCardTriggerDevice;
  private switchInputCard!: Homey.FlowCardTriggerDevice;

  /**
   * "A sensor reading changed" and "A sensor reading is above" (#122): Homey makes no Flow cards
   * for sub-capabilities, so a device's extra sensors (a second DS18B20) are picked here by name.
   */
  private registerReadingCards(): void {
    type ReadingArgs = { device: TasmotaDeviceBase; reading: { id: string }; value?: number };
    const choices = async (query: string, args: ReadingArgs) => args.device.readingChoices()
      .filter((choice) => choice.name.toLowerCase().includes(query.toLowerCase()));

    this.readingChangedCard = this.homey.flow.getDeviceTriggerCard('sensor_reading_changed');
    this.readingChangedCard.registerRunListener(async (args: ReadingArgs, state: { capability: string }) => args.reading.id === state.capability);
    this.readingChangedCard.registerArgumentAutocompleteListener('reading', choices);

    const above = this.homey.flow.getConditionCard('sensor_reading_above');
    above.registerRunListener(async (args: ReadingArgs) => {
      if (!args.device.hasCapability(args.reading.id)) return false;
      const value = args.device.getCapabilityValue(args.reading.id);
      return typeof value === 'number' && value > (args.value ?? 0);
    });
    above.registerArgumentAutocompleteListener('reading', choices);
  }

  /**
   * "A button was pressed", "A switch input changed" and "A switch input is on" (#124), for
   * buttons with SetOption73 and switch inputs with SetOption114. Every Homey device of a Tasmota
   * device has them, and the Flow picks the button or input.
   */
  private registerInputCards(): void {
    type InputArgs = { device: TasmotaDeviceBase; button?: { id: string }; input?: { id: string }; press?: string; action?: { id: string } };
    const matching = (query: string) => (choice: { name: string }) => choice.name.toLowerCase().includes(query.toLowerCase());

    this.buttonPressedCard = this.homey.flow.getDeviceTriggerCard('button_pressed');
    this.buttonPressedCard.registerRunListener(async (args: InputArgs, state: InputEvent) => args.button?.id === state.input
      && args.press === state.action);
    this.buttonPressedCard.registerArgumentAutocompleteListener('button', async (query: string, args: InputArgs) => args.device
      .inputChoices('button').filter(matching(query)));

    const inputs = async (query: string, args: InputArgs) => args.device.inputChoices('switch').filter(matching(query));
    this.switchInputCard = this.homey.flow.getDeviceTriggerCard('switch_input_changed');
    this.switchInputCard.registerRunListener(async (args: InputArgs, state: InputEvent) => args.input?.id === state.input
      && args.action?.id === state.action);
    this.switchInputCard.registerArgumentAutocompleteListener('input', inputs);
    this.switchInputCard.registerArgumentAutocompleteListener('action', async (query: string, args: InputArgs) => args.device
      .switchActionChoices(args.input?.id ?? '').filter(matching(query)));

    const isOn = this.homey.flow.getConditionCard('switch_input_on');
    isOn.registerRunListener(async (args: InputArgs) => args.device.isSwitchOn(args.input?.id ?? '') === true);
    isOn.registerArgumentAutocompleteListener('input', inputs);
  }

  /** Run the trigger for a button press or switch input action on a device (#124) */
  triggerInput(device: TasmotaDeviceBase, event: InputEvent): void {
    const card = event.input.startsWith('button') ? this.buttonPressedCard : this.switchInputCard;
    card.trigger(device, {}, event).catch(this.error);
  }

  /** Run "A sensor reading changed" for one reading of a device */
  triggerReadingChanged(device: TasmotaDeviceBase, capability: string, value: number, sensor: string): void {
    this.readingChangedCard.trigger(device, { value, sensor }, { capability }).catch(this.error);
  }

  async onInit(): Promise<void> {
    this.mqttClient = new MqttClient();
    this.discoveryManager = new DiscoveryManager(this.mqttClient);
    this.registerReadingCards();
    this.registerInputCards();

    this.mqttClient.on('connected', () => {
      this.log('MQTT connected');
      this.lastMqttError = null;
      // Devices marked unavailable while the broker was down come back from
      // their retained LWT, which the subscriptions below deliver again
      this.cancelBrokerDown();
      this.discoveryManager.start();
      // stat/# and tele/# cover the default FullTopic "%prefix%/%topic%/";
      // devices with another FullTopic or prefix get their own (#91)
      this.mqttClient.subscribe([...GLOBAL_SUBSCRIPTIONS, ...[...this.messageHandlers.keys()]
        .filter((base) => !coveredByGlobal(base)).map((base) => `${base}+`)]);
    });

    this.mqttClient.on('disconnected', () => {
      this.log('MQTT disconnected');
      if (!this.brokerDownTimer) {
        this.brokerDownTimer = this.homey.setTimeout(() => {
          this.brokerDownTimer = null;
          this.markDevicesUnavailable();
        }, BROKER_GRACE_MS);
      }
    });

    this.mqttClient.on('error', (err: Error) => {
      this.lastMqttError = err.message;
      this.error('MQTT error:', err.message);
    });

    // Route incoming messages to paired devices
    this.mqttClient.on('message', (topic: string, payload: string) => {
      this.routeMessage(topic, payload);
    });

    this.discoveryManager.on('device_discovered', (mac: string) => {
      this.log(`Discovered Tasmota device: ${mac}`);
    });

    this.discoveryManager.on('device_removed', (mac: string) => {
      this.log(`Tasmota device removed: ${mac}`);
    });

    // Connect using saved settings
    this.connectFromSettings();

    // Re-connect when settings change (debounced to avoid spam from multiple fields saving)
    let reconnectTimer: NodeJS.Timeout | null = null;
    this.homey.settings.on('set', (key: string) => {
      if (key.startsWith('mqtt_')) {
        if (reconnectTimer) this.homey.clearTimeout(reconnectTimer);
        reconnectTimer = this.homey.setTimeout(() => {
          this.log('MQTT settings changed, reconnecting...');
          this.connectFromSettings();
          reconnectTimer = null;
        }, 1000);
      }
    });

    this.log('Tasmota MQTT app initialized');
  }

  private connectFromSettings(): void {
    const host = this.homey.settings.get('mqtt_host') as string;
    if (!host) {
      this.log('MQTT host not configured — skipping connection');
      return;
    }

    const options: MqttConnectionOptions = {
      host,
      port: (this.homey.settings.get('mqtt_port') as number) || 1883,
      username: this.homey.settings.get('mqtt_username') as string | undefined,
      password: this.homey.settings.get('mqtt_password') as string | undefined,
      tls: (this.homey.settings.get('mqtt_tls') as boolean) || false,
      verifyTls: (this.homey.settings.get('mqtt_verify_tls') as boolean) || false,
    };

    this.mqttClient.connect(options);
  }

  /**
   * Route stat/tele messages to paired devices. Devices register the base
   * topics they publish under (`stat/<t>/`, `tele/<t>/` by default, from each
   * device's FullTopic), and a message goes to the handlers of its topic
   * without the last level. Several devices can share one (multi-relay).
   */
  private messageHandlers = new Map<string, Set<MessageHandler>>();

  /** State queries (topic and payload) waiting to go out (#140) */
  private pendingQueries = new Set<string>();

  /**
   * Publish a state query after `QUERY_DELAY_MS`, once however often it's asked meanwhile. Every
   * Homey device of a Tasmota device (each relay, a light, its inputs) asks on start and when it
   * comes online, and they share one topic and see every reply, so one query is enough (#140).
   * A device asks only once it listens, so it gets the reply of the query it joined: sending the
   * first at once and dropping the rest would leave a device that started listening just after the
   * reply without state. Home Assistant debounces its polls the same way (hatasmota/mqtt.py).
   * Returns whether this call scheduled it.
   */
  publishQuery(topic: string, payload: string): boolean {
    const key = `${topic}\n${payload}`;
    if (this.pendingQueries.has(key)) return false;
    this.pendingQueries.add(key);
    this.homey.setTimeout(() => {
      this.pendingQueries.delete(key);
      this.mqttClient.publish(topic, payload);
    }, QUERY_DELAY_MS);
    return true;
  }

  registerMessageHandler(baseTopics: string[], handler: MessageHandler): void {
    for (const base of new Set(baseTopics)) {
      let handlers = this.messageHandlers.get(base);
      if (!handlers) {
        handlers = new Set();
        this.messageHandlers.set(base, handlers);
        if (!coveredByGlobal(base)) this.mqttClient.subscribe(`${base}+`);
      }
      handlers.add(handler);
    }
  }

  unregisterMessageHandler(baseTopics: string[], handler: MessageHandler): void {
    for (const base of new Set(baseTopics)) {
      const handlers = this.messageHandlers.get(base);
      if (!handlers) continue;
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.messageHandlers.delete(base);
        if (!coveredByGlobal(base)) this.mqttClient.unsubscribe(`${base}+`);
      }
    }
  }

  private routeMessage(topic: string, payload: string): void {
    const base = topic.slice(0, topic.lastIndexOf('/') + 1);
    const handlers = this.messageHandlers.get(base);
    if (handlers) {
      for (const handler of handlers) {
        handler(topic, payload);
      }
    }
  }

  private cancelBrokerDown(): void {
    if (this.brokerDownTimer) this.homey.clearTimeout(this.brokerDownTimer);
    this.brokerDownTimer = null;
  }

  /** While the broker is unreachable, no device can be controlled or report its state */
  private markDevicesUnavailable(): void {
    this.log('MQTT broker unreachable: marking devices unavailable');
    for (const driver of Object.values(this.homey.drivers.getDrivers())) {
      for (const device of driver.getDevices()) {
        device.setUnavailable('MQTT broker disconnected').catch(this.error);
      }
    }
  }

  async onUninit(): Promise<void> {
    this.cancelBrokerDown();
    this.mqttClient.disconnect();
  }
}

module.exports = TasmotaMqttApp;
