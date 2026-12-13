// bin/playwright-pull: runs `docker pull --quiet <image>` with a time limit,
// without needing the `timeout` command. Each test puts a fake `docker` first
// on PATH. `npm run test:bin` runs this file with Node's own coverage of the
// script held at 100%.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repo = path.resolve(__dirname, "../..");
const script = path.join(repo, "bin/playwright-pull");
const image = "mcr.microsoft.com/playwright:v1.58.2-noble";

// The shortest limit a test gives the script: 0.02 minutes is 1.2 seconds.
// The fake docker has to set its TERM handler before the limit ends, and a
// busy machine can take a few hundred milliseconds to start it.
const shortLimit = "0.02";

// One shared fake `docker` executable for the whole file, so macOS only
// checks the new executable file once instead of paying ~0.3s per test.
// It unsets NODE_V8_COVERAGE before exec'ing node so fake docker starts
// quickly and does not write coverage files of its own.
const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "playwright-pull-"));
const fakebin = path.join(sharedDir, "bin");
fs.mkdirSync(fakebin);
fs.writeFileSync(
  path.join(fakebin, "docker"),
  `#!/bin/sh
exec env -u NODE_V8_COVERAGE ${JSON.stringify(process.execPath)} -e "$FAKE_DOCKER_JS" -- "$@"
`,
  { mode: 0o755 },
);

after(() => {
  fs.rmSync(sharedDir, { recursive: true, force: true });
});

let counter = 0;

function makeFakeDocker(jsBody) {
  counter += 1;
  const logFile = path.join(sharedDir, `docker-${counter}.log`);
  const code = `
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(1)) + "\\n");
${jsBody}
`;
  return {
    logFile,
    env: {
      ...process.env,
      PATH: `${fakebin}:${process.env.PATH}`,
      FAKE_DOCKER_JS: code,
    },
  };
}

function runSync(args, env) {
  return spawnSync(process.execPath, [script, ...args], {
    env,
    encoding: "utf8",
  });
}

function runAndSignal(args, env, signal) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [script, ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let signaled = false;
    let timedOut = false;
    const guard = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, 5000);
    proc.stdout.on("data", (chunk) => {
      out += chunk.toString();
      if (!signaled && out.includes("ready\n")) {
        signaled = true;
        proc.kill(signal);
      }
    });
    proc.stderr.on("data", (chunk) => {
      err += chunk.toString();
    });
    proc.on("error", (error) => {
      clearTimeout(guard);
      reject(error);
    });
    proc.on("exit", (code, exitSignal) => {
      clearTimeout(guard);
      resolve({ code, signal: exitSignal, timedOut, out, err });
    });
  });
}

test("runs docker pull --quiet and exits 0 when the pull succeeds before the limit", () => {
  const fake = makeFakeDocker(`
    process.stdout.write("pulled ok\\n");
    process.stderr.write("pull note\\n");
    process.exit(0);
  `);
  const result = runSync(["1", "5", image], fake.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout, "pulled ok\n");
  assert.equal(result.stderr, "pull note\n");
  assert.equal(
    fs.readFileSync(fake.logFile, "utf8").trim(),
    JSON.stringify(["pull", "--quiet", image]),
  );
});

test("exits with docker's own exit code when the pull fails before the limit", () => {
  const fake = makeFakeDocker("process.exit(7);");
  const result = runSync(["1", "5", image], fake.env);
  assert.equal(result.status, 7);
});

test("does not end the pull at once when the limit is longer than a Node timer can hold", () => {
  // Node turns a timer longer than 2^31 - 1 ms into 1 ms and prints a
  // warning. 99999 minutes is longer than that.
  const fake = makeFakeDocker(`
    setTimeout(() => {
      process.stdout.write("pulled ok\\n");
      process.exit(0);
    }, 300);
  `);
  const result = runSync(["99999", "5", image], fake.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout, "pulled ok\n");
  assert.equal(result.stderr, "");
});

test("does not send KILL at once when kill-after is longer than a Node timer can hold", () => {
  // 9999999 seconds is longer than 2^31 - 1 ms. Without clamping, Node turns
  // the kill timer into 1 ms and kills docker before it finishes stopping.
  const fake = makeFakeDocker(`
    process.on("SIGTERM", () => {
      setTimeout(() => {
        process.stderr.write("graceful-exit\\n");
        process.exit(0);
      }, 200);
    });
    setInterval(() => {}, 1000);
  `);
  const result = runSync([shortLimit, "9999999", image], fake.env);
  assert.equal(result.status, 124, result.stdout + result.stderr);
  assert.equal(result.stderr, "graceful-exit\n");
});

test("exits non-zero when a signal ends docker before the limit", () => {
  const fake = makeFakeDocker('process.kill(process.pid, "SIGKILL");');
  const result = runSync(["1", "5", image], fake.env);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  assert.equal(fs.existsSync(fake.logFile), true);
});

