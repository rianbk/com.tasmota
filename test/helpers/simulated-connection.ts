/**
 * Runs a SimulatedTasmota over MQTT the way the firmware does: its own client
 * with a retained "Offline" last will on tele/<t>/LWT, retained discovery and
 * "Online" at connect, replies to cmnd/<t>/# and to the GroupTopic (cmnd/tasmotas/#),
 * and periodic tele STATE/SENSOR.
 * Used by scripts/simulate-devices.ts and the integration tests.
 */
import mqtt, { type MqttClient } from 'mqtt';
import type SimulatedTasmota from './simulated-tasmota.js';
import type { SimMessage } from './simulated-tasmota.js';

export interface ConnectionOptions {
  /** Milliseconds between tele/STATE and tele/SENSOR; 0 for none (tests) */
  telemetryMs?: number;
  /** Called for every message the device publishes and every command it receives */
  log?: (line: string) => void;
  /** Reconnect this long after the broker connection is lost (not after drop() or stop()); 0 for never */
  reconnectMs?: number;
}

export default class SimulatedConnection {
  readonly device: SimulatedTasmota;
  private readonly url: string;
  private readonly options: ConnectionOptions;
  private client: MqttClient | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(device: SimulatedTasmota, url: string, options: ConnectionOptions = {}) {
    this.device = device;
    this.url = url;
    this.options = options;
  }

  get connected(): boolean {
    return this.client?.connected ?? false;
  }

  /** Connect, publish discovery and Online, and start answering commands */
  async start(): Promise<void> {
    const { device } = this;
    const client = mqtt.connect(this.url, {
      clientId: `sim_${device.topic}_${Math.random().toString(16).slice(2, 8)}`,
      will: {
        topic: device.lwtTopic, payload: Buffer.from(device.offlinePayload), retain: true, qos: 1,
      },
      reconnectPeriod: 0,
    });
    this.client = client;
    await new Promise<void>((resolve, reject) => {
      client.once('connect', () => resolve());
      client.once('error', reject);
    });
    client.on('error', (err) => this.options.log?.(`${device.name}: MQTT error ${err.message}`));
    client.on('close', () => {
      if (this.client !== client || !this.options.reconnectMs) return; // drop() or stop() clears this.client first
      this.client = null;
      this.stopTimer();
      this.options.log?.(`${device.name}: connection lost, reconnecting`);
      // eslint-disable-next-line homey-app/global-timers
      setTimeout(() => {
        this.start().catch((err) => this.options.log?.(`${device.name}: reconnect failed, ${err.message}`));
      }, this.options.reconnectMs);
    });
    client.on('message', (topic, payload) => {
      const command = topic.split('/').pop()!;
      this.options.log?.(`  ← ${topic} ${payload.toString()}`);
      this.publish(device.command(command, payload.toString())).catch(() => {});
    });
    await client.subscribeAsync([device.topicFor('cmnd', '#'), device.groupCommandTopic]);
    await this.publish(device.startupMessages());
    if (this.options.telemetryMs) {
      // A script and tests, not the Homey app: no Homey timers here
      // eslint-disable-next-line homey-app/global-timers
      this.timer = setInterval(() => {
        this.telemetry().catch(() => {});
      }, this.options.telemetryMs);
    }
  }

  telemetry(): Promise<void> {
    const sensor = this.device.sensorTelemetry();
    return this.publish([this.device.stateTelemetry(), ...(sensor ? [sensor] : [])]);
  }

  async publish(messages: SimMessage[]): Promise<void> {
    if (!this.client?.connected) return;
    for (const msg of messages) {
      this.options.log?.(`  → ${msg.topic} ${msg.payload.slice(0, 200)}`);
      await this.client.publishAsync(msg.topic, msg.payload, { retain: msg.retain ?? false });
    }
  }

  /** Unclean disconnect (power cut, Wi-Fi loss): the broker publishes the last will */
  drop(): void {
    this.stopTimer();
    const { client } = this;
    this.client = null;
    client?.stream.destroy();
    client?.end(true);
  }

  /** Clean stop; with clearRetained, remove this device's retained messages first */
  async stop(clearRetained = false): Promise<void> {
    this.stopTimer();
    const { client } = this;
    this.client = null;
    if (client?.connected && clearRetained) {
      for (const topic of [`tasmota/discovery/${this.device.mac}/config`, `tasmota/discovery/${this.device.mac}/sensors`, this.device.lwtTopic]) {
        await client.publishAsync(topic, '', { retain: true, qos: 1 });
      }
    }
    await client?.endAsync();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
