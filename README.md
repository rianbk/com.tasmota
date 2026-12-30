# Tasmota for Homey

[![Validate & Test](https://github.com/rianbk/com.tasmota/actions/workflows/validate.yml/badge.svg)](https://github.com/rianbk/com.tasmota/actions/workflows/validate.yml)

Control your Tasmota-flashed devices directly from Homey using MQTT. Devices are automatically discovered via Tasmota's native MQTT discovery protocol — no manual configuration needed.

**[Install from the Homey App Store](https://homey.app/en-au/app/com.tasmota/Tasmota/)**

## Supported Device Types

| Type | Homey Class | Capabilities |
|------|------------|-------------|
| **Light** | light | on/off, dimming, color temperature, RGB color; Flow cards can fade over a duration ("in 5 seconds", Tasmota 9.3.0 or later) |
| **Switch/Relay** | socket | on/off; power, energy, voltage, current and frequency on devices with an energy monitor, and energy exported (solar or a battery) on a single-relay meter that measures it (per relay on multi-channel meters such as the Shelly 2.5); sensor readings on relay 1 when the device also has a sensor |
| **Sensor** | sensor | temperature, humidity, pressure, light level, CO2, particulates (PM1, PM2.5, PM10), UV index, distance, soil moisture, weight |
| **Shutter/Blind** | blinds | position, direction, tilt when it's set up in Tasmota; follows `ShutterInvert`; one device per shutter when Tasmota runs several; sensor readings when the device also has a sensor |
| **Input** | sensor | a door contact, motion sensor or other switch input as its own device: contact, motion or generic alarm |
| **Fan** (iFan) | fan | fan on/off (on resumes the last speed), fan speed (Homey slider and Flow cards, plus a "Set fan speed to off/low/medium/high" action). The iFan's light pairs separately as a Light device. |

Multi-relay devices (e.g., Sonoff Dual, 4CH) automatically create separate Homey devices per channel. A device with relays and a sensor (e.g. Sonoff THR320D, Sonoff TH, a 4CH with a DS18B20) shows the sensor's readings on one of them: the shutter if it has one, otherwise relay 1. Devices added with an earlier version pick the readings up automatically. The ESP32's own chip temperature (`SetOption146`) isn't shown as a reading. With `SetOption30 1` (relays shown as lights), each relay pairs as its own on/off light. With colour and white unlinked (`SetOption37`), an RGBW or RGBCW light pairs as two lights, colour and white. On a device with relays and a dimmable light, the light pairs as its own Light device on its own output.

With several sensors that report the same reading, such as two DS18B20s, the first sensor shows as the usual reading and each other one gets its own, named after the sensor ("Temperature (DS18B20-2)"). Use the **A sensor reading changed** and **A sensor reading is above** Flow cards to pick a reading by sensor. DS18B20s are tracked by serial number, so adding another one, which renumbers them in Tasmota, moves no reading; Tasmota's `DS18Alias` command gives them fixed names of your own.

Buttons and switch inputs can run Flows. In Tasmota, turn on `SetOption73 1` for buttons or `SetOption114 1` for switch inputs. This detaches them from the relay: Tasmota then reports each press instead of switching the relay, so add a Flow if you still want the button to switch it. Every Homey device of that Tasmota device then has these Flow cards, where you pick the button or input (the one with the device's relay number comes first):

- **A button was pressed**: pressed once, twice, three, four or five times, or held. With `SetOption13 1` (instant single press), Tasmota only reports pressed once, and the card's button list says so.
- **A switch input changed**: turned on or off, pressed, held or flipped, depending on the input's `SwitchMode`. Inputs show under their `SwitchText` name.
- **A switch input is on**.

A switch input with a door contact, motion sensor or similar wired to it can also be its own device, so it can go in its own zone and works like any other contact or motion sensor in Homey. With `SetOption114 1`, add it as a **Tasmota Input** device. It's offered when its `SwitchMode` reports its state as it changes: 1 or 2 (follow), 9 or 10 (follow, with hold), 13 or 14 (PIR: Tasmota only reports motion, so it turns off after a second) and 15 or 16. The device's **Shows as** setting picks contact sensor, motion sensor or generic sensor, guessed at first from the input's `SwitchText` name, such as "Door".

Battery sensors that use Tasmota's DeepSleep (Tasmota 13 or later) stay available while they sleep, showing the readings from their last wake-up. You can add them while they're asleep. A battery device shows its battery level once Tasmota knows it: set it with the `BatteryPercentage` command (for example from a rule), since Tasmota doesn't measure it itself.

The [support matrix](docs/support-matrix.md) lists what Tasmota offers, what Homey can show and what this app supports, including what isn't supported yet.

## Requirements

- **Homey Pro** with Homey firmware 12.9+
- **Tasmota 9.1 or later** on your devices. Tasmota 8.5.1 also sends discovery, but it doesn't identify lights, shutters, fans or sensor-only devices, so they pair as plain switches.
- **MQTT broker** on your network (e.g., Mosquitto). A broker app running on the same Homey also works: enter the Homey's LAN IP address as the broker host, not `localhost` or `127.0.0.1`, because Homey apps run in separate sandboxes. Point your Tasmota devices at the same IP and port.
- Tasmota's `SetOption19` must be `0` (native discovery — this is the default)

## Setup

1. Install the app on your Homey
2. Go to the app settings and enter your MQTT broker address and credentials
3. Add devices — your Tasmota devices will appear automatically in the pairing list

## Troubleshooting

This section covers the Homey app. For help with Tasmota itself (flashing, getting a device onto Wi-Fi, templates, device settings), Tasmota's community is the best place:

- [Tasmota troubleshooting](https://tasmota.github.io/docs/Troubleshooting/)
- [Tasmota discussions](https://github.com/arendst/Tasmota/discussions)
- [Tasmota Discord](https://discord.gg/Ks2Kzd4)

Questions about the app: the [Homey Community thread](https://community.homey.app/t/153905) or [GitHub issues](https://github.com/rianbk/com.tasmota/issues).

### My device doesn't show up when pairing

This app uses Tasmota's **native MQTT discovery** (`SetOption19 0`). If your device has `SetOption19 1` (legacy Home Assistant discovery), Tasmota stops publishing native discovery topics and the device won't appear in the pairing list — even though it's connected to MQTT.

To fix this, run the following in the device's Tasmota console:

```
SetOption19 0
Restart 1
```

The device should appear in the pairing list after it reboots.

> **Note:** `SetOption19 0` is the Tasmota default. You may have `SetOption19 1` if you previously used a Home Assistant–based integration.

### My device was working but disappeared

If a device was previously paired and stops responding, check:

1. **MQTT broker** — is it still running and reachable?
2. **Device online** — check the Tasmota web UI or `tele/<topic>/LWT` for `Online`
3. **Broker credentials** — verify in the app settings (Settings → MQTT)

Use the **Test Connection** button in the app settings to verify broker connectivity.

### "Tasmota now reports this device differently"

The device's discovery message no longer describes what it was paired as, for example a light that now reports a plain relay. This usually means its template or module changed: a template saved but not activated, a reset, or a firmware upgrade that dropped it. Tasmota then runs the default module (often Sonoff Basic), and controls such as dimming or colour do nothing.

Check the device's module and template in its web page (**Configuration → Configure Template**, with **Activate** ticked). The warning clears when the device reports as before. If you changed the device on purpose, remove it in Homey and add it again.

While the warning shows, the device isn't offered again under another device type when pairing.

### "Tasmota discovery is off on this device"

The device announced that its Tasmota discovery is off, usually because `SetOption19 1` (or `Discover 0`) was set on it. It keeps working in Homey, but changes made in Tasmota, such as a new name, template or sensor, no longer reach Homey. Run `SetOption19 0` in its console; the warning clears when the device announces itself again.

### "… uses the same MQTT topic as this device"

Two Tasmota devices have the same **Topic** (Configuration → MQTT in Tasmota, or the `Topic` command), often after copying one device's settings to another. Both then act on every command Homey sends, and Homey can't tell their states apart. Give one of them a different Topic; the warning clears straight away.

### A sensor reading stopped updating after I removed a sensor

On a device with several sensors of the same kind (two DS18B20s, for example), the usual reading (Temperature) stays with the sensor it showed when the device was added, so a sensor that fails to start once doesn't move readings around. If you remove that sensor for good, the usual reading stops updating: delete the device in Homey and add it again, and the reading moves to one of the remaining sensors.

### My door shows open when it's closed

Tasmota reports the switch input's state, and Homey shows "on" as open. To swap them, change the input's `SwitchMode` in Tasmota from 1 to 2 (or 2 to 1, 9 to 10, 13 to 14, 15 to 16), for example `SwitchMode1 2` for switch input 1. A Tasmota Input device is offered only for the modes listed above: the pushbutton and toggle modes report presses, not a state, so use them with the Flow cards instead.

### Energy on a device with two relays (Shelly 2.5 and similar)

On a device with several relays and an energy meter on each, Tasmota adds the relays' energy (kWh) together unless its **SetOption129** is on. Each relay is its own Homey device, so the app can't give every relay that one total without counting it once per relay in Homey Energy. Until you choose, these relays show power, voltage and current, no energy, and a warning.

Choose in either relay's settings, under **Energy per relay** (it applies to the whole device):

- **On**: the app sends `SetOption129 1`, and each relay counts its own energy from then on, and a note goes in your Homey Timeline. This also changes what anything else reading the device sees, such as Home Assistant.
- **Off**: nothing changes on the device, and these relays show no energy.

Relays paired with an earlier version of the app keep their energy history and continue from their current value.

## Development

```bash
npm install            # Install dependencies
npm run build          # Compile TypeScript
npm run lint           # Run ESLint
npm test               # Run test suite
homey app run          # Deploy to Homey (requires Docker)
homey app validate     # Validate for app store
```

### Testing Without Hardware

A device simulator is included for testing all driver types without physical Tasmota devices:

```bash
npm run sim                                    # broker from MQTT_URL in .env
npm run sim -- --version 9.1.0                 # as an older Tasmota release
npx tsx scripts/simulate-devices.ts mqtt://user:pass@broker:1883
```

This runs a simulated device for each fixture (switches with and without an energy monitor, including a two-channel meter, RGBCW light, shutter, iFan, sensor, SetOption30 relays, a relay plus dimmer, and custom topics) built from the same Tasmota discovery fixtures as the tests, for any supported Tasmota version. It answers commands, can play device-side events (button presses, going offline, firmware or IP changes), and removes its retained messages on exit. See [docs/testing-on-homey.md](docs/testing-on-homey.md) for the full end-to-end process on a real Homey.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

[GPL-3.0](LICENSE)
