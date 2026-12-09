import { spawn } from "node:child_process";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import iosCleanup from "../../helpers/ios_cleanup.js";

const { runWithCleanup, createSignalHandler, SIGNAL_NAMES } = iosCleanup;

describe("runWithCleanup", () => {
  it("runs every cleanup step, prints each cleanup error, and rethrows the first work error", async () => {
    const order = [];
    const logged = [];
    const onWorkError = vi.fn(() => order.push("onWorkError"));

    await expect(
      runWithCleanup(
        async () => {
          order.push("work");
          throw new Error("first work failure");
        },
        [
          {
            label: "session.close",
            run: async () => {
              order.push("session.close");
              throw new Error("session close failed");
            },
          },
          {
            label: "reset text size",
            run: () => {
              order.push("reset text size");
              throw new Error("content_size failed");
            },
          },
          {
            label: "simctl shutdown",
            run: () => {
              order.push("simctl shutdown");
            },
          },
        ],
        {
          onWorkError,
          onCleanupError: (label, error) =>
            logged.push(`${label}: ${error.message}`),
        },
      ),
    ).rejects.toThrow("first work failure");

    expect(order).toEqual([
      "work",
      "onWorkError",
      "session.close",
      "reset text size",
      "simctl shutdown",
    ]);
    expect(logged).toEqual([
      "session.close: session close failed",
      "reset text size: content_size failed",
    ]);
    expect(onWorkError).toHaveBeenCalledTimes(1);
  });

  it("fails the step with the first cleanup error when work succeeded, while still running later cleanups", async () => {
    const order = [];
    const logged = [];

    await expect(
      runWithCleanup(
        async () => {
          order.push("work");
          return 27;
        },
        [
          {
            label: "session.close",
            run: async () => {
              order.push("session.close");
              throw new Error("close timed out");
            },
          },
          {
            label: "reset text size",
            run: () => {
              order.push("reset text size");
            },
          },
          {
            label: "simctl shutdown",
            run: () => {
              order.push("simctl shutdown");
              throw new Error("shutdown failed");
            },
          },
        ],
        {
          onCleanupError: (label, error) =>
            logged.push(`${label}: ${error.message}`),
        },
      ),
    ).rejects.toThrow("close timed out");

    expect(order).toEqual([
      "work",
      "session.close",
      "reset text size",
      "simctl shutdown",
    ]);
    expect(logged).toEqual([
      "session.close: close timed out",
      "simctl shutdown: shutdown failed",
    ]);
  });

  it("returns the work result after running every cleanup step in order when nothing fails", async () => {
    const order = [];
    const onCleanupError = vi.fn();
    const onWorkError = vi.fn();

    const value = await runWithCleanup(
      async () => {
        order.push("work");
        return 27;
      },
      [
        { label: "first", run: () => order.push("first") },
        { label: "second", run: () => order.push("second") },
      ],
      { onCleanupError, onWorkError },
    );

    expect(value).toBe(27);
    expect(order).toEqual(["work", "first", "second"]);
    expect(onCleanupError).not.toHaveBeenCalled();
    expect(onWorkError).not.toHaveBeenCalled();
  });

  it("still runs every cleanup step and rethrows firstError when onWorkError, onCleanupError, or onError throws", async () => {
    const order = [];

    await expect(
      runWithCleanup(
        async () => {
          order.push("work");
          throw new Error("work broke");
        },
        [
          {
            label: "first",
            run: () => {
              order.push("first");
              throw new Error("first cleanup broke");
            },
          },
          {
            label: "second",
            run: () => {
              order.push("second");
            },
          },
        ],
        {
          onWorkError: () => {
            order.push("onWorkError");
            throw new Error("onWorkError threw");
          },
          onCleanupError: () => {
            order.push("onCleanupError");
            throw new Error("onCleanupError threw");
          },
          onError: () => {
            order.push("onError");
            throw new Error("onError threw");
          },
        },
      ),
    ).rejects.toThrow("work broke");

    expect(order).toEqual([
      "work",
      "onWorkError",
      "first",
      "onCleanupError",
      "second",
      "onError",
    ]);
  });

  it("calls onError once when work succeeded and only a cleanup step failed", async () => {
    const onError = vi.fn();

    await expect(
      runWithCleanup(
        async () => 27,
        [
          {
            label: "session.close",
            run: () => {
              throw new Error("session close failed");
            },
          },
          {
            label: "simctl shutdown",
            run: () => {
              throw new Error("shutdown failed");
            },
          },
        ],
        {
          onError,
          onCleanupError: vi.fn(),
        },
      ),
    ).rejects.toThrow("session close failed");

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].message).toBe("session close failed");
  });
});

