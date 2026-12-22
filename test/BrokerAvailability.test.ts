/**
 * Devices go unavailable when the MQTT broker stays unreachable, and come back
 * from their retained LWT after it reconnects (#95). Runs the real app and
 * devices on the test harness (test/helpers/homey.ts).
 */
import {
  describe, it, expect, beforeEach, afterEach, vi,
} from 'vitest';
import { BROKER_GRACE_MS } from '../app.js';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import { createDeviceUnderTest, type DeviceUnderTest } from './helpers/homey.js';

describe('broker availability', () => {
  let dut: DeviceUnderTest<TasmotaSwitchDevice>;

  beforeEach(async () => {
    vi.useFakeTimers();
    dut = await createDeviceUnderTest(TasmotaSwitchDriver, TasmotaSwitchDevice, {
      capabilities: ['onoff'],
      settings: { relay_index: 1 },
    });
    dut.t.receive('tele/tasmota_test/LWT', 'Online');
    expect(dut.device.getAvailable()).toBe(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const brokerDown = () => dut.t.app.mqttClient.emit('disconnected');
  const brokerUp = () => dut.t.app.mqttClient.emit('connected');

  it('marks devices unavailable once the broker has been gone for the grace period', () => {
    brokerDown();
    vi.advanceTimersByTime(BROKER_GRACE_MS - 1);
    expect(dut.device.getAvailable()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(dut.device.getAvailable()).toBe(false);
    expect(dut.device.unavailableMessage).toBe('MQTT broker disconnected');
  });

  it('a quick reconnect leaves devices alone', () => {
    brokerDown();
    vi.advanceTimersByTime(BROKER_GRACE_MS / 2);
    brokerUp();
    vi.advanceTimersByTime(BROKER_GRACE_MS * 2);
    expect(dut.device.getAvailable()).toBe(true);
  });

  it('repeated disconnect reports do not restart the grace period', () => {
    brokerDown();
    vi.advanceTimersByTime(BROKER_GRACE_MS - 1000);
    brokerDown();
    vi.advanceTimersByTime(1000);
    expect(dut.device.getAvailable()).toBe(false);
  });

  it('comes back from the retained LWT after reconnecting', () => {
    brokerDown();
    vi.advanceTimersByTime(BROKER_GRACE_MS);
    brokerUp();
    expect(dut.device.getAvailable()).toBe(false); // until the device reports
    dut.t.receive('tele/tasmota_test/LWT', 'Online');
    expect(dut.device.getAvailable()).toBe(true);
  });

  it('a device that went offline during the outage stays unavailable', () => {
    brokerDown();
    vi.advanceTimersByTime(BROKER_GRACE_MS);
    brokerUp();
    dut.t.receive('tele/tasmota_test/LWT', 'Offline');
    expect(dut.device.getAvailable()).toBe(false);
    expect(dut.device.unavailableMessage).toBe('Device offline');
  });
});
