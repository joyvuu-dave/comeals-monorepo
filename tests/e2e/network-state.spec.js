const { test, expect, httpFailurePattern } = require("../helpers/test");
const { setupAuthenticatedPage } = require("../helpers/setup");

// The browser tests decide whether the browser is online. The laptop's
// network does not (#268). The app shows ONLINE or OFFLINE from
// navigator.onLine and the browser's online and offline events, and
// Chromium takes those from the computer's real connection. Before this,
// a Wi-Fi drop during bin/check failed 27 tests that had nothing wrong.
//
// Chromium's own network switch (the CDP command, not Playwright's
// context.setOffline) does to the page what a Wi-Fi drop does: it makes
// navigator.onLine false and fires "offline". WebKit has no such
// command, so that test runs in Chromium alone.
test.describe("Network state in the browser tests", () => {
  async function openCalendar(page, context) {
    await setupAuthenticatedPage(page, context);
    await page.goto("/calendar/all/2026-01-15/");
    await page.waitForLoadState("networkidle");
    await expect(page.locator(".rbc-calendar")).toBeVisible({
      timeout: 10000,
    });
  }

  async function dropTheLaptopsNetwork(page) {
    const session = await page.context().newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }

  test("the page stays ONLINE when the laptop's network drops", async ({
    page,
    context,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "CDP is Chromium-only");
    await openCalendar(page, context);

    await dropTheLaptopsNetwork(page);

    // Give the browser time to fire its offline event.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
    await expect(page.locator("span.online, span.offline")).toHaveText(
      "ONLINE",
    );
  });

  test("a test that calls context.setOffline still goes OFFLINE and back", async ({
    page,
    context,
  }) => {
    await openCalendar(page, context);

    await context.setOffline(true);
    await expect(page.locator(".offline")).toHaveText("OFFLINE");
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);

    await context.setOffline(false);
    await expect(page.locator("span.online")).toHaveText("ONLINE");
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  });

  test.describe("live announcements while a dialog is open", () => {
    test.use({ allowedConsoleErrors: httpFailurePattern });

    test("announces ONLINE/OFFLINE and banners in a live region outside #root while a dialog is open", async ({
      page,
      context,
    }) => {
      await page.clock.install();
      await setupAuthenticatedPage(page, context);
      await page.route("**/.vite/manifest.json", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            "index.html": {
              file: "vite-assets/index-new-build.js",
              isEntry: true,
            },
          }),
        }),
      );
      await page.route("**/api/v1/events", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({
              status: 401,
              contentType: "application/json",
              body: JSON.stringify({ message: "Unauthorized" }),
            })
          : route.fallback(),
      );

      await page.goto("/calendar/all/2026-01-15/");
      await expect(page.locator(".rbc-calendar")).toBeVisible({
        timeout: 10000,
      });

      const liveRegion = page.getByRole("status");
      await expect(liveRegion).toBeAttached();
      expect(
        await liveRegion.evaluate(
          (el) => !window.document.getElementById("root").contains(el),
        ),
      ).toBe(true);
      // Nothing is announced on a first load that starts online.
      await expect(liveRegion).toHaveText("");

      // Open a dialog so react-modal sets aria-hidden="true" on #root.
      await page.getByRole("button", { name: "Event", exact: true }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.locator("#root")).toHaveAttribute(
        "aria-hidden",
        "true",
      );

      // Offline, online, and offline again while the dialog is open.
      // Each announcement clears after 5 seconds so stale words do not
      // remain in the status region, and repeating the same state
      // changes the region's text again.
      await context.setOffline(true);
      await expect(liveRegion).toHaveText("You are offline");
      await page.clock.runFor(5000);
      await expect(liveRegion).toHaveText("");

      await context.setOffline(false);
      await expect(liveRegion).toHaveText("Back online");
      await page.clock.runFor(5000);
      await expect(liveRegion).toHaveText("");

      await context.setOffline(true);
      await expect(liveRegion).toHaveText("You are offline");
      await context.setOffline(false);
      await expect(liveRegion).toHaveText("Back online");
      await page.clock.runFor(5000);
      await expect(liveRegion).toHaveText("");

      // New-version banner appears while the dialog is open. The banner
      // itself is inside #root (aria-hidden), while liveRegion stays
      // exposed to screen readers outside #root, then clears after 5s.
      await page.clock.runFor(5 * 60 * 1000 + 1000);
      await expect(
        page.locator('section[aria-label="New version"]'),
      ).toBeVisible();
      await expect(liveRegion).toHaveText("A new version is available.");
      await page.clock.runFor(5000);
      await expect(liveRegion).toHaveText("");

      // Signed-out banner appears while the dialog is open, then clears
      // from the status region after 5s so the banner is not read twice.
      await page.getByRole("button", { name: "Create" }).click();
      await expect(
        page.locator('section[aria-label="Signed out"]'),
      ).toBeVisible();
      await expect(liveRegion).toHaveText("Heads up — you've been signed out.");
      await page.clock.runFor(5000);
      await expect(liveRegion).toHaveText("");
    });
  });
});
