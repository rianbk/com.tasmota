import { EventEmitter } from 'events';
import { MqttClient } from './MqttClient.js';
import { TasmotaDiscoveryPayload, type SensorsPayload } from './TasmotaDiscoveryPayload.js';
import { buildLwtTopic, buildTopic, PREFIX_CMND } from './TopicBuilder.js';

export interface DiscoveredDevice {
  config: TasmotaDiscoveryPayload;
  sensors?: SensorsPayload;
  online: boolean;
}

const DISCOVERY_TOPIC = 'tasmota/discovery/#';
const DISCOVERY_PREFIX = 'tasmota/discovery/';
/** LWT of every device with the default FullTopic and prefixes; others are subscribed to one by one (#91) */
const LWT_TOPIC = 'tele/+/LWT';
const DEFAULT_LWT = /^tele\/[^/]+\/LWT$/;
const LWT_SUFFIX = '/LWT';

/**
 * Subscribes to Tasmota native MQTT discovery and maintains a cache of discovered devices.
 */
export class DiscoveryManager extends EventEmitter {
  private devices = new Map<string, DiscoveredDevice>();
  /** Online state by LWT topic, kept for devices whose discovery hasn't arrived yet */
  private lwtCache = new Map<string, boolean>();
  /**
   * Sensors discovery for a MAC whose config hasn't arrived: both are retained, and on start the
   * broker can replay them in either order. Kept until the config comes (#139), as Home Assistant
   * does (hatasmota/discovery.py).
   */
  private pendingSensors = new Map<string, SensorsPayload>();
  private mqttClient: MqttClient;
  private started = false;

  constructor(mqttClient: MqttClient) {
    super();
    // Every paired device listens for its own discovery updates, so the number of
    // listeners grows with the number of devices: not a leak (#109)
    this.setMaxListeners(0);
    this.mqttClient = mqttClient;
  }

  /** Start listening for discovery and LWT messages. Call after MQTT is connected. */
  start(): void {
    this.devices.clear();
    this.lwtCache.clear();
    this.mqttClient.subscribe(DISCOVERY_TOPIC);
    this.mqttClient.subscribe(LWT_TOPIC);
    if (!this.started) {
      this.mqttClient.on('message', this.onMessage);
      this.started = true;
    }
  }

  private onMessage = (topic: string, payload: string): void => {
    if (topic.startsWith(DISCOVERY_PREFIX)) {
      // Topic format: tasmota/discovery/<MAC>/<type>
      const rest = topic.slice(DISCOVERY_PREFIX.length);
      const slashIndex = rest.indexOf('/');
      if (slashIndex === -1) return;

      const mac = rest.slice(0, slashIndex);
      const messageType = rest.slice(slashIndex + 1);

      if (messageType === 'config') {
        this.handleConfig(mac, payload);
      } else if (messageType === 'sensors') {
        this.handleSensors(mac, payload);
      }
    } else if (topic.endsWith(LWT_SUFFIX)) {
      this.handleLwt(topic, payload);
    }
  };

  private handleConfig(mac: string, payload: string): void {
    // Empty payload means device removed
    if (!payload || payload.trim() === '') {
      if (this.devices.has(mac)) {
        const removed = this.devices.get(mac)!;
        const lwtTopic = buildLwtTopic(removed.config.topicParts);
        this.lwtCache.delete(lwtTopic);
        this.devices.delete(mac);
        this.releaseLwt(lwtTopic);
        this.emit('device_removed', mac);
      }
      this.pendingSensors.delete(mac);
      return;
    }

    const config = TasmotaDiscoveryPayload.parse(payload);
    if (!config) return;

    // Validate MAC in topic matches MAC in payload
    if (config.mac.toUpperCase().replace(/:/g, '') !== mac.toUpperCase().replace(/:/g, '')) {
      return;
    }

    // A device whose FullTopic or tele prefix isn't the default publishes its
    // LWT outside tele/+/LWT: subscribe to it (retained, so it arrives now)
    const lwtTopic = buildLwtTopic(config.topicParts);
    if (!DEFAULT_LWT.test(lwtTopic)) this.mqttClient.subscribe(lwtTopic);

    const existing = this.devices.get(mac);
    if (existing) {
      const oldLwt = buildLwtTopic(existing.config.topicParts);
      existing.config = config;
      if (oldLwt !== lwtTopic) this.releaseLwt(oldLwt);
      this.emit('device_updated', mac, config);
    } else {
      const online = this.lwtCache.get(lwtTopic) ?? false;
      const sensors = this.pendingSensors.get(mac);
      this.pendingSensors.delete(mac);
      this.devices.set(mac, { config, online, ...(sensors ? { sensors } : {}) });
      this.emit('device_discovered', mac, config);
      if (sensors) this.emit('sensors_discovered', mac, sensors);
    }
  }

  private handleSensors(mac: string, payload: string): void {
    if (!payload || payload.trim() === '') return;

    try {
      const sensors = JSON.parse(payload) as SensorsPayload;
      if (sensors.ver !== 1) return;

      const device = this.devices.get(mac);
      if (device) {
        device.sensors = sensors;
        this.emit('sensors_discovered', mac, sensors);
      } else {
        this.pendingSensors.set(mac, sensors);
      }
    } catch {
      // Ignore invalid JSON
    }
  }

  /** Unsubscribe from a custom LWT topic once no discovered device uses it */
  private releaseLwt(lwtTopic: string): void {
    if (DEFAULT_LWT.test(lwtTopic)) return;
    const inUse = [...this.devices.values()].some((d) => buildLwtTopic(d.config.topicParts) === lwtTopic);
    if (!inUse) this.mqttClient.unsubscribe(lwtTopic);
  }

  private handleLwt(lwtTopic: string, payload: string): void {
    const isOnline = payload.trim().toLowerCase() === 'online';
    this.lwtCache.set(lwtTopic, isOnline);
    for (const [mac, entry] of this.devices) {
      if (buildLwtTopic(entry.config.topicParts) === lwtTopic) {
        entry.online = isOnline;
        this.emit('device_lwt', mac, isOnline);
        break;
      }
    }
  }

  /** Get all discovered devices (returns a copy to prevent external mutation) */
  getDiscoveredDevices(): Map<string, DiscoveredDevice> {
    return new Map(this.devices);
  }

  /** Get a specific device by MAC */
  getDevice(mac: string): DiscoveredDevice | undefined {
    return this.devices.get(mac);
  }

  /**
   * Other Tasmota devices with the same command topic as this one: two devices left on the same
   * Topic both act on its commands and their replies can't be told apart.
   */
  sharingTopic(mac: string): DiscoveredDevice[] {
    const own = this.devices.get(mac);
    if (!own) return [];
    const topic = buildTopic(own.config.topicParts, PREFIX_CMND, '');
    return [...this.devices.entries()]
      .filter(([other, d]) => other !== mac && buildTopic(d.config.topicParts, PREFIX_CMND, '') === topic)
      .map(([, d]) => d);
  }
}
