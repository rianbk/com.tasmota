/**
 * In-process MQTT broker (Aedes) for integration tests, so the app's real
 * MqttClient and DiscoveryManager talk to a real broker instead of a mocked
 * mqtt module. Each test file starts its own broker on an ephemeral port.
 */
import { once, type EventEmitter } from 'node:events';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { Aedes, type AedesOptions, type AedesPublishPacket } from 'aedes';
import mqtt, { type MqttClient as MqttJsClient } from 'mqtt';

export interface TestBroker {
  port: number;
  url: string;
  /** Publishes the broker has accepted from clients (not $SYS), for QoS and retain checks */
  published: AedesPublishPacket[];
  /** Resolve once the broker has registered subscriptions to all these filters */
  subscribed(...filters: string[]): Promise<void>;
  /** Close, from the broker side, every client whose id starts with `prefix` (a lost connection) */
  disconnect(prefix: string): void;
  close(): Promise<void>;
}

/** `authenticate` decides each login, as a broker with users would (see refuseFirstLogins) */
export async function startBroker(opts: Pick<AedesOptions, 'authenticate'> = {}): Promise<TestBroker> {
  const broker = await Aedes.createBroker(opts);
  const server: Server = createServer(broker.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  const published: AedesPublishPacket[] = [];
  broker.on('publish', (packet, client) => {
    if (client) published.push(packet);
  });

  const subscriptions = new Set<string>();
  broker.on('subscribe', (subs) => {
    for (const sub of subs) subscriptions.add(sub.topic);
  });

  return {
    port,
    url: `mqtt://127.0.0.1:${port}`,
    published,
    async subscribed(...filters: string[]) {
      // MqttClient.subscribe() has no callback, so wait until the broker has the filters
      const deadline = Date.now() + 2000;
      while (!filters.every((f) => subscriptions.has(f))) {
        if (Date.now() > deadline) throw new Error(`Broker never saw subscription to ${filters.join(', ')}`);
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    },
    disconnect(prefix: string) {
      // Aedes keeps connected clients by id at runtime, but its types don't declare it
      const { clients } = broker as unknown as { clients: Record<string, { close(): void }> };
      for (const [id, client] of Object.entries(clients)) {
        if (id.startsWith(prefix)) client.close();
      }
    },
    async close() {
      await new Promise<void>((resolve) => {
        broker.close(() => resolve());
      });
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

/**
 * A simulated Tasmota device: an mqtt.js client with the device's last will,
 * the way Tasmota registers `tele/<topic>/LWT` = Offline (retained).
 */
export async function connectDevice(broker: TestBroker, topic: string): Promise<MqttJsClient> {
  return mqtt.connectAsync(broker.url, {
    clientId: `device_${topic}`,
    reconnectPeriod: 0,
    will: {
      topic: `tele/${topic}/LWT`, payload: Buffer.from('Offline'), retain: true, qos: 1,
    },
  });
}

/** Drop a device's connection without a clean MQTT disconnect, so the broker publishes its will */
export function dropConnection(client: MqttJsClient): void {
  client.options.reconnectPeriod = 0;
  client.stream.destroy();
}

/** Wait for an event, failing the test instead of hanging if it never comes */
export async function nextEvent<T extends unknown[]>(emitter: EventEmitter, event: string, ms = 2000): Promise<T> {
  return once(emitter, event, { signal: AbortSignal.timeout(ms) }) as Promise<T>;
}

/**
 * An `authenticate` handler that refuses the first `n` logins with "Not authorized" (CONNACK
 * return code 5), then accepts: a broker whose users aren't loaded yet, e.g. while it restarts.
 */
export function refuseFirstLogins(n: number): NonNullable<AedesOptions['authenticate']> {
  let refused = 0;
  return (_client, _username, _password, done) => {
    if (refused < n) {
      refused += 1;
      done(Object.assign(new Error('Not authorized'), { returnCode: 5 as const }), null);
    } else {
      done(null, true);
    }
  };
}
