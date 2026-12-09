const { defineConfig, devices } = require("@playwright/test");
// 3037 (vite preview) and 3038 (admin Rails) in the main checkout; an
// agent worktree gets its own pair through .env (#65).
const { E2E_PORT, ADMIN_E2E_PORT } = require("./tests/helpers/ports");

// perf-modals and pwa-screenshots are on-demand tooling, not correctness
// tests. They're excluded from the default run (`npm run test:e2e`) but must
// still be runnable when explicitly invoked. The env var gate lets the npm
// scripts (`bench:modals`, `pwa:screenshots`) opt back in.
const DEFAULT_IGNORE = ["**/perf-modals.spec.js", "**/pwa-screenshots.spec.js"];

// The -linux goldens are recorded in the Playwright Docker container,
// and the GitHub runner renders text about a pixel differently — enough
// to fail the 0.1% diff budget. So CI compares screenshots inside that
// container (bin/visual-linux, its own job) and sets
// PLAYWRIGHT_SKIP_VISUAL in the plain-runner e2e job, which could
// never match them.
// The pattern also matches tests/admin/visual.spec.js, whose goldens
// are recorded the same way.
if (process.env.PLAYWRIGHT_SKIP_VISUAL) {
  DEFAULT_IGNORE.push("**/visual.spec.js");
}

// The screen-state measure (bin/visual-coverage) runs the visual suite
// against an instrumented build and reads coverage counters, not
// pixels: the screenshot expectations are skipped, so the run works on
// any machine, and the instrumented build is served from its own
// directory (vite.config.mjs).
const visualCoverage = Boolean(process.env.VISUAL_COVERAGE);

