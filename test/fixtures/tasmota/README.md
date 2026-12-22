# Tasmota discovery fixtures

What a device publishes at startup, for each Tasmota release we test against: the discovery `config` and `sensors` messages and the LWT, with the topic, retain flag and QoS for each. Used by `test/TasmotaFirmwareVersions.test.ts`, `test/PairingSnapshots.test.ts`, `test/integration/` and the device simulator (`npm run sim`, `test/helpers/simulated-tasmota.ts`). Load them with `test/helpers/fixtures.ts`.

Each file is derived from the firmware source at that release tag (the `source` field names the file). `scripts/gen-fixtures.py` writes them all: edit its `DEVICES` or `VERSIONS`, run `uv run scripts/gen-fixtures.py`, and review the diff. Don't edit the JSON by hand. Tasmota publishes discovery retained, at QoS 0 unless the firmware is built with `USE_MQTT_QOS`.

| Version | Discovery code | What changes |
|---|---|---|
| 8.5.1 | `tasmota/xdrv_12_home_assistant.ino` | First release with native discovery. `rl` is 1 for every power output (2 with `SetOption30`), and `rl[0]` is 1 even with no outputs. No `ty`, `if`, `swn` or `sho`; `so` has `80` (shutter mode) but not `4`, `82` or `114`. |
| 9.1.0 | `tasmota/xdrv_12_home_assistant.ino` (`HassDiscoveryRelays`) | `rl` is 1 relay, 2 light, 3 shutter. iFan: relay 1 is the light (2), relays 2 to 4 are 0, and `if` is 1. Adds `ty`, `if`, `swn` and `so` `4`, `82`, `114`. |
| 16.1.0 | `tasmota/tasmota_xdrv_driver/xdrv_12_discovery.ino` | Same `rl` rules. Arrays (`rl`, `swc`, `swn`, `btn`) are 32 long. Adds `cam`, `bat`, `dslp`, `sho`, `sht` and `so` `117`. |

`fn` always has 8 entries (`MAX_FRIENDLYNAMES`): names up to the number of outputs (at least one), then `null`. The 9.1.0 and 16.1.0 fixtures have every field hatasmota (the library behind Home Assistant's Tasmota integration) requires; 8.5.1 lacks `ty` and `so` `82`, so Home Assistant rejects it too.

8.5.0 and earlier have no native discovery. There was no 9.0 release: 9.1.0 followed 8.5.1.

`dual-relay-so30` is a Sonoff Dual with `SetOption30 1`: 9.1.0 and 16.1.0 keep `rl` 1 and report `so` `30` as 1 (`lk` and `lt_st` don't depend on it); 8.5.1 sends `rl` 2.

The `sensors` payloads are representative `tele/SENSOR` content (the discovery message reuses it), not exact captures.

## Adding a version

When a new Tasmota release changes the discovery format (check `CHANGELOG.md` for discovery entries), add the version to `VERSIONS` in `scripts/gen-fixtures.py`, apply the changes from the source to its rules, regenerate, and add the version's expectations to `test/TasmotaFirmwareVersions.test.ts`. Captures from real devices are the best check; strip IP and MAC addresses first, and use 192.0.2.x (documentation) addresses.