describe("createSignalHandler", () => {
  it("handles SIGINT, SIGTERM, and SIGHUP, kills an active driver, shuts down the device, removes its listener, and re-raises the signal", () => {
    expect(SIGNAL_NAMES).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);

    const driverChild = { kill: vi.fn() };
    const device = { name: "iPhone 17", udid: "UDID-123" };
    const state = { device, driverChild, handling: false };
    const order = [];
    const logs = [];
    const listeners = new Map();
    const fakeProc = {
      on: vi.fn((sig, fn) => listeners.set(sig, fn)),
    };
    const removeListener = vi.fn((sig, fn) => {
      order.push(`remove:${sig}`);
      expect(listeners.get(sig)).toBe(fn);
    });
    const reraise = vi.fn((sig) => order.push(`reraise:${sig}`));

    const handler = createSignalHandler(state, {
      killDriver: (child) => {
        order.push("killDriver");
        child.kill();
      },
      resetContentSize: (dev) => order.push(`reset:${dev.udid}`),
      shutdownDevice: (dev) => order.push(`shutdown:${dev.udid}`),
      log: (msg) => logs.push(msg),
      removeListener,
      reraise,
    });
    handler.install(fakeProc);

    expect(fakeProc.on).toHaveBeenCalledTimes(3);
    listeners.get("SIGHUP")();
    // A second signal while handling is ignored.
    listeners.get("SIGINT")();

    expect(order).toEqual([
      "killDriver",
      "reset:UDID-123",
      "shutdown:UDID-123",
      "remove:SIGHUP",
      "reraise:SIGHUP",
    ]);
    expect(driverChild.kill).toHaveBeenCalledTimes(1);
    expect(state.driverChild).toBeNull();
    expect(state.device).toBeNull();
    expect(reraise).toHaveBeenCalledTimes(1);
    expect(logs[0]).toContain("SIGHUP");
  });

  it("keeps state.device and prints the device name and manual shutdown command when shutdown fails", () => {
    const device = { name: "iPad mini (A17 Pro)", udid: "IPAD-UDID-99" };
    const state = { device, driverChild: null, handling: false };
    const logs = [];
    const reraise = vi.fn();

    const handler = createSignalHandler(state, {
      resetContentSize: () => {
        throw new Error("ui failed");
      },
      shutdownDevice: () => {
        throw new Error("simctl busy");
      },
      log: (msg) => logs.push(msg),
      removeListener: vi.fn(),
      reraise,
    });

    handler.handleSignal("SIGTERM");

    expect(state.device).toBe(device);
    expect(
      logs.some(
        (line) =>
          line.includes("iPad mini (A17 Pro)") &&
          line.includes("xcrun simctl shutdown IPAD-UDID-99"),
      ),
    ).toBe(true);
    expect(reraise).toHaveBeenCalledWith("SIGTERM");
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "ends a real child process by %s (exit code null) after running cleanup",
    async (sig) => {
      const helperPath = path.resolve("tests/helpers/ios_cleanup.js");
      const script = `
        const { createSignalHandler } = require(${JSON.stringify(helperPath)});
        const state = { device: { name: "Test Phone", udid: "U-1" }, driverChild: { kill() { console.log("KILLED_DRIVER"); } }, handling: false };
        const handler = createSignalHandler(state, {
          resetContentSize: () => console.log("RESET_SIZE"),
          shutdownDevice: (d) => console.log("SHUTDOWN_" + d.udid),
          log: (m) => console.log(m.trim()),
        });
        handler.install(process);
        console.log("READY");
        setInterval(() => {}, 1000);
      `;
      const child = spawn(process.execPath, ["-e", script], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stderr.on("data", (chunk) => {
        err += String(chunk);
      });
      await new Promise((resolve, reject) => {
        child.stdout.on("data", (chunk) => {
          out += String(chunk);
          if (out.includes("READY")) resolve();
        });
        child.once("close", (exitCode, exitSignal) => {
          if (!out.includes("READY")) {
            reject(
              new Error(
                `child exited before READY (code=${exitCode}, signal=${exitSignal}): ${err}`,
              ),
            );
          }
        });
      });

      child.kill(sig);
      const { code, signal } = await new Promise((resolve) => {
        child.once("close", (exitCode, exitSignal) =>
          resolve({ code: exitCode, signal: exitSignal }),
        );
      });

      expect(code).toBeNull();
      expect(signal).toBe(sig);
      expect(out).toContain("KILLED_DRIVER");
      expect(out).toContain("RESET_SIZE");
      expect(out).toContain("SHUTDOWN_U-1");
    },
  );
});