module.exports = defineConfig({
  testIgnore: process.env.PLAYWRIGHT_INCLUDE_ALL ? [] : DEFAULT_IGNORE,
  ignoreSnapshots: visualCoverage,
  timeout: 30000,
  expect: {
    timeout: 5000,
    toHaveScreenshot: {
      // 0.1% of a full-page shot is ~2,700 pixels — enough to absorb
      // antialiasing shimmer, small enough that a moved or recolored
      // button fails the test. At the old 1%, five goldens went stale
      // without a single failure: a UI change small enough to fit in
      // the budget passed forever against an outdated image. Verified
      // 2026-08-07: three consecutive runs on macOS and a comparison
      // run in the Linux container all pass at this setting.
      maxDiffPixelRatio: 0.001,
      // The per-pixel cutoff. At Playwright's default (0.2), two pixels
      // count as equal when their color distance is under 0.2² of the
      // maximum — wide enough that the error toast's recolor from
      // #c0392b to #851500 (distance ~1014 against a cutoff of ~1409)
      // changed 94% of the element's pixels and failed nothing (#62).
      // At 0.05 the cutoff is ~88, so a recolor between two shades of
      // the same hue counts every pixel, and the 0.1% budget above can
      // act. Verified 2026-08-16: three consecutive runs on macOS and
      // two comparison runs in the Linux container all pass at this
      // setting.
      threshold: 0.05,
    },
  },
  fullyParallel: true,
  // One retry so a flake passes on retry and is reported as "flaky" (with
  // the failed attempt's trace kept by retain-on-failure below) instead of
  // failing the run; a real regression fails both attempts. With retries: 0
  // a flake was indistinguishable from a regression (#21).
  retries: 1,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    // The browser always runs in the community's timezone, whatever zone
    // the machine is set to. Without this, the visual goldens encode the
    // timezone of the machine that recorded them: the fixture rotation
    // ends at 2026-01-17T23:59 -08:00, and a machine set to Chicago drew
    // that chip on Jan 18, failing every visual test (2026-08-15).
    timezoneId: "America/Los_Angeles",
    // retain-on-failure keeps the trace of every FAILED attempt — including
    // the first attempt of a flaky test — and discards traces of passing
    // runs. on-first-retry would only trace the retry, which usually
    // passes, leaving no evidence of what actually failed (#21).
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      testDir: "./tests/e2e",
      // Playwright's default headless Chromium sends "HeadlessChrome",
      // which does not match react-modal's /\bChrome\b/ check in
      // scopeTab.js, so react-modal took its desktop-Safari Tab path
      // instead of real Chrome's native Tab path. Use Playwright's own
      // Desktop Chrome user agent so Chromium tests match real Chrome
      // (the webkit project covers Safari).
      use: {
        browserName: "chromium",
        userAgent: devices["Desktop Chrome"].userAgent,
      },
    },
    // The same suite again under WebKit — Safari's engine. Residents
    // mostly open this app on phones, and on iPhones every browser is
    // WebKit underneath. The rendering bugs that reached production
    // were Safari-only, so WebKit runs everything Chromium runs,
    // including the visual snapshots (goldens are recorded per
    // browser: *-webkit-darwin.png / *-webkit-linux.png).
    {
      name: "webkit",
      testDir: "./tests/e2e",
      use: { browserName: "webkit" },
    },
    // ActiveAdmin is server-rendered by Rails, so this project talks to a
    // real Rails server (the second webServer below) instead of the vite
    // preview + mocked API the SPA suite uses. admin.lvh.me is mapped to
    // 127.0.0.1 inside the browser, so the suite works without DNS.
    {
      name: "admin",
      testDir: "./tests/admin",
      use: {
        browserName: "chromium",
        baseURL: `http://admin.lvh.me:${ADMIN_E2E_PORT}`,
        launchOptions: {
          // Inside the Playwright container (bin/visual-linux) Rails runs
          // on the host, so the browser resolves admin.lvh.me to the
          // host's name there instead of to itself.
          args: [
            `--host-resolver-rules=MAP *.lvh.me ${process.env.PLAYWRIGHT_ADMIN_HOST || "127.0.0.1"}`,
          ],
        },
      },
    },
  ],
  // Its own port, not 3036, and never reuse: 3036 is the dev server's port.
  // With reuseExistingServer on 3036, running bin/check while bin/dev was
  // up ran the whole E2E suite against the dev server (dev-mode React,
  // on-demand transforms, HMR reloads on file edits) instead of the
  // production build, and nothing in the output said so. Those runs were
  // nondeterministic and did not test what deploys ship (#21).
  // A dedicated port with reuse off means the suite always tests a fresh
  // production build, and a port collision stops the run with an error.
  // The build is the same `npm run build` every other path runs — one
  // layout everywhere. bin/check builds once for the whole run and sets
  // E2E_SKIP_BUILD so this server just serves that build; a standalone
  // `npm run test:e2e` still builds for itself.
  webServer: [
    {
      // The coverage build never touches public/, so it does not go
      // through npm run build, which clears public/vite-assets first.
      command: visualCoverage
        ? `npx vite build && npx vite preview --port ${E2E_PORT}`
        : process.env.E2E_SKIP_BUILD
          ? `npx vite preview --port ${E2E_PORT}`
          : `npm run build && npx vite preview --port ${E2E_PORT}`,
      port: E2E_PORT,
      timeout: 60000,
      reuseExistingServer: false,
    },
    // Rails for the admin project. The script prepares and seeds the
    // dedicated comeals_admin_e2e database before it starts listening,
    // so waiting on the port is the same as waiting on readiness.
    // webServer entries are global (not per-project), so environments
    // that cannot run Rails — the Playwright Linux container that
    // bin/update-linux-snapshots uses has no Ruby — set
    // PLAYWRIGHT_SKIP_ADMIN to leave this server out.
    ...(process.env.PLAYWRIGHT_SKIP_ADMIN
      ? []
      : [
          {
            // The script resolves the same port and database suffix from
            // .env itself, so it and this entry cannot disagree.
            command: "tests/admin/server.sh",
            port: ADMIN_E2E_PORT,
            timeout: 120000,
            reuseExistingServer: false,
          },
        ]),
  ],
});
