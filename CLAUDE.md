# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Run Commands

```bash
npm run build          # Compile TypeScript → .homeybuild/
npm run lint           # ESLint (.js and .ts files)
npm run typecheck      # Type-check tests and scripts too (tsconfig.test.json; the build excludes them)
homey app run          # Deploy to Homey and run (requires Homey CLI)
homey app validate     # Validate app structure before publishing
```

```bash
npm test               # Run vitest test suite (tests live in test/, not alongside source)
npx vitest run test/TopicBuilder.test.ts   # One test file
npx vitest run -t "sanitize"               # Tests matching a name
npx vitest run test/integration           # Real-MQTT tests against an in-process Aedes broker
npm run sim            # Simulated Tasmota devices from the fixtures, on the broker in .env (Ctrl+C cleans up)
npm run sim -- --do "drop ifan03"   # Scenario for a running simulator (press, local, drop, reconnect, ip, firmware)
npm run sim:clear      # Remove the simulator's retained messages
npm run sim:watch      # Print MQTT commands/replies for the simulated devices
```

`test/integration/` runs `MqttClient` and `DiscoveryManager` against a real broker (`test/helpers/broker.ts`: `startBroker()`, `connectDevice()` with a Tasmota-style last will, `dropConnection()` for an unclean drop, `broker.subscribed()` to wait for a subscription, `broker.published` to check QoS and retain). Prefer it over mocking `mqtt` for anything about message flow; it needs Node 22.19+. Simulated devices for these tests and for `npm run sim` come from the fixtures: `test/helpers/simulated-tasmota.ts` (pure device model, payloads per the firmware source) and `test/helpers/simulated-connection.ts` (runs it over MQTT with a last will).

