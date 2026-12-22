/**
 * api.ts testMqttConnection against a real in-process broker (#89): the
 * settings page posts its form, and the test must use those values rather
 * than the saved settings.
 */
import {
  describe, it, expect, beforeEach, afterEach,
} from 'vitest';
import api from '../../api.js';
import { startBroker, type TestBroker } from '../helpers/broker.js';

/** The `homey` an API handler receives, with saved settings */
function fakeHomey(saved: Record<string, unknown>) {
  const homey = {
    settings: { get: (key: string) => saved[key] },
    setTimeout,
    clearTimeout,
  };
  return { app: { homey } } as never;
}

describe('testMqttConnection (real broker)', () => {
  let broker: TestBroker;
  const unreachable = { mqtt_host: '127.0.0.1', mqtt_port: 1 };

  beforeEach(async () => {
    broker = await startBroker();
  });

  afterEach(async () => {
    await broker.close();
  });

  it('tests the posted form, not the saved settings', async () => {
    const result = await api.testMqttConnection({
      homey: fakeHomey(unreachable),
      body: { mqtt_host: '127.0.0.1', mqtt_port: broker.port, mqtt_tls: false },
    });
    expect(result).toEqual({ success: true });
  });

  it('reports a failure for the posted form even when the saved settings work', async () => {
    const result = await api.testMqttConnection({
      homey: fakeHomey({ mqtt_host: '127.0.0.1', mqtt_port: broker.port }),
      body: unreachable,
    });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/ECONNREFUSED/);
  });

  it('falls back to the saved settings without a body', async () => {
    const result = await api.testMqttConnection({
      homey: fakeHomey({ mqtt_host: '127.0.0.1', mqtt_port: broker.port }),
      body: {},
    });
    expect(result).toEqual({ success: true });
  });

  it('needs a host', async () => {
    const result = await api.testMqttConnection({ homey: fakeHomey({}), body: { mqtt_host: '  ', mqtt_port: 1883 } });
    expect(result).toEqual({ success: false, message: 'MQTT host not configured' });
  });

  it('never returns the password', async () => {
    const result = await api.testMqttConnection({
      homey: fakeHomey({}),
      body: { ...unreachable, mqtt_username: 'user', mqtt_password: 'not-a-real-secret' },
    });
    expect(JSON.stringify(result)).not.toContain('not-a-real-secret');
  });
});
