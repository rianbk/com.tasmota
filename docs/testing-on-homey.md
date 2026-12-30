# Testing a branch on a real Homey

Unit tests (`npm test`) cover logic, but not how Homey itself behaves: capability changes, pairing, start-up timing, tiles and energy settings. This process runs a branch on a development Homey against simulated Tasmota devices, and compares it with `main`.

Use it for any change to pairing, capabilities, migrations or MQTT handling.

## Prerequisites

- **A development Homey Pro.** Builds replace the installed app, and your real devices on it go unavailable whenever the app isn't running. Never use `--clean` (it deletes paired devices).
- **Homey CLI 4.6 or later**, logged in and pointed at that Homey:
  ```sh
  npm i -g homey@latest
  homey login
  homey select --id <HOMEY_ID>      # homey select current --json shows it
  ```
  CLI 4.1.x fails with "A homey delegation token must be bound to one Homey" against current Athom cloud.
- **The MQTT broker the Homey app uses**, in `.env` at the repo root (git ignores it):
  ```
  MQTT_URL=mqtt://USER:PASSWORD@BROKER_HOST:1883
  ```
  Leave out `USER:PASSWORD@` if the broker has no login, and URL-encode special characters in the password (`@` → `%40`, `:` → `%3A`, `/` → `%2F`). The broker host is on the Tasmota app's settings page (Homey → Settings → Tasmota → Configure). Never commit, paste or print this file.

Docker isn't needed: `homey app run --remote` builds locally and runs the app on the Homey.

Two ways to put a build on the Homey:

| Command | Logs | After you stop it |
|---|---|---|
| `homey app run --remote` | Streams the app's log to your terminal | **The app is no longer installed.** Every device of the app shows *Unavailable* until you install a build again. |
| `homey app install` | None | Stays installed and survives reboots |

Use `run` for the build under test, and `install` to leave the Homey on a known build afterwards. If every Tasmota device suddenly shows *Unavailable*, check Settings → Apps: the app is probably not installed.

## Simulated devices

`scripts/simulate-devices.ts` runs simulated devices built from the discovery fixtures in `test/fixtures/tasmota/` (the same files the tests use), so the simulator, CI and the firmware source agree. Each device has its own MQTT connection with a Tasmota-style last will, publishes retained discovery and `Online` at start, `tele/STATE` (and `tele/SENSOR` when it has sensors) every 10 s, and answers commands, including `Status` (`Status 0` as one `STATUS0` from Tasmota 9.4.0.4, as separate `STATUS` to `STATUS11` before) and commands sent to the default GroupTopic `tasmotas`. The behaviour is in `test/helpers/simulated-tasmota.ts`, which cites the firmware source for each payload.

