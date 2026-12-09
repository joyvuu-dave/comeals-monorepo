import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, it, expect, vi } from "vitest";
import safaridriverWait from "../../helpers/safaridriver_wait.js";

const { waitForSafariDriver } = safaridriverWait;

function makeFakeProcess() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn();
  return child;
}

function makeFakeClock() {
  let timeMs = 0;
  return {
    now: () => timeMs,
    sleep: (ms) => {
      timeMs += ms;
      return Promise.resolve();
    },
    currentMs: () => timeMs,
  };
}

describe("waitForSafariDriver", () => {
  it("resolves on the first try when safaridriver answers right away", async () => {
    const child = makeFakeProcess();
    const clock = makeFakeClock();
    const fetchFn = vi.fn().mockResolvedValue({ ok: true });

    const result = await waitForSafariDriver({
      child,
      url: "http://localhost:4444/status",
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.elapsedMs).toBe(0);
    expect(clock.currentMs()).toBe(0);
    expect(result.getOutput()).toBe("");
  });

  it("keeps waiting up to 60 seconds and resolves when safaridriver answers after 20 seconds", async () => {
    const child = makeFakeProcess();
    const clock = makeFakeClock();
    const fetchFn = vi.fn(() => {
      if (clock.currentMs() < 20_000) {
        return Promise.reject(new Error("connect ECONNREFUSED"));
      }
      return Promise.resolve({ ok: true });
    });

    const result = await waitForSafariDriver({
      child,
      url: "http://localhost:4444/status",
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });

    expect(result.elapsedMs).toBe(20_000);
    expect(clock.currentMs()).toBe(20_000);
  });

  it("fails after 60 seconds with the time waited and the driver output when it never answers", async () => {
    const child = makeFakeProcess();
    const clock = makeFakeClock();
    const fetchFn = vi.fn(() => {
      if (clock.currentMs() === 200) {
        child.stderr.emit(
          "data",
          Buffer.from("Could not bind port 4444: address in use\n"),
        );
      }
      return Promise.reject(new Error("connect ECONNREFUSED"));
    });

    let caught;
    try {
      await waitForSafariDriver({
        child,
        url: "http://localhost:4444/status",
        fetchFn,
        now: clock.now,
        sleep: clock.sleep,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(clock.currentMs()).toBe(60_000);
    expect(caught.message).toContain("60 s");
    expect(caught.message).toContain("Could not bind port 4444");
  });

  it("fails at once without waiting out the timeout when the driver process exits", async () => {
    const child = makeFakeProcess();
    let timeMs = 0;
    const sleepCalls = [];
    const sleep = (ms) => {
      sleepCalls.push(ms);
      return new Promise(() => {
        // Never resolves on its own: exit must wake the wait at once.
      });
    };
    const fetchFn = vi.fn(() => {
      queueMicrotask(() => {
        child.stderr.emit(
          "data",
          Buffer.from("safaridriver: permission denied\n"),
        );
        child.exitCode = 1;
        child.emit("exit", 1, null);
      });
      return Promise.reject(new Error("connect ECONNREFUSED"));
    });

    let caught;
    try {
      await waitForSafariDriver({
        child,
        url: "http://localhost:4444/status",
        fetchFn,
        now: () => timeMs,
        sleep,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(sleepCalls.length).toBeLessThanOrEqual(1);
    expect(caught.message).toContain("exited");
    expect(caught.message).toContain("code 1");
    expect(caught.message).toContain("safaridriver: permission denied");
  });

  it("fails at once if the driver process already exited before waiting starts", async () => {
    const child = makeFakeProcess();
    child.exitCode = 2;
    const clock = makeFakeClock();
    const fetchFn = vi.fn();

    await expect(
      waitForSafariDriver({
        child,
        url: "http://localhost:4444/status",
        fetchFn,
        now: clock.now,
        sleep: clock.sleep,
      }),
    ).rejects.toThrow(/exited.*code 2/);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(clock.currentMs()).toBe(0);
  });

  it("includes stdout and notes when there is no output, and wakes default timers on exit", async () => {
    vi.useFakeTimers();
    try {
      const child = makeFakeProcess();
      const fetchFn = vi.fn(() => {
        child.stdout.emit("data", "starting on port 4444\n");
        return Promise.reject(new Error("connect ECONNREFUSED"));
      });

      const promise = waitForSafariDriver({
        child,
        url: "http://localhost:4444/status",
        fetchFn,
      });
      // Let the first fetch reject and enter the default 100 ms timer.
      await Promise.resolve();
      await Promise.resolve();
      child.emit("exit", null, "SIGKILL");

      await expect(promise).rejects.toThrow(
        /signal SIGKILL[\s\S]*starting on port 4444/,
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a hanging fetch at timeoutMs", async () => {
    vi.useFakeTimers();
    try {
      const child = makeFakeProcess();
      const fetchFn = vi.fn(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          }),
      );

      const promise = waitForSafariDriver({
        child,
        url: "http://localhost:4444/status",
        timeoutMs: 500,
        fetchFn,
      });
      const caught = promise.catch((error) => error);

      await vi.advanceTimersByTimeAsync(500);
      const error = await caught;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain("500 ms");
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a hanging fetch at once when the driver process exits", async () => {
    vi.useFakeTimers();
    try {
      const child = makeFakeProcess();
      const fetchFn = vi.fn(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          }),
      );

      const promise = waitForSafariDriver({
        child,
        url: "http://localhost:4444/status",
        timeoutMs: 60_000,
        fetchFn,
      });
      const caught = promise.catch((error) => error);

      // Flush into the in-flight fetch, then exit the child well before 60 s.
      await Promise.resolve();
      child.stderr.emit("data", Buffer.from("driver crashed mid-request\n"));
      child.exitCode = 1;
      child.emit("exit", 1, null);

      const error = await caught;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain("code 1");
      expect(error.message).toContain("driver crashed mid-request");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps stderr from a real child process that already exited before waiting starts", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        "process.stderr.write('driver failed before wait\\n'); process.exit(1);",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    // Start waiting in the exit callback so child.exitCode is already 1
    // before waitForSafariDriver runs, while stderr still holds its
    // buffered bytes (before Node's nextTick flushStdio discards unread
    // streams).
    const error = await new Promise((resolve) => {
      child.once("exit", () => {
        expect(child.exitCode).toBe(1);
        waitForSafariDriver({
          child,
          url: "http://localhost:4444/status",
          fetchFn: vi.fn(),
        }).then(
          () => resolve(null),
          (caught) => resolve(caught),
        );
      });
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/code 1[\s\S]*driver failed before wait/);
  });

  it("keeps the tail of driver output written after /status answered", async () => {
    const child = makeFakeProcess();
    const clock = makeFakeClock();
    const fetchFn = vi.fn().mockResolvedValue({ ok: true });

    const result = await waitForSafariDriver({
      child,
      url: "http://localhost:4444/status",
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
      maxOutputChars: 40,
    });

    child.stdout.emit("data", "early line that will be trimmed out ");
    child.stderr.emit("data", "late failure from safaridriver\n");

    expect(typeof result.getOutput).toBe("function");
    expect(result.getOutput()).toContain("late failure from safaridriver");
    expect(result.getOutput().length).toBeLessThanOrEqual(40);
  });
});
