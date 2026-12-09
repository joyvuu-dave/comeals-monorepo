// Picks the newest iOS simulator runtime with at least one device that
// safaridriver can read, and finds the requested simulators on it
// (#325, #330).

const CRYPTEX_MOUNT_PREFIX = "/private/var/run/com.apple.security.cryptexd/";
// On macOS, /var is a symlink to /private/var, so both paths name the
// same Cryptex mount folder.
const CRYPTEX_MOUNT_PREFIXES = [
  CRYPTEX_MOUNT_PREFIX,
  "/var/run/com.apple.security.cryptexd/",
];
const RUNBOOK_PATH = "docs/runbooks/ios-check-simulator.md";
// Anchored at both ends so only exact iOS runtime keys match (not keys
// with extra prefix or suffix text like iOS-27-2-iPhone19-4 or
// iOS-27-2-beta).
const IOS_RUNTIME_VERSION_RE =
  /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-(\d+)(?:-(\d+))?(?:-(\d+))?$/;

function iosVersion(runtime) {
  const match = runtime.match(IOS_RUNTIME_VERSION_RE);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)];
}

function dottedRuntimeVersion(runtime) {
  const match = runtime.match(IOS_RUNTIME_VERSION_RE);
  if (!match) return null;
  return [match[1], match[2], match[3]].filter(Boolean).join(".");
}

function runtimeMetaMap(runtimeList) {
  const byId = new Map();
  if (!runtimeList || typeof runtimeList !== "object") return byId;
  for (const entry of Object.values(runtimeList)) {
    if (entry && entry.runtimeIdentifier) {
      const list = byId.get(entry.runtimeIdentifier) || [];
      list.push(entry);
      byId.set(entry.runtimeIdentifier, list);
    }
  }
  return byId;
}

// An entry with no mountPath stays usable so an Xcode version whose
// `simctl runtime list -j` omits mountPath keeps working.
function isCryptexMounted(meta) {
  return (
    typeof meta?.mountPath === "string" &&
    CRYPTEX_MOUNT_PREFIXES.some((prefix) => meta.mountPath.startsWith(prefix))
  );
}

function isReady(meta) {
  return !meta?.state || meta.state === "Ready";
}

function runtimeLabel(runtimeId, entries) {
  const withVersion = entries.find((entry) => entry?.version);
  const version = withVersion?.version || dottedRuntimeVersion(runtimeId);
  return version ? `iOS ${version} (${runtimeId})` : runtimeId;
}

function matchesRequestedRuntime(runtimeId, entries, requested) {
  return (
    runtimeId === requested ||
    entries.some((meta) => meta?.version === requested) ||
    dottedRuntimeVersion(runtimeId) === requested
  );
}

// Xcode can list an unavailable iOS runtime key with an empty device
// list or extra text after the version (for example,
// iOS-27-2-iPhone19-4 next to iOS-27-2). Skip non-matching keys and
// keys with no devices before sorting by numeric version.
//
// Skip runtimes whose state is not Ready, and skip runtimes mounted
// under cryptexd (#330) because safaridriver cannot read them. If one
// runtimeIdentifier has more than one build, skip it when any Ready
// build is under cryptexd. IOS_SIMULATOR_RUNTIME turns these rules off
// for the runtime it names.
function selectIosRuntime(
  devicesByRuntime,
  runtimeList = {},
  requestedRuntime = "",
) {
  const metaById = runtimeMetaMap(runtimeList);
  const populated = Object.keys(devicesByRuntime)
    .filter((key) => {
      if (!iosVersion(key)) return false;
      const devices = devicesByRuntime[key];
      return Array.isArray(devices) && devices.length > 0;
    })
    .sort((a, b) => {
      const [x, y] = [iosVersion(a), iosVersion(b)];
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    });

  const requested =
    typeof requestedRuntime === "string" ? requestedRuntime.trim() : "";
  if (requested) {
    const exactDevices = Object.prototype.hasOwnProperty.call(
      devicesByRuntime,
      requested,
    )
      ? devicesByRuntime[requested]
      : null;
    if (Array.isArray(exactDevices) && exactDevices.length > 0) {
      return { runtime: requested, skipped: [] };
    }
    const matched = populated.find((key) =>
      matchesRequestedRuntime(key, metaById.get(key) || [], requested),
    );
    if (!matched) {
      throw new Error(
        `IOS_SIMULATOR_RUNTIME="${requested}" was not found or has no available devices.`,
      );
    }
    return { runtime: matched, skipped: [] };
  }

  const skipped = [];
  for (const key of populated) {
    const entries = metaById.get(key) || [];
    if (entries.length > 0) {
      const readyEntries = entries.filter(isReady);
      if (readyEntries.length === 0) {
        const states = [...new Set(entries.map((entry) => entry.state))].join(
          ", ",
        );
        const label = runtimeLabel(key, entries);
        skipped.push({
          runtimeIdentifier: key,
          version: entries[0]?.version || dottedRuntimeVersion(key),
          state: states,
          label,
          message: `Skipping ${label} because its state is ${states}, not Ready.`,
        });
        continue;
      }
      const cryptexEntry = readyEntries.find(isCryptexMounted);
      if (cryptexEntry) {
        const label = runtimeLabel(key, readyEntries);
        const prefix = CRYPTEX_MOUNT_PREFIXES.find((p) =>
          cryptexEntry.mountPath.startsWith(p),
        );
        const message =
          entries.length > 1
            ? `Skipping ${label} because it has more than one build and a Ready build is mounted under ${prefix} (#330).`
            : `Skipping ${label} because its mount path is under ${prefix} (#330).`;
        skipped.push({
          runtimeIdentifier: key,
          version: cryptexEntry.version || dottedRuntimeVersion(key),
          mountPath: cryptexEntry.mountPath,
          label,
          message,
        });
        continue;
      }
    }
    return { runtime: key, skipped };
  }

  return { runtime: null, skipped };
}

function newestIosRuntime(
  devicesByRuntime,
  runtimeList = {},
  requestedRuntime = "",
) {
  return selectIosRuntime(devicesByRuntime, runtimeList, requestedRuntime)
    .runtime;
}

function pickSimulators(devicesByRuntime, deviceNames, options = {}) {
  const { runtimeList = {}, requestedRuntime = "", onSkip } = options;
  const { runtime, skipped } = selectIosRuntime(
    devicesByRuntime,
    runtimeList,
    requestedRuntime,
  );
  if (!runtime) {
    if (skipped.length > 0) {
      const details = skipped
        .map((entry) =>
          entry.state
            ? `${entry.label} (state: ${entry.state})`
            : `${entry.label} (cryptex-mounted, #330)`,
        )
        .join(", ");
      throw new Error(
        `No usable iOS simulator runtime was found (skipped: ${details}). See ${RUNBOOK_PATH}.`,
      );
    }
    throw new Error(
      `No iOS simulator runtime with an available device was found (Xcode → Settings → Components, or Xcode → Window → Devices and Simulators). See ${RUNBOOK_PATH}.`,
    );
  }
  if (onSkip) {
    for (const entry of skipped) {
      onSkip(entry.message);
    }
  }
  const devices = devicesByRuntime[runtime];
  return deviceNames.map((name) => {
    const device = devices.find((d) => d.name === name);
    if (!device) {
      throw new Error(
        `No "${name}" simulator on ${runtime}. Add it in Xcode → Window → Devices and Simulators.`,
      );
    }
    return device;
  });
}

module.exports = {
  CRYPTEX_MOUNT_PREFIX,
  CRYPTEX_MOUNT_PREFIXES,
  newestIosRuntime,
  selectIosRuntime,
  pickSimulators,
};