| Fixture | Friendly names | MAC | Topic | Models |
|---|---|---|---|---|
| `plug-energy` | Desk Plug | `DC4F22A1B2C3` | `tasmota_A1B2C3` | Relay **with** energy monitor (`ENERGY` in sensors discovery) |
| `dual-relay` | Porch, Garden | `DC4F22A1B2C4` | `tasmota_A1B2C4` | Two relays, **no** energy monitor |
| `rgbcw-bulb` | Lounge Lamp | `DC4F22A1B2C5` | `tasmota_A1B2C5` | RGBCW light |
| `shutter` | Blind, Blind 2 | `DC4F22A1B2C6` | `tasmota_A1B2C6` | Shutter (Shelly 2.5) |
| `ifan03` | Ceiling Fan | `DC4F22A1B2C7` | `tasmota_A1B2C7` | iFan: fan, plus relay 1 as an on/off light |
| `sensor-bme280` | Bedroom Climate | `DC4F22A1B2C8` | `tasmota_A1B2C8` | BME280 temperature, humidity, pressure |
| `sensor-air` | Office Air | `DC4F22A1B2CF` | `tasmota_A1B2CF` | SCD30, PMS5003, TSL2561, VEML6070 and SR04: CO2, particulates, light level, UV index, distance |
| `dual-relay-so30` | Hall Light, Stair Light | `DC4F22A1B2C9` | `tasmota_A1B2C9` | Two relays with `SetOption30 1` (relays as on/off lights) |
| `relay-dimmer` | Kitchen Fan, Kitchen Light | `DC4F22A1B2CA` | `tasmota_A1B2CA` | A relay plus a dimmer (PWM light on output 2) |
| `relay-dimmer-so30` | Porch Light, Porch Dimmer | `DC4F22A1B2CB` | `tasmota_A1B2CB` | The same with `SetOption30 1` |
| `plug-custom-topic` | Garage Plug | `DC4F22A1B2CC` | `tasmota_A1B2CC` | Relay with FullTopic `%topic%/%prefix%/`: messages on `tasmota_A1B2CC/stat/...`, outside `stat/#` and `tele/#` |
| `dual-relay-energy` | Heater, Towel Rail | `DC4F22A1B2CE` | `tasmota_A1B2CE` | Two relays with a meter per channel (Shelly 2.5): power and current per relay, common voltage |
| `wall-inputs` | Hall, Landing | `DC4F22A1B2D4` | `tasmota_A1B2D4` | Two relays with `SetOption73` and `SetOption114`: three buttons, switch input 1 named `Door` (SwitchMode 1), switch input 2 (SwitchMode 5). Switch input 1 also pairs as a Tasmota Input ("Hall Door", contact). From Tasmota 9.1.0 |
| `plug-nested-topic` | Shed Plug | `DC4F22A1B2CD` | `garage/plug` | Relay with prefixes `home/cmnd`, `home/stat`, `home/tele` and a Topic containing `/`: messages on `home/stat/garage/plug/...` |

Every fixture exists for each Tasmota version with native discovery (8.5.1, 9.1.0, 16.1.0). When a change needs a new device shape, add a fixture (see `test/fixtures/tasmota/README.md`); the simulator, pairing snapshots and firmware-version tests pick it up.

```sh
npm run sim                                         # every device, latest Tasmota version; Ctrl+C removes its retained messages
npm run sim -- --version 9.1.0                      # every device as Tasmota 9.1.0
npm run sim -- --devices ifan03,plug-energy@8.5.1   # a subset, each at its own version if given
npm run sim -- --list                               # fixtures and their versions
npm run sim:clear                                   # only remove its retained messages (e.g. after a crash or kill -9)
npm run sim:watch                                   # in a second terminal: commands sent to the simulated devices and their replies
```

All of these read `MQTT_URL` from `.env` and mask credentials in output. `--interval <seconds>` changes the telemetry interval.

The simulator **remembers** what it was told (`Power` including `TOGGLE`, `FanSpeed` including `+`/`-`, `Dimmer` including `+`/`-`, `CT`, `HSBColor`, `ShutterPosition`/`Open`/`Close`/`Stop`/`Tilt`, `PowerOnState`, `Fade`, `Speed`), so telemetry reflects changes made in Homey. Commands it doesn't model, and light commands to a device with no PWM light, get Tasmota's `{"Command":"Unknown"}` or no reply. If the broker connection drops, a device reconnects after 5 s; the simulator only exits on errors before the first connection, such as a wrong URL or bad credentials.

### Scenarios

Changes that start on the device rather than in Homey. Type them into the running simulator, or send them from another terminal with `npm run sim -- --do "<scenario>"`. `<device>` is the fixture name, topic or friendly name.

