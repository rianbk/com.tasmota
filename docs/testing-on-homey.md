# Testing a branch on a real Homey

Unit tests (`npm test`) cover logic, but not how Homey itself behaves: capability changes, pairing, start-up timing, tiles and energy settings. This process runs a branch on a development Homey against simulated Tasmota devices, and compares it with `main`.

Use it for any change to pairing, capabilities, migrations or MQTT handling.

## Prerequisites

- **A development Homey Pro.** Builds replace the installed app. Never use `--clean` (it deletes paired devices).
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

Add a device to the `devices` array when a change needs a new shape, using payloads captured from real hardware where possible.

```sh
npm run sim          # run until Ctrl+C (or SIGTERM), then remove its retained messages
npm run sim:clear    # only remove its retained messages (e.g. after a crash or kill -9)
```

Both read `MQTT_URL` from `.env` and mask credentials in output.

## Process

### 1. Baseline: run `main`

Build `main` from a separate worktree so your working branch isn't touched:

```sh
git worktree add --detach ../tasmota-main main
ln -s "$PWD/node_modules" ../tasmota-main/node_modules
(cd ../tasmota-main && homey app run --remote)
```

### 2. Start the simulator

```sh
npm run sim
```

### 3. Pair the test devices

In the Homey web app (my.homey.app): **Devices → Add… → New Device → Tasmota → *driver* → Connect**. The list is pre-selected: **deselect all**, then select only the simulated devices you need. Real Tasmota devices on the same broker appear in the same list.

Record what the old build shows: tiles, device detail, device settings, Flow cards.

### 4. Run the branch

Stop the `main` run (Ctrl+C), remove the worktree (`git worktree remove ../tasmota-main`), then from the repo:

```sh
homey app run --remote
```

Check the log stream for your change's log lines and errors, then the same screens as step 3. For migrations, already-paired devices show the upgrade path. For pairing changes, delete a test device (right-click its tile → Delete) and pair it again.

### 5. Clean up

1. Delete every test device you paired (right-click tile → Delete).
2. Stop the simulator with Ctrl+C. It removes its retained messages; if it was killed, run `npm run sim:clear`.
3. Stop `homey app run`. The branch build may stay installed on the Homey, so reinstall `main` or the App Store version if needed.

Put the old-vs-new results table in the PR description (see #61 for an example).

## Running it with Claude Code

Claude can run the whole process: the CLI runs, the simulator, and the Homey web app through browser automation in a browser already signed in to the Homey account. It loads `.env` without printing it. Things that help:

- The pairing list is in an iframe (`/pair/`) whose device tiles aren't in the accessibility tree. Select devices through the frame's DOM (`[data-template-device-input]`, name in `[data-template-device-name]`), after clicking "Deselect all".
- "Delete" is on the tile's right-click menu, not in device settings. Check that the confirmation text names the intended device before confirming.
- The settings page's MQTT host and port are in `#mqtt_host` / `#mqtt_port` inside the app settings iframe (after clicking Configure). Don't read the credential fields.
