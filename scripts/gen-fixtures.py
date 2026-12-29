# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Generate the Tasmota discovery fixtures in test/fixtures/tasmota/ (#72).

    uv run scripts/gen-fixtures.py            # rewrite every fixture
    uv run scripts/gen-fixtures.py OUT_DIR    # write somewhere else (e.g. to diff)

Edit DEVICES or VERSIONS here, regenerate, and review the diff: the fixtures
are checked in, and tests, pairing snapshots and the simulator read them.


Rules follow the firmware source at each tag:
- v8.5.1: tasmota/xdrv_12_home_assistant.ino (NewHAssDiscovery). rl is 1 (or 2 with SetOption30)
  for every power device, and rl[0]=1 even with no power devices (maxrl = 1). No ty/if/swn/sho.
- v9.1.0: tasmota/xdrv_12_home_assistant.ino (HassDiscoveryRelays). rl 1=relay, 2=light, 3=shutter;
  iFan: relay 1 is the light, 2-4 are 0. Adds ty, if, swn, so 4/82/114.
- v16.1.0: tasmota/tasmota_xdrv_driver/xdrv_12_discovery.ino. Same rl rules; arrays are 32 long
  (MAX_RELAYS_SET/MAX_SWITCHES_SET/MAX_KEYS_SET); adds cam, so 117, bat, dslp, sho, sht.