test("sends TERM and exits 124 when the pull runs longer than the limit", () => {
  const fake = makeFakeDocker(`
    process.on("SIGTERM", () => {
      process.stderr.write("got-term\\n");
      process.exit(0);
    });
    setInterval(() => {}, 1000);
  `);
  const result = runSync([shortLimit, "2", image], fake.env);
  assert.equal(result.status, 124, result.stdout + result.stderr);
  assert.match(result.stderr, /got-term/);
});

test("sends KILL after the second wait and exits 124 when the pull ignores TERM", () => {
  const pidFile = path.join(sharedDir, "ignored-term.pid");
  const fake = makeFakeDocker(`
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    process.on("SIGTERM", () => {
      process.stderr.write("ignored-term\\n");
    });
    setInterval(() => {}, 1000);
  `);
  const result = runSync([shortLimit, "0.15", image], fake.env);
  assert.equal(result.status, 124, result.stdout + result.stderr);
  assert.match(result.stderr, /ignored-term/);
  const childPid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.throws(() => process.kill(childPid, 0), { code: "ESRCH" });
});

test("forwards TERM sent to the script to the pull and ends by TERM", async () => {
  const fake = makeFakeDocker(`
    process.on("SIGTERM", () => {
      process.stderr.write("child-got-term\\n");
      process.exit(0);
    });
    process.stdout.write("ready\\n");
    setInterval(() => {}, 1000);
  `);
  const result = await runAndSignal(["1", "5", image], fake.env, "SIGTERM");
  assert.equal(result.code, null, result.out + result.err);
  assert.equal(result.signal, "SIGTERM", result.out + result.err);
  assert.match(result.err, /child-got-term/);
});

test("forwards INT sent to the script to the pull and ends by INT", async () => {
  const fake = makeFakeDocker(`
    process.on("SIGINT", () => {
      process.stderr.write("child-got-int\\n");
      process.exit(0);
    });
    process.stdout.write("ready\\n");
    setInterval(() => {}, 1000);
  `);
  const result = await runAndSignal(["1", "5", image], fake.env, "SIGINT");
  assert.equal(result.code, null, result.out + result.err);
  assert.equal(result.signal, "SIGINT", result.out + result.err);
  assert.match(result.err, /child-got-int/);
});

test("sends KILL after the second wait when docker ignores a forwarded TERM", async () => {
  const pidFile = path.join(sharedDir, "forwarded-term-ignored.pid");
  const fake = makeFakeDocker(`
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    process.on("SIGTERM", () => {
      process.stderr.write("ignored-forwarded-term\\n");
    });
    process.stdout.write("ready\\n");
    setInterval(() => {}, 1000);
  `);
  const result = await runAndSignal(["1", "0.15", image], fake.env, "SIGTERM");
  const childPid = Number(fs.readFileSync(pidFile, "utf8"));
  try {
    assert.equal(
      result.timedOut,
      false,
      "script did not stop after kill-after",
    );
    assert.equal(result.code, null, result.out + result.err);
    assert.equal(result.signal, "SIGTERM", result.out + result.err);
    assert.match(result.err, /ignored-forwarded-term/);
    assert.throws(() => process.kill(childPid, 0), { code: "ESRCH" });
  } finally {
    try {
      process.kill(childPid, "SIGKILL");
    } catch {
      // already gone
    }
  }
});

test("ends by signal instead of 124 when INT arrives after the limit fires before docker exits", async () => {
  const fake = makeFakeDocker(`
    process.on("SIGTERM", () => {
      process.stderr.write("got-limit-term\\n");
    });
    process.on("SIGINT", () => {
      process.stderr.write("got-int-after-limit\\n");
      process.exit(0);
    });
    setInterval(() => {}, 1000);
  `);
  const result = await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [script, shortLimit, "5", image], {
      env: fake.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let signaled = false;
    const guard = setTimeout(() => {
      proc.kill("SIGKILL");
    }, 5000);
    proc.stdout.on("data", (chunk) => {
      out += chunk.toString();
    });
    proc.stderr.on("data", (chunk) => {
      err += chunk.toString();
      if (!signaled && err.includes("got-limit-term\n")) {
        signaled = true;
        proc.kill("SIGINT");
      }
    });
    proc.on("error", (error) => {
      clearTimeout(guard);
      reject(error);
    });
    proc.on("exit", (code, exitSignal) => {
      clearTimeout(guard);
      resolve({ code, signal: exitSignal, out, err });
    });
  });
  assert.equal(result.code, null, result.out + result.err);
  assert.equal(result.signal, "SIGINT", result.out + result.err);
  assert.match(result.err, /got-limit-term/);
  assert.match(result.err, /got-int-after-limit/);
});