Device and driver tests run the real `app.ts`, drivers and devices: `vitest.config.ts` aliases `homey` (only present in Homey's runtime) to `test/helpers/homey-stub.ts`. Use `test/helpers/homey.ts`: `createTestHomey()` starts the app with MQTT replaced by a recorder (`receive()`, `receiveFixture()`, `commands()`), `createDeviceUnderTest()` gives one initialised device. Don't copy device logic into tests. When the app uses a new SDK method, add it to the stub. `test/PairingSnapshots.test.ts` snapshots pairing, capabilities and commands for every fixture in `test/fixtures/tasmota/`: review a snapshot diff before updating it with `npx vitest run -u test/PairingSnapshots.test.ts`.

End-to-end testing on a real Homey (old vs new build, simulated devices, cleanup): `docs/testing-on-homey.md`. Use it for changes to pairing, capabilities, migrations or MQTT handling, and put the results table in the PR. Stopping `homey app run` leaves the app uninstalled on the Homey: finish with `homey app install` from `main` (the doc has the commands).

## Rules

- **Never edit generated files** — `app.json` (root) is generated from `.homeycompose/app.json`; `.homeybuild/` is compiled output; `package-lock.json` is regenerated via `npm install`
- **Homeycompose is the source of truth** — app config in `.homeycompose/app.json`, custom capabilities in `.homeycompose/capabilities/*.json`, driver config in `drivers/<name>/driver.compose.json`
- **Use Homey timers** — `this.homey.setTimeout()` / `this.homey.setInterval()`, never native `setTimeout`/`setInterval`
- **Coupled capability listeners** — use `registerMultipleCapabilityListener()` for related capabilities (e.g. lights), not individual listeners
- **Device data vs store vs settings** — only stable identifiers (MAC, serial) in device data object; dynamic values (IP) in store; user-configurable values in settings
- **Guard state writes** — compare against current value before calling `setSettings()` or `setCapabilityValue()` to avoid unnecessary I/O on recurring telemetry
- **ES module imports require `.js` extension** — even for `.ts` source files
- **Node.js 22 runtime** — Homey runs apps on Node 22 from v12.9.0, the app's minimum (`compatibility`). `@types/node` stays on 22 (Dependabot ignores its majors) so newer Node APIs fail to compile. The build target stays `es2021`; changing it changes emitted class-field semantics
- **Reserved setting ids** — a driver setting id must not start with `homey:`, `zw_`, `zb_`, `mtr_`, `thread_`, `zone_`, `energy_`, `satellite_mode_` or `homekit_` ([settings](https://apps.developer.homey.app/the-basics/devices/settings)). `homey app validate` doesn't catch it; Homey only logs "invalid setting id" at run time
- **`getCapabilityOptions()` throws**: for a capability with no options set, such as one just added, Homey throws "Invalid Capability" (found on a real Homey, #122). Catch it, or set options before reading them. The test stub does the same
- **No named exports from driver and device files**: each ends with `module.exports = <class>`, which replaces its named exports in Homey's CommonJS runtime, so importing a function from one fails there ("is not a function") though tests pass under vitest's ESM (found on a real Homey, #135). Put shared helpers in `lib/`
- **Retained messages arrive before devices register**: on app start the broker replays retained LWT and discovery while devices are still initialising, so a device can miss its retained LWT. Devices recover with a state query; one that can't answer (a deep-sleep device asleep) needs another signal, such as its discovery (#123)
- **Document limits and quirks where they'll be read**: a user-facing limit a PR introduces goes in the README (troubleshooting) or `docs/support-matrix.md`; a Homey or SDK quirk found while testing goes in these Rules or `docs/testing-on-homey.md`; not only in the PR description
- **On and off use the device's state texts**: Tasmota reports `POWER`, `Fade`, switch states and `SetOption` replies with `StateText1`/`StateText2` (GetStateText), which a user can change, so read them with `isOnText()` (or `stateTexts`), never by comparing with `'ON'` (#137). Commands can always send `ON` and `OFF`
- **Don't redefine system capabilities** — a custom capability with a system ID (e.g. `fan_speed`) replaces Homey's definition and loses its Flow cards (#55). Check homey-lib `assets/capability/capabilities/` first
- **English only** — single locale (`en`), no other locale files
- **Support matrix**: `docs/support-matrix.md` says what Tasmota offers, what Homey can show and what the app supports. Update it in the same PR when support changes
- **Reference** — [Homey App SDK docs](https://apps.developer.homey.app/), [SDK v3 type definitions](https://apps-sdk-v3.developer.homey.app/)

## Architecture

This is a **Homey SDK v3** app that bridges Tasmota devices to Homey via MQTT. The app uses Tasmota's native MQTT discovery protocol — no manual device configuration needed.

### Message Flow

```
Tasmota Device ←→ MQTT Broker ←→ MqttClient ←→ App (router) ←→ Device handlers
                                      ↕
                               DiscoveryManager (pairing)
```

- **`app.ts`** — Entry point. Connects to MQTT, subscribes to `stat/#` and `tele/#`, and routes incoming messages to paired devices by base topic: the topic up to its last `/` (`stat/<t>/` for `stat/<t>/RESULT`). Each device registers its stat and tele base topics, built from its FullTopic (`ft`); the app subscribes to `<base>+` for any not under `stat/` or `tele/` (custom FullTopic or prefixes, #91), and again on every connect.
- **`lib/MqttClient.ts`** — Thin EventEmitter wrapper around `mqtt.js`. Handles connect/reconnect/TLS.
- **`lib/DiscoveryManager.ts`** — Subscribes to `tasmota/discovery/#` and `tele/+/LWT`, plus the LWT topic of each discovered device outside that pattern; online state is keyed by LWT topic. Caches discovered devices by MAC for the pairing UI. A sensors message that arrives before its config (both retained, replayed in any order) is kept until the config comes (#139). Already uses an arrow function for `onMessage`, so no `.bind(this)` needed.
- **`lib/TopicBuilder.ts`** — Constructs MQTT topics from the device's FullTopic as the firmware does (`GetTopic_P`): `%prefix%`, `%topic%`, `%hostname%`, `%id%` (whole MAC), `#` removed, `//` collapsed, trailing `/` added, and `%prefix%` appended to command topics when the FullTopic has none. Prefixes: cmnd (0), stat (1), tele (2).
- **`lib/TasmotaDiscoveryPayload.ts`** — Parses discovery JSON. Determines device type from `rl` (relay types: 0=none, 1=relay, 2=light, 3=shutter), `lt_st` (light subtype: 1=dimmer, 2=CW, 3=RGB, 4=RGBW, 5=RGBCW), and `if` (iFan flag). Provides capability getters for each device type.

### Driver Pattern

Drivers use a two-tier base class hierarchy. The base classes live in `drivers/TasmotaDriverBase.ts` and `drivers/TasmotaDeviceBase.ts` (not `lib/`); each driver folder (`drivers/tasmota_*/`) has `driver.ts`, `device.ts` and `driver.compose.json`:

- **`TasmotaDriverBase`** → concrete driver — handles pairing by querying DiscoveryManager's cache. `filterDevice()` can return a single device, an array (for multi-relay), or null. Pairing hides a candidate whose output (`outputsOf()`: `Power<relay_index>`, or the fan, shutter or sensor) any driver's device already controls on that MAC, not only the driver's own ids: an iFan's fan and light share the MAC id (#111).
- **`TasmotaDeviceBase`** → concrete device — registers an MQTT message handler with the app, handles LWT availability, parses STATE/RESULT/SENSOR payloads, and delegates to subclass overrides (`onTasmotaState`, `onTasmotaSensor`, `onMqttMessage`). Implements both `onUninit()` (app stop) and `onDeleted()` (device removed) for cleanup. Handles `onSettings()` for `PowerOnState` and queries it when device comes online. State queries (`STATE`, `STATUS 10`, `PowerOnState`, `SetOption129`) go through `sendQuery()`, and `app.ts` `publishQuery()` sends it after `QUERY_DELAY_MS` (0.5 s), once however many devices asked meanwhile, so a Tasmota device with several Homey devices is asked once and each of them, listening before it asked, gets the reply (#140). `STATUS 10`'s `StatusSNS` is read like SENSOR telemetry, so readings, switch input states and shutter positions don't wait for the TelePeriod (#138). Use `sendCommand()` for anything that changes the device. Multiple devices can share the same MQTT topic (multi-relay support). A battery device (`bat` 1) gets `measure_battery` from STATE `BatteryPercentage` (101 = not set) on the device that shows its readings, and sets `energy.batteries` itself with `setEnergy()`, since its driver also pairs mains devices (#141). A deep-sleep device (`dslp` 1) publishes Offline before every sleep, so it stays available on Offline and pairing lists it while asleep (#123). When a discovery message is one its driver wouldn't pair it from (`stillPairs()`), the device shows a warning but isn't changed; a subclass's own warning goes through `deviceWarning()` and `refreshWarning()`, since a device has one warning (#112). It also warns when Tasmota's discovery is turned off (an empty config, SetOption19 1; kept in the store as `discovery_off`, since the empty message clears the retained one) and when another Tasmota device has the same command topic (`DiscoveryManager.sharingTopic()`, rechecked on any device's discovery) (#155). Order: type, topic, discovery off, the subclass's.

### Supported Device Types

| Driver | Class | Discovery filter | Key capabilities |
|--------|-------|------------------|-----------------|
| `tasmota_light` | light | `hasLight()` (rl=2 or rl=1+so.30) | onoff; dim, light_temperature, light_hue, light_saturation by `lt_st` (`lt_st` 0 = on/off only, Tasmota has no `Dimmer` there) |
| `tasmota_switch` | socket | `hasRelay()` (rl=1, not light) | onoff; measure_power, meter_power only if sensors discovery has `ENERGY`; measure_voltage, measure_current, measure_frequency when `ENERGY` has them (per-channel arrays go to each relay, per-phase arrays on one relay are left out, #103); `meter_power.exported` (`EXPORT_CAPABILITY`) from `ExportActive` on a single relay, which sets the energy object's imported and exported capabilities itself. On a multi-channel meter, meter_power only with SetOption129 (per-channel Total, counted on from its current value); otherwise the `per_relay_energy` setting and a warning ask the user to choose (#106). Sensor readings on the relay that shows them (below) |
| `tasmota_sensor` | sensor | `hasSensorOnly()` (all rl=0) | readings in `SENSOR_READINGS` (`lib/TasmotaDiscoveryPayload.ts`): temperature, humidity, pressure, luminance, CO2, PM1/2.5/10, UV index, distance (cm → m), moisture (not the Chirp's raw value, `RAW_READINGS`), weight (kg → g); only readings with a Homey system capability (#104). `ENERGY` and `ESP32` (chip temperature, SetOption146) aren't sensors (`sensorNames()`); °F and mmHg/inHg (`TempUnit`, `PressureUnit`) are converted to °C and hPa (`toHomeyUnit()`, #121) |
| `tasmota_shutter` | blinds | `hasShutter()` (rl=3) | windowcoverings_set, windowcoverings_state (position flipped with ShutterInvert, `shutterInverted()`), position also from SENSOR; windowcoverings_tilt_set only when `shutterTilt()` finds a range and duration in `sht`, mapped to it, and added or removed on discovery (#134); sensor readings on shutter 1. One device per shutter (`shutterCount`, two `rl` 3 relays each) with `shutter_index`: shutter 1 keeps the MAC id and unindexed commands, shutter n is `<mac>_shutter<n>`, output `shutter<n>`, sends `ShutterPosition<n>` and reads `Shutter<n>` (#135) |
| `tasmota_input` | sensor | `switchInputs` in `SENSOR_SWITCH_MODES` (#130) | one of alarm_contact, alarm_motion, alarm_generic, by the `input_type` setting (guessed by `guessInputType()`); one device per switch input (`<mac>_switch<n>`, output `Switch<n>`) |
| `tasmota_fan` | fan | `isIfan` (if>0) | onoff = fan (`FanSpeed 0` / last speed, never `Power1`, which is the iFan's light and pairs via `tasmota_light`), system fan_speed (0–1 ↔ Tasmota FanSpeed 0–3, `lib/FanSpeed.ts`); "Set fan speed to" preset Flow action |

Multi-relay devices (e.g., Sonoff Dual) create separate Homey devices per relay, each with a `relay_index` setting targeting `Power1`/`Power2`/etc. With SetOption30 (`so.30` = 1, relays as lights) and no PWM light, the Light driver does the same: one on/off light per relay; relay 1 keeps the MAC as its id so lights paired before #81 stay relay 1. A PWM light (`lt_st` > 0) is Tasmota's last power output (`lightPowerIndex`), so on a device with relays it gets `relay_index` too and sends `Power<n>`; unindexed `Power` would switch relay 1 (#86). Lights paired before #86 pick the index up from discovery (`onDiscovery`). With SetOption30 on such a device, the PWM light keeps the MAC id and each relay pairs as an on/off light (`<mac>_relay<n>`). With colour and white unlinked (`unlinkedLight`, `lk` 0 on RGBW/RGBCW) the light is two parts (`light_part` setting): RGB keeps the MAC id on the first output and uses `Dimmer1`; white is `<mac>_white` on the next output (`relay_index`) with `Dimmer2` and the temperature. A light paired earlier becomes the RGB part and keeps its capabilities; linked again, `light_part` is cleared (#133).

Sensor readings (#115) go on one Homey device per Tasmota device, so they aren't duplicated: `readingsOutput()` names its output (`shutter`, else the lowest plain relay `Power<n>`, else `sensor`; null for lights and fans), and the device whose driver's `outputsOf()` includes it shows them. Several sensors with the same reading (#122): one sensor owns the plain capability, each other gets `readingSubCapability()` titled through `capabilitiesOptions` ("Temperature (DS18B20-2)"). Sensors are identified by `sensorKey()`: the serial (`Id`) when they report one, since Tasmota renumbers DS18B20s by serial when one is added (`measure_temperature.ds18b20_0316a2795b5c`), else the name. The owners are kept in the device store (`READING_OWNERS`), set at pairing or, for devices paired earlier, on discovery, and kept when their sensor is missing for a while; titles follow the current names. `sensorReadings()` writes the owner to the plain capability and any other sensor only to its own sub-capability. Homey makes no Flow cards for sub-capabilities, so `app.ts` registers `sensor_reading_changed` and `sensor_reading_above` (`.homeycompose/flow/`), picking the reading from `readingChoices()`. `TasmotaDeviceBase` adds missing reading capabilities on discovery (devices paired before #104, #115 or #122) and its `onTasmotaSensor()` writes every reading the device has a capability for: a subclass overriding it calls super (the Switch does, for `ENERGY`).

Buttons with SetOption73 and switch inputs with SetOption114 (#124): discovery lists them (`buttons`, `switchInputs` with SwitchMode and SwitchText name), and `inputEvents()` decodes `{"Button1":{"Action":"DOUBLE"}}` and `{"<SwitchText>":{"Action":"ON"}}` from RESULT, or from `BUTTON<n>` and `SWITCH<n>` with SetOption4, using the device's state texts; `switchActions()` lists what each SwitchMode reports. Every Homey device of the Tasmota device runs `button_pressed` and `switch_input_changed` (`app.ts` `triggerInput()`), and the Flow picks the input (`inputChoices()`, the device's relay number first; with SetOption13, `singlePressOnly`, each button's description says only a single press reports, since the press dropdown is static). Switch states for `switch_input_on` come from actions and SENSOR (`"Switch1":"ON"`); in SwitchMode 15 and 16 a SENSOR change is the only report, so it runs the trigger. A switch input can also pair as its own `tasmota_input` device (#130): the base class passes each input state to `onSwitchState()` (`fromTelemetry` for SENSOR, which a PIR in SwitchMode 13 or 14 ignores and turns off after `PIR_OFF_DELAY_MS`), and `runsInputCards()` keeps the input Flow cards off it, since its capability has Homey's own.

To add a new device type: create a new driver folder under `drivers/`, extend the base classes, implement `filterDevice()` on the driver and state/capability handlers on the device.

### Settings & Reconnection

MQTT connection settings are stored via `this.homey.settings`. The app debounces reconnection (1s via `this.homey.setTimeout()`) when any `mqtt_*` setting changes. If the broker stays unreachable for `BROKER_GRACE_MS` (15 s, longer than one 5 s reconnect attempt), every device is marked unavailable ("MQTT broker disconnected"); after reconnecting, each comes back from its retained LWT (#95). Settings UI is in `settings/index.html` (vanilla JS, not a framework).

### Homeycompose

App metadata lives in `.homeycompose/app.json` — `app.json` in the root is generated from it. Custom capabilities go in `.homeycompose/capabilities/`. Driver metadata is in each driver's `driver.compose.json`.

### API

`api.ts` exposes `GET /mqtt-status` → `{ connected: boolean }`, polled by the settings page, and `POST /test-mqtt-connection`, which tries the broker settings posted from the settings form (what Save would store), or the saved settings when the body is empty (#89). Tests: `test/integration/Api.integration.test.ts`.

### Light Capabilities

Light capabilities (`onoff`, `dim`, `light_temperature`, `light_hue`, `light_saturation`, `light_mode`) are registered via a single `registerMultipleCapabilityListener()` with 500ms debounce, following Homey's coupled-lights best practice:
- `onoff` takes precedence over all other capabilities: on with `dim` 0 turns on and disregards the dim, then queries `Dimmer` so the slider shows the real level (#90)
- `dim` to 0 turns off; `dim` from 0 turns on
- Color/temperature changes while off do NOT turn the device on
- `light_mode` comes from `White` (0 in colour), as Home Assistant reads it; the RGB part of an unlinked light, and state without `White`, use `Color`'s RGB channels, hex or decimal with SetOption17 (`lightMode()`)
- A Flow card's duration (`duration` option on `DURATION_CAPABILITIES`, set at pairing and on discovery when `fadesOnRequest`) sends `Speed2 <n>`, Tasmota's one-off fade, before each command that changes the light, never `Fade`/`Speed`, which are stored device settings. `fadeSpeed()` scales it to the brightness change (Speed is half seconds for 0 to 100%) unless SetOption117 (#136)
- Energy approximation is configured in `driver.compose.json` (9W on, 0.5W standby)

### Driver Settings

Driver settings are defined in `driver.compose.json` and synced from the device:
- **PowerOnState** (base class) — dropdown, synced from RESULT, sent via `PowerOnState` command
- **Fade** (light) — checkbox, synced from STATE `Fade` field, sent via `Fade 0|1`
- **Speed** (light) — number 1-40, synced from STATE `Speed` field, sent via `Speed N`
- **Device info** (mac, ip, model, firmware) — read-only labels populated during pairing

### Security

- **Topic sanitization** — `TopicBuilder` replaces MQTT wildcards (`+`, `#`) and null bytes in every value it puts in a topic, so a discovery message can't widen a subscription. Prefixes and the Topic keep `/`, as the firmware allows (`MakeValidMqtt`, #99); hostname, MAC and command must stay one level, so `/` is replaced there too
- **Settings validation** — `PowerOnState` validated against `[0-5]`, `Speed` clamped to `1-40` before sending Tasmota commands
- **Guarded writes** — `setCapabilityValueIfChanged()` in base class compares current value before writing to avoid unnecessary I/O
- **Immutable discovery cache** — `getDiscoveredDevices()` returns a copy to prevent external mutation

### Publishing

- **App Store**: Published via GitHub Actions workflow (`publish.yml`) using `HOMEY_PAT` secret
- **Versioning**: Use the `version.yml` workflow to bump version and create GitHub releases
- **CI**: `validate.yml` runs build, lint, test, and `homey app validate` on push to main and PRs

### Localization

English only (`en`). No other locale files.
