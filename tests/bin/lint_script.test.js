// package.json's `lint` script runs ESLint for the commit hook, bin/check,
// and CI. This test runs real ESLint with the script's flags on one file
// that has only a warning, and expects a non-zero exit code (#344).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const repo = path.resolve(__dirname, "../..");
const eslintBin = path.join(repo, "node_modules/.bin/eslint");

test("lint script fails when ESLint reports only a warning", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(repo, "package.json"), "utf8"),
  );
  const parts = pkg.scripts.lint.trim().split(/\s+/);
  assert.equal(parts[0], "eslint");
  const flags = parts.slice(1).filter((part) => part !== ".");

  const result = spawnSync(
    eslintBin,
    [...flags, "--stdin", "--stdin-filename", "app/frontend/src/probe.js"],
    {
      cwd: repo,
      input: "const unused = 1;\n",
      encoding: "utf8",
    },
  );
  const output = result.stdout + result.stderr;

  assert.match(output, /0 errors, 1 warning/);
  assert.match(output, /no-unused-vars/);
  assert.equal(
    result.status,
    1,
    `Expected lint flags (${flags.join(" ") || "none"}) to fail on a warning, got exit ${result.status}.\n${output}`,
  );
});
