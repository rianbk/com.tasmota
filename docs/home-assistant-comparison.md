# Home Assistant and this app: how each handles Tasmota

A side-by-side review of how Home Assistant's Tasmota integration and this app (com.tasmota) read the same Tasmota discovery and MQTT messages, to decide where to align, where to keep our own approach, and what is missing. Compared on 30/12/2026; refresh it when either side changes a lot. Findings marked **inferred** haven't been run on a device or the simulator yet: confirm them with a test before changing code.

## Sources and conventions

- **Home Assistant**: library HATasmota 0.10.2 (`hatasmota/<file>:<line>`) and the Home Assistant 2026.12.4 component, which pins that library (`homeassistant/components/tasmota/<file>:<line>`, shortened to `ha/<file>:<line>`). Tests in `core/tests/components/tasmota/`.
- **This app**: paths from the repository root (`lib/`, `drivers/`, `app.ts`).
- **Tasmota**: firmware source at v16.1.0 (`tasmota/<path>:<line>`), and the Tasmota docs (`docs/<Page>.md`).
- **Homey**: Apps SDK docs (`apps.developer.homey.app/...`), SDK v3 type definitions (`sdk-types/lib/Device.d.ts`) and homey-lib system capabilities.

Verdicts:

- **Align**: change ours to match Home Assistant (or the firmware, where Home Assistant gets it right and we don't).
- **Keep ours**: ours is right for Homey, or more correct per the firmware.
- **Gap**: Home Assistant supports it, we don't, worth considering.
- **Not applicable**: no Homey equivalent, or Home Assistant specific.

Each item says whether it was **verified** (read in code on both sides, and in the firmware where it matters) or **inferred** (reasoned from code, not run).

## Summary

| Verdict | Count |
|---|---|
| Align | 11 |
| Gap | 15 |
| Keep ours | 34 |
| Not applicable | 8 |

**Status, 30/12/2026:** the five items below and both "next in line" items are done: #142 (state texts), #143 (shutter fixes), #144 (`STATUS 10` and one query per device), #145 (sensors before config), #146 (battery level), #147 (several shutters), #148 (transitions, with Tasmota's one-off `Speed2` instead of `Fade`/`Speed`), #149 (unlinked lights). Rows marked **Done** keep this app's column as it was when compared. Still open: the `SetOption17` and `SetOption13` alignments, and the gaps below that aren't marked Done.

Most valuable to Homey users, in order:

1. **Unlinked RGBW and RGBCW lights (`lk` 0)** (Align, medium): Tasmota reports `Dimmer1` and `Dimmer2` instead of `Dimmer`, so our dim slider never updates and the white channel can't be switched on its own. The support matrix now says **Partial** for this row.
2. **Shutter correctness** (Align, four small fixes): honour `ShutterInvert` from `sho`, only add tilt when `sht` describes one, map tilt to the `sht` range, and read the position from `tele/SENSOR`.
3. **Several shutters on one device** (Gap, medium): Home Assistant shows up to 16; we show shutter 1.
4. **Light transitions from Flow cards** (Gap, medium): Homey's `duration` option maps onto Tasmota `Fade` and `Speed`, as Home Assistant's `transition` does.
5. **Custom state texts** (Align, small): with `StateText1`/`StateText2` changed, Tasmota reports `"POWER":"<text>"` and our relays and lights never show their state.

Next in line: query `STATUS 10` when a device comes online (sensor readings, switch input states and shutter positions without waiting for TelePeriod), and keep a sensors discovery message that arrives before its config.

---

## 1. Discovery

### 1.1 Discovery topic prefix

- **Home Assistant**: the prefix is a config flow option, default `tasmota/discovery` (`ha/config_flow.py:64-90`, `ha/const.py:10`).
- **Ours**: fixed `tasmota/discovery/#` (`lib/DiscoveryManager.ts:12`).
- **Tasmota**: the prefix is hard-coded (`tasmota/tasmota_xdrv_driver/xdrv_12_discovery.ino:247,255`). Home Assistant's own help text says to change it only for a custom build.
- **Verdict: Keep ours.** Verified.

### 1.2 Versions and payload validation

- **Home Assistant**: a strict schema requires `btn`, `swc`, `so` with keys 11, 13, 17, 20, 30, 68, 73, 82, and more (`hatasmota/discovery.py:85-155`). A payload without them (Tasmota 8.5.1, early 9.0) is rejected with a warning (`hatasmota/discovery.py:220-227`).
- **Ours**: needs only `ver` 1, `mac`, `t`, `ft` and a three-item `tp` (`lib/TasmotaDiscoveryPayload.ts:704-714`); missing fields fall back to defaults. The support matrix says 8.5.1 pairs everything as a switch.
- **Verdict: Keep ours.** More lenient, and still correct for current firmware. Verified.

### 1.3 Sensors discovery that arrives before the config

- **Home Assistant**: stores the sensors message by MAC whether or not the config has arrived, and builds the sensor entities when the config comes (`hatasmota/discovery.py:244-251, 252-267`).
- **Ours**: drops a sensors message for a MAC not yet in the cache (`lib/DiscoveryManager.ts:116-120`). Both are retained on `tasmota/discovery/#`, so their order on app start is up to the broker. If sensors come first, the app doesn't know about the energy monitor or the sensors until Tasmota republishes discovery (restart, or a setting change): pairing keeps the power capabilities "to be safe" and offers no readings (`lib/TasmotaDiscoveryPayload.ts:464-474`).
- **Verdict: Align (small).** Cache the sensors message by MAC and attach it when the config arrives. Code verified; that brokers deliver the two in either order is inferred, not tested. **Done in #145.**

### 1.4 Discovery that changes after pairing

- **Home Assistant**: compares each entity's new config with the old (`ha/entity.py:156-202`), updates it and resubscribes; entities no longer described are removed from the registry, and new ones are added (`ha/discovery.py:136-183`). A light whose subtype changes gets new colour modes (`ha/light.py:105-148`).
- **Ours**: syncs topics, IP, model and firmware into settings and resubscribes (`drivers/TasmotaDeviceBase.ts:101-126`), warns when the driver would no longer pair the device (#112, `drivers/TasmotaDeviceBase.ts:133-141`), adds missing reading and energy capabilities (#104, #115, #122, #103). It never adds or removes Homey devices.
- **Homey**: an app can't delete a device or add one outside pairing (`sdk-types/lib/Device.d.ts` has no delete; devices are created by `onPairListDevices`).
- **Verdict: Keep ours** for devices. Verified.
- **Sub-item, Gap (small)**: a light's capabilities are fixed at pairing from `lt_st` (`drivers/tasmota_light/driver.ts:28-40`). If the template changes from CCT to RGBCW, `checkType()` compares outputs only, so there's no warning and no new capabilities. Home Assistant reconfigures the colour modes. Adding or removing light capabilities on `lt_st` change, as readings do, would match it. Verified.

### 1.5 Discovery removed (empty config)

- **Home Assistant**: an empty retained config (`Discover 0`, `SetOption19 1`) removes the Home Assistant device and its entities (`hatasmota/discovery.py:236-243`, `ha/__init__.py:103-119,150-151`).
- **Ours**: removes the MAC from the pairing cache and logs it (`lib/DiscoveryManager.ts:70-80`, `app.ts:137-139`); paired devices carry on.
- **Tasmota**: publishes an empty retained config when discovery is turned off (`tasmota/tasmota_xdrv_driver/xdrv_12_discovery.ino:239-258`).
- **Homey**: can't delete the device (see 1.4).
- **Verdict: Gap (small, low value).** A device warning ("Tasmota stopped announcing this device") would explain why later discovery changes no longer apply. The device itself keeps working over its topics. Verified. **Done in #155.**

### 1.6 User deletes a device

- **Home Assistant**: publishes empty retained config and sensors messages so the device doesn't come back (`ha/__init__.py:156-172`, `hatasmota/discovery.py:284-299`).
- **Ours**: publishes nothing; the device reappears in the pairing list.
- **Verdict: Keep ours.** Clearing retained discovery affects every other consumer of the broker, and Tasmota republishes on restart anyway. Verified.

### 1.7 Topic problems: missing `%prefix%`, duplicate topics

- **Home Assistant**: if the command topic equals the stat topic (FullTopic without `%prefix%`), it raises a repair issue and adds no entities (`ha/discovery.py:200-226`). If two devices share a command topic, it raises a repair issue and adds neither (`ha/discovery.py:64-116, 257-266`; test `test_same_topic`, `test_topic_no_prefix`).
- **Ours**: builds topics as the firmware does, adding `/%prefix%` to command topics when the FullTopic has none (`lib/TopicBuilder.ts:54-56`, matching `tasmota/tasmota_support/support_tasmota.ino:119-122`), so such devices work. No duplicate-topic check: two devices on the same Topic share a base topic in `app.ts` routing (`app.ts:211-219`) and each sees the other's state.
- **Verdict, missing prefix: Keep ours.** The firmware handles it, so refusing the device is unnecessary. Verified.
- **Verdict, duplicate topic: Gap (small).** A device warning naming the other device would save a confusing support thread. Verified (routing); the effect on state is inferred. **Done in #155.**

## 2. Availability and online state

### 2.1 LWT

- **Home Assistant**: subscribes to each entity's LWT topic; exact match on `onln`/`ofln`; on Online it polls state (`hatasmota/entity.py:105-128`).
- **Ours**: subscribes `tele/+/LWT` plus each custom LWT topic (`lib/DiscoveryManager.ts:14-17, 91-94`); case-insensitive match; on Online sends `STATE`, `PowerOnState` and the subclass's queries (`drivers/TasmotaDeviceBase.ts:185-198`).
- **Verdict: Keep ours.** Equivalent. Verified.

### 2.2 Broker connection lost

- **Home Assistant**: every entity unavailable at once when the MQTT connection drops; deep-sleep entities come back available on reconnect (`ha/entity.py:139-147`).
- **Ours**: unavailable after 15 s (`BROKER_GRACE_MS`), so a short reconnect doesn't flash every tile; devices come back from their retained LWT (#95, `app.ts:12, 113-121, 226-234`).
- **Verdict: Keep ours.** Verified.

### 2.3 State before the first LWT

- **Home Assistant**: unavailable until the LWT says Online (deep-sleep entities start available) (`ha/entity.py:114-120`).
- **Ours**: unavailable ("Waiting for device...") and sends `STATE`; any `STATE` or `RESULT` reply marks it available (`drivers/TasmotaDeviceBase.ts:45-49, 216-219`). This covers the retained LWT arriving before the device registers (CLAUDE.md rule, #123).
- **Verdict: Keep ours.** Verified.

## 3. State queries on connect

### 3.1 Which queries

- **Home Assistant**: relays, lights and fans poll `STATE` (`hatasmota/relay.py:57-58`); sensors, switch inputs (except SwitchMode 13 and 14) and shutters poll `STATUS 10` and read `StatusSNS` (`hatasmota/sensor.py:280-289`, `hatasmota/switch.py:262-264, 275-276`, `hatasmota/shutter.py:77-87`); status sensors poll `STATUS 1`, `2` and `11` (`hatasmota/status_sensor.py:114-124`). Polls happen when the LWT says Online.
- **Ours**: `STATE` on init and on Online, `PowerOnState`, and `SetOption129` on multi-channel meters (`drivers/TasmotaDeviceBase.ts:174-177, 192-196`, `drivers/tasmota_switch/device.ts:94-96`). No `STATUS 10`.
- **Tasmota**: `STATE` carries power, light and fan state and Wi-Fi (`tasmota/tasmota_support/support_tasmota.ino:857-920`), but no sensors, switch input states or shutter positions.
- **Effect**: after an app restart, pairing or a device reboot, readings, switch input states (the "is on" condition, Tasmota Input devices) and shutter positions wait for the next TelePeriod (300 s by default) or a change. Homey keeps the last capability values across restarts, so tiles show stale values rather than blank ones.
- **Verdict: Gap (small).** Send `STATUS 10` on Online for devices with readings, inputs or a shutter, and parse `stat/<topic>/STATUS10` `StatusSNS` like `SENSOR`. Verified. **Done in #144.**

### 3.2 Duplicate queries from sibling devices

- **Home Assistant**: polls are debounced per topic and payload for 1 s (`hatasmota/mqtt.py:13, 89-108`), so all entities of a device send one `STATE`.
- **Ours**: each Homey device sends its own `STATE` and `PowerOnState` on init and Online (`drivers/TasmotaDeviceBase.ts:49, 194-195`). A 4-channel relay with two Tasmota Input devices sends six of each.
- **Verdict: Align (small).** Debounce state queries per command topic in the app. Verified. **Done in #144.**

## 4. Relays

### 4.1 State text

- **Home Assistant**: compares `POWER<n>` with the discovery's `state[0]` and `state[1]`, and sends them as the command payload (`hatasmota/relay.py:65-66, 90-94, 120-127`).
- **Ours**: compares with the literal `'ON'` (`drivers/tasmota_switch/device.ts:178-182`, `drivers/tasmota_light/device.ts:132-137`); input decoding already uses the state texts (`lib/TasmotaDiscoveryPayload.ts:265-269`).
- **Tasmota**: `POWER` is reported with `GetStateText()`, the user's `StateText1`/`StateText2` (`tasmota/tasmota_support/support_tasmota.ino:157-163, 891-892`).
- **Verdict: Align (small).** Use `stateTexts` for `POWER` (and light `Fade`, which uses the same texts). Commands can stay `ON`/`OFF`. Verified. **Done in #142.**

### 4.2 Command form

- **Home Assistant**: always `Power<n>` (`hatasmota/relay.py:123`). **Ours**: `Power` for relay 1, `Power<n>` otherwise (`drivers/tasmota_switch/device.ts:30`). Both work; reading accepts `POWER` and `POWER<n>` on both sides (`hatasmota/utils.py:164-178`).
- **Verdict: Keep ours.** Verified.

### 4.3 Multi-relay and relays shown as lights (`SetOption30`)

- **Home Assistant**: one switch entity per `rl` 1; with `SetOption30` every relay becomes an on/off light; an iFan's relay 1 is an on/off light (`hatasmota/discovery.py:413-464`).
- **Ours**: the same split, one Homey device per relay, ids `<mac>_relay<n>` (`drivers/tasmota_switch/driver.ts:6-40`, `drivers/tasmota_light/driver.ts:5-42`).
- **Verdict: Keep ours.** Aligned already. Verified.

## 5. Lights

### 5.1 Light types and colour temperature range

- **Home Assistant**: `lt_st` 1 brightness, 2 colour temperature, 3 HS, 4 HS plus white, 5 HS plus colour temperature (`ha/light.py:114-148`); 153-500 mireds, 200-380 with `SetOption82` (`hatasmota/light.py:144-148`).
- **Ours**: `dim`, `light_temperature`, `light_hue`, `light_saturation`, `light_mode` by `lt_st`, same ranges (`lib/TasmotaDiscoveryPayload.ts:436-461`).
- **Verdict: Keep ours.** Aligned. Verified.

### 5.2 Unlinked RGB and white (`lk` 0, `SetOption37`)

- **Home Assistant**: splits an unlinked RGBW or RGBCW light into two entities: RGB on `Dimmer1` with `Color2 ...=`, and white or CCT on `Dimmer2` (`hatasmota/light.py:128-142`; tests `test_split_light`, `test_split_light2`).
- **Ours**: one light on the first of the two outputs (`lib/TasmotaDiscoveryPayload.ts:394-399`), reading `Dimmer` (`drivers/tasmota_light/device.ts:140-143`) and sending `Dimmer` and `Power<n>`.
- **Tasmota**: unlinked lights report `POWER<n>`, `Dimmer1`, `POWER<n+1>`, `Dimmer2`, and no `Dimmer` (`tasmota/tasmota_xdrv_driver/xdrv_04_light.ino:1471-1476`). Unindexed `Dimmer` sets both (`xdrv_04_light.ino:3020-3042`).
- **Effect**: the dim slider never follows the device, and the white output can't be switched or dimmed on its own. No fixture covers this case.
- **Homey**: two Homey devices per Tasmota light work like the relay split.
- **Verdict: Align (medium).** Pair an RGB light and a white (or CCT) light, each with its own power and dimmer index. The support matrix row "linked or unlinked white (`lk`)" says **Partial** until then. Firmware and our code verified; behaviour on a real device inferred. **Done in #149.**

### 5.3 Each PWM channel as its own light (`SetOption68`)

- **Home Assistant**: one dimmer per channel, state from `Channel<n>`, commands `Channel<n>` and `Power<n>` (`hatasmota/light.py:123-127, 359-366`).
- **Ours**: not handled; `so.68` isn't read.
- **Tasmota**: every channel is `rl` 2 (`xdrv_12_discovery.ino:112-114`) and reports `POWER<n>` and `Channel<n>` instead of `Dimmer`, `Color` or `HSBColor` (`xdrv_04_light.ino:1200-1203, 1526-1535`).
- **Effect (inferred from code)**: such a controller pairs as one light with the capabilities of its channel count (five channels look like RGBCW), on the last channel's power, and no state but that one `POWER` updates.
- **Verdict: Gap (medium).** One `dim` light per channel. Verified in code; not run.

### 5.4 Colour mode detection and `SetOption17`

- **Home Assistant**: parses `Color` as hex or comma-separated decimal (`hatasmota/light.py:214-227`); picks the mode from `White` (`ha/light.py:170-181`).
- **Ours**: `light_mode` is `temperature` when the first six characters of `Color` are `000000` (`drivers/tasmota_light/device.ts:169-178`).
- **Tasmota**: with `SetOption17 1`, `Color` is decimal, `"0,0,0,255,0"` (`xdrv_04_light.ino:1443-1447`). `White` is reported for CCT, RGBW and RGBCW (`xdrv_04_light.ino:1496-1499`).
- **Effect**: with `SetOption17 1`, `light_mode` is always `color`.
- **Verdict: Align (small).** Use `White` > 0 (or parse both `Color` forms). `so.17` is in discovery. Verified. **Done in #153.**

### 5.5 White channel of an RGBW light

- **Home Assistant**: a white mode that sends `White <n>` (`hatasmota/light.py:392-395`, `ha/light.py:127-128, 228-229`).
- **Ours**: an RGBW light (`lt_st` 4) has no `light_temperature`, and `light_mode` sends nothing (`drivers/tasmota_light/device.ts:71`), so the white channel can only be reached through Tasmota.
- **Verdict: Gap (small).** `light_mode` `temperature` on RGBW could send `White` at the current dim. Verified.

### 5.6 Transitions

- **Home Assistant**: a per-call `transition` sends `Fade 1` and a `Speed` scaled to the largest channel change, or `transition × 2` with `SetOption117` (`hatasmota/light.py:343-356, 405-465`; tests `test_transition`, `test_transition_fixed`).
- **Ours**: `Fade` and `Speed` are device settings (`drivers/tasmota_light/device.ts:113-121, 180-190`).
- **Homey**: the `duration` capability option adds a duration to the Flow action and passes it to the listener (`apps.developer.homey.app/the-basics/devices/capabilities`, "Duration").
- **Verdict: Gap (medium).** `duration` on `dim`, `onoff` and `light_temperature`, mapped to `Fade`/`Speed` per command. Verified (both sides); the Homey listener plumbing with `registerMultipleCapabilityListener` is not checked. **Done in #148.**

### 5.7 Commands in one message

- **Home Assistant**: all commands for one change go in one `Backlog NoDelay;Power1 ON;NoDelay;CT 300` (`hatasmota/mqtt.py:119-127`, `hatasmota/light.py:403`).
- **Ours**: one publish per command (`Power`, `Dimmer`, `CT`, `HSBColor`) (`drivers/tasmota_light/device.ts:25-69`), each answered with its own `RESULT`.
- **Verdict: Align (small, optional).** Fewer messages and intermediate states; matters most with `Fade` on. Inferred benefit.

### 5.8 Colour command form

- **Home Assistant**: `HsbColor1 <h>` and `HsbColor2 <s>`, leaving brightness alone (`hatasmota/light.py:373-379`). **Ours**: `HSBColor h,s,b` with Homey's current `dim` (`drivers/tasmota_light/device.ts:63-69`).
- **Verdict: Keep ours.** Equivalent result. Inferred.

### 5.9 `SetOption20` (update without turning on)

- **Home Assistant**: sends `Power` after `Dimmer` when `so.20` is set (`hatasmota/light.py:397-401`). **Ours**: turns on before dimming from off, whatever `so.20` says (`drivers/tasmota_light/device.ts:43-51`).
- **Verdict: Keep ours.** Same outcome. Verified.

### 5.10 TuyaMCU dimmers (`ty` 1)

- **Home Assistant**: sends `Dimmer3` (no fade) and offers no transitions (`hatasmota/light.py:117-119, 320-323`; `xdrv_04_light.ino:3026-3032`).
- **Ours**: `ty` isn't read (support matrix: Partial, untested).
- **Verdict: Gap (small).** Inferred value (fewer serial messages to the MCU); untested on both sides here.

### 5.11 Schemes and effects

- **Home Assistant**: effect list Solid, Wake up, Cycle up, Cycle down, Random, sent as `Scheme <n>` (`hatasmota/light.py:243-249, 289-294, 384-391`).
- **Homey**: no system capability for effects.
- **Verdict: Not applicable** (support matrix: Not planned). A Flow action would be the Homey way, if asked for.

## 6. Fans (iFan)

- **Home Assistant**: `FanSpeed` 0-3 as off, 33, 66, 100 %; on resumes the last speed, medium by default (`hatasmota/fan.py:87-89, 115-122`, `ha/fan.py:71, 97-143`).
- **Ours**: the same mapping to `fan_speed` 0-1, same default, plus a preset Flow action (`lib/FanSpeed.ts`, `drivers/tasmota_fan/device.ts:6-57`).
- **Verdict: Keep ours.** Aligned. Verified.
- Fans other than the iFan: neither side has them (discovery doesn't describe them). **Not applicable.**

## 7. Shutters

### 7.1 Several shutters

- **Home Assistant**: up to 16 shutters, one per pair of `rl` 3, commands `ShutterPosition<n>` and so on, state from `Shutter<n>` (`hatasmota/discovery.py:355-395`, `hatasmota/shutter.py:112, 175-211`).
- **Ours**: one shutter device reading `Shutter1` and sending unindexed commands (`drivers/tasmota_shutter/device.ts:11-33`).
- **Verdict: Gap (medium).** Support matrix already lists it as Partial. Verified. **Done in #147.**

### 7.2 Inverted shutters (`ShutterInvert`, `sho` bit 1)

- **Home Assistant**: flips position and target both ways when `sho[n] & 1` (`hatasmota/shutter.py:84, 120-127, 195-196`; tests `test_controlling_state_via_mqtt_inverted`, `test_sending_mqtt_commands_inverted`).
- **Ours**: ignores `sho`.
- **Tasmota**: with `ShutterInvert 1`, positions over MQTT are 100 for closed (`xdrv_27_shutter.ino:496, 1330-1333, 1989`; `docs/Blinds-and-Shutters.md`).
- **Effect**: Homey shows open when the shutter is closed, and `windowcoverings_set` moves it the wrong way.
- **Verdict: Align (small).** Verified. **Done in #143.**

### 7.3 When to add tilt

- **Home Assistant**: tilt only when the shutter's `sht` has a duration and min differs from max (`hatasmota/shutter.py:213-216`, `ha/cover.py:76-82`).
- **Ours**: `windowcoverings_tilt_set` whenever `sht` is non-empty (`lib/TasmotaDiscoveryPayload.ts:535-543`).
- **Tasmota**: `sht` has an entry for every shutter, `[0,0,0]` without tilt (`xdrv_12_discovery.ino:224-233`). Our shutter fixtures have `[[0,0,0]]` and the pairing snapshot still has tilt.
- **Verdict: Align (small).** Verified. **Done in #143.**

### 7.4 Tilt range

- **Home Assistant**: maps 0-100 % to the `sht` min..max (often -90..90) both ways (`hatasmota/shutter.py:129-136, 236-249`).
- **Ours**: sends and reads 0-100 directly (`drivers/tasmota_shutter/device.ts:22-25, 48-50`).
- **Tasmota**: `ShutterTilt` is clamped to the configured min..max (`xdrv_27_shutter.ino:1826-1831`).
- **Verdict: Align (small).** Homey's `windowcoverings_tilt_set` is 0-1 (homey-lib). Verified. **Done in #143.**

### 7.5 Where the position comes from

- **Home Assistant**: `stat/RESULT`, `tele/SENSOR` and polled `STATUS10` (`hatasmota/shutter.py:85-87, 107-141`).
- **Ours**: `Shutter1` only from `STATE` and `RESULT` (`drivers/tasmota_shutter/device.ts:29-34`); the shutter device doesn't read `SENSOR`.
- **Tasmota**: position is in `RESULT` while moving and in `SENSOR` telemetry (`xdrv_27_shutter.ino:496-500, 1982-1989`), not in `STATE`.
- **Effect**: after an app restart the position is only correct once the shutter moves.
- **Verdict: Align (small).** Read `Shutter<n>` from `SENSOR` too; with 3.1, poll `STATUS 10`. Verified. **Done in #143 and #144.**

## 8. Sensors

### 8.1 Which readings

- **Home Assistant**: every key under every sensor, including nested (`TX23` speed) and array values, each a sensor entity with a unit where known (`hatasmota/sensor.py:114, 158-209, 475-531`).
- **Ours**: only readings with a Homey system capability (`lib/TasmotaDiscoveryPayload.ts:26-39`), as the support matrix explains.
- **Verdict: Keep ours** for readings with no Homey capability (dew point, gas resistance, colour channels, ANALOG). **Gap (small each)** for readings that do have one and are listed as No in the support matrix: battery % (`measure_battery`), moisture, weight (kg to g), wind speed (`measure_wind_strength`, km/h), VOC index, formaldehyde. Verified.

### 8.2 Several sensors with the same reading

- **Home Assistant**: one entity per path, unique id `<mac>_sensor_sensor_DS18B20-1_Temperature` (`hatasmota/sensor.py:294-298`). Tasmota renumbers DS18B20s when one is added, so readings move between entities.
- **Ours**: keyed by the sensor's `Id` (serial) when it reports one, with stored owners (#122, `lib/TasmotaDiscoveryPayload.ts:43-57, 586-599`).
- **Verdict: Keep ours.** Verified.

### 8.3 Units

- **Home Assistant**: takes `TempUnit`, `PressureUnit` and `SpeedUnit` from the sensors discovery message once, and lets Home Assistant convert; pressure units hPa and mmHg only (`hatasmota/sensor.py:211-228, 261-265`).
- **Ours**: reads the unit from each `SENSOR` message and converts °F, mmHg and inHg (#121, `lib/TasmotaDiscoveryPayload.ts:70-75, 681-687`).
- **Verdict: Keep ours.** Verified.

### 8.4 Sensors that disappear

- **Home Assistant**: removes sensor entities no longer in the sensors discovery (`ha/discovery.py:320-335`).
- **Ours**: keeps capabilities and owners (`drivers/TasmotaDeviceBase.ts:75-94`); removing a capability would break Flows.
- **Verdict: Keep ours.** Verified.

### 8.5 ESP32 chip temperature

- **Home Assistant**: shows it as a temperature sensor. **Ours**: left out on purpose (#115, `lib/TasmotaDiscoveryPayload.ts:83-84`).
- **Verdict: Keep ours.** Verified.

## 9. Energy

### 9.1 How readings map to devices

- **Home Assistant**: every `ENERGY` key is its own entity; arrays become one entity per index (phase or channel), all on the Tasmota device; `TotalStartTime` is used as `last_reset` (`hatasmota/sensor.py:230, 345-347, 502-516`). No relay mapping, no `SetOption129` handling.
- **Ours**: `Power`, `Total`, `Voltage`, `Current` on each relay device; per-channel arrays to each relay, per-phase arrays left out on one relay, `meter_power` per relay only with `SetOption129`, and a setting to choose (#103, #106; `drivers/tasmota_switch/device.ts:174-235`).
- **Verdict: Keep ours.** Homey Energy works per device, so per-relay values are what it needs. Verified.

### 9.2 Exported energy

- **Home Assistant**: `ExportActive` as an energy sensor (`hatasmota/sensor.py:174-177`, `ha/sensor.py:93-100`).
- **Homey**: `meter_power.exported` with `meterPowerExportedCapability` (`apps.developer.homey.app/the-basics/devices/energy`).
- **Verdict: Gap (small).** Already No in the support matrix. Verified.

### 9.3 Frequency, power factor, apparent and reactive power

- **Home Assistant**: all four as sensors (`ha/sensor.py:125-144, 167-191`).
- **Homey**: `measure_frequency` exists; nothing for the other three.
- **Verdict: Gap (small)** for frequency; **Not applicable** for factor, apparent and reactive power. Verified.

### 9.4 Per-phase readings on a single-relay 3-phase meter

- **Home Assistant**: one entity per phase. **Ours**: left out (#103), power summed (`drivers/tasmota_switch/device.ts:229-235`).
- **Verdict: Gap (small to medium).** Sub-capabilities titled "Voltage (L1)", as for extra sensors. Verified.

### 9.5 `Today`, `Yesterday`

- **Verdict: Not applicable.** Homey Energy derives them from `meter_power` (support matrix: Not planned).

## 10. Status and diagnostic sensors

### 10.1 Wi-Fi signal

- **Home Assistant**: `Signal` (dBm) and `RSSI` (%) as diagnostic sensors, disabled by default (`hatasmota/status_sensor.py:63-112`, `ha/sensor.py:295-304`).
- **Ours**: `measure_signal_strength` and the custom `measure_wifi_percent` on every Homey device, from `STATE` (`drivers/TasmotaDeviceBase.ts:252-261`).
- **Homey**: no disabled-by-default or diagnostic category for capabilities.
- **Verdict: Keep ours.** Worth noting: every relay of a multi-relay device shows the same signal; showing it on one device, as readings do (#115), is an option. Verified.

### 10.2 IP and firmware version

- **Home Assistant**: IP and firmware as diagnostic sensors (IP and version disabled by default), and in the device registry (`ha/__init__.py:122-138`).
- **Ours**: read-only settings from discovery, kept in step (#57, `lib/TasmotaDiscoveryPayload.ts:334-362`).
- **Verdict: Keep ours.** Verified.

### 10.3 Restart reason, last restart, Wi-Fi and MQTT connect counts, SSID

- **Home Assistant**: diagnostic sensors from `STATUS 1`, `2`, `11` and `STATE` (`hatasmota/status_sensor.py:94-124`).
- **Homey**: no matching capabilities; read-only settings would be the only place.
- **Verdict: Not applicable.** Verified.

### 10.4 Battery level (`bat` 1)

- **Home Assistant**: a battery sensor from `BatteryPercentage` in `tele/STATE` and `STATUS 11` when `bat` is 1 (`hatasmota/status_sensor.py:94-111, 168-170`).
- **Tasmota**: `BatteryPercentage` is in `STATE` when a battery level is set (`tasmota/tasmota_support/support_tasmota.ino:863-866`, `include/i18n.h:705`).
- **Ours**: not supported, though it's in `STATE`, which we already parse.
- **Verdict: Gap (small).** `measure_battery` from `STATE`. Verified. **Done in #146.**

## 11. Buttons and switch inputs

### 11.1 Button presses (`SetOption73`)

- **Home Assistant**: one device trigger per press, honouring `SetOption13` (only `SINGLE`) and `SetOption11` (swaps the single and double trigger names) (`hatasmota/button.py:23-36, 98-129`).
- **Ours**: "A button was pressed" on every Homey device, any of single to penta or hold (#124, `lib/TasmotaDiscoveryPayload.ts:128-129, 283-288`).
- **Tasmota**: with `SetOption73` and `SetOption13`, a press sends `SINGLE` at once and nothing else (`tasmota/tasmota_support/support_button_v4.ino:442-449`). `SetOption11` doesn't relabel what `SetOption73` reports, except on a single button with two relays (`support_button_v4.ino:512-517, 558-560`).
- **Verdict, `SetOption13`: Align (small).** Offer only "single" in the press dropdown when `so.13` is 1. Verified. **Done in #154**, differently: a Flow card's dropdown is fixed in the app manifest, the same for every device, and making it an autocomplete would change the argument's value and break existing Flows, so each button in the list carries a description saying only "pressed once" works.
- **Verdict, `SetOption11`: Keep ours.** We report what Tasmota sends; Home Assistant's swap is wrong for most devices. Verified.

### 11.2 Switch inputs as sensors

- **Home Assistant**: a binary sensor on the same device for SwitchModes 1-6, 9, 10, 13-16, no device class (`hatasmota/switch.py:62-183, 253-288`). State from `RESULT` actions, `SENSOR` and `STATUS10`.
- **Ours**: a separate Tasmota Input device per input, for SwitchModes 1, 2, 9, 10, 13-16, shown as contact, motion or generic by a setting with a guessed default; 3-6 are left to the Flow cards (#130, PR #131; `lib/TasmotaDiscoveryPayload.ts:151-176`, `drivers/tasmota_input/`).
- **Tasmota**: SwitchModes 3-6 report only `TOGGLE` (and `HOLD` for 5 and 6) (`tasmota/tasmota_support/support_switch_v4.ino:362-388`), so a binary sensor in those modes only changes at TelePeriod.
- **Verdict: Keep ours.** A separate device lets the input have its own zone and Homey's contact and motion features. Verified.

### 11.3 PIR modes (13, 14)

- **Home Assistant**: off 1 s after `ON`; doesn't read `SENSOR` for them (`hatasmota/switch.py:163-172, 185, 262-264`, `ha/binary_sensor.py:85-100`).
- **Ours**: the same (`drivers/tasmota_input/device.ts:5-6, 36-53`).
- **Verdict: Keep ours.** Aligned. Verified.

### 11.4 Switch action triggers

- **Home Assistant**: `TOGGLE` as short press, `HOLD` as long press (5, 6) or double press (8, 9, 10) (`hatasmota/switch.py:92-183`). Modes 11 and 12 get only short press.
- **Ours**: "A switch input changed" with the actions each SwitchMode reports, named "pressed", "flipped", "held", "flipped twice" (`lib/TasmotaDiscoveryPayload.ts:139-149`, `drivers/TasmotaDeviceBase.ts:385-397`).
- **Tasmota**: modes 11 and 12 also send `INV`, `INC_DEC`, `CLEAR`, `RELEASE` and `100` (`support_switch_v4.ino:295-345, 400-452`); neither side reports them.
- **Verdict: Keep ours.** Verified.

### 11.5 `SetOption4`

- **Home Assistant**: ignores it; triggers read `RESULT` only (`hatasmota/switch.py:211`, `hatasmota/button.py:125`).
- **Ours**: reads `BUTTON<n>` and `SWITCH<n>` (`drivers/TasmotaDeviceBase.ts:201-209`); command replies other than those are missed (support matrix: No).
- **Verdict: Keep ours.** Verified.

## 12. Deep sleep

- **Home Assistant**: with `dslp` 1, no LWT subscription, always available, polls on add (`hatasmota/entity.py:105-108`, `ha/entity.py:117-131`).
- **Ours**: available on Offline, listed in pairing while asleep, kept available on discovery (#123, `drivers/TasmotaDeviceBase.ts:103-106, 186-191`, `drivers/TasmotaDriverBase.ts:94-95`).
- **Verdict: Keep ours.** Aligned in effect. Beyond Home Assistant: `setLastSeenAt()` (`sdk-types/lib/Device.d.ts:301`) could show when a sleeping device last reported. Verified.

## 13. Custom topics, FullTopic and prefixes

### 13.1 Building topics

- **Home Assistant**: replaces `%hostname%`, `%id%` (last six MAC characters), `%prefix%`, `%topic%`; no `#` removal, `//` collapse or trailing `/`, and no `%prefix%` added to command topics (`hatasmota/utils.py:56-62`).
- **Ours**: as the firmware (`lib/TopicBuilder.ts:52-68`).
- **Tasmota**: `%id%` is the whole 12-character MAC (`tasmota/tasmota_support/support_network.ino:125-129`, `support_tasmota.ino:84-88`); `#` removed, `//` collapsed, trailing `/` added, `%prefix%` appended for commands (`support_tasmota.ino:119-140`).
- **Verdict: Keep ours.** Home Assistant builds the wrong topics for a FullTopic with `%id%`. Verified.

### 13.2 Subscriptions

- **Home Assistant**: each entity subscribes to its own topics (`RESULT`, `STATE`, `SENSOR`, `STATUS10`, `LWT`).
- **Ours**: `stat/#` and `tele/#` for everything, plus `<base>+` for custom FullTopics (#91, `app.ts:15, 107-110, 187-197`).
- **Verdict: Keep ours.** Simpler and survives topic changes; it does receive every Tasmota message on the broker, which only matters on very busy brokers. Verified.

## 14. MQTT commands, QoS and retain

- **Home Assistant**: QoS 0, not retained (`hatasmota/mqtt.py:79-87`). **Ours**: QoS 0, not retained (`lib/MqttClient.ts:90-96`).
- **Verdict: Keep ours.** Aligned. Batching is in 5.7. Verified.

## 15. Device info and naming

- **Home Assistant**: device name `dn`, manufacturer "Tasmota", model `md`, firmware `sw`, a link to the web UI; entity names from `fn`, falling back to "switch 2" (`ha/__init__.py:122-138`, `hatasmota/utils.py:206-214`).
- **Ours**: Homey device name from `fn[n]`, else `dn` or "`dn` CH`n`"; model, firmware, IP and MAC as read-only settings (`drivers/tasmota_switch/driver.ts:26-35`).
- **Verdict: Keep ours.** Homey has no per-device web link. Verified.

## 16. Everything else Home Assistant does

| Feature | Home Assistant | Homey | Verdict |
|---|---|---|---|
| ESP32 camera (`cam` 1) | Still image from `http://<ip>/snapshot.jpg`, stream from port 81 (`hatasmota/camera.py:79-89`) | `Device.setCameraImage()` exists (`sdk-types/lib/Device.d.ts:285`) | **Gap (large, low demand)**. Support matrix: Not planned |
| Device triggers for buttons and switches | Device automations (`ha/device_trigger.py`) | Our Flow trigger cards | **Keep ours** |
| Unique ids | `<mac>_<platform>_<endpoint>_<idx>` (`hatasmota/entity.py:27-30`) | `<mac>`, `<mac>_relay<n>`, `<mac>_switch<n>` | **Keep ours** |
| Device diagnostics | Redacted discovery payload (`ha/diagnostics.py:15-39`) | No per-device diagnostics | **Not applicable** |
| Config flow (single instance, prefix) | `ha/config_flow.py` | App settings page for the broker | **Not applicable** |
| Entity categories, disabled by default | `ha/sensor.py:295-304` | No equivalent | **Not applicable** |
| Repair issues | Missing `%prefix%`, duplicate topic (`ha/discovery.py:64-116, 203-226`) | Device warnings | See 1.7 |

## What wasn't verified

- Nothing was run against a real device or the simulator. Effects marked "inferred" (unlinked lights, `SetOption68`, duplicate topics, discovery message order) come from reading the code and firmware.
- The order in which a broker replays the retained `config` and `sensors` messages (1.3) wasn't tested.
- Whether Homey passes a Flow card `duration` through `registerMultipleCapabilityListener` (5.6) wasn't checked.
- Home Assistant tests were only read for the names cited; their full assertions weren't checked against these claims.

---

## Feature table

The source of the "Home Assistant" column in `docs/support-matrix.md`.

| Tasmota feature | Home Assistant | Our app | Verdict |
|---|---|---|---|
| Native discovery (`SetOption19 0`) | Yes, strict schema | Yes, lenient (8.5.1 pairs) | Keep ours |
| Discovery changes after pairing | Updates, adds and removes entities | Settings synced, warning (#112) | Keep ours |
| Discovery removed (empty config) | Removes device | Ignored for paired devices | Done (#155, a warning) |
| Sensors discovery before config | Kept | Dropped until republished | Done (#145) |
| Duplicate topic | Repair issue | Not detected | Done (#155) |
| LWT online and offline | Yes | Yes, plus 15 s broker grace | Keep ours |
| State query on connect | `STATE`, `STATUS 10`, debounced | `STATE` per Homey device | Done (#144) |
| Relay (`rl` 1) | Yes, state texts | Yes, literal `ON` | Done (#142) |
| Relay shown as a light (`SetOption30`) | Yes | Yes | Keep ours |
| PWM light, dimmer, CT, RGB | Yes | Yes | Keep ours |
| Linked or unlinked white (`lk`) | Yes, unlinked split in two | Linked only; unlinked dim doesn't update | Done (#149) |
| `SetOption68` (channel per light) | Yes | No | Gap (medium) |
| `SetOption17` decimal colour | Yes | `light_mode` wrong | Done (#153) |
| RGBW white channel | Yes (`White`) | No | Gap (small) |
| Transitions | Per command (`Fade`, `Speed`) | Device settings only | Done (#148) |
| TuyaMCU dimmers (`ty`) | `Dimmer3`, no transitions | Not read | Gap (small) |
| Light schemes and effects | Yes | No | Not applicable |
| Sonoff iFan | Yes | Yes | Keep ours |
| Shutter, several per device | Up to 16 | Shutter 1 | Done (#147) |
| Shutter inversion (`sho`) | Yes | No | Done (#143) |
| Shutter tilt | Only when configured, `sht` range | Always, 0-100 | Done (#143) |
| Shutter position from `SENSOR` | Yes | No | Done (#143) |
| Sensor readings | Every key | System capabilities only | Keep ours; battery, moisture and weight done (#146, #152); wind not mapped |
| Several sensors with the same reading | By name (renumbering moves them) | By serial (#122) | Keep ours |
| °F, mmHg, inHg | °F, mmHg | °F, mmHg, inHg | Keep ours |
| ESP32 chip temperature | Shown | Left out (#115) | Keep ours |
| Energy `Power`, `Total`, `Voltage`, `Current` | Per index, no relay mapping | Per relay, `SetOption129` (#103, #106) | Keep ours |
| `ExportActive` | Yes | No | Done (#152, one relay) |
| `Frequency` | Yes | No | Done (#152) |
| `Factor`, `ApparentPower`, `ReactivePower` | Yes | No | Not applicable |
| Per-phase readings, one relay | Yes | Left out (#103) | Gap (small) |
| Signal strength | Diagnostic, off by default | On every device | Keep ours |
| Firmware version, IP | Diagnostic sensors | Device settings | Keep ours |
| Restart reason, uptime, counters | Diagnostic sensors | No | Not applicable |
| Battery level (`bat`) | Yes, from `STATE` | No | Done (#146) |
| Buttons (`SetOption73`) | Triggers, honours `SetOption13` | Flow trigger, all presses | Done (#154: the button list notes it; a card's dropdown is the same for every device) |
| Switch inputs (`SetOption114`) | Binary sensor, modes 1-6, 9, 10, 13-16 | Tasmota Input device, modes 1, 2, 9, 10, 13-16 (#130) | Keep ours |
| `SetOption4` | Ignored | Buttons and switches only | Keep ours |
| Deep-sleep devices (`dslp`) | Always available | Available on Offline (#123) | Keep ours |
| Custom FullTopic and prefixes | `%id%` wrong, no `%prefix%` fix-up | As firmware (#91, #99) | Keep ours |
| MQTT over TLS | Home Assistant's MQTT integration | Yes | Not applicable |
| ESP32 camera | Yes | No | Gap (large) |