| Scenario | What the device does | Check in Homey |
|---|---|---|
| `press <device> [n] [press]` | Physical button: toggles output *n* (default 1) and reports it. With `SetOption73` (`wall-inputs`) it reports the press instead: `single` (default), `double`, `triple`, `quad`, `penta` or `hold` | The tile follows; with SetOption73, "A button was pressed" runs |
| `switch <device> <n> <action>` | Switch input *n* with `SetOption114` (`wall-inputs`): `on`, `off`, `toggle` or `hold`, as its SwitchMode reports | "A switch input changed" runs; a paired Tasmota Input follows on and off |
| `local <device> <Command> [arg]` | Any change made on the device itself, e.g. `local ifan03 FanSpeed +`, `local rgbcw-bulb Dimmer 30` | The tile and detail follow |
| `drop <device>` | Unclean disconnect (power cut): the broker publishes the `Offline` last will | Device goes unavailable |
| `reconnect <device>` | Boots again: discovery and `Online` | Device comes back |
| `ip <device> <address>` | Republishes retained discovery with a new IP | The IP setting updates |
| `firmware <device> <version>` | Republishes retained discovery with a new `sw` | The firmware setting updates |
| `energy <device> <hours>` | Runs a multi-channel meter's loads for that long and sends SENSOR (Total summed, or per channel after `SetOption129 1`) | With Energy per relay on, each relay's energy rises by its own channel's use only |
| `list` | Shows each device and whether it is online | |

## Process

### 1. Baseline: run `main`

If the Homey already has `main` installed (`homey app install`, see step 5), that is your baseline: skip to step 2.

Otherwise build `main` from a separate worktree so your working branch isn't touched. Give it its own `npm ci`: the Homey CLI checks production dependencies with `npm ls`, which fails on a symlinked `node_modules`.

```sh
git worktree add --detach ../tasmota-main main
(cd ../tasmota-main && npm ci)
(cd ../tasmota-main && homey app run --remote)
```

### 2. Start the simulator

```sh
npm run sim
```

### 3. Pair the test devices

In the Homey web app (my.homey.app): **Devices → Add… → New Device → Tasmota → *driver* → Connect**. The list is pre-selected: **deselect all**, then select only the simulated devices you need. Real Tasmota devices on the same broker appear in the same list.

