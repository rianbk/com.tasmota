/**
 * Devices with a FullTopic other than the default "%prefix%/%topic%/" (#91):
 * state, availability and sensors arrive on topics outside stat/# and tele/#,
 * so the app subscribes for them and routes by each device's own topics.
 * Runs the real app and devices on the test harness (test/helpers/homey.ts).
 */
import {
  describe, it, expect, vi,
} from 'vitest';
import TasmotaSwitchDriver from '../drivers/tasmota_switch/driver.js';
import TasmotaSwitchDevice from '../drivers/tasmota_switch/device.js';
import { createDeviceUnderTest, createTestHomey } from './helpers/homey.js';
import { loadFixture } from './helpers/fixtures.js';

async function customTopicSwitch(ft = '%topic%/%prefix%/') {
  const dut = await createDeviceUnderTest(TasmotaSwitchDriver, TasmotaSwitchDevice, {
    capabilities: ['onoff'],
    capabilityValues: { onoff: false },
    settings: { ft, t: 'garage', relay_index: 1 },
  });
  return dut;
}

describe('custom FullTopic', () => {
  it('gets availability, state and commands on its own topics', async () => {
    const dut = await customTopicSwitch();
    dut.t.receive('garage/tele/LWT', 'Online');
    expect(dut.device.getAvailable()).toBe(true);

    dut.t.receive('garage/stat/RESULT', { POWER: 'ON' });
    expect(dut.device.getCapabilityValue('onoff')).toBe(true);

    await dut.listener('onoff')(false);
    expect(dut.t.published.at(-1)).toEqual({ topic: 'garage/cmnd/Power', payload: 'OFF' });

    dut.t.receive('garage/tele/LWT', 'Offline');
    expect(dut.device.getAvailable()).toBe(false);
  });

  it('works with a FullTopic under a fixed root', async () => {
    const dut = await customTopicSwitch('home/%prefix%/%topic%/');
    dut.t.receive('home/tele/garage/LWT', 'Online');
    dut.t.receive('home/stat/garage/RESULT', { POWER: 'ON' });
    expect(dut.device.getAvailable()).toBe(true);
    expect(dut.device.getCapabilityValue('onoff')).toBe(true);
  });

  it('works with prefixes and a Topic containing / (#99)', async () => {
    const t = await createTestHomey({ show_offline_devices: false });
    const subscribe = vi.spyOn(t.app.mqttClient, 'subscribe');
    const driver = await t.driver(TasmotaSwitchDriver);
    t.receiveFixture(loadFixture('16.1.0', 'plug-nested-topic'));
    const candidate = (await driver.onPairListDevices()).find((d) => d.data.id === 'DC4F22A1B2CD')!;
    expect(candidate.name).toBe('Shed Plug'); // online from home/tele/garage/plug/LWT
    const device = await t.addDevice(driver, TasmotaSwitchDevice, candidate);
    expect(subscribe.mock.calls.flat(2)).toEqual(expect.arrayContaining(['home/stat/garage/plug/+', 'home/tele/garage/plug/+']));

    t.receive('home/tele/garage/plug/LWT', 'Online');
    t.receive('home/stat/garage/plug/RESULT', { POWER: 'ON' });
    expect(device.getAvailable()).toBe(true);
    expect(device.getCapabilityValue('onoff')).toBe(true);

    t.clearPublished();
    await t.setFromUser(device, { onoff: false });
    expect(t.published).toEqual([{ topic: 'home/cmnd/garage/plug/Power', payload: 'OFF' }]);
  });

  it('ignores messages for another device that only share a segment', async () => {
    const dut = await customTopicSwitch();
    // Before #91 the second segment was taken as the device topic
    dut.t.receive('stat/garage/RESULT', { POWER: 'ON' });
    dut.t.receive('other/garage/RESULT', { POWER: 'ON' });
    expect(dut.device.getCapabilityValue('onoff')).toBe(false);
  });

  it('subscribes where stat/# and tele/# do not reach, and again after reconnecting', async () => {
    const t = await createTestHomey();
    const subscribe = vi.spyOn(t.app.mqttClient, 'subscribe');
    const unsubscribe = vi.spyOn(t.app.mqttClient, 'unsubscribe').mockImplementation(() => {});
    const driver = await t.driver(TasmotaSwitchDriver);
    t.receiveFixture(loadFixture('16.1.0', 'plug-custom-topic'));
    t.receiveFixture(loadFixture('16.1.0', 'plug-energy'));
    const [custom, standard] = await Promise.all(['DC4F22A1B2CC', 'DC4F22A1B2C3'].map(async (mac) => {
      const candidate = (await driver.onPairListDevices()).find((d) => d.data.id === mac)!;
      return t.addDevice(driver, TasmotaSwitchDevice, candidate);
    }));

    const subscribed = subscribe.mock.calls.flat(2);
    expect(subscribed).toContain('tasmota_A1B2CC/stat/+');
    expect(subscribed).toContain('tasmota_A1B2CC/tele/+');
    expect(subscribed.filter((s) => s.includes('A1B2C3'))).toEqual([]); // stat/# and tele/# cover it

    subscribe.mockClear();
    t.app.mqttClient.emit('connected');
    expect(subscribe.mock.calls.flat(2)).toEqual(expect.arrayContaining(['stat/#', 'tele/#', 'tasmota_A1B2CC/stat/+', 'tasmota_A1B2CC/tele/+']));

    await custom.onDeleted();
    expect(unsubscribe.mock.calls.flat(2)).toEqual(['tasmota_A1B2CC/stat/+', 'tasmota_A1B2CC/tele/+']);
    await standard.onDeleted();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('pairs as online from its own LWT topic', async () => {
    const t = await createTestHomey({ show_offline_devices: false });
    const subscribe = vi.spyOn(t.app.mqttClient, 'subscribe');
    const driver = await t.driver(TasmotaSwitchDriver);
    t.receiveFixture(loadFixture('16.1.0', 'plug-custom-topic'));
    expect(subscribe).toHaveBeenCalledWith('tasmota_A1B2CC/tele/LWT');
    expect(t.app.discoveryManager.getDevice('DC4F22A1B2CC')?.online).toBe(true);
    expect((await driver.onPairListDevices()).map((d) => d.name)).toEqual(['Garage Plug']);
  });

  it('stops listening to a custom LWT topic when the device is removed from discovery', async () => {
    const t = await createTestHomey();
    const unsubscribe = vi.spyOn(t.app.mqttClient, 'unsubscribe').mockImplementation(() => {});
    t.receiveFixture(loadFixture('16.1.0', 'plug-custom-topic'));
    t.receive('tasmota/discovery/DC4F22A1B2CC/config', '');
    expect(unsubscribe).toHaveBeenCalledWith('tasmota_A1B2CC/tele/LWT');
    expect(t.app.discoveryManager.getDevice('DC4F22A1B2CC')).toBeUndefined();
  });
});
