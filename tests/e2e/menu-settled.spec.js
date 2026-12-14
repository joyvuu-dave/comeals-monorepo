const { test, expect } = require("../helpers/test");
const { setupAuthenticatedPage, FROZEN_NOW } = require("../helpers/setup");
const mealFixture = require("../fixtures/meal.json");

test.describe("Menu box on a settled dinner (#352)", () => {
  test("disables the menu box and sends no description PATCH when settled with closed false", async ({
    page,
    context,
  }) => {
    const descriptionPatches = [];
    await setupAuthenticatedPage(page, context, {
      mealData: {
        ...mealFixture,
        reconciled: true,
        closed: false,
      },
    });
    await page.route("**/api/v1/meals/*/description*", (route) => {
      if (route.request().method() === "PATCH") {
        descriptionPatches.push(route.request().postDataJSON());
      }
      return route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          message: "Change not permitted. Meal has already been reconciled.",
        }),
      });
    });

    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    await expect(page.locator("h1", { hasText: "RECONCILED" })).toBeVisible({
      timeout: 10000,
    });

    const textarea = page.getByLabel("Enter meal description");
    await expect(textarea).toHaveValue("Pasta night with garlic bread");
    await expect(textarea).toBeDisabled();

    // Even if someone clicks and types, a disabled textarea takes no input
    // and never sends PATCH /description.
    await textarea.click({ force: true });
    await page.keyboard.type(" extra");
    await page.clock.fastForward(800);

    await expect(textarea).toHaveValue("Pasta night with garlic bread");
    expect(descriptionPatches).toEqual([]);
    await expect(page.getByText("Not saved — will retry")).toHaveCount(0);
  });
});
