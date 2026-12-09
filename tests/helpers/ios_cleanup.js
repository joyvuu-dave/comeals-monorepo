// Cleanup helpers for tests/ios/check.mjs:
// - runWithCleanup runs every cleanup step in order, never lets a
//   cleanup failure or callback failure replace the first error, and
//   calls onError once if work or any cleanup step failed.
// - createSignalHandler kills an active safaridriver, resets text size,
//   shuts down the booted simulator, removes its own signal listener,
//   and re-raises the signal so the process dies by that same signal.

const SIGNAL_NAMES = ["SIGINT", "SIGTERM", "SIGHUP"];

async function runWithCleanup(
  work,
  cleanups,
  {
    onWorkError,
    onError,
    onCleanupError = (label, error) =>
      console.error(`Cleanup failed (${label}): ${error.message}`),
  } = {},
) {
  let result;
  let firstError = null;
  try {
    result = await work();
  } catch (error) {
    firstError = error;
    if (onWorkError) {
      try {
        onWorkError(error);
      } catch {
        // Callback errors must not skip cleanup or replace firstError.
      }
    }
  }

  for (const { label, run } of cleanups) {
    try {
      await run();
    } catch (error) {
      try {
        onCleanupError(label, error);
      } catch {
        // Logger errors must not skip later cleanups or replace firstError.
      }
      if (!firstError) {
        firstError = error;
      }
    }
  }

  if (firstError) {
    if (onError) {
      try {
        onError(firstError);
      } catch {
        // Callback errors must not replace firstError.
      }
    }
    throw firstError;
  }
  return result;
}

function createSignalHandler(
  state,
  {
    killDriver = (child) => child.kill(),
    resetContentSize,
    shutdownDevice,
    log = (message) => console.error(message),
    removeListener = (sig, fn) => process.removeListener(sig, fn),
    reraise = (sig) => process.kill(process.pid, sig),
  },
) {
  const handlers = new Map();

  function handleSignal(signal) {
    if (state.handling) return;
    state.handling = true;
    log(`\nStopping on ${signal}; shutting down simulator...`);

    if (state.driverChild) {
      const child = state.driverChild;
      try {
        killDriver(child);
        state.driverChild = null;
      } catch (error) {
        log(`Cleanup failed (kill safaridriver): ${error.message}`);
      }
    }

    if (state.device) {
      const device = state.device;
      try {
        resetContentSize(device);
      } catch (error) {
        log(`Cleanup failed (reset text size): ${error.message}`);
      }
      try {
        shutdownDevice(device);
        state.device = null;
      } catch (error) {
        log(
          `Cleanup failed (simctl shutdown ${device.name}): ${error.message}. Shut it down by hand: xcrun simctl shutdown ${device.udid}`,
        );
      }
    }

    // Remove our own handler for this signal and send it to ourselves so
    // the process dies by that signal and any caller loop stops too.
    const listener = handlers.get(signal);
    if (listener) {
      removeListener(signal, listener);
    }
    reraise(signal);
  }

  function install(proc = process) {
    for (const signal of SIGNAL_NAMES) {
      const listener = () => handleSignal(signal);
      handlers.set(signal, listener);
      proc.on(signal, listener);
    }
  }

  return { handleSignal, install, handlers };
}

module.exports = {
  SIGNAL_NAMES,
  runWithCleanup,
  createSignalHandler,
};
