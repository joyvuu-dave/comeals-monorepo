# Runbook: iOS simulator runtime for `bin/check ios`

Written 2026-12-09 for issue #330.

## Cause

Safari's WebDriver server (`safaridriver`, Safari 27.2) runs in a sandbox that cannot read `/private/var/run/com.apple.security.cryptexd/mnt`. Xcode 27.2 mounts the iOS 27.2 simulator runtime under that path, so `safaridriver` sees no usable simulator and fails with "Could not find any session hosts that match the requested capabilities". This is an Apple bug, so `bin/test-ios` skips any runtime whose state is not `Ready` or whose mount path is under `/private/var/run/com.apple.security.cryptexd/` (or `/var/run/com.apple.security.cryptexd/`) and uses the newest readable runtime instead.

## Check the state

Run:

```bash
xcrun simctl runtime list -v
```

Look at `State`, `Mounting Mode`, and `Mount Path` under each iOS runtime:

- `State: Ready`, `Mounting Mode: Disk Image Mount`, and `Mount Path` under `/Library/Developer/CoreSimulator/Volumes/`: `safaridriver` can read it.
- Any `Mount Path` under `/private/var/run/com.apple.security.cryptexd/mnt/` (whether `Mounting Mode` is `Cryptex` or `Disk Image Mount`): `safaridriver` cannot read it.

## Mount a runtime as a disk image

These steps were run once, on iOS 26.4.1. They were not tried on iOS 27.2. They need no `sudo`. Confirm no simulators are booted (`xcrun simctl list devices booted`) and shut down any booted simulator before starting.

1. Turn off cryptex remounting for CoreSimulator:

   ```bash
   defaults write com.apple.CoreSimulator RunScanAndPersonalizeToRemountCryptexRuntimes -bool NO
   ```

2. Stop `com.apple.CoreSimulator.CoreSimulatorService` (macOS starts the service again when something needs it, and the next `xcrun simctl` command does that if nothing else has; if it was already stopped, `pkill` prints nothing and exits with code 1, which is fine):

   ```bash
   pkill -x com.apple.CoreSimulator.CoreSimulatorService
   ```

3. Remove the runtime's mount entry while keeping its downloaded asset, using the UUID from `xcrun simctl runtime list -v`:

   ```bash
   xcrun simctl runtime delete --keep-asset <the runtime's id>
   ```

4. Scan and mount the runtime again as a disk image, then wait for `xcrun simctl runtime list -v` to show `State: Ready` (it starts in `State: Verifying`):

   ```bash
   xcrun simctl runtime scan-and-mount
   ```

5. Confirm no simulators are booted and stop `com.apple.CoreSimulator.CoreSimulatorService` with `pkill -x` once more so it drops any cached mount path. Then check `xcrun simctl list devices available` and create `iPhone 17` or `iPad mini (A17 Pro)` on that runtime if either is missing.

Run `xcrun simctl runtime list -v` and confirm the runtime shows `State: Ready`, `Mounting Mode: Disk Image Mount`, and `Mount Path` under `/Library/Developer/CoreSimulator/Volumes/` (not under `/private/var/run/com.apple.security.cryptexd/mnt/`).

## Limits and undo

- It is not known whether the disk-image mount holds after a restart of the Mac or after a new login to macOS.
- Downloading the runtime again is expected to remove this change (not tried). An Xcode update or a macOS update may undo it too.
- To undo the setting on purpose, remove the preference and then stop `com.apple.CoreSimulator.CoreSimulatorService` while no simulators are booted (`pkill` prints nothing and exits with code 1 if the service was already stopped):

  ```bash
  defaults delete com.apple.CoreSimulator RunScanAndPersonalizeToRemountCryptexRuntimes
  pkill -x com.apple.CoreSimulator.CoreSimulatorService
  ```

- To try a newer runtime directly (for example after Apple fixes `safaridriver`), pass `IOS_SIMULATOR_RUNTIME`:

  ```bash
  IOS_SIMULATOR_RUNTIME=27.2 bin/test-ios
  ```
