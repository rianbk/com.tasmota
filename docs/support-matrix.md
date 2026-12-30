# Support matrix

What Tasmota offers, what Homey can represent, and what this app supports today. Use it to answer "does my device work?" and to choose what to build next.

Sources: Tasmota v16.1.0 firmware source and the [Tasmota docs](https://tasmota.github.io/docs/), the Homey [system capabilities](https://github.com/athombv/homey-lib/tree/master/assets/capability/capabilities) and the [Homey Apps SDK docs](https://apps.developer.homey.app/). This app only maps a Tasmota reading or feature to Homey when Homey has a system capability or device class for it, so it gets Homey's own Flow cards, Insights and Energy support.

**Status:** **Yes** supported · **Partial** works with limits (see notes) · **No** not yet, could be built · **Not planned** no good Homey equivalent, or Homey already covers it another way. Issue numbers link to GitHub.

**Home Assistant** is what Home Assistant's Tasmota integration does with the same device (Home Assistant 2026.12.4, HATasmota 0.10.2), for comparison. The [Home Assistant comparison](home-assistant-comparison.md) has the details, with references to both codebases and the reasons where this app differs on purpose.

When you change what the app supports, update this file in the same PR.

## Device types

Tasmota describes each device in its discovery message (`tasmota/discovery/<MAC>/config`, `xdrv_12_discovery.ino`).

| Tasmota | Homey | App | Home Assistant | Notes |
|---|---|---|---|---|
| Relay (`rl` 1) | class `socket`, `onoff` | **Yes** | Yes | One Homey device per relay. `PowerOnState` setting. |
| Relay shown as a light (`rl` 1 with `SetOption30 1`) | class `light`, `onoff` | **Yes** | Yes | Each relay pairs as an on/off light. |
| PWM light (`rl` 2, `lt_st` 1 to 5) | class `light`, `dim`, `light_temperature`, `light_hue`, `light_saturation`, `light_mode` | **Yes** | Yes | Dimmer, CCT, RGB, RGBW, RGBCW. On a device with relays the light gets its own output (#86). |
| Shutter (`rl` 3, `sht`) | class `blinds`, `windowcoverings_set`, `windowcoverings_state`, `windowcoverings_tilt_set` | **Yes** | Yes, up to 16 per device, inversion and tilt range | Position, direction and tilt. Tilt only when it's set up in Tasmota (`sht` has a range and duration), mapped to its range; shutters added earlier lose a tilt slider that did nothing. `ShutterInvert 1` is followed. The position is also read from telemetry, so it's right after a restart (#134). A device with several shutters (`ShutterRelay2` and up) pairs one Homey shutter per shutter, each with its own inversion and tilt range; shutter 1 keeps its id, so shutters added earlier carry on as shutter 1 (#135). |
| Sonoff iFan02/03/04 (`if`) | class `fan`, `onoff`, `fan_speed` | **Yes** | Yes | The iFan's light pairs as a Light device. "Set fan speed to" Flow action. |
| Fans other than the iFan (TuyaMCU fans, PWM fans) | class `fan`, `fan_speed` | **No** | No | Tasmota doesn't identify them as fans in discovery, so they pair by their relay or light. |
| Sensor-only device (all `rl` 0) | class `sensor` | **Yes** | Yes | Readings below. |
| Relay or shutter device with a sensor (Sonoff TH, THR320D, a 4CH with a DS18B20) | readings on the relay or shutter device | **Yes** | Yes | Readings go on the shutter, or relay 1, so they appear once (#115). |
| TuyaMCU devices (`ty` 1) | | **Partial** | Yes, reads `ty` for dimmers | They pair by their relays and lights like any other device. The app doesn't read the `ty` flag. Not tested on real TuyaMCU dimmers. |
| Deep-sleep devices (`dslp`, Tasmota 13+) | | **Yes** | Yes, always available | A deep-sleep device publishes `Offline` on its LWT before every sleep. The app keeps it available with its last readings, and pairing lists it while it sleeps (#123). It stays available even if it never wakes again. |
| Battery level (`bat`) | `measure_battery` | **Yes** | Yes, from `STATE` | On the device that shows the readings when discovery says it runs on a battery, with its battery named "Other" for Homey (#141). Tasmota reports the level as `BatteryPercentage` in `STATE` only once it's set with the `BatteryPercentage` command (`support_tasmota.ino`); until then it's empty. |
| Zigbee bridge (Zigbee2Tasmota) | | **Not planned** | No | Homey Pro has Zigbee built in. |
| RF bridge (Sonoff RF Bridge), IR send and receive | | **Not planned** | No | Not in discovery, and every remote is different. Could be revisited if people ask. |
| Thermostat driver, ESP32 camera, Berry scripts | | **Not planned** | ESP32 camera only | |

## Lights

| Tasmota | Homey | App | Home Assistant | Notes |
|---|---|---|---|---|
| On/off, dimmer | `onoff`, `dim` | **Yes** | Yes | `dim` 0 turns off. Turning on at 0 % queries the real level (#90). |
| Colour temperature, including `SetOption82` range | `light_temperature` | **Yes** | Yes | |
| RGB, RGBW, RGBCW, linked or unlinked white (`lk`) | `light_hue`, `light_saturation`, `light_mode` | **Yes** | Yes; unlinked white is a second light | Colour changes while off don't turn the light on. With colour and white unlinked (`lk` 0, `SetOption37`), Tasmota runs two lights: the app pairs an RGB light (`Power<n>`, `Dimmer1`) and a white light (`Power<n+1>`, `Dimmer2`, colour temperature on RGBCW), as Home Assistant does. A light added earlier becomes the RGB light and keeps its colour temperature, which still works (#133). Colour or white (`light_mode`) follows Tasmota's `White`, and `Color` is read in hex or, with `SetOption17 1`, decimal. |
| `Fade`, `Speed` | device settings; a duration on the light Flow cards | **Yes** | Per command (transition) | Settings for the device's default. A Flow card's duration ("Dim to 50% in 5 seconds") sends `Speed2`, a one-off fade that leaves the settings alone, scaled to the brightness change; up to 20 s for a full fade (Speed 40). PWM lights on Tasmota 9.3.0 or later, not TuyaMCU dimmers (#136). |
| `SetOption68` (each PWM channel as its own light) | one `dim` light per channel | **No** | Yes | The app doesn't read `SetOption68`. What such a controller pairs as today hasn't been checked. |
| Light schemes and effects (`Scheme`) | | **Not planned** | Yes | Homey has no system capability for effects. |

## Sensor readings

Readings come from the sensors discovery message and `tele/<topic>/SENSOR`, nested under the sensor's name (`{"BME280":{"Temperature":21.5}}`). JSON keys are from `tasmota/include/i18n.h`.

| Tasmota key | Example sensors | Homey | App | Home Assistant | Notes |
|---|---|---|---|---|---|
| `Temperature` | DS18B20, DHT22, BME280, SHT3x, SI7021 | `measure_temperature` (°C) | **Yes** | Yes | With `SetOption8 1` Tasmota reports °F (`TempUnit`), which the app converts to °C (#121). |
| `Humidity` | DHT22, BME280, SHT3x | `measure_humidity` (%) | **Yes** | Yes | |
| `Pressure` | BME280, BMP280 | `measure_pressure` (mbar = hPa) | **Yes** | Yes | With `SetOption24 1` Tasmota reports mmHg or inHg (`PressureUnit`), which the app converts to hPa (#121). |
| `Illuminance` | TSL2561, MAX44009, BH1750 | `measure_luminance` (lx) | **Yes** | Yes | #104 |
| `CarbonDioxide` | SCD30, SCD40, MH-Z19 | `measure_co2` (ppm) | **Yes** | Yes | #104 |
| `PM1`, `PM2.5`, `PM10` | PMS5003, SDS011, SPS30 | `measure_pm1`, `measure_pm25`, `measure_pm10` (µg/m³) | **Yes** | Yes | #104 |
| `UvIndex` | VEML6070, VEML6075 | `measure_ultraviolet` | **Yes** | Shown, no unit | #104 |
| `Distance` | SR04, VL53L0X | `measure_distance` (m) | **Yes** | Yes | Converted from cm. |
| `eCO2` | CCS811, SGP30, ENS16x | `measure_co2` (ppm) | **No** | Yes | An estimate from VOC, not a true CO2 reading. Map only if people ask. |
| `TVOC` | SGP30, CCS811, AGS02MA | `measure_tvoc` (µg/m³) | **Not planned** | Yes | Tasmota reports ppb, and converting to µg/m³ depends on the gas mix (#104). |
| `VOC` (index) | SEN5x | `measure_tvoc_index` | **No** | Shown, no unit | Both are a unitless index. |
| `NOx` (index) | SEN5x | | **Not planned** | Shown, no unit | Tasmota reports an index. Homey's `measure_nox` is µg/m³. |
| `Formaldehyde` | SEN6x | `measure_ch2o` (µg/m³) | **No** | Shown, no unit | Unit to check in the driver before mapping. |
| `Moisture` | Seesaw soil sensor, Mi Flora (BLE) | `measure_moisture` (%) | **Yes** | Yes | Not the Chirp soil sensor: its `Moisture` is a raw reading, not % (`xsns_48_chirp.ino`). |
| `pH` | EZO pH, NeoPool | `measure_ph` | **No** | Shown, no unit | |
| `Weight` | HX711 scales | `measure_weight` (g) | **Yes** | Yes | Converted from kg. |
| `Battery`, `BatteryPercentage` | BLE sensors | `measure_battery` (%) | **No** | Yes | |
| Motion and presence (`PIR`, LD2410 radar) | LD2410, PIR inputs | `alarm_motion`, `alarm_presence` | **Partly** | Binary sensor for switch inputs | A PIR wired to a GPIO is a switch input and pairs as a Tasmota Input device, see below (#130). The LD2410 radar isn't supported. |
| Dew point, absolute humidity, gas resistance, analog (`ANALOG`), counters (`COUNTER`) | | | **Not planned** | Shown as sensors | No Homey system capability, or the meaning depends on what's wired up. |
| Several sensors with the same reading (two DS18B20, a BME280 and an SHT3x) | sub-capabilities such as `measure_temperature.ds18b20_0316a2795b5c` | **Yes** | Yes, by name (renumbering moves them) | The first sensor keeps the plain capability. Each other sensor gets its own, titled with its name ("Temperature (DS18B20-2)"). DS18B20s are tracked by serial number, so adding one (which renumbers them in Tasmota) moves no reading. If the sensor showing the plain reading is removed for good, that reading stops updating until the device is added again (README troubleshooting). Homey makes no Flow cards for these, so the app adds "A sensor reading changed" and "A sensor reading is above", where you pick the reading by sensor (#122). |
| ESP32 chip temperature (`SetOption146`) | | **Not planned** | Shown | Not a room reading, so the app leaves it out on purpose (#115). |

## Energy monitoring

Energy readings come from the `ENERGY` object in `tele/<topic>/SENSOR` (`xdrv_03_energy.ino`).

| Tasmota key | Homey | App | Home Assistant | Notes |
|---|---|---|---|---|
| `Power` | `measure_power` (W) | **Yes** | Yes, per index | Per relay on multi-channel meters such as the Shelly 2.5 (#103). |
| `Total` | `meter_power` (kWh) | **Partial** | Yes, per index | On a multi-channel meter, per relay only with `SetOption129 1`. Otherwise a setting asks the user to choose (#106). |
| `Voltage`, `Current` | `measure_voltage`, `measure_current` | **Partial** | Yes | Per channel. On a 3-phase meter with one relay, the per-phase values are left out (#103). |
| `ExportActive` (energy sent to the grid) | `meter_power.exported` ("Energy exported") with the `meterPowerImportedCapability` and `meterPowerExportedCapability` energy settings | **Partial** | Yes | For solar inverters and batteries on a Tasmota meter. Only on a device with one relay; a multi-phase meter's `ExportActiveTotal` is used. |
| `Frequency` | `measure_frequency` (Hz) | **Yes** | Yes | |
| Whole-house meters (Tasmota SML smart meter reader, current clamps) | `cumulative` energy setting | **No** | Shown as sensors | Would let Homey Energy treat the meter as the house total. |
| `Today`, `Yesterday` | | **Not planned** | Yes | Homey Energy works these out from `meter_power`. |
| `Factor`, `ApparentPower`, `ReactivePower` | | **Not planned** | Yes | Homey has no system capability for power factor or apparent and reactive power. |

## Buttons and switch inputs

| Tasmota | Homey | App | Home Assistant | Notes |
|---|---|---|---|---|
| Buttons with `SetOption73 1` (`btn` in discovery). Tasmota sends `{"Button1":{"Action":"SINGLE"}}` (`DOUBLE`, `TRIPLE`, `QUAD`, `PENTA`, `HOLD`) instead of switching the relay | Flow trigger "A button was pressed", picking the button and press | **Yes** | Triggers, honours `SetOption13` | On every Homey device of the Tasmota device; the button with its relay number is listed first (#124). With `SetOption13 1` Tasmota reports only single presses, and the card's button list says so (the press list is the same for every device). |
| Switch inputs with `SetOption114 1` (`swc` switch mode, `swn` name). Tasmota sends `{"Switch1":{"Action":"ON"}}` | Flow trigger "A switch input changed" (the actions its `SwitchMode` reports) and condition "A switch input is on"; `alarm_contact` or `alarm_motion` | **Yes** | Binary sensor on the same device (modes 1-6, 9, 10, 13-16), triggers | The Flow cards, as for buttons (#124). SwitchMode 15 and 16 report changes only in SENSOR telemetry, which runs the trigger too. Each input whose SwitchMode reports a state as it changes (1, 2, 9, 10, 13 to 16) can also pair as its own Tasmota Input device, shown as a contact, motion or generic sensor by its "Shows as" setting (#130). Home Assistant also shows SwitchModes 3 to 6 as binary sensors, but those report only presses, so their state would lag until the next telemetry; the app leaves them to the Flow cards. In SwitchMode 13 and 14 (PIR) Tasmota reports only ON, so the sensor turns off after a second, as in Home Assistant. |
| Buttons and switches without those SetOptions | | **Yes** | Yes | They switch the relay inside Tasmota, and Homey sees the new state. |

## Connection, topics and settings

| Tasmota | Homey | App | Home Assistant | Notes |
|---|---|---|---|---|
| Native discovery (`SetOption19 0`, Tasmota 9.1+) | pairing list | **Yes** | Yes, Tasmota 9.2+ | Tasmota 8.5.1 discovery pairs everything as a switch. |
| Home Assistant discovery (`SetOption19 1`) | | **Not planned** | Not this integration | Removed from current Tasmota. |
| LWT online and offline | device available or unavailable | **Yes** | Yes | Also unavailable while the broker is down (#95). On coming online the app asks once per Tasmota device for `STATE` and `STATUS 10`, so readings, switch inputs and shutter positions show at once (#138, #140). |
| Custom FullTopic and prefixes, including `/` | | **Yes** | Partly: `%id%` and a missing `%prefix%` give wrong topics | #91, #99 |
| `SetOption4 1` (replies on `stat/<topic>/<COMMAND>` instead of `RESULT`) | | **No** | Ignored | The app reads `RESULT` and `STATE`, so with this set it misses command replies until the next telemetry. Not tested. |
| MQTT over TLS | | **Yes** | Its MQTT integration | |
| Signal strength | `measure_signal_strength` and Wi-Fi % | **Yes** | Diagnostic, off by default | |
| Discovery changes after pairing (template or SetOption changed) | device warning | **Yes** | Yes, adds and removes entities | #112 |
| Discovery turned off after pairing (empty config, `SetOption19 1`) | device warning | **Yes** | Removes the device | Homey can't remove a device, and it keeps working, so it warns until discovery is back (#155). |
| Two devices on the same Topic | device warning naming the other | **Yes** | Repair issue, adds neither | #155 |
| Firmware version | device setting | **Yes** | Diagnostic sensor | Read-only. There's no "new Tasmota version" trigger. |