Record what the old build shows: tiles, device detail (click the tile's icon), device settings, Flow cards.

To test an **upgrade path** (a migration in `onInit`), put the device into the state the old build would leave it in before you switch builds: for example set a value from the device screen, so the old format is stored.

**Flow cards:** Flows → Create a Flow → Standard Flow, then for each of *When*, *And* and *Then*: Add Card → the test device. Note every card listed, then close the editor without saving. Device capabilities that the app defines itself get no automatic cards; Homey's system capabilities do.

### 4. Run the branch

Stop the `main` run (Ctrl+C), remove the worktree (`git worktree remove ../tasmota-main`), then from the repo:

```sh
homey app run --remote
```

Check the log stream for your change's log lines and errors, `npm run sim:watch` for the MQTT commands Homey sends, then the same screens as step 3. For migrations, already-paired devices show the upgrade path. For pairing changes, delete a test device (right-click its tile → Delete) and pair it again.

### Driving capabilities from the CLI

The Homey CLI reads and sets capability values directly, which is quicker than the web app and can reproduce what a Flow does (for example two capabilities changed at once, inside a device's debounce):

```sh
homey api devices get-devices --jq '[.[] | select(.name=="Lounge Lamp") | {id, onoff: .capabilitiesObj.onoff.value}]'
homey api devices set-capability-value --device-id <id> --capability-id onoff --value true
homey api devices get-device --id <id> --jq '.capabilitiesObj.dim.value'
```

A device's warning (`setWarning()`) is `warningMessage` in the API, not `warning`: `get-device --id <id> --jq .warningMessage`. Reading `warning` gives nothing whether or not one shows.

Use `--jq` to filter: the unfiltered device list is long enough to be cut off. Every CLI call checks your account with Athom's cloud before it talks to the Homey on your network, and the cloud rate-limits the account ("Too many requests", which also stops `homey app run` for 15 minutes or more). Don't poll with the CLI every few seconds: check at the moments that matter, or watch the web app. Pairing still needs the web app. `homey api devices delete-device --id <id>` deletes a test device; check the name first with `get-device --id <id> --jq .name`.

### Local mode for the CLI

`homey api` can talk to the Homey on your network directly, without Athom's cloud and its rate limit. Create an API key in the Homey web app (Settings → API Keys), save it in a file outside the repo with `chmod 600`, and never print it:

```sh
h() { homey api "$@" --token "$(cat ~/.homey-local-token)" --address http://<HOMEY_IP>:4859; }
h devices get-devices --json > devs.json   # pipe large output to a file
h apps restart-app --id com.tasmota
```

`homey app run` and `homey app install` still go through your Athom login.

### Testing Flow cards without the web app

The app's own Flow cards appear on each device as `homey:device:<deviceId>:<cardId>` (`h flow get-flow-card-triggers --json`). Through the Web API, put that full ID in the path URL-encoded, after the device's URI:

```sh
T="$(cat ~/.homey-local-token)"; A=http://<HOMEY_IP>:4859/api/manager/flow
U="homey%3Adevice%3A${DEVICE}"
curl -H "Authorization: Bearer $T" "$A/flowcardtrigger/$U/$U%3Asensor_reading_changed/autocomplete?name=reading&query="
curl -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' \
  -d '{"args":{"reading":{"id":"measure_temperature"},"value":50}}' "$A/flowcardcondition/$U/$U%3Asensor_reading_above/run"
```

A system capability's action card (`on`, `off`, `dim`, `temperature`, ...) runs the same way, and with a duration when the capability has the `duration` option: `h flow run-flow-card-action --uri "homey:device:${DEVICE}" --id "homey:device:${DEVICE}:dim" --args '{"dim":0.7}' --duration 5`. That `duration` is in **seconds**; the listener gets it in milliseconds per capability (`{"dim":{"duration":5000}}`), and a very long one arrives as no duration at all (#136).

To check a trigger end to end, create a temporary Flow whose action posts a timeline notification (`h flow create-flow --body @flow.json`, with the trigger and action given by full card ID and no `uri`), make the reading change, count the notifications, then delete the Flow (`DELETE $A/flow/<id>`) and the notifications.

To make a reading change, publish a SENSOR message to the simulated device's topic with a short Node script that reads `MQTT_URL` from `.env` (as the simulator does) without printing it. The simulator publishes its own telemetry every interval, so expect it to set the value back.

**zsh:** write `${DEVICE}` before a colon. zsh reads `$DEVICE:s…` as a history modifier and silently changes the ID.

### 5. Clean up

1. Delete every test device you paired (right-click tile → Delete).
2. Stop the simulator with Ctrl+C. It removes its retained messages; if it was killed, run `npm run sim:clear`.
3. Stop `homey app run`. This leaves the app **uninstalled**, so put `main` back:
   ```sh
   git worktree add --detach ../tasmota-main origin/main
   (cd ../tasmota-main && npm ci)
   (cd ../tasmota-main && homey app install)
   git worktree remove --force ../tasmota-main
   ```
   (or install the App Store version from the Homey app). Check that the app's real devices are available again.

Put the old-vs-new results table in the PR description (see #61 for an example).

## Running it with Claude Code

Claude can run the whole process: the CLI runs, the simulator, and the Homey web app through browser automation in a browser already signed in to the Homey account. It loads `.env` without printing it. Things that help:

- The pairing list is in an iframe (`/pair/`) whose device tiles aren't in the accessibility tree. Select devices through the frame's DOM (`[data-template-device-input]`, name in `[data-template-device-name]`), after clicking "Deselect all". Press Continue inside the frame too (find the button by its text): a click by position misses once the window has been resized. Open the Add menu by its role (button "Add..."), not by position.
- "Delete" is on the tile's right-click menu, not in device settings. Check that the confirmation text names the intended device before confirming.
- A device's detail panel opens from a click on the tile's icon area, not its name text.
- For Flow cards, **take a screenshot** of the card list. The accessibility tree and page text miss some cards (those with a hint icon, for example), so a text-only check can report cards as missing.
- Browser automation may refuse to drive a tab the user is looking at: open a separate tab for the test and close it afterwards.
- Leave real devices alone. Only pair, change and delete devices from the simulator table above. Drive scenarios with `npm run sim -- --do "..."` (the simulator's stdin isn't available to a background run).
- The settings page's MQTT host and port are in `#mqtt_host` / `#mqtt_port` inside the app settings iframe (after clicking Configure). Don't read the credential fields.
