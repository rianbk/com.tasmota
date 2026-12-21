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

`scripts/simulate-devices.ts` publishes Tasmota native discovery (retained) and telemetry every 10 s:

| Name | MAC | Topic | Models |
|---|---|---|---|
| Kitchen Light | `AABB01010101` | `tasmota_kitchen_light` | RGBCW light |
| Living Room Plug | `AABB02020202` | `tasmota_plug` | Relay **with** energy monitor (`ENERGY` in sensors discovery) |
| Dual Switch (Dual Relay 1/2) | `AABB03030303` | `tasmota_dual` | Two relays, **no** energy monitor |
| Temp Sensor | `AABB04040404` | `tasmota_temp` | AM2301 temperature/humidity |
| Roller Blind | `AABB05050505` | `tasmota_blind` | Shutter |
| Ceiling Fan | `AABB06060606` | `tasmota_fan` | iFan |
| Light Relays (Hall Light, Stair Light) | `AABB07070707` | `tasmota_so30` | Two relays with `SetOption30 1` (relays as on/off lights) |

Add a device to the `devices` array when a change needs a new shape, using payloads captured from real hardware where possible.

```sh
npm run sim          # run until Ctrl+C (or SIGTERM), then remove its retained messages
npm run sim:clear    # only remove its retained messages (e.g. after a crash or kill -9)
```

```sh
npm run sim:watch    # in a second terminal: print commands sent to the simulated devices and their replies
```

All three read `MQTT_URL` from `.env` and mask credentials in output.

The simulator answers commands like Tasmota does (`RESULT`, and `STATE` on request) and **remembers** what it was told (`Power`, including `TOGGLE`, `FanSpeed`, `Dimmer`), so later telemetry doesn't undo a change you made in Homey. If the broker connection drops, it reconnects; it only exits on errors before the first connection, such as a wrong URL or bad credentials.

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

- The pairing list is in an iframe (`/pair/`) whose device tiles aren't in the accessibility tree. Select devices through the frame's DOM (`[data-template-device-input]`, name in `[data-template-device-name]`), after clicking "Deselect all".
- "Delete" is on the tile's right-click menu, not in device settings. Check that the confirmation text names the intended device before confirming.
- A device's detail panel opens from a click on the tile's icon area, not its name text.
- For Flow cards, **take a screenshot** of the card list. The accessibility tree and page text miss some cards (those with a hint icon, for example), so a text-only check can report cards as missing.
- Browser automation may refuse to drive a tab the user is looking at: open a separate tab for the test and close it afterwards.
- Leave real devices alone. Only pair, change and delete devices from the simulator table above.
- The settings page's MQTT host and port are in `#mqtt_host` / `#mqtt_port` inside the app settings iframe (after clicking Configure). Don't read the credential fields.
