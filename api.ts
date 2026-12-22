import mqtt from 'mqtt';
import type Homey from 'homey/lib/Homey';
import type TasmotaMqttApp from './app.js';

const api = {
  async getMqttStatus({ homey }: { homey: Homey }) {
    const app = homey.app as TasmotaMqttApp;
    if (!app.mqttClient) {
      return { connected: false, error: 'MQTT client not initialized' };
    }
    try {
      return {
        connected: app.mqttClient.connected,
        error: app.mqttClient.connected ? null : app.lastMqttError,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { connected: false, error: message };
    }
  },

  /**
   * Try to connect to a broker. The settings page posts the values in its form
   * (what Save would store), so a test checks what the user typed rather than
   * what was saved before (#89). Without a body, the saved settings are used.
   */
  async testMqttConnection({ homey, body }: { homey: Homey; body?: Record<string, unknown> }) {
    const app = homey.app as TasmotaMqttApp;
    const fromForm = body != null && Object.keys(body).length > 0;
    const value = (key: string): unknown => (fromForm ? body[key] : app.homey.settings.get(key));

    const rawHost = value('mqtt_host');
    const host = typeof rawHost === 'string' ? rawHost.trim() : '';
    if (!host) {
      return { success: false, message: 'MQTT host not configured' };
    }

    const rawPort = Number(value('mqtt_port'));
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 1883;
    const text = (key: string): string | undefined => {
      const v = value(key);
      return typeof v === 'string' && v !== '' ? v : undefined;
    };
    const username = text('mqtt_username');
    const password = text('mqtt_password');
    const tls = value('mqtt_tls') === true;
    const verifyTls = value('mqtt_verify_tls') === true;

    const protocol = tls ? 'mqtts' : 'mqtt';
    const url = `${protocol}://${host}:${port}`;

    return new Promise<{ success: boolean; message?: string }>((resolve) => {
      const client = mqtt.connect(url, {
        reconnectPeriod: 0, // Don't auto-reconnect for a test
        connectTimeout: 10000,
        clean: true,
        clientId: `homey_tasmota_test_${Math.random().toString(16).slice(2, 10)}`,
        username,
        password,
        rejectUnauthorized: tls ? verifyTls : undefined,
      });

      const timeout = app.homey.setTimeout(() => {
        client.end(true);
        resolve({ success: false, message: `Connection timed out after 10 seconds (${host}:${port})` });
      }, 10000);

      client.on('connect', () => {
        app.homey.clearTimeout(timeout);
        client.end(true);
        resolve({ success: true });
      });

      client.on('error', (err: Error) => {
        app.homey.clearTimeout(timeout);
        client.end(true);
        resolve({ success: false, message: err.message });
      });
    });
  },
};

export default api;
module.exports = api;