All published retained at QoS 0 (Tasmota publishes QoS 0 unless built with USE_MQTT_QOS).
"""
import json
import os
import sys

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'test', 'fixtures', 'tasmota')

DEVICES = {
    # key: (module, mac, power devices, light subtype, linked, ifan, shutters, sensors sn)
    'plug-energy': dict(md='Sonoff Pow R2', mac='DC4F22A1B2C3', fn=['Desk Plug'], power=1, lt_st=0, ifan=False, shutters=0,
                        sn={'Time': '2026-12-22T08:00:00', 'ENERGY': {'TotalStartTime': '2026-01-01T00:00:00', 'Total': 12.345,
                            'Yesterday': 0.512, 'Today': 0.128, 'Power': 42, 'ApparentPower': 50, 'ReactivePower': 27,
                            'Factor': 0.84, 'Voltage': 240, 'Current': 0.208}}),
    'dual-relay': dict(md='Sonoff Dual R2', mac='DC4F22A1B2C4', fn=['Porch', 'Garden'], power=2, lt_st=0, ifan=False, shutters=0,
                       sn={'Time': '2026-12-22T08:00:00'}),
    'rgbcw-bulb': dict(md='Sonoff B1', mac='DC4F22A1B2C5', fn=['Lounge Lamp'], power=1, lt_st=5, ifan=False, shutters=0,
                       sn={'Time': '2026-12-22T08:00:00'}),
    'shutter': dict(md='Shelly 2.5', mac='DC4F22A1B2C6', fn=['Blind', 'Blind 2'], power=2, lt_st=0, ifan=False, shutters=1,
                    sn={'Time': '2026-12-22T08:00:00', 'Shutter1': {'Position': 50, 'Direction': 0, 'Target': 50, 'Tilt': 0}}),
    'ifan03': dict(md='Sonoff iFan03', mac='DC4F22A1B2C7', fn=['Ceiling Fan', 'Tasmota2', 'Tasmota3', 'Tasmota4'], power=4, lt_st=0,
                   ifan=True, shutters=0, sn={'Time': '2026-12-22T08:00:00'}),
    # SetOption30 1: relays exposed as lights (#81). 9.1.0/16.1.0 keep rl 1 and report so.30; 8.5.1 sends rl 2
    'dual-relay-so30': dict(md='Sonoff Dual R2', mac='DC4F22A1B2C9', fn=['Hall Light', 'Stair Light'], power=2, lt_st=0, ifan=False,
                            shutters=0, so30=True, sn={'Time': '2026-12-22T08:00:00'}),
    # A relay plus a PWM light: the light is the last power output (Light.device = devices_present,
    # xdrv_04_light.ino), so it is Power2, not Power (= Power1, the relay)
    'relay-dimmer': dict(md='Generic', mac='DC4F22A1B2CA', fn=['Kitchen Fan', 'Kitchen Light'], power=2, lt_st=1, ifan=False,
                         shutters=0, sn={'Time': '2026-12-22T08:00:00'}),
    # The same with SetOption30 1: the relay is also a light
    'relay-dimmer-so30': dict(md='Generic', mac='DC4F22A1B2CB', fn=['Porch Light', 'Porch Dimmer'], power=2, lt_st=1, ifan=False,
                              shutters=0, so30=True, sn={'Time': '2026-12-22T08:00:00'}),
    # A custom FullTopic (#91): messages are <topic>/stat/RESULT, <topic>/tele/LWT, outside stat/# and tele/#
    'plug-custom-topic': dict(md='Sonoff Basic', mac='DC4F22A1B2CC', fn=['Garage Plug'], power=1, lt_st=0, ifan=False, shutters=0,
                              ft='%topic%/%prefix%/', sn={'Time': '2026-12-22T08:00:00'}),
    # Prefixes and a Topic with / (#99): Tasmota allows both (MakeValidMqtt keeps /),
    # so messages are home/stat/garage/plug/RESULT and so on
    'plug-nested-topic': dict(md='Sonoff Basic', mac='DC4F22A1B2CD', fn=['Shed Plug'], power=1, lt_st=0, ifan=False, shutters=0,
                              t='garage/plug', tp=['home/cmnd', 'home/stat', 'home/tele'], sn={'Time': '2026-12-22T08:00:00'}),
    # Two relays with a meter per channel (ADE7953, xnrg_07_ade7953.ino): phase_count 2, common voltage
    # and frequency, so Voltage is a number and Power, Current and the rest are per-channel arrays
    # (EnergyFmt, xdrv_03_energy.ino); Total, Today and Yesterday are summed (SetOption129 0),
    # and PowerTotal is added (#103)
    'dual-relay-energy': dict(md='Shelly 2.5', mac='DC4F22A1B2CE', fn=['Heater', 'Towel Rail'], power=2, lt_st=0, ifan=False,
                              shutters=0, sn={'Time': '2026-12-22T08:00:00', 'ENERGY': {'TotalStartTime': '2026-01-01T00:00:00',
                                  'Total': 8.21, 'Yesterday': 1.12, 'Today': 0.64, 'Power': [1200, 85], 'PowerTotal': 1285,
                                  'ApparentPower': [1210, 92], 'ReactivePower': [155, 35], 'Factor': [0.99, 0.92], 'Frequency': 50,
                                  'Voltage': 238, 'Current': [5.08, 0.39]}}),
    # Several sensors on one device (#104), payloads per the drivers at v16.1.0: SCD30
    # (xsns_42_scd30.ino), PMS5003 (xsns_18_pms5003.ino), TSL2561 (xsns_16_tsl2561.ino),
    # VEML6070 (xsns_11_veml6070.ino), SR04 (xsns_22_sr04.ino, cm)
    'sensor-air': dict(md='Generic', mac='DC4F22A1B2CF', fn=['Office Air'], power=0, lt_st=0, ifan=False, shutters=0,
                       sn={'Time': '2026-12-22T08:00:00',
                           'SCD30': {'CarbonDioxide': 612, 'Temperature': 22.4, 'Humidity': 41.0, 'DewPoint': 8.5},
                           'PMS5003': {'CF1': 3, 'CF2.5': 5, 'CF10': 6, 'PM1': 3, 'PM2.5': 5, 'PM10': 6, 'PB0.3': 540,
                                       'PB0.5': 160, 'PB1': 30, 'PB2.5': 4, 'PB5': 1, 'PB10': 0},
                           'TSL2561': {'Illuminance': 312.512, 'IR': 45, 'Broadband': 180},
                           'VEML6070': {'UvIndex': 2.15, 'UvIndexText': 'Low', 'UvPower': 0.215},
                           'SR04': {'Distance': 123.4}, 'TempUnit': 'C'}),
    'sensor-bme280': dict(md='Generic', mac='DC4F22A1B2C8', fn=['Bedroom Climate'], power=0, lt_st=0, ifan=False, shutters=0,
                          sn={'Time': '2026-12-22T08:00:00', 'BME280': {'Temperature': 21.5, 'Humidity': 45.2, 'DewPoint': 9.1,
                              'Pressure': 1013.2}, 'PressureUnit': 'hPa', 'TempUnit': 'C'}),
    # A relay device with a sensor (#115), shaped on the Sonoff THR320D capture in #36: two outputs
    # (a latching relay and Relay3) and an SI7021 on the sensor port (xsns_06_dht_v5.ino,
    # GPIO_SI7021; TempHumDewShow adds DewPoint). Shutter mode (SetOption80 1, ShutterRelay1 1)
    # makes both outputs one shutter
    'thr320d': dict(md='Sonoff THR320D', mac='DC4F22A1B2D0', fn=['Table Up', 'Table Down'], power=2, lt_st=0, ifan=False, shutters=0,
                    sn={'Time': '2026-12-22T08:00:00', 'SI7021': {'Temperature': 20.6, 'Humidity': 55.4, 'DewPoint': 11.2},
                        'TempUnit': 'C'}),
    # A battery sensor with DeepSleep (#123): discovery says bat 1 and dslp 1 (Tasmota 13+, so
    # 16.1.0 only), and between wake-ups the retained LWT is Offline, published before each sleep
    # (xdrv_29_deepsleep.ino, DeepSleep docs)
    'sensor-deepsleep': dict(md='Generic', mac='DC4F22A1B2D2', fn=['Garden Sensor'], power=0, lt_st=0, ifan=False, shutters=0,
                             bat=1, dslp=1, lwt='Offline', since='16.1.0',
                             sn={'Time': '2026-12-22T08:00:00', 'BME280': {'Temperature': 14.2, 'Humidity': 71.5, 'DewPoint': 9.1,
                                 'Pressure': 1009.8}, 'PressureUnit': 'hPa', 'TempUnit': 'C'}),
    # Two DS18B20s on one relay device (#122): with more than one, the driver names them
    # DS18B20-1, DS18B20-2 (IndexSeparator '-', SetOption64 0) and adds each one's Id
    # (xsns_05_ds18x20.ino)
    'th-ds18b20x2': dict(md='Sonoff TH', mac='DC4F22A1B2D3', fn=['Boiler'], power=1, lt_st=0, ifan=False, shutters=0,
                         sn={'Time': '2026-12-22T08:00:00', 'DS18B20-1': {'Id': '01144A0CB2AA', 'Temperature': 21.0},
                             'DS18B20-2': {'Id': '0316A2795B5C', 'Temperature': 55.0}, 'TempUnit': 'C'}),
    # SetOption73 and SetOption114 (#124): three buttons on two relays; switch 1 a door contact
    # renamed with SwitchText (SwitchMode 1, follow), switch 2 a push button with hold (SwitchMode 5)
    'wall-inputs': dict(md='Sonoff Dual R3', mac='DC4F22A1B2D4', fn=['Hall', 'Landing'], power=2, lt_st=0, ifan=False,
                        shutters=0, since='9.1.0', btn=[1, 1, 1], swc=[1, 5], swn=['Door', 'Switch2'], so73=1, so114=1,
                        sn={'Time': '2026-12-22T08:00:00', 'Door': 'OFF', 'Switch2': 'OFF'}),
    'thr320d-shutter': dict(md='Sonoff THR320D', mac='DC4F22A1B2D1', fn=['Table', 'Table 2'], power=2, lt_st=0, ifan=False,
                            shutters=1, sn={'Time': '2026-12-22T08:00:00',
                                'Shutter1': {'Position': 0, 'Direction': 0, 'Target': 0, 'Tilt': 0},
                                'SI7021': {'Temperature': 20.6, 'Humidity': 55.4, 'DewPoint': 11.2}, 'TempUnit': 'C'}),
    # An RGBCW bulb with colour and white unlinked (SetOption37 128, lk 0, #133): the light takes two
    # power outputs, RGB then white (devices_present 2), reported as POWER1/Dimmer1 and POWER2/Dimmer2
    'rgbcw-unlinked': dict(md='Sonoff B1', mac='DC4F22A1B2D6', fn=['Patio Lamp', 'Tasmota2'], power=2, lt_st=5, lk=0, ifan=False,
                           shutters=0, since='9.1.0', sn={'Time': '2026-12-22T08:00:00'}),
    # Two shutters on a 4-channel relay (ShutterRelay1 1, ShutterRelay2 3, #135); shutter 2 has
    # tilt set up (ShutterTiltConfig2 -90 90 ...), so `sht` differs per shutter
    'dual-shutter': dict(md='Sonoff 4CH Pro', mac='DC4F22A1B2D5', fn=['Kitchen Blind', 'Kitchen Blind 2', 'Office Blind', 'Office Blind 2'],
                         power=4, lt_st=0, ifan=False, shutters=2, sht=[[0, 0, 0], [-90, 90, 20]],
                         sn={'Time': '2026-12-22T08:00:00',
                             'Shutter1': {'Position': 20, 'Direction': 0, 'Target': 20, 'Tilt': 0},
                             'Shutter2': {'Position': 70, 'Direction': 0, 'Target': 70, 'Tilt': 0}}),
}

VERSIONS = {
    '8.5.1': dict(source='tasmota/xdrv_12_home_assistant.ino at v8.5.1 (NewHAssDiscovery)', relays=8, switches=8, keys=4),
    '9.1.0': dict(source='tasmota/xdrv_12_home_assistant.ino at v9.1.0 (HassDiscoveryRelays, NewHAssDiscovery)', relays=8, switches=8, keys=4),
    '16.1.0': dict(source='tasmota/tasmota_xdrv_driver/xdrv_12_discovery.ino at v16.1.0 (TasDiscoverMessage)', relays=32, switches=32, keys=32),
}


def relay_list(ver, d, n):
    out = [0] * n
    if ver == '8.5.1':
        maxrl = d['power'] if d['power'] else 1  # (!devices_present) ? 1 : devices_present
        for i in range(min(maxrl, n)):
            out[i] = 2 if d.get('so30') else 1  # SetOption30: hass_light
        return out
    linked = d.get('lk', 1) == 1 or d['lt_st'] < 4  # unlinked only matters from RGBW (LST_RGBW)
    light_idx = n + 1
    if d['lt_st'] > 0:
        light_idx = d['power'] - 1 if linked else d['power'] - 2
    shutter = [0] * n
    for i in range(2 * d['shutters']):
        shutter[i] = 1  # ShutterRelay1 1, ShutterRelay2 3: two relays each
    for i in range(min(d['power'], n)):
        if shutter[i]:
            out[i] = 3
        elif i >= light_idx or (d['ifan'] and i == 0):
            out[i] = 2
        elif not d['ifan']:
            out[i] = 1
    return out


def config(ver, d):
    v = VERSIONS[ver]
    topic = d.get('t', 'tasmota_' + d['mac'][-6:])
    p = {
        'ip': '192.0.2.' + str(int(d['mac'][-2:], 16) % 200 + 10),
        'dn': d['fn'][0],
        # MAX_FRIENDLYNAMES (8) entries; names up to max(devices_present, 1), then null
        'fn': (d['fn'] if d['power'] else d['fn'][:1]) + [None] * (8 - (len(d['fn']) if d['power'] else 1)),
        'hn': f"tasmota-{d['mac'][-6:]}-{int(d['mac'][-4:], 16) % 10000:04d}",
        'mac': d['mac'],
        'md': d['md'],
    }
    if ver != '8.5.1':
        p['ty'] = 0
        p['if'] = 1 if d['ifan'] else 0
    if ver == '16.1.0':
        p['cam'] = 0
    p.update({
        'ofln': 'Offline', 'onln': 'Online', 'state': ['OFF', 'ON', 'TOGGLE', 'HOLD'],
        'sw': ver, 't': topic, 'ft': d.get('ft', '%prefix%/%topic%/'), 'tp': d.get('tp', ['cmnd', 'stat', 'tele']),
        'rl': relay_list(ver, d, v['relays']),
        # SwitchMode per input only with SetOption114, else -1 (xdrv_12_discovery.ino)
        'swc': (d.get('swc', []) + [-1] * v['switches'])[:v['switches']],
    })
    if ver != '8.5.1':
        p['swn'] = (d.get('swn', []) + [None] * v['switches'])[:v['switches']]
    # 1 per button in use only with SetOption73
    p['btn'] = (d.get('btn', []) + [0] * v['keys'])[:v['keys']]
    if ver == '8.5.1':
        p['so'] = {'11': 0, '13': 0, '17': 0, '20': 0, '30': 0, '68': 0, '73': 0, '80': 1 if d['shutters'] else 0}
    else:
        p['so'] = {'4': 0, '11': 0, '13': 0, '17': 0, '20': 0, '30': 0, '68': 0, '73': 0, '82': 0, '114': 0}
        if ver == '16.1.0':
            p['so']['117'] = 0
    for opt in ('30', '73', '114'):
        if d.get('so' + opt):
            p['so'][opt] = 1
    # 8.5.1/9.1.0 send light_controller.isCTRGBLinked() (true by default); 16.1.0 sends it only for lights
    p['lk'] = d.get('lk', 1) if ver != '16.1.0' or d['lt_st'] > 0 else 0
    p['lt_st'] = d['lt_st']
    if ver == '16.1.0':
        p['bat'] = d.get('bat', 0)
        p['dslp'] = d.get('dslp', 0)
        p['sho'] = [0] * d['shutters']
        p['sht'] = d.get('sht', [[0, 0, 0]] * d['shutters'])
    p['ver'] = 1
    return topic, p


for ver, v in VERSIONS.items():
    os.makedirs(f'{OUT}/{ver}', exist_ok=True)
    for name, d in DEVICES.items():
        if 'since' in d and list(VERSIONS).index(ver) < list(VERSIONS).index(d['since']):
            continue
        topic, cfg = config(ver, d)
        fixture = {
            'tasmota': ver,
            'device': d['md'],
            'source': v['source'],
            'messages': [
                {'topic': f"tasmota/discovery/{d['mac']}/config", 'retain': True, 'qos': 0, 'payload': cfg},
                {'topic': f"tasmota/discovery/{d['mac']}/sensors", 'retain': True, 'qos': 0, 'payload': {'sn': d['sn'], 'ver': 1}},
                {'topic': cfg['ft'].replace('%prefix%', cfg['tp'][2]).replace('%topic%', topic) + 'LWT', 'retain': True, 'qos': 0, 'payload': d.get('lwt', 'Online')},
            ],
        }
        with open(f'{OUT}/{ver}/{name}.json', 'w') as f:
            json.dump(fixture, f, indent=2)
            f.write('\n')
print(f'Wrote {sum(1 for ver in VERSIONS for d in DEVICES.values() if list(VERSIONS).index(ver) >= list(VERSIONS).index(d.get("since", ver)))} fixtures to {os.path.normpath(OUT)}')
