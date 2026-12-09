import { describe, it, expect, vi } from "vitest";
import iosRuntime from "../../helpers/ios_runtime.js";

const { newestIosRuntime, pickSimulators } = iosRuntime;

const IPHONE = { name: "iPhone 17", udid: "iphone-17-udid" };
const IPAD = { name: "iPad mini (A17 Pro)", udid: "ipad-mini-udid" };
const IPHONE_26 = { name: "iPhone 17", udid: "iphone-17-26-udid" };
const IPAD_26 = { name: "iPad mini (A17 Pro)", udid: "ipad-mini-26-udid" };

const RUNTIME_LIST_BOTH = {
  "90C75063-E810-4E7C-9AF0-0B96B8F95119": {
    runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    version: "27.2",
    mountPath:
      "/private/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime-v24.2.8117.0.YaerRu",
  },
  "4178B0C2-450A-494A-82C0-D55F619A0E81": {
    runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
    version: "26.4.1",
    mountPath: "/Library/Developer/CoreSimulator/Volumes/iOS_23E254a",
  },
};

const RUNTIME_LIST_ONLY_CRYPTEX = {
  "90C75063-E810-4E7C-9AF0-0B96B8F95119": {
    runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    version: "27.2",
    mountPath:
      "/private/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime-v24.2.8117.0.YaerRu",
  },
};

