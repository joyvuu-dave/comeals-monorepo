const { test, expect } = require("../helpers/test");
const {
  setupAuthenticatedPage,
  stubPusher,
  disableIdleTimer,
  mockApi,
} = require("../helpers/setup");
const mealFixture = require("../fixtures/meal.json");
const routesConfig = require("../../app/frontend/src/routes.json");

test.describe("Navigation", () => {
  test.beforeEach(async ({ page, context }) => {
    await setupAuthenticatedPage(page, context);
  });

  test("meal history modal opens and shows audit entries", async ({ page }) => {
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    // Click the history button/link
    const historyLink = page.locator("text=history").first();
    await expect(historyLink).toBeVisible({ timeout: 10000 });
    await historyLink.click();

    // History modal should open with audit entries
    await expect(page.locator(".ReactModal__Content--after-open")).toBeVisible({
      timeout: 5000,
    });

    // Should show history items from fixture -- use exact cell match
    await expect(
      page.getByRole("cell", { name: "Jane added", exact: true }),
    ).toBeVisible({ timeout: 5000 });
  });

  test("calendar back button goes to the meal's own day on the calendar", async ({
    page,
  }) => {
    await page.goto("/meals/42/edit/");
    await expect(
      page.getByRole("cell", { name: "A - Jane Smith", exact: true }),
    ).toBeVisible({ timeout: 10000 });

    await page.getByRole("button", { name: "Calendar" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/calendar/all/${mealFixture.date}/?$`),
      { timeout: 5000 },
    );
  });

  // Regression test for the 2026-07-22 production crash. Leaving a meal
  // for the calendar nulls store.meal but used to leave the meal's rows
  // (bills, residents, guests) in the store. Clicking back into a meal
  // rendered those stale rows before goToMeal ran, and a row read
  // store.meal.reconciled on the null meal — a TypeError that tripped
  // the error boundary and blanked the whole app.
  test("returning to a meal from the calendar renders it without crashing", async ({
    page,
  }) => {
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));

    // Load the meal page fully: attendee rows and cook rows on screen.
    await page.goto("/meals/42/edit/");
    const janeCell = page.getByRole("cell", {
      name: "A - Jane Smith",
      exact: true,
    });
    await expect(janeCell).toBeVisible({ timeout: 10000 });

    // To the calendar. Its mount tears down the meal page's store state.
    await page.getByRole("button", { name: "Calendar" }).click();
    await expect(page).toHaveURL(/\/calendar\//, { timeout: 5000 });
    // Meal 42's tile: "Dinner\n3 attending".
    const mealEvent = page.locator("text=3 attending");
    await expect(mealEvent).toBeVisible({ timeout: 5000 });

    // Back into the meal, the same way production does it: the calendar
    // event carries url "/meals/42/edit" and clicking it navigates there.
    await mealEvent.click();
    await expect(page).toHaveURL(/\/meals\/42\/edit/, { timeout: 5000 });

    // The meal page renders again — no error boundary, no page errors.
    await expect(janeCell).toBeVisible({ timeout: 10000 });
    await expect(
      page.locator("text=Something went wrong with Comeals."),
    ).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  // The same bug family as the crash above, one window earlier.
  // Switching meal → meal used to keep the OLD meal's rows on screen
  // until the new meal's data arrived. On a slow backend that window is
  // long and the rows were editable — and a bill edit made in it was
  // sent to the NEW meal's bills endpoint carrying the OLD meal's cook
  // list, which the server treats as the complete list for that meal.
  // The rows must leave with their meal, and the menu must freeze while
  // the next meal loads.
  test("switching meals on a slow backend leaves nothing stale to edit", async ({
    page,
  }) => {
    // Meal 43 answers slowly, with its own distinct people.
    const meal43 = JSON.parse(JSON.stringify(mealFixture));
    meal43.id = 43;
    meal43.prev_id = 42;
    meal43.next_id = 44;
    meal43.residents = [
      {
        id: 4,
        meal_id: 43,
        name: "Zed Zebra",
        attending: false,
        attending_at: null,
        late: false,
        vegetarian: false,
        can_cook: true,
        active: true,
      },
    ];
    meal43.guests = [];
    meal43.bills = [];
    await page.route("**/api/v1/meals/43/cooks*", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal43),
      });
    });

    const billsPatchesTo43 = [];
    page.on("request", (request) => {
      if (
        request.method() === "PATCH" &&
        request.url().includes("/meals/43/bills")
      ) {
        billsPatchesTo43.push(request.postData());
      }
    });

    await page.goto("/meals/42/edit/");
    await expect(
      page.getByRole("textbox", { name: "Set meal cost for Jane Smith" }),
    ).toHaveValue("25.50");

    await page.locator("svg.icon-chevron-right").first().click();
    await expect(page).toHaveURL(/\/meals\/43\/edit/);

    // Inside the load window: the old meal's rows are gone and the menu
    // is frozen. The window is 2s; each check must settle well before
    // the load lands — a longer timeout could let the loaded state mask
    // a stale-row bug (the loaded meal also has blank cost inputs).
    await expect(
      page.getByRole("cell", { name: "A - Jane Smith", exact: true }),
    ).toHaveCount(0, { timeout: 900 });
    await expect(page.getByLabel("Set meal cost")).toHaveCount(0, {
      timeout: 900,
    });
    await expect(page.getByLabel("Enter meal description")).toBeDisabled({
      timeout: 900,
    });

    // The slow load lands: meal 43's own rows appear, editing unfreezes.
    await expect(
      page.getByRole("cell", { name: "Zed Zebra", exact: true }),
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel("Enter meal description")).toBeEnabled();

    // And nothing was ever saved onto meal 43's bills.
    expect(billsPatchesTo43).toEqual([]);
  });

  // Menu text typed just before a meal switch used to follow the
  // switch: the textarea's 500ms debounce fired after store.meal had
  // moved on, so the text saved onto the NEW meal and replaced that
  // meal's real menu, with no message on the page (verified by probe,
  // 2026-07-22). The text must save to the meal it was typed on.
  test("menu text typed just before a meal switch saves to the meal it was typed on", async ({
    page,
  }) => {
    const meal43 = JSON.parse(JSON.stringify(mealFixture));
    meal43.id = 43;
    meal43.prev_id = 42;
    meal43.next_id = 44;
    meal43.description = "Meal 43's real menu";
    await page.route("**/api/v1/meals/43/cooks*", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal43),
      });
    });

    const descriptionPatches = [];
    page.on("request", (request) => {
      if (
        request.method() === "PATCH" &&
        request.url().includes("/description")
      ) {
        descriptionPatches.push({
          url: request.url(),
          body: request.postData(),
        });
      }
    });

    await page.goto("/meals/42/edit/");
    const menuBox = page.getByLabel("Enter meal description");
    await expect(menuBox).toHaveValue("Pasta night with garlic bread");

    // Type, then switch meals before the 500ms debounce fires.
    await menuBox.fill("Tacos");
    await page.locator("svg.icon-chevron-right").first().click();
    await expect(page).toHaveURL(/\/meals\/43\/edit/);

    // The slow load lands and meal 43 shows its own menu — not the text
    // typed on meal 42.
    await expect(page.getByLabel("Enter meal description")).toHaveValue(
      "Meal 43's real menu",
      { timeout: 10000 },
    );

    // The typed text saved to meal 42, and meal 43 was never written.
    const to42 = descriptionPatches.filter((p) => p.url.includes("/meals/42/"));
    const to43 = descriptionPatches.filter((p) => p.url.includes("/meals/43/"));
    expect(to42.length).toBe(1);
    expect(JSON.parse(to42[0].body).description).toBe("Tacos");
    expect(to43).toEqual([]);
  });

  test("a URL without a trailing slash redirects to the slashed URL", async ({
    page,
  }) => {
    // The TrailingSlash component adds the slash on every navigation.
    // The calendar relies on it: opening a modal pushes a URL built by
    // string concatenation, which has no trailing slash.
    await page.goto("/meals/42/edit");
    await expect(page).toHaveURL(/\/meals\/42\/edit\/$/, { timeout: 10000 });

    // The meal page rendered after the redirect
    await expect(page.locator("svg.icon-chevron-right").first()).toBeVisible({
      timeout: 10000,
    });
  });

  test("a history deep link opens the modal on a fresh page load", async ({
    page,
  }) => {
    // The address the history button makes (button_bar.jsx), opened by
    // a full page load, not by moving inside the app like the test above.
    await page.goto("/meals/42/edit/history/");
    await page.waitForLoadState("networkidle");

    await expect(page.locator(".ReactModal__Content--after-open")).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page.getByRole("cell", { name: "Jane added", exact: true }),
    ).toBeVisible({ timeout: 5000 });
  });
});

test.describe("Page titles", () => {
  test("sets a title for every example address in routes.json and for page not found", async ({
    page,
    context,
  }) => {
    const expectedByExample = {
      "/": { signedIn: false, title: "Sign in - Comeals" },
      "/reset-password": {
        signedIn: false,
        url: "/reset-password#token=test-token",
        title: "Reset password - Comeals",
      },
      "/confirm-email": {
        signedIn: false,
        url: "/confirm-email#token=test-token",
        holdEmailConfirm: true,
        title: "Confirm email - Comeals",
      },
      "/calendar/all/2026-11-01": {
        signedIn: true,
        title: "November 2026 - Calendar - Comeals",
      },
      "/calendar/all/2026-11-01/events/new": {
        signedIn: true,
        title: "New Event - November 2026 - Calendar - Comeals",
      },
      "/calendar/all/2026-11-01/rotations/show/1": {
        signedIn: true,
        title: "Rotation 1 - November 2026 - Calendar - Comeals",
      },
      "/meals/1/edit": {
        signedIn: true,
        title: "Dinner Thu, Jan 15th - Comeals",
      },
      "/meals/1/edit/history": {
        signedIn: true,
        title: "Meal History - Dinner Thu, Jan 15th - Comeals",
      },
    };

    const allExamples = Object.values(routesConfig.pages).flatMap(
      (entry) => entry.examples,
    );
    expect(Object.keys(expectedByExample).sort()).toEqual(allExamples.sort());

    await stubPusher(page);
    await disableIdleTimer(page);
    await mockApi(page);

    for (const [example, spec] of Object.entries(expectedByExample)) {
      if (spec.signedIn) continue;
      if (spec.holdEmailConfirm) {
        await page.route("**/api/v1/profile/email-confirm", () => {});
      }
      await page.goto(spec.url || example);
      await expect(page).toHaveTitle(spec.title);
    }

    await page.goto("/no-such-page/");
    await expect(page).toHaveTitle("Page not found - Comeals");

    await setupAuthenticatedPage(page, context, {
      mealData: { ...mealFixture, id: 1 },
    });
    for (const [example, spec] of Object.entries(expectedByExample)) {
      if (!spec.signedIn) continue;
      await page.goto(spec.url || example);
      await expect(page).toHaveTitle(spec.title);
    }
  });

  test("updates the title across all eight calendar dialogs, meal navigation, history, and Back", async ({
    page,
    context,
  }) => {
    await setupAuthenticatedPage(page, context);
    await page.route("**/api/v1/meals/43/cooks", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...mealFixture,
          id: 43,
          date: "2026-01-17",
          prev_id: 42,
          next_id: 44,
        }),
      }),
    );
    await page.route("**/api/v1/meals/41/cooks", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...mealFixture,
          id: 41,
          date: "2026-01-13",
          prev_id: 40,
          next_id: 42,
        }),
      }),
    );

    await page.goto("/calendar/all/2026-01-15/");
    await expect(page).toHaveTitle("January 2026 - Calendar - Comeals");

    // Moving to the next and earlier months updates the title, and a form
    // opened in another month carries that month.
    await page.getByRole("button", { name: "Goto Next Month" }).click();
    await expect(page).toHaveTitle("February 2026 - Calendar - Comeals");
    await page.getByRole("button", { name: "Event", exact: true }).click();
    await expect(page).toHaveTitle(
      "New Event - February 2026 - Calendar - Comeals",
    );
    await page.goBack();
    await expect(page).toHaveTitle("February 2026 - Calendar - Comeals");
    await page.getByRole("button", { name: "Goto Last Month" }).click();
    await expect(page).toHaveTitle("January 2026 - Calendar - Comeals");

    // All eight calendar dialogs, including rotation while loading and
    // once loaded.
    const calendarDialogs = [
      ["events/new", "New Event - January 2026 - Calendar - Comeals"],
      ["events/edit/70", "Edit Event - January 2026 - Calendar - Comeals"],
      [
        "common-house-reservations/new",
        "New Common House Reservation - January 2026 - Calendar - Comeals",
      ],
      [
        "common-house-reservations/edit/50",
        "Edit Common House Reservation - January 2026 - Calendar - Comeals",
      ],
      [
        "guest-room-reservations/new",
        "New Guest Room Reservation - January 2026 - Calendar - Comeals",
      ],
      [
        "guest-room-reservations/edit/60",
        "Edit Guest Room Reservation - January 2026 - Calendar - Comeals",
      ],
      ["profile/edit", "Your Profile - January 2026 - Calendar - Comeals"],
    ];
    for (const [subpath, expectedTitle] of calendarDialogs) {
      await page.goto(`/calendar/all/2026-01-15/${subpath}/`);
      await expect(page).toHaveTitle(expectedTitle);
    }

    // Hold rotation response briefly to check the loading title, then release.
    let releaseRotation;
    const rotationHeld = new Promise((resolve) => {
      releaseRotation = resolve;
    });
    await page.route("**/api/v1/rotations/10", async (route) => {
      await rotationHeld;
      await route.fallback();
    });
    await page.goto("/calendar/all/2026-02-15/rotations/show/10/");
    await expect(page).toHaveTitle(
      "Rotation - February 2026 - Calendar - Comeals",
    );
    releaseRotation();
    await expect(page).toHaveTitle(
      "Rotation 1 - February 2026 - Calendar - Comeals",
    );

    // Open a form by clicking, then press Back to return to Calendar.
    await page.goto("/calendar/all/2026-01-15/");
    await expect(page).toHaveTitle("January 2026 - Calendar - Comeals");
    await page.getByRole("button", { name: "Event", exact: true }).click();
    await expect(page).toHaveTitle(
      "New Event - January 2026 - Calendar - Comeals",
    );
    await page.goBack();
    await expect(page).toHaveTitle("January 2026 - Calendar - Comeals");

    // Move to a meal, open and close Meal History, step to next and
    // earlier meals, and press Back.
    await page.locator("text=3 attending").click();
    await expect(page).toHaveTitle("Dinner Thu, Jan 15th - Comeals");

    await page.getByRole("button", { name: "history" }).click();
    await expect(page).toHaveTitle(
      "Meal History - Dinner Thu, Jan 15th - Comeals",
    );
    await page.keyboard.press("Escape");
    await expect(page).toHaveTitle("Dinner Thu, Jan 15th - Comeals");

    await page.getByRole("button", { name: "Next meal" }).click();
    await expect(page).toHaveTitle("Dinner Sat, Jan 17th - Comeals");

    await page.getByRole("button", { name: "Previous meal" }).click();
    await expect(page).toHaveTitle("Dinner Thu, Jan 15th - Comeals");

    await page.getByRole("button", { name: "Previous meal" }).click();
    await expect(page).toHaveTitle("Dinner Tue, Jan 13th - Comeals");

    await page.goBack();
    await expect(page).toHaveTitle("Dinner Thu, Jan 15th - Comeals");
  });

  test("calendar title shows the route month in far-west and far-east browser time zones", async ({
    browser,
  }, testInfo) => {
    for (const timezoneId of ["Pacific/Pago_Pago", "Pacific/Kiritimati"]) {
      const ctx = await browser.newContext({
        timezoneId,
        ...(testInfo.project.use.userAgent
          ? { userAgent: testInfo.project.use.userAgent }
          : {}),
      });
      const tzPage = await ctx.newPage();
      try {
        await setupAuthenticatedPage(tzPage, ctx);
        await tzPage.goto("/calendar/all/2026-01-31/");
        await expect(tzPage).toHaveTitle("January 2026 - Calendar - Comeals");
        await expect(tzPage.getByRole("heading", { level: 1 })).toHaveText(
          "January 2026",
        );
        await tzPage.goto("/calendar/all/2026-02-01/");
        await expect(tzPage).toHaveTitle("February 2026 - Calendar - Comeals");
        await expect(tzPage.getByRole("heading", { level: 1 })).toHaveText(
          "February 2026",
        );
      } finally {
        await ctx.close();
      }
    }
  });
});
