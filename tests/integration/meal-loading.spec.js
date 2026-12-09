const { test, expect } = require("../helpers/test");
const {
  loadAuthInfo,
  setupAuthenticatedPage,
  gotoMeal,
  reloadMeal,
} = require("../helpers/integration_setup");

// The date box's relative day: "Today", "Tomorrow", "2 days ago".
function dayLabel(page) {
  return page.locator("h3.text-black");
}

test.describe("Meal loading (real backend)", () => {
  let auth;

  test.beforeEach(async ({ page, context }) => {
    auth = loadAuthInfo();
    await setupAuthenticatedPage(page, context);
  });

  test("tomorrow's meal loads with correct data", async ({ page }) => {
    await page.goto(`/meals/${auth.meals.tomorrow.id}/edit/`);
    await page.waitForLoadState("networkidle");

    // Status: OPEN (not closed)
    await expect(page.locator("h1", { hasText: "OPEN" })).toBeVisible({
      timeout: 10000,
    });

    // Description matches seed data
    const textarea = page.locator('[aria-label="Enter meal description"]');
    await expect(textarea).toHaveValue("Pasta night with garlic bread");

    // The day label compares the meal's date (from the server) with the
    // browser's "today" in the community's zone. The two only agree if
    // the browser's frozen clock is the server's frozen instant.
    await expect(dayLabel(page)).toHaveText("Tomorrow");

    // All seeded residents visible (names include unit prefix from real serializer)
    // Use exact: true to avoid matching late/veg/guest cells that also contain the name
    await expect(
      page.getByRole("cell", { name: "A - Jane Smith", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("cell", { name: "B - Bob Johnson", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("cell", { name: "C - Alice Williams", exact: true }),
    ).toBeVisible();

    // Jane, Bob, and Alice are attending (green background)
    const janeCell = page.getByRole("cell", {
      name: "A - Jane Smith",
      exact: true,
    });
    const bobCell = page.getByRole("cell", {
      name: "B - Bob Johnson",
      exact: true,
    });
    const aliceCell = page.getByRole("cell", {
      name: "C - Alice Williams",
      exact: true,
    });
    await expect(janeCell).toHaveClass(/background-green/);
    await expect(bobCell).toHaveClass(/background-green/);
    await expect(aliceCell).toHaveClass(/background-green/);

    // Bill: Jane cooked, $50.00
    const costInput = page.getByRole("textbox", {
      name: "Set meal cost for Jane Smith",
    });
    await expect(costInput).toHaveValue("50.00");

    // Jane has 1 vegetarian guest (carrot icon)
    const janeRow = janeCell.locator("xpath=ancestor::tr");
    await expect(
      janeRow.locator(".badge").getByRole("img", { name: "vegetarian guest" }),
    ).toBeVisible();
  });

  test("closed meal loads with correct state", async ({ page }) => {
    await page.goto(`/meals/${auth.meals.closed.id}/edit/`);
    await page.waitForLoadState("networkidle");

    // Status: CLOSED
    await expect(page.locator("h1", { hasText: "CLOSED" })).toBeVisible({
      timeout: 10000,
    });

    // Description
    const textarea = page.locator('[aria-label="Enter meal description"]');
    await expect(textarea).toHaveValue("Tacos and rice");
    await expect(textarea).toBeDisabled();
    await expect(dayLabel(page)).toHaveText("2 days ago");

    // Bob attending, Jane NOT attending
    const janeCell = page.getByRole("cell", {
      name: "A - Jane Smith",
      exact: true,
    });
    const bobCell = page.getByRole("cell", {
      name: "B - Bob Johnson",
      exact: true,
    });
    await expect(janeCell).not.toHaveClass(/background-green/);
    await expect(bobCell).toHaveClass(/background-green/);

    // Bill: Bob cooked, $35.50
    const costInput = page.getByRole("textbox", {
      name: "Set meal cost for Bob Johnson",
    });
    await expect(costInput).toHaveValue("35.50");
  });

  test("today's meal loads with correct attendees", async ({ page }) => {
    await page.goto(`/meals/${auth.meals.today.id}/edit/`);
    await page.waitForLoadState("networkidle");

    await expect(page.locator("h1", { hasText: "OPEN" })).toBeVisible({
      timeout: 10000,
    });

    const textarea = page.locator('[aria-label="Enter meal description"]');
    await expect(textarea).toHaveValue("Pizza and salad");
    await expect(dayLabel(page)).toHaveText("Today");

    // Jane and Alice attending
    const janeCell = page.getByRole("cell", {
      name: "A - Jane Smith",
      exact: true,
    });
    const aliceCell = page.getByRole("cell", {
      name: "C - Alice Williams",
      exact: true,
    });
    await expect(janeCell).toHaveClass(/background-green/);
    await expect(aliceCell).toHaveClass(/background-green/);

    // Bob NOT attending
    const bobCell = page.getByRole("cell", {
      name: "B - Bob Johnson",
      exact: true,
    });
    await expect(bobCell).not.toHaveClass(/background-green/);
  });

  // The seeded meals near today, in date order: the closed meal two
  // days ago, today's, tomorrow's.
  test("prev/next navigation works between real meals", async ({ page }) => {
    const textarea = page.locator('[aria-label="Enter meal description"]');

    async function expectMeal(meal, description, label) {
      await expect(page).toHaveURL(new RegExp(`/meals/${meal.id}/edit/`));
      await expect(textarea).toHaveValue(description, { timeout: 10000 });
      await expect(dayLabel(page)).toHaveText(label);
    }

    await page.goto(`/meals/${auth.meals.today.id}/edit/`);
    await expectMeal(auth.meals.today, "Pizza and salad", "Today");

    await page.getByRole("button", { name: "Next meal" }).click();
    await expectMeal(
      auth.meals.tomorrow,
      "Pasta night with garlic bread",
      "Tomorrow",
    );

    await page.getByRole("button", { name: "Previous meal" }).click();
    await expectMeal(auth.meals.today, "Pizza and salad", "Today");

    await page.getByRole("button", { name: "Previous meal" }).click();
    await expectMeal(auth.meals.closed, "Tacos and rice", "2 days ago");
  });

  test("reconciled meal shows reconciled state", async ({ page }) => {
    await page.goto(`/meals/${auth.meals.reconciled.id}/edit/`);
    await page.waitForLoadState("networkidle");

    // Reconciled meals show "RECONCILED" (separate h1 path in date_box.jsx)
    await expect(page.locator("h1", { hasText: "RECONCILED" })).toBeVisible({
      timeout: 10000,
    });

    // Description still populated
    const textarea = page.locator('[aria-label="Enter meal description"]');
    await expect(textarea).toHaveValue("Stir fry vegetables");
  });

  // Rails answers a GET whose ETag the browser already has with 304 Not
  // Modified, and WebKit asks that way when it reloads a page whose
  // data has not changed. The wait for the meal's data must take that
  // answer too, or it waits until the test times out (#132).
  test("a reload of a meal that did not change counts as loaded", async ({
    page,
  }) => {
    const mealId = auth.meals.tomorrow.id;
    const statuses = [];
    page.on("response", (r) => {
      if (r.url().includes(`/api/v1/meals/${mealId}/cooks`)) {
        statuses.push(r.status());
      }
    });

    await gotoMeal(page, mealId);
    await reloadMeal(page, mealId);
    await reloadMeal(page, mealId);

    await expect(page.locator("h1", { hasText: "OPEN" })).toBeVisible();
    expect(statuses.length).toBeGreaterThanOrEqual(3);
  });
});