describe("iOS simulator runtime picking", () => {
  it("skips an empty iOS 27.2 runtime key when it comes before the populated one", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4": [],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"]),
    ).toEqual([IPHONE, IPAD]);
  });

  it("skips an empty iOS 27.2 runtime key when it comes after the populated one", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4": [],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
  });

  it("skips an empty runtime even when its version number is higher", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-28-0": [],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
  });

  it("picks the newest of several iOS versions by comparing numbers (18.10 is newer than 18.9)", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-18-9": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.iOS-17-5": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.iOS-18-10": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [IPHONE],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-18-10",
    );
  });

  it("compares patch numbers when major and minor match", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.iOS-18-2-1": [IPHONE],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-18-2-1",
    );
  });

  it("leaves out runtimes that are not iOS", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.tvOS-28-0": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.watchOS-28-0": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.iOS-18-4": [IPHONE],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-18-4",
    );
  });

  it("returns null and throws a plain message when no iOS runtime has a device", () => {
    const emptyIos = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4": [],
      "com.apple.CoreSimulator.SimRuntime.tvOS-27-2": [IPHONE],
    };

    expect(newestIosRuntime(emptyIos)).toBeNull();
    expect(() => pickSimulators(emptyIos, ["iPhone 17"])).toThrow(
      "No iOS simulator runtime with an available device was found",
    );

    expect(newestIosRuntime({})).toBeNull();
    expect(() => pickSimulators({}, ["iPhone 17"])).toThrow(
      "No iOS simulator runtime with an available device was found",
    );
  });

  it("names the missing simulator and runtime when a requested device is not there", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE],
    };

    expect(() =>
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"]),
    ).toThrow(
      'No "iPad mini (A17 Pro)" simulator on com.apple.CoreSimulator.SimRuntime.iOS-27-2.',
    );
  });

  it("skips a newer cryptex-mounted runtime, picks the newest readable one, and logs one line naming it and #330", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
    };
    const skippedLines = [];

    expect(newestIosRuntime(devices, RUNTIME_LIST_BOTH)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
    );
    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList: RUNTIME_LIST_BOTH,
        onSkip: (line) => skippedLines.push(line),
      }),
    ).toEqual([IPHONE_26, IPAD_26]);

    expect(skippedLines).toHaveLength(1);
    expect(skippedLines[0]).toContain("iOS 27.2");
    expect(skippedLines[0]).toContain(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
    expect(skippedLines[0]).toContain("#330");
  });

  it("does not log a skip line when the newest populated runtime is already readable", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
    };
    const onSkip = vi.fn();

    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList: RUNTIME_LIST_BOTH,
        onSkip,
      }),
    ).toEqual([IPHONE_26, IPAD_26]);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it("uses IOS_SIMULATOR_RUNTIME even when it is cryptex-mounted and skips no rule-1 line", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
    };
    const onSkip = vi.fn();

    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList: RUNTIME_LIST_BOTH,
        requestedRuntime: "27.2",
        onSkip,
      }),
    ).toEqual([IPHONE, IPAD]);
    expect(onSkip).not.toHaveBeenCalled();

    // Matches patch version from runtime list, major.minor from runtime
    // identifier, or the full runtime identifier.
    expect(newestIosRuntime(devices, RUNTIME_LIST_BOTH, "26.4.1")).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
    );
    expect(newestIosRuntime(devices, RUNTIME_LIST_BOTH, "26.4")).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
    );
    expect(
      newestIosRuntime(
        devices,
        RUNTIME_LIST_BOTH,
        "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
      ),
    ).toBe("com.apple.CoreSimulator.SimRuntime.iOS-27-2");
  });

  it("throws and never falls back when IOS_SIMULATOR_RUNTIME is missing, empty, or lacks a requested device", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
      "com.apple.CoreSimulator.SimRuntime.iOS-28-0": [],
    };

    expect(() =>
      pickSimulators(devices, ["iPhone 17"], {
        runtimeList: RUNTIME_LIST_BOTH,
        requestedRuntime: "29.0",
      }),
    ).toThrow(/IOS_SIMULATOR_RUNTIME.*29\.0/);

    expect(() =>
      pickSimulators(devices, ["iPhone 17"], {
        runtimeList: RUNTIME_LIST_BOTH,
        requestedRuntime: "28.0",
      }),
    ).toThrow(/IOS_SIMULATOR_RUNTIME.*28\.0/);

    expect(() =>
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList: RUNTIME_LIST_BOTH,
        requestedRuntime: "27.2",
      }),
    ).toThrow(
      'No "iPad mini (A17 Pro)" simulator on com.apple.CoreSimulator.SimRuntime.iOS-27-2.',
    );
  });

  it("fails with a message naming the runbook when every populated iOS runtime is cryptex-mounted", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
    };

    expect(newestIosRuntime(devices, RUNTIME_LIST_ONLY_CRYPTEX)).toBeNull();
    expect(() =>
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList: RUNTIME_LIST_ONLY_CRYPTEX,
      }),
    ).toThrow("docs/runbooks/ios-check-simulator.md");
  });

  it("names the runbook when no iOS runtime has any available device", () => {
    expect(() => pickSimulators({}, ["iPhone 17"])).toThrow(
      "docs/runbooks/ios-check-simulator.md",
    );
  });

  it("skips a runtime whose mountPath starts with /var/run/com.apple.security.cryptexd/ without /private", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
    };
    const runtimeList = {
      "build-27-2": {
        runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
        version: "27.2",
        state: "Ready",
        mountPath:
          "/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime-v24.2.8117.0.YaerRu",
      },
      "build-26-4": {
        runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
        version: "26.4.1",
        state: "Ready",
        mountPath: "/Library/Developer/CoreSimulator/Volumes/iOS_23E254a",
      },
    };
    const skippedLines = [];

    expect(newestIosRuntime(devices, runtimeList)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
    );
    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList,
        onSkip: (line) => skippedLines.push(line),
      }),
    ).toEqual([IPHONE_26, IPAD_26]);
    expect(skippedLines).toHaveLength(1);
    expect(skippedLines[0]).toContain("iOS 27.2");
    expect(skippedLines[0]).toContain("#330");
  });

  it("skips a runtime whose state is not Ready and names the runtime and its state", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
    };
    const runtimeList = {
      "build-27-2": {
        runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
        version: "27.2",
        state: "Verifying",
        mountPath: "/Library/Developer/CoreSimulator/Volumes/iOS_24B8117",
      },
      "build-26-4": {
        runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
        version: "26.4.1",
        state: "Ready",
        mountPath: "/Library/Developer/CoreSimulator/Volumes/iOS_23E254a",
      },
    };
    const skippedLines = [];

    expect(newestIosRuntime(devices, runtimeList)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
    );
    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList,
        onSkip: (line) => skippedLines.push(line),
      }),
    ).toEqual([IPHONE_26, IPAD_26]);
    expect(skippedLines).toHaveLength(1);
    expect(skippedLines[0]).toContain("iOS 27.2");
    expect(skippedLines[0]).toContain(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
    expect(skippedLines[0]).toContain("Verifying");

    // IOS_SIMULATOR_RUNTIME still turns off the state check.
    expect(newestIosRuntime(devices, runtimeList, "27.2")).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
  });

  it("skips a runtimeIdentifier with two builds when any Ready build is under cryptexd, in either order", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
    };
    const cryptexBuild = {
      runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
      version: "27.2",
      state: "Ready",
      mountPath:
        "/private/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime-v24.2.8117.0.YaerRu",
    };
    const volumeBuild = {
      runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
      version: "27.2",
      state: "Ready",
      mountPath: "/Library/Developer/CoreSimulator/Volumes/iOS_24B8117",
    };
    const fallbackBuild = {
      runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
      version: "26.4.1",
      state: "Ready",
      mountPath: "/Library/Developer/CoreSimulator/Volumes/iOS_23E254a",
    };

    // Cryptex build first, disk-image volume build second (previously
    // the second entry overwrote the first in runtimeMetaMap).
    const cryptexFirst = {
      "build-cryptex": cryptexBuild,
      "build-volume": volumeBuild,
      "build-26-4": fallbackBuild,
    };
    const volumeFirst = {
      "build-volume": volumeBuild,
      "build-cryptex": cryptexBuild,
      "build-26-4": fallbackBuild,
    };

    for (const runtimeList of [cryptexFirst, volumeFirst]) {
      const skippedLines = [];
      expect(newestIosRuntime(devices, runtimeList)).toBe(
        "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
      );
      expect(
        pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
          runtimeList,
          onSkip: (line) => skippedLines.push(line),
        }),
      ).toEqual([IPHONE_26, IPAD_26]);
      expect(skippedLines).toHaveLength(1);
      expect(skippedLines[0]).toContain("more than one build");
      expect(skippedLines[0]).toContain(
        "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
      );
      expect(skippedLines[0]).toContain("#330");
    }
  });

  it("ignores keys with extra text after the iOS version numbers, including populated iOS-27-2-iPhone19-4 and beta keys", () => {
    // Real macOS case from `xcrun simctl list devices -j`: the extra
    // key lists an unavailable iPhone Duo device before the real
    // iOS-27-2 key.
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4": [
        {
          name: "iPhone Duo",
          udid: "06649320-1074-42ED-BB02-EAF69E6BCDDD",
          isAvailable: false,
        },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2-beta": [
        { name: "iPhone Beta", udid: "beta-udid" },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"]),
    ).toEqual([IPHONE, IPAD]);
  });

  it("keeps a runtime entry usable when it has no mountPath field", () => {
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [IPHONE_26, IPAD_26],
    };
    const runtimeList = {
      "build-27-2": {
        runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
        version: "27.2",
        state: "Ready",
      },
      "build-26-4": {
        runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
        version: "26.4.1",
        state: "Ready",
        mountPath: "/Library/Developer/CoreSimulator/Volumes/iOS_23E254a",
      },
    };
    const onSkip = vi.fn();

    expect(newestIosRuntime(devices, runtimeList)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
    expect(
      pickSimulators(devices, ["iPhone 17", "iPad mini (A17 Pro)"], {
        runtimeList,
        onSkip,
      }),
    ).toEqual([IPHONE, IPAD]);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it("ignores keys with extra text before com.apple.CoreSimulator.SimRuntime.iOS", () => {
    const devices = {
      "garbageSimRuntime.iOS-28-0": [IPHONE],
      "prefix.com.apple.CoreSimulator.SimRuntime.iOS-28-0": [IPHONE],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
    };

    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );
  });

  it("finds a runtime named by its full identifier in IOS_SIMULATOR_RUNTIME even when the key has extra text", () => {
    const betaPhone = { name: "iPhone 17", udid: "beta-iphone-udid" };
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2-beta": [betaPhone],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [IPHONE, IPAD],
    };

    // Without IOS_SIMULATOR_RUNTIME, the suffixed key is still ignored.
    expect(newestIosRuntime(devices)).toBe(
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
    );

    // Naming the exact full identifier finds it when it has devices.
    expect(
      newestIosRuntime(
        devices,
        {},
        "com.apple.CoreSimulator.SimRuntime.iOS-27-2-beta",
      ),
    ).toBe("com.apple.CoreSimulator.SimRuntime.iOS-27-2-beta");
    expect(
      pickSimulators(devices, ["iPhone 17"], {
        requestedRuntime: "com.apple.CoreSimulator.SimRuntime.iOS-27-2-beta",
      }),
    ).toEqual([betaPhone]);

    // An empty suffixed runtime still throws.
    expect(() =>
      pickSimulators(
        { "com.apple.CoreSimulator.SimRuntime.iOS-27-2-beta": [] },
        ["iPhone 17"],
        {
          requestedRuntime: "com.apple.CoreSimulator.SimRuntime.iOS-27-2-beta",
        },
      ),
    ).toThrow(/IOS_SIMULATOR_RUNTIME.*iOS-27-2-beta/);
  });
});
