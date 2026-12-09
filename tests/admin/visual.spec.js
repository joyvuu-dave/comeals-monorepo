// One golden image per admin page, against the rows tests/admin/seed.rb
// writes. spec/admin/visual_goldens_spec.rb derives the list of pages
// from the routes and fails when a page here is missing, so adding an
// admin page means adding its line below and recording its goldens.
//
// Goldens are recorded per platform: -admin-darwin.png by a plain run on
// a Mac, -admin-linux.png by bin/update-linux-snapshots, which runs this
// suite in the Playwright container against Rails on the host.
const { test, expect } = require("../helpers/test");
const { login } = require("./login");
const { SIGNED_OUT_PAGES, SIGNED_IN_PAGES } = require("./pages");

async function photograph(page, name, path) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  // A page that redirected (a refused action, a lost session) is not the
  // page this line names; say so instead of photographing the wrong one.
  // The part after a # is left out: the password page takes it out of
  // the address bar.
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
    path.split("#")[0],
  );
  await expect(page).toHaveScreenshot(`${name}.png`, {
    fullPage: true,
    // Devise updates these two on every sign-in, and each test signs in.
    mask: [
      page.locator(".col-current_sign_in_at"),
      page.locator(".col-sign_in_count"),
      page.locator(".row-current_sign_in_at td"),
      page.locator(".row-sign_in_count td"),
    ],
  });
}

test.describe("Admin visual baselines", () => {
  for (const [name, path] of SIGNED_OUT_PAGES) {
    test(name, async ({ page }) => {
      await photograph(page, name, path);
    });
  }

  for (const [name, path] of SIGNED_IN_PAGES) {
    test(name, async ({ page }) => {
      await login(page);
      await photograph(page, name, path);
    });
  }
});
