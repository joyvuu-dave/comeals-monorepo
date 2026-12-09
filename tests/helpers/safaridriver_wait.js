// Waits for safaridriver to answer /status on its port.
// Kept in a helper so unit tests can drive it with a fake fetch, clock
// and child process.

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_INTERVAL_MS = 100;
const DEFAULT_MAX_OUTPUT_CHARS = 64 * 1024;
const DEFAULT_DRAIN_TIMEOUT_MS = 500;

function formatDuration(ms) {
  if (ms >= 1000) {
    const seconds = ms / 1000;
    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
  }
  return `${ms} ms`;
}

function formatDriverOutput(text) {
  if (!text) return " (no output from safaridriver)";
  return `\nDriver output:\n${text}`;
}

function hasOpenReadable(stream) {
  return (
    Boolean(stream) &&
    typeof stream.readableEnded === "boolean" &&
    !stream.readableEnded &&
    !stream.destroyed
  );
}

async function waitForSafariDriver({
  child,
  url,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  intervalMs = DEFAULT_INTERVAL_MS,
  maxOutputChars = DEFAULT_MAX_OUTPUT_CHARS,
  drainTimeoutMs = DEFAULT_DRAIN_TIMEOUT_MS,
  fetchFn = fetch,
  now = () => Date.now(),
  sleep,
}) {
  const startedAt = now();
  let output = "";
  const exitWaiters = new Set();

  let exited = false;
  let exitCode = null;
  let exitSignal = null;
  let spawnError = null;

  function markExited() {
    exited = true;
    for (const wake of [...exitWaiters]) wake();
    exitWaiters.clear();
  }

  function onData(chunk) {
    output += String(chunk);
    if (output.length > maxOutputChars) {
      output = output.slice(-maxOutputChars);
    }
  }

  function getOutput() {
    return output.trim();
  }

  function onExit(code, signal) {
    exitCode = code;
    exitSignal = signal;
    markExited();
  }

  function onError(error) {
    spawnError = error;
    markExited();
  }

  if (child) {
    if (child.exitCode !== null && child.exitCode !== undefined) {
      exitCode = child.exitCode;
      exited = true;
    } else if (child.signalCode) {
      exitSignal = child.signalCode;
      exited = true;
    }
    if (child.stdout && typeof child.stdout.on === "function") {
      child.stdout.on("data", onData);
    }
    if (child.stderr && typeof child.stderr.on === "function") {
      child.stderr.on("data", onData);
    }
    if (typeof child.on === "function") {
      child.on("exit", onExit);
      child.on("error", onError);
    }
  }

  function waitForOutputDrain() {
    if (!child) return Promise.resolve();
    const openStreams = [child.stdout, child.stderr].filter(hasOpenReadable);
    if (openStreams.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (typeof child.off === "function") {
          child.off("close", done);
        }
        for (const stream of openStreams) {
          if (typeof stream.off === "function") {
            stream.off("end", checkStreams);
            stream.off("close", checkStreams);
          }
        }
        resolve();
      };
      const checkStreams = () => {
        if (openStreams.every((stream) => !hasOpenReadable(stream))) {
          done();
        }
      };
      const timer = setTimeout(done, drainTimeoutMs);
      if (typeof child.once === "function") {
        child.once("close", done);
      }
      for (const stream of openStreams) {
        if (typeof stream.on === "function") {
          stream.on("end", checkStreams);
          stream.on("close", checkStreams);
        }
      }
      checkStreams();
    });
  }

  function exitError() {
    const elapsed = formatDuration(Math.max(0, now() - startedAt));
    const formatted = formatDriverOutput(getOutput());
    if (spawnError) {
      return new Error(
        `safaridriver failed to start after ${elapsed} (${spawnError.message})${formatted}`,
      );
    }
    const reason =
      exitSignal !== null ? `signal ${exitSignal}` : `code ${exitCode}`;
    return new Error(
      `safaridriver exited before answering /status (${reason}) after ${elapsed}${formatted}`,
    );
  }

  function timeoutError() {
    return new Error(
      `safaridriver did not answer /status after waiting ${formatDuration(timeoutMs)}${formatDriverOutput(getOutput())}`,
    );
  }

  function waitStep(ms) {
    if (exited) return Promise.resolve();
    if (sleep) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const onWake = () => {
          if (settled) return;
          settled = true;
          exitWaiters.delete(onWake);
          resolve();
        };
        exitWaiters.add(onWake);
        Promise.resolve(sleep(ms)).then(
          () => {
            if (settled) return;
            settled = true;
            exitWaiters.delete(onWake);
            resolve();
          },
          (error) => {
            if (settled) return;
            settled = true;
            exitWaiters.delete(onWake);
            reject(error);
          },
        );
      });
    }
    return new Promise((resolve) => {
      const onWake = () => {
        clearTimeout(timer);
        exitWaiters.delete(onWake);
        resolve();
      };
      const timer = setTimeout(() => {
        exitWaiters.delete(onWake);
        resolve();
      }, ms);
      exitWaiters.add(onWake);
    });
  }

  function detachExitListeners() {
    if (!child || typeof child.off !== "function") return;
    child.off("exit", onExit);
    child.off("error", onError);
  }

  function detachAllListeners() {
    detachExitListeners();
    if (!child) return;
    if (child.stdout && typeof child.stdout.off === "function") {
      child.stdout.off("data", onData);
    }
    if (child.stderr && typeof child.stderr.off === "function") {
      child.stderr.off("data", onData);
    }
  }

  try {
    while (true) {
      if (exited) {
        await waitForOutputDrain();
        throw exitError();
      }
      const elapsedBeforeTry = Math.max(0, now() - startedAt);
      const tryBudgetMs = timeoutMs - elapsedBeforeTry;
      if (tryBudgetMs <= 0) {
        throw timeoutError();
      }
      const controller = new AbortController();
      const abortTry = () => controller.abort();
      exitWaiters.add(abortTry);
      const fetchTimer = setTimeout(abortTry, tryBudgetMs);
      try {
        const response = await fetchFn(url, { signal: controller.signal });
        if (!response || response.ok !== false) {
          // Keep stdout/stderr data listeners attached so output written
          // after startup stays readable and the pipes never fill up.
          detachExitListeners();
          return {
            elapsedMs: Math.max(0, now() - startedAt),
            getOutput,
          };
        }
      } catch {
        // Not listening yet, timed out, or child exited; handled below.
      } finally {
        clearTimeout(fetchTimer);
        exitWaiters.delete(abortTry);
      }
      if (exited) {
        await waitForOutputDrain();
        throw exitError();
      }
      const elapsedMs = Math.max(0, now() - startedAt);
      const remainingMs = timeoutMs - elapsedMs;
      if (remainingMs <= 0) {
        throw timeoutError();
      }
      await waitStep(Math.min(intervalMs, remainingMs));
    }
  } catch (error) {
    detachAllListeners();
    throw error;
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_INTERVAL_MS,
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_DRAIN_TIMEOUT_MS,
  waitForSafariDriver,
};
