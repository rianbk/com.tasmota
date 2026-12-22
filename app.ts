import Homey from 'homey';
import { MqttClient, type MqttConnectionOptions } from './lib/MqttClient.js';
import { DiscoveryManager } from './lib/DiscoveryManager.js';

/**
 * How long the broker can be unreachable before every device is marked
 * unavailable (#95). Longer than one reconnect attempt (5 s in MqttClient), so
 * a quick blip doesn't flash every tile.
 */
export const BROKER_GRACE_MS = 15000;

export default class TasmotaMqttApp extends Homey.App {
  mqttClient!: MqttClient;
  discoveryManager!: DiscoveryManager;
  lastMqttError: string | null = null;
  private brokerDownTimer: NodeJS.Timeout | null = null;

  async onInit(): Promise<void> {
    this.mqttClient = new MqttClient();
    this.discoveryManager = new DiscoveryManager(this.mqttClient);

    this.mqttClient.on('connected', () => {
      this.log('MQTT connected');
      this.lastMqttError = null;
      // Devices marked unavailable while the broker was down come back from
      // their retained LWT, which the subscriptions below deliver again
      this.cancelBrokerDown();
      this.discoveryManager.start();
      // Subscribe to stat/tele wildcards for all devices
      // Default Tasmota ft is "%prefix%/%topic%/" → stat/<topic>/RESULT, tele/<topic>/STATE
      this.mqttClient.subscribe(['stat/#', 'tele/#']);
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
   * Route stat/tele messages to the matching paired device.
   * Devices register themselves via `registerMessageHandler`.
   */
  // eslint-disable-next-line no-spaced-func, func-call-spacing
  private messageHandlers = new Map<string, Set<(topic: string, payload: string) => void>>();

  registerMessageHandler(deviceTopic: string, handler: (topic: string, payload: string) => void): void {
    if (!this.messageHandlers.has(deviceTopic)) {
      this.messageHandlers.set(deviceTopic, new Set());
    }
    this.messageHandlers.get(deviceTopic)!.add(handler);
  }

  unregisterMessageHandler(deviceTopic: string, handler: (topic: string, payload: string) => void): void {
    const handlers = this.messageHandlers.get(deviceTopic);
    if (handlers) {
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.messageHandlers.delete(deviceTopic);
      }
    }
  }

  private routeMessage(topic: string, payload: string): void {
    const parts = topic.split('/');
    if (parts.length < 3) return;
    const deviceTopic = parts[1];
    const handlers = this.messageHandlers.get(deviceTopic);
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