test("kills docker at the time counted from the first signal when a second signal comes late", async () => {
  const pidFile = path.join(sharedDir, "late-second-signal.pid");
  const fake = makeFakeDocker(`
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    let count = 0;
    process.on("SIGTERM", () => {
      count += 1;
      process.stderr.write("ignored-term-" + count + "\\n");
    });
    process.stdout.write("ready\\n");
    setInterval(() => {}, 1000);
  `);
  let firstSignalAt = null;
  let secondTimer = null;
  const result = await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [script, "1", "2", image], {
      env: fake.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let signaled = false;
    let timedOut = false;
    const guard = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, 8000);
    proc.stdout.on("data", (chunk) => {
      out += chunk.toString();
      if (!signaled && out.includes("ready\n")) {
        signaled = true;
        firstSignalAt = Date.now();
        proc.kill("SIGTERM");
      }
    });
    proc.stderr.on("data", (chunk) => {
      err += chunk.toString();
      if (!secondTimer && err.includes("ignored-term-1\n")) {
        secondTimer = setTimeout(() => {
          proc.kill("SIGTERM");
        }, 1500);
      }
    });
    proc.on("error", (error) => {
      clearTimeout(guard);
      clearTimeout(secondTimer);
      reject(error);
    });
    proc.on("exit", (code, exitSignal) => {
      clearTimeout(guard);
      clearTimeout(secondTimer);
      resolve({
        code,
        signal: exitSignal,
        timedOut,
        elapsedMs: Date.now() - firstSignalAt,
        out,
        err,
      });
    });
  });
  const childPid = Number(fs.readFileSync(pidFile, "utf8"));
  try {
    assert.equal(result.timedOut, false, "script timed out waiting for KILL");
    assert.equal(result.code, null, result.out + result.err);
    assert.equal(result.signal, "SIGTERM", result.out + result.err);
    assert.match(result.err, /ignored-term-1/);
    assert.match(result.err, /ignored-term-2/);
    assert.ok(
      result.elapsedMs < 3000,
      `expected kill near 2000ms from first signal, took ${result.elapsedMs}ms`,
    );
    assert.throws(() => process.kill(childPid, 0), { code: "ESRCH" });
  } finally {
    try {
      process.kill(childPid, "SIGKILL");
    } catch {
      // already gone
    }
  }
});

test("--check requires exactly one value and rejects zero or extra arguments", () => {
  const fake = makeFakeDocker("process.exit(0);");
  const missing = runSync(["--check"], fake.env);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Usage:/);

  const valid = runSync(["--check", "5"], fake.env);
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  assert.equal(valid.stdout, "");
  assert.equal(valid.stderr, "");

  const extra = runSync(["--check", "30", image], fake.env);
  assert.equal(extra.status, 2);
  assert.match(extra.stderr, /Usage:/);
  assert.equal(fs.existsSync(fake.logFile), false);
});

test("supports --check to validate PLAYWRIGHT_PULL_MINUTES with no pull", () => {
  const fake = makeFakeDocker("process.exit(0);");
  for (const good of ["5", "0.01", "5.", ".5", "99999"]) {
    const result = runSync(["--check", good], fake.env);
    assert.equal(result.status, 0, `${good}: ${result.stdout}${result.stderr}`);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
  for (const bad of [
    "0",
    "-1",
    "abc",
    "1e3",
    "",
    "9".repeat(400),
    `0.${"0".repeat(350)}1`,
  ]) {
    const result = runSync(["--check", bad], fake.env);
    assert.equal(result.status, 2);
    assert.match(
      result.stderr,
      /PLAYWRIGHT_PULL_MINUTES must be a number above 0/,
    );
  }
  assert.equal(fs.existsSync(fake.logFile), false);
});

test("stops with a plain message and no pull when the limit or arguments are invalid", () => {
  const fake = makeFakeDocker("process.exit(0);");
  for (const bad of ["0", "-1", "abc", "1e3", "", "9".repeat(400)]) {
    const result = runSync([bad, "30", image], fake.env);
    assert.equal(result.status, 2);
    assert.match(
      result.stderr,
      /PLAYWRIGHT_PULL_MINUTES must be a number above 0/,
    );
  }
  const badWait = runSync(["5", "0", image], fake.env);
  assert.equal(badWait.status, 2);
  assert.match(badWait.stderr, /kill-after seconds must be a number above 0/);

  const noImage = runSync(["5", "30"], fake.env);
  assert.equal(noImage.status, 2);
  assert.match(noImage.stderr, /Usage:/);

  assert.equal(fs.existsSync(fake.logFile), false);
});

test("exits 1 with a plain message when docker cannot be started", () => {
  const empty = fs.mkdtempSync(
    path.join(os.tmpdir(), "playwright-pull-empty-"),
  );
  try {
    const result = runSync(["1", "5", image], { ...process.env, PATH: empty });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Could not start docker pull:/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});
