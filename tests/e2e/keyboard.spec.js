// Keyboard use (challenge 32). Everything a mouse can do on these
// screens must work with Tab, Enter, Space and Escape alone, and the
// control that has the focus must show a ring.
const {
  test,
  expect,
  httpFailurePattern,
  combinePatterns,
} = require("../helpers/test");
const {
  FROZEN_NOW,
  rails500,
  setupAuthenticatedPage,
  stubPusher,
  disableIdleTimer,
  mockApi,
} = require("../helpers/setup");
const {
  expectAccessible,
  nextKey,
  stopTransitions,
  walkWithTab,
  missedByTab,
} = require("../helpers/accessibility");

const mealFixture = require("../fixtures/meal.json");

const CALENDAR = "/calendar/all/2026-01-15/";

async function open(page, context, url, { signedIn = true, api = {} } = {}) {
  if (signedIn) {
    await setupAuthenticatedPage(page, context, api);
  } else {
    await stubPusher(page);
    await disableIdleTimer(page);
    await mockApi(page);
  }
  await page.clock.setFixedTime(FROZEN_NOW);
  await page.goto(url);
  await page.waitForLoadState("networkidle");
}

// Press Tab until `target` has the focus. Fails if the focus comes back
// to where it started first, which means Tab cannot reach the target.
async function tabTo(page, target) {
  await expect(target).toBeVisible();
  const handle = await target.elementHandle();
  const key = nextKey(page);
  for (let i = 0; i < 250; i++) {
    await page.keyboard.press(key);
    const there = await handle.evaluate(
      (el) => el === window.document.activeElement,
    );
    if (there) return;
  }
  throw new Error("Tab never reached the element");
}

function prevKey(page) {
  return page.context().browser().browserType().name() === "webkit"
    ? "Alt+Shift+Tab"
    : "Shift+Tab";
}

function mealWithAllFourConfirms() {
  return {
    ...mealFixture,
    residents: [
      ...mealFixture.residents,
      {
        id: 4,
        meal_id: 42,
        name: "D - Carol Davis",
        unit_id: 4,
        attending: false,
        late: false,
        vegetarian: false,
        can_cook: true,
        active: false,
        attendance_version: 1,
      },
    ],
    bills: [
      ...mealFixture.bills,
      {
        id: 202,
        resident_id: 2,
        meal_id: 42,
        amount: null,
        no_cost: false,
        updated_at: "2026-01-14T19:00:00Z",
      },
      {
        id: 203,
        resident_id: 4,
        meal_id: 42,
        amount: "10.00",
        no_cost: false,
        updated_at: "2026-01-14T19:00:00Z",
      },
    ],
  };
}

// Holds matching requests until release() is called so a test can inspect
// the page while the save waits, then lets the next handler answer.
function makeRequestGate(page, urlPattern, onRequest) {
  let count = 0;
  let pendingRelease = null;
  let waitResolve = null;
  let waitPromise = new Promise((resolve) => {
    waitResolve = resolve;
  });

  const ready = page.route(urlPattern, async (route) => {
    count += 1;
    const req = route.request();
    const resolveStarted = waitResolve;
    const held = new Promise((resolve) => {
      pendingRelease = resolve;
    });
    resolveStarted();
    await held;
    waitPromise = new Promise((resolve) => {
      waitResolve = resolve;
    });
    if (onRequest) {
      await onRequest(route, req);
    } else {
      await route.fallback();
    }
  });

  return {
    ready,
    get count() {
      return count;
    },
    waitForStart: () => waitPromise,
    release: () => {
      const fn = pendingRelease;
      pendingRelease = null;
      fn();
    },
  };
}

test.describe("Keyboard only", () => {
  test("signs a resident up for dinner", async ({ page, context }) => {
    await open(page, context, "/meals/42/edit/");
    const bob = page.getByRole("button", {
      name: "B - Bob Johnson",
      exact: true,
    });
    await expect(bob).toHaveAttribute("aria-pressed", "false");
    await tabTo(page, bob);
    await page.keyboard.press("Enter");
    await expect(bob).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByRole("cell", { name: "B - Bob Johnson", exact: true }),
    ).toHaveClass(/background-green/);
  });

  test("adds a guest, and the focus goes back to + Guest", async ({
    page,
    context,
  }) => {
    await open(page, context, "/meals/42/edit/");
    const add = page.getByRole("button", {
      name: "Add Guest of B - Bob Johnson",
    });
    await tabTo(page, add);
    await page.keyboard.press("Enter");
    await expect(add).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press(nextKey(page));
    await page.keyboard.press(nextKey(page));
    const veg = page.getByRole("button", {
      name: "Add a vegetarian guest of B - Bob Johnson",
    });
    await expect(veg).toBeFocused();
    await page.keyboard.press("Enter");
    const bobRow = page
      .getByRole("cell", { name: "B - Bob Johnson", exact: true })
      .locator("xpath=ancestor::tr");
    await expect(
      bobRow.locator(".badge").getByRole("img", { name: "vegetarian guest" }),
    ).toHaveCount(1);
    await expect(add).toBeFocused();
  });

  test("Escape closes the guest menu and keeps the focus on + Guest", async ({
    page,
    context,
  }) => {
    await open(page, context, "/meals/42/edit/");
    const add = page.getByRole("button", {
      name: "Add Guest of B - Bob Johnson",
    });
    await tabTo(page, add);
    await page.keyboard.press("Enter");
    await page.keyboard.press(nextKey(page));
    await page.keyboard.press("Escape");
    await expect(add).toHaveAttribute("aria-expanded", "false");
    await expect(add).toBeFocused();
  });

  test("Tab out of the guest menu closes it", async ({ page, context }) => {
    await open(page, context, "/meals/42/edit/");
    const add = page.getByRole("button", {
      name: "Add Guest of B - Bob Johnson",
    });
    await tabTo(page, add);
    await page.keyboard.press("Enter");
    // + Guest, the two menu items, then the next control.
    await page.keyboard.press(nextKey(page));
    await page.keyboard.press(nextKey(page));
    await page.keyboard.press(nextKey(page));
    await expect(add).toHaveAttribute("aria-expanded", "false");
  });

  test("opens a dinner from the calendar", async ({ page, context }) => {
    await open(page, context, CALENDAR);
    const dinner = page.locator(".rbc-event a[href^='/meals/']").first();
    const href = await dinner.getAttribute("href");
    await tabTo(page, dinner);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${href}/?$`));
  });

  test("a closed form gives the focus back to the button that opened it", async ({
    page,
    context,
  }) => {
    await open(page, context, CALENDAR);
    const opener = page.getByRole("button", { name: "Event", exact: true });
    await tabTo(page, opener);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test("a closed entry gives the focus back to the entry", async ({
    page,
    context,
  }) => {
    await open(page, context, CALENDAR);
    const entry = page.locator(".rbc-event a[href*='/events/edit/']").first();
    await tabTo(page, entry);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(entry).toBeFocused();
  });

  test("creates a new event and picks its day with the keyboard alone", async ({
    page,
    context,
  }) => {
    let created = null;
    await open(page, context, CALENDAR);
    await page.route("**/api/v1/events", async (route) => {
      if (route.request().method() === "POST") {
        created = route.request().postDataJSON();
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ id: 99, ...created }),
        });
      } else {
        await route.fallback();
      }
    });

    const opener = page.getByRole("button", { name: "Event", exact: true });
    await tabTo(page, opener);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Unchanged form: Escape closes only the day picker, not the form.
    const dayField = dialog.getByLabel("Day", { exact: true });
    await tabTo(page, dayField);
    await page.keyboard.press("ArrowDown");
    await expect(dialog.getByRole("grid")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("grid")).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(dayField).toBeFocused();

    // Enter on the Day field opens the picker, focuses today with a
    // visible focus ring and no red shadow, and never submits the form.
    const titleField = dialog.getByLabel("Title");
    await tabTo(page, titleField);
    await page.keyboard.type("Board Games");
    await tabTo(page, dayField);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("grid")).toBeVisible();
    expect(created).toBeNull();
    const todayBtn = dialog.getByRole("button", {
      name: /Today, Thursday, January 15, 2026/,
    });
    await expect(todayBtn).toBeFocused();
    const focusedDayCue = await todayBtn.evaluate((el) => {
      const s = window.getComputedStyle(el);
      return {
        outlineStyle: s.outlineStyle,
        outlineWidth: parseFloat(s.outlineWidth),
        boxShadow: s.boxShadow,
      };
    });
    expect(focusedDayCue.outlineStyle).toBe("solid");
    expect(focusedDayCue.outlineWidth).toBeGreaterThanOrEqual(3);
    expect(focusedDayCue.boxShadow).toBe("none");

    // Move to tomorrow (Jan 16) with ArrowRight and pick it with Enter.
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("grid")).toBeHidden();
    await expect(dayField).toHaveValue("01/16/2026");
    await expect(dayField).toBeFocused();

    // Opening again focuses the chosen day (Jan 16). Enter and Space on
    // the already-chosen day close the picker, keep the day, and return
    // focus to the field.
    for (const confirmKey of ["Enter", " "]) {
      await page.keyboard.press("ArrowDown");
      await expect(dialog.getByRole("grid")).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: /January 16, 2026, selected/ }),
      ).toBeFocused();
      await page.keyboard.press(confirmKey);
      await expect(dialog.getByRole("grid")).toBeHidden();
      await expect(dayField).toHaveValue("01/16/2026");
      await expect(dayField).toBeFocused();
    }

    // Changed form: Escape inside the picker closes only the picker and
    // does not open the discard dialog.
    await page.keyboard.press(" ");
    await expect(dialog.getByRole("grid")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("grid")).toBeHidden();
    await expect(page.getByText("Discard your changes?")).toBeHidden();
    await expect(dayField).toBeFocused();

    // Tabbing out of the picker closes it.
    await page.keyboard.press("ArrowDown");
    await expect(dialog.getByRole("grid")).toBeVisible();
    const startTime = dialog.getByLabel("Start Time");
    await tabTo(page, startTime);
    await expect(dialog.getByRole("grid")).toBeHidden();

    // Check All Day and submit with Enter on Create.
    const allDay = dialog.getByLabel("All Day");
    await tabTo(page, allDay);
    await page.keyboard.press(" ");
    const createBtn = dialog.getByRole("button", { name: "Create" });
    await tabTo(page, createBtn);
    await page.keyboard.press("Enter");

    await expect(dialog).toBeHidden();
    expect(created).not.toBeNull();
    expect(created.title).toBe("Board Games");
    expect(created.start_year).toBe(2026);
    expect(created.start_month).toBe(1);
    expect(created.start_day).toBe(16);
    expect(created.all_day).toBe(true);
  });

  test("No and Escape on a confirm bar return focus to the control that opened it", async ({
    page,
    context,
  }) => {
    await open(page, context, "/meals/42/edit/");
    const cancelBtn = page.getByRole("button", { name: "Cancel this dinner" });
    await tabTo(page, cancelBtn);
    await page.keyboard.press("Enter");
    const noBtn = page.getByRole("button", { name: "No" });
    await expect(noBtn).toBeFocused();

    // Enter presses No and puts focus back on Cancel.
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(cancelBtn).toBeFocused();

    // Escape also closes the bar and puts focus back on Cancel.
    await page.keyboard.press("Enter");
    await expect(noBtn).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(cancelBtn).toBeFocused();
  });

  test("clicking No on a confirm bar returns focus to the opener in all four places, and clicking outside does not", async ({
    page,
    context,
  }) => {
    // Seed a meal with Jane (amount 25.50), Bob (blank amount so Close
    // Meal asks), and retired cook Carol (so clearing her cook menu asks).
    await open(page, context, "/meals/42/edit/", {
      api: {
        mealData: {
          ...mealFixture,
          residents: [
            ...mealFixture.residents,
            {
              id: 4,
              meal_id: 42,
              name: "D - Carol Davis",
              unit_id: 4,
              attending: false,
              late: false,
              vegetarian: false,
              can_cook: true,
              active: false,
              attendance_version: 1,
            },
          ],
          bills: [
            ...mealFixture.bills,
            {
              id: 202,
              resident_id: 2,
              meal_id: 42,
              amount: null,
              no_cost: false,
              updated_at: "2026-01-14T19:00:00Z",
            },
            {
              id: 203,
              resident_id: 4,
              meal_id: 42,
              amount: "10.00",
              no_cost: false,
              updated_at: "2026-01-14T19:00:00Z",
            },
          ],
        },
      },
    });

    // 1. Cancel button.
    const cancelBtn = page.getByRole("button", { name: "Cancel this dinner" });
    await cancelBtn.click();
    await expect(
      page.getByRole("alertdialog").getByRole("button", { name: "No" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "No" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(cancelBtn).toBeFocused();

    // 2. Open / Close Meal button (Bob's cost is blank).
    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    await closeBtn.click();
    await expect(
      page.getByRole("alertdialog").getByRole("button", { name: "No" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "No" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(closeBtn).toBeFocused();

    // 3. No cost switch (Jane has $25.50).
    const noCostInput = page.getByLabel("No cost for Jane Smith");
    const noCostLabel = page.locator('label[for^="no_cost_switch-"]').first();
    await noCostLabel.click();
    await expect(
      page.getByRole("alertdialog").getByRole("button", { name: "No" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "No" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(noCostInput).toBeFocused();

    // 4. Cook menu removing a retired cook (Carol is row 3).
    const carolSelect = page
      .getByRole("combobox", { name: "Select meal cook" })
      .nth(2);
    await carolSelect.selectOption("");
    await expect(
      page.getByRole("alertdialog").getByRole("button", { name: "No" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "No" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(carolSelect).toBeFocused();

    // Clicking outside the confirm bar dismisses it without stealing
    // focus from the clicked control.
    await cancelBtn.click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    const menuInput = page.getByLabel("Enter meal description");
    await menuInput.click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(menuInput).toBeFocused();
    await expect(cancelBtn).not.toBeFocused();

    // Clicking the question text inside the bar keeps focus where it
    // was, and Escape still returns focus to the opener.
    await cancelBtn.click();
    const cancelBar = page.getByRole("alertdialog");
    await expect(cancelBar).toBeVisible();
    const cancelNo = cancelBar.getByRole("button", { name: "No" });
    await expect(cancelNo).toBeFocused();
    await cancelBar.locator(".confirm-bar-question").click();
    await expect(cancelNo).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(cancelBar).toBeHidden();
    await expect(cancelBtn).toBeFocused();

    // Clicking Yes during the 400ms arming delay leaves the bar open
    // and keeps focus where it was, and Escape returns focus to the switch.
    await page.clock.pauseAt(FROZEN_NOW);
    await noCostLabel.click();
    const noCostBar = page.getByRole("alertdialog");
    await expect(noCostBar).toBeVisible();
    const noCostNo = noCostBar.getByRole("button", { name: "No" });
    await expect(noCostNo).toBeFocused();
    await noCostBar.getByRole("button", { name: "Yes" }).click();
    await expect(noCostBar).toBeVisible();
    await expect(noCostNo).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(noCostBar).toBeHidden();
    await expect(noCostInput).toBeFocused();
    await page.clock.resume();

    // When focus is on body while the bar is open, Escape returns focus
    // to the opener; when focus is on another control, Escape leaves it there.
    await cancelBtn.click();
    await expect(cancelBar).toBeVisible();
    await page.evaluate(() => window.document.activeElement?.blur());
    await page.keyboard.press("Escape");
    await expect(cancelBar).toBeHidden();
    await expect(cancelBtn).toBeFocused();

    await cancelBtn.click();
    await expect(cancelBar).toBeVisible();
    await menuInput.focus();
    await page.keyboard.press("Escape");
    await expect(cancelBar).toBeHidden();
    await expect(menuInput).toBeFocused();
  });

  test("pressing Yes on a confirm bar keeps focus on the opener during and after the save in all four places", async ({
    page,
    context,
  }) => {
    const { mealState } = await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    const closedGate = makeRequestGate(page, "**/api/v1/meals/42/closed*");
    const billsGate = makeRequestGate(page, "**/api/v1/meals/42/bills*");
    const cancelledGate = makeRequestGate(
      page,
      "**/api/v1/meals/42/cancelled*",
      async (route, request) => {
        const payload = request.postDataJSON();
        mealState.cancelled = payload.cancelled;
        await route.fulfill({ status: 200, body: "{}" });
      },
    );
    await Promise.all([closedGate.ready, billsGate.ready, cancelledGate.ready]);

    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await stopTransitions(page);

    const readButtonStyle = (btn) =>
      btn.evaluate((el) => {
        const s = window.getComputedStyle(el);
        return {
          cursor: s.cursor,
          opacity: parseFloat(s.opacity),
          boxShadow: s.boxShadow,
          textDecorationLine: s.textDecorationLine,
          backgroundColor: s.backgroundColor,
        };
      });

    const recordNextFocusIn = (locator) =>
      locator.evaluate((el) => {
        window.__r5FocusIn = [];
        el.addEventListener(
          "focusin",
          () => {
            const entry = {
              ariaDisabled: el.getAttribute("aria-disabled"),
              barPresent: Boolean(
                window.document.querySelector('[role="alertdialog"]'),
              ),
            };
            if ("checked" in el) entry.checked = el.checked;
            if (el.tagName === "SELECT") entry.value = el.value;
            window.__r5FocusIn.push(entry);
          },
          { once: true },
        );
      });

    // 1. Open / Close Meal button (Bob's cost is blank).
    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    const closeUnlocked = await readButtonStyle(closeBtn);
    expect(closeUnlocked.opacity).toBeCloseTo(1, 2);

    await tabTo(page, closeBtn);
    await page.keyboard.press("Enter");
    const bar = page.getByRole("alertdialog");
    await expect(bar.getByRole("button", { name: "No" })).toBeFocused();
    await page.keyboard.press(prevKey(page));
    await expect(bar.getByRole("button", { name: "Yes" })).toBeFocused();
    await recordNextFocusIn(closeBtn);
    await page.keyboard.press("Enter");
    await closedGate.waitForStart();

    expect(await page.evaluate(() => window.__r5FocusIn)).toEqual([
      { ariaDisabled: "true", barPresent: false },
    ]);

    await expect(bar).toBeHidden();
    await expect(closeBtn).toBeFocused();
    await expect(closeBtn).toHaveAttribute("aria-disabled", "true");
    await expect(closeBtn).not.toHaveAttribute("disabled");
    await expect(closeBtn).toMatchAriaSnapshot(
      '- button "Open / Close Meal" [disabled]',
    );
    const closeWaiting = await readButtonStyle(closeBtn);
    expect(closeWaiting.cursor).toBe("not-allowed");
    expect(closeWaiting.opacity).toBeCloseTo(0.5, 2);
    expect(closeWaiting.boxShadow).toBe("none");

    // Pressing Enter on the waiting button sends nothing and opens no bar.
    await page.keyboard.press("Enter");
    await expect(bar).toBeHidden();
    expect(closedGate.count).toBe(1);

    const afterCloseRefetch = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    closedGate.release();
    await afterCloseRefetch;
    await expect(closeBtn).not.toHaveAttribute("aria-disabled");
    await expect(closeBtn).toBeFocused();

    // 2. No cost switch (Jane has $25.50).
    const noCostInput = page.getByLabel("No cost for Jane Smith");
    await tabTo(page, noCostInput);
    await page.keyboard.press(" ");
    await expect(bar.getByRole("button", { name: "No" })).toBeFocused();
    await page.keyboard.press(prevKey(page));
    await expect(bar.getByRole("button", { name: "Yes" })).toBeFocused();
    await page.clock.fastForward(450);
    await recordNextFocusIn(noCostInput);
    await page.keyboard.press("Enter");

    await expect(bar).toBeHidden();
    await expect(noCostInput).toBeFocused();
    // CooksBox waits 2 seconds before sending the bill save (BILL_ROW_SAVE_WAIT_MS),
    // so aria-disabled is still null at focusin, while checked is already true.
    expect(await page.evaluate(() => window.__r5FocusIn)).toEqual([
      { ariaDisabled: null, checked: true, barPresent: false },
    ]);
    await page.clock.fastForward(2100);
    await billsGate.waitForStart();
    await expect(noCostInput).toBeFocused();
    await expect(noCostInput).toHaveAttribute("aria-disabled", "true");
    await expect(noCostInput).not.toHaveAttribute("disabled");
    billsGate.release();
    await expect(noCostInput).not.toHaveAttribute("aria-disabled");
    await expect(noCostInput).toBeFocused();

    // 3. Cook menu removing retired cook Carol (row 3).
    const carolSelect = page
      .getByRole("combobox", { name: "Select meal cook" })
      .nth(2);
    await tabTo(page, carolSelect);
    await carolSelect.selectOption("");
    await expect(bar.getByRole("button", { name: "No" })).toBeFocused();
    await page.keyboard.press(prevKey(page));
    await expect(bar.getByRole("button", { name: "Yes" })).toBeFocused();
    await page.clock.fastForward(450);
    await recordNextFocusIn(carolSelect);
    await page.keyboard.press("Enter");

    await expect(bar).toBeHidden();
    await expect(carolSelect).toBeFocused();
    // Same 2-second wait before saving: value is already "" at focusin.
    expect(await page.evaluate(() => window.__r5FocusIn)).toEqual([
      { ariaDisabled: null, value: "", barPresent: false },
    ]);
    await page.clock.fastForward(2100);
    await billsGate.waitForStart();
    await expect(carolSelect).toBeFocused();
    await expect(carolSelect).toHaveAttribute("aria-disabled", "true");
    await expect(carolSelect).not.toHaveAttribute("disabled");
    billsGate.release();
    await expect(carolSelect).not.toHaveAttribute("aria-disabled");
    await expect(carolSelect).toBeFocused();

    // 4. Cancel button: after the reload the same button says Restore and
    // keeps focus.
    const cancelBtn = page.getByRole("button", { name: "Cancel this dinner" });
    await tabTo(page, cancelBtn);
    await page.keyboard.press("Enter");
    await expect(bar.getByRole("button", { name: "No" })).toBeFocused();
    await page.keyboard.press(prevKey(page));
    await expect(bar.getByRole("button", { name: "Yes" })).toBeFocused();
    await recordNextFocusIn(cancelBtn);
    await page.keyboard.press("Enter");
    await cancelledGate.waitForStart();

    expect(await page.evaluate(() => window.__r5FocusIn)).toEqual([
      { ariaDisabled: "true", barPresent: false },
    ]);

    await expect(bar).toBeHidden();
    await expect(cancelBtn).toBeFocused();
    await expect(cancelBtn).toHaveAttribute("aria-disabled", "true");
    await expect(cancelBtn).not.toHaveAttribute("disabled");
    await expect(cancelBtn).toMatchAriaSnapshot(
      '- button "Cancel this dinner" [disabled]',
    );
    const cancelWaiting = await readButtonStyle(cancelBtn);
    expect(cancelWaiting.cursor).toBe("not-allowed");
    expect(cancelWaiting.opacity).toBeCloseTo(0.5, 2);
    expect(cancelWaiting.textDecorationLine).toBe("none");
    expect(cancelWaiting.backgroundColor).toBe("rgba(0, 0, 0, 0)");

    await page.keyboard.press("Enter");
    await expect(bar).toBeHidden();
    expect(cancelledGate.count).toBe(1);

    const afterCancelRefetch = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    cancelledGate.release();
    await afterCancelRefetch;
    const restoreBtn = page.getByRole("button", {
      name: "Restore this dinner",
    });
    await expect(restoreBtn).toHaveText("Restore");
    await expect(restoreBtn).not.toHaveAttribute("aria-disabled");
    await expect(restoreBtn).toBeFocused();
  });

  test("clicking Yes on a confirm bar keeps focus on the opener in all four places, and moving focus during a save keeps it there", async ({
    page,
    context,
  }) => {
    const { mealState } = await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    const closedGate = makeRequestGate(page, "**/api/v1/meals/42/closed*");
    const billsGate = makeRequestGate(page, "**/api/v1/meals/42/bills*");
    const cancelledGate = makeRequestGate(
      page,
      "**/api/v1/meals/42/cancelled*",
      async (route, request) => {
        const payload = request.postDataJSON();
        mealState.cancelled = payload.cancelled;
        await route.fulfill({ status: 200, body: "{}" });
      },
    );
    await Promise.all([closedGate.ready, billsGate.ready, cancelledGate.ready]);

    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    const bar = page.getByRole("alertdialog");

    // 1. Open / Close Meal (mouse click on Yes).
    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    await closeBtn.click();
    await bar.getByRole("button", { name: "Yes" }).click();
    await closedGate.waitForStart();
    await expect(closeBtn).toBeFocused();
    await expect(closeBtn).toHaveAttribute("aria-disabled", "true");
    const afterClose = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    closedGate.release();
    await afterClose;
    await expect(closeBtn).toBeFocused();

    // 2. No cost switch (mouse click on Yes).
    const noCostInput = page.getByLabel("No cost for Jane Smith");
    const noCostLabel = page.locator('label[for^="no_cost_switch-"]').first();
    await noCostLabel.click();
    await page.clock.fastForward(450);
    await bar.getByRole("button", { name: "Yes" }).click();
    await expect(noCostInput).toBeFocused();
    await page.clock.fastForward(2100);
    await billsGate.waitForStart();
    await expect(noCostInput).toBeFocused();
    billsGate.release();
    await expect(noCostInput).not.toHaveAttribute("aria-disabled");
    await expect(noCostInput).toBeFocused();

    // 3. Cook menu removing retired cook Carol (mouse click on Yes).
    const carolSelect = page
      .getByRole("combobox", { name: "Select meal cook" })
      .nth(2);
    await carolSelect.selectOption("");
    await page.clock.fastForward(450);
    await bar.getByRole("button", { name: "Yes" }).click();
    await expect(carolSelect).toBeFocused();
    await page.clock.fastForward(2100);
    await billsGate.waitForStart();
    await expect(carolSelect).toBeFocused();
    billsGate.release();
    await expect(carolSelect).not.toHaveAttribute("aria-disabled");
    await expect(carolSelect).toBeFocused();

    // 4. Cancel button (mouse click on Yes): stays focused and becomes Restore.
    const cancelBtn = page.getByRole("button", { name: "Cancel this dinner" });
    await cancelBtn.click();
    await bar.getByRole("button", { name: "Yes" }).click();
    await cancelledGate.waitForStart();
    await expect(cancelBtn).toBeFocused();
    const afterCancel = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    cancelledGate.release();
    await afterCancel;
    const restoreBtn = page.getByRole("button", {
      name: "Restore this dinner",
    });
    await expect(restoreBtn).toBeFocused();

    // Moving focus elsewhere while a Restore save waits keeps focus there.
    const calendarBtn = page.getByRole("button", { name: "Calendar" });
    await restoreBtn.click();
    await bar.getByRole("button", { name: "Yes" }).click();
    await cancelledGate.waitForStart();
    await expect(restoreBtn).toBeFocused();
    await tabTo(page, calendarBtn);
    await expect(calendarBtn).toBeFocused();
    const afterRestore = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    cancelledGate.release();
    await afterRestore;
    await expect(calendarBtn).toBeFocused();
  });

  test.describe("confirm bar save errors", () => {
    test.use({
      allowedConsoleErrors: combinePatterns(
        httpFailurePattern,
        /Bad response from server/,
        /Error: no response received from server/,
        /Bills save refused for test\./,
      ),
    });

    test("a failed save after Yes keeps focus on the opener and shows the error message", async ({
      page,
      context,
    }) => {
      await setupAuthenticatedPage(page, context, {
        mealData: mealWithAllFourConfirms(),
      });
      await page.route("**/api/v1/meals/42/cancelled*", (route) =>
        route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({
            message:
              "A cook spent money on this dinner, so it can't be cancelled.",
          }),
        }),
      );
      await page.route("**/api/v1/meals/42/closed*", (route) =>
        rails500(route),
      );

      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      // 422 on Cancel: focus stays on Cancel and the error message shows.
      const cancelBtn = page.getByRole("button", {
        name: "Cancel this dinner",
      });
      const afterCancelFail = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks"),
      );
      await tabTo(page, cancelBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await afterCancelFail;

      await expect(page.locator(".toast--error").first()).toContainText(
        "A cook spent money on this dinner, so it can't be cancelled.",
      );
      await expect(cancelBtn).not.toHaveAttribute("aria-disabled");
      await expect(cancelBtn).toBeFocused();

      // 500 on Open / Close Meal: focus stays on Close and the error shows.
      const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
      const afterCloseFail = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks"),
      );
      await tabTo(page, closeBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await afterCloseFail;

      await expect(page.locator(".toast--error")).toHaveCount(2);
      await expect(closeBtn).not.toHaveAttribute("aria-disabled");
      await expect(closeBtn).toBeFocused();
    });

    test("Open/Close and Cancel/Restore stay waiting through the follow-up load, announce the result on success, and stop waiting with no announcement when the reload fails", async ({
      page,
      context,
    }) => {
      const { mealState } = await setupAuthenticatedPage(page, context, {
        mealData: mealWithAllFourConfirms(),
      });

      let holdReload = false;
      let reloadMode = "ok";
      let releaseReload;
      let markReloadStarted;
      let reloadStarted;
      const armReloadGate = (mode = "ok") => {
        holdReload = true;
        reloadMode = mode;
        reloadStarted = new Promise((resolve) => {
          markReloadStarted = resolve;
        });
      };

      await page.route("**/api/v1/meals/42/cooks*", async (route) => {
        if (route.request().method() !== "GET" || !holdReload) {
          return route.fallback();
        }
        holdReload = false;
        markReloadStarted();
        await new Promise((resolve) => {
          releaseReload = resolve;
        });
        if (reloadMode === "500") return rails500(route);
        if (reloadMode === "drop") return route.abort("failed");
        return route.fallback();
      });

      let closedPatches = 0;
      await page.route("**/api/v1/meals/42/closed*", async (route) => {
        closedPatches += 1;
        const body = route.request().postDataJSON();
        mealState.closed = body.closed;
        mealState.closed_at = body.closed ? "2026-01-15T12:00:00Z" : null;
        await route.fulfill({ status: 200, body: "{}" });
      });

      let cancelPatches = 0;
      await page.route("**/api/v1/meals/42/cancelled*", async (route) => {
        cancelPatches += 1;
        const body = route.request().postDataJSON();
        mealState.cancelled = body.cancelled;
        await route.fulfill({ status: 200, body: "{}" });
      });

      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      const status = page.getByRole("status");
      const bar = page.getByRole("alertdialog");
      const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
      const cancelBtn = page.getByRole("button", {
        name: "Cancel this dinner",
      });

      // 1. Close meal: hold follow-up GET /cooks. Button stays aria-disabled
      // and focused, ignores Enter/Space/click, then announces "Meal closed.".
      armReloadGate("ok");
      await tabTo(page, closeBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await reloadStarted;

      await expect(closeBtn).toHaveAttribute("aria-disabled", "true");
      await expect(closeBtn).toBeFocused();
      await expect(status).toHaveText("");
      await page.keyboard.press("Enter");
      await page.keyboard.press(" ");
      await expect(bar).toBeHidden();
      expect(closedPatches).toBe(1);

      releaseReload();
      await expect(closeBtn).not.toHaveAttribute("aria-disabled");
      await expect(closeBtn).toBeFocused();
      await expect(status).toHaveText("Meal closed.");
      await expect(status).toMatchAriaSnapshot("- status: Meal closed.");

      // 2. Reopen meal: announces "Meal open.".
      armReloadGate("ok");
      await page.keyboard.press("Enter");
      await reloadStarted;
      await expect(closeBtn).toHaveAttribute("aria-disabled", "true");
      await expect(closeBtn).toBeFocused();
      releaseReload();
      await expect(closeBtn).not.toHaveAttribute("aria-disabled");
      await expect(closeBtn).toBeFocused();
      await expect(status).toHaveText("Meal open.");
      await expect(status).toMatchAriaSnapshot("- status: Meal open.");

      // 3. Cancel dinner: hold follow-up GET /cooks. Button still says
      // Cancel with aria-disabled="true" and keeps focus; Enter and Space
      // open no confirm bar and send no second request; when reload ends,
      // button says Restore, clears aria-disabled, keeps focus, and announces
      // "Dinner cancelled.".
      armReloadGate("ok");
      await tabTo(page, cancelBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await reloadStarted;

      await expect(cancelBtn).toHaveAttribute("aria-disabled", "true");
      await expect(cancelBtn).toHaveText("Cancel");
      await expect(cancelBtn).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press(" ");
      await expect(bar).toBeHidden();
      expect(cancelPatches).toBe(1);

      releaseReload();
      const restoreBtn = page.getByRole("button", {
        name: "Restore this dinner",
      });
      await expect(restoreBtn).not.toHaveAttribute("aria-disabled");
      await expect(restoreBtn).toHaveText("Restore");
      await expect(restoreBtn).toBeFocused();
      await expect(status).toHaveText("Dinner cancelled.");
      await expect(status).toMatchAriaSnapshot("- status: Dinner cancelled.");

      // 4. Restore dinner: announces "Dinner restored.".
      armReloadGate("ok");
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await reloadStarted;
      await expect(restoreBtn).toHaveAttribute("aria-disabled", "true");
      await expect(restoreBtn).toBeFocused();
      releaseReload();
      await expect(cancelBtn).not.toHaveAttribute("aria-disabled");
      await expect(cancelBtn).toHaveText("Cancel");
      await expect(cancelBtn).toBeFocused();
      await expect(status).toHaveText("Dinner restored.");
      await expect(status).toMatchAriaSnapshot("- status: Dinner restored.");

      // 4b. A mouse click on either waiting button during the follow-up load
      // opens no confirm bar and sends no second request. (force: true sends
      // the click because Playwright treats aria-disabled="true" as disabled.)
      armReloadGate("ok");
      await closeBtn.click();
      await bar.getByRole("button", { name: "Yes" }).click();
      await reloadStarted;
      await expect(closeBtn).toHaveAttribute("aria-disabled", "true");
      await closeBtn.click({ force: true });
      await expect(bar).toBeHidden();
      expect(closedPatches).toBe(3);
      releaseReload();
      await expect(closeBtn).not.toHaveAttribute("aria-disabled");

      armReloadGate("ok");
      await cancelBtn.click();
      await bar.getByRole("button", { name: "Yes" }).click();
      await reloadStarted;
      await expect(cancelBtn).toHaveAttribute("aria-disabled", "true");
      await cancelBtn.click({ force: true });
      await expect(bar).toBeHidden();
      expect(cancelPatches).toBe(3);
      releaseReload();
      await expect(restoreBtn).not.toHaveAttribute("aria-disabled");

      // Restore before reopening because a cancelled dinner freezes Close.
      await restoreBtn.click();
      await bar.getByRole("button", { name: "Yes" }).click();
      await expect(cancelBtn).toBeVisible();
      await expect(cancelBtn).not.toHaveAttribute("aria-disabled");
      await closeBtn.click();
      await expect(closeBtn).not.toHaveAttribute("aria-disabled");

      // 5. Follow-up load fails with 500 on Close: wait ends, focus stays,
      // and no new status is announced.
      await page.clock.fastForward(5100);
      await expect(status).toHaveText("");
      armReloadGate("500");
      await tabTo(page, closeBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await reloadStarted;
      await expect(closeBtn).toHaveAttribute("aria-disabled", "true");
      await expect(closeBtn).toBeFocused();
      releaseReload();
      await expect(closeBtn).not.toHaveAttribute("aria-disabled");
      await expect(closeBtn).toBeFocused();
      await expect(status).toHaveText("");

      // 6. Follow-up load fails with a dropped connection on Cancel: wait
      // ends, focus stays, and no new status is announced.
      mealState.closed = false;
      mealState.cancelled = false;
      armReloadGate("drop");
      await tabTo(page, cancelBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await reloadStarted;
      await expect(cancelBtn).toHaveAttribute("aria-disabled", "true");
      await expect(cancelBtn).toBeFocused();
      releaseReload();
      await expect(cancelBtn).not.toHaveAttribute("aria-disabled");
      await expect(cancelBtn).toBeFocused();
      await expect(status).toHaveText("");
    });

    test("when the first follow-up load fails with 500, the retry load speaks the owed status words", async ({
      page,
      context,
    }) => {
      const { mealState } = await setupAuthenticatedPage(page, context, {
        mealData: mealWithAllFourConfirms(),
      });

      let failNextCooksGet = false;
      await page.route("**/api/v1/meals/42/cooks*", (route) => {
        if (route.request().method() === "GET" && failNextCooksGet) {
          failNextCooksGet = false;
          return rails500(route);
        }
        return route.fallback();
      });
      await page.route("**/api/v1/meals/42/closed*", async (route) => {
        const body = route.request().postDataJSON();
        mealState.closed = body.closed;
        mealState.closed_at = body.closed ? "2026-01-15T12:00:00Z" : null;
        await route.fulfill({ status: 200, body: "{}" });
      });
      await page.route("**/api/v1/meals/42/cancelled*", async (route) => {
        const body = route.request().postDataJSON();
        mealState.cancelled = body.cancelled;
        await route.fulfill({ status: 200, body: "{}" });
      });

      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      const status = page.getByRole("status");
      const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
      const cancelBtn = page.getByRole("button", {
        name: "Cancel this dinner",
      });

      // 1. Open / Close Meal: 200 PATCH, 500 first GET, 200 retry GET -> "Meal closed.".
      failNextCooksGet = true;
      await tabTo(page, closeBtn);
      const firstCloseGet = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks") &&
          res.status() === 500,
      );
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await firstCloseGet;

      await expect(closeBtn).not.toHaveAttribute("aria-disabled");
      await expect(closeBtn).toBeFocused();
      await expect(status).toHaveText("");

      const retryCloseGet = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks") &&
          res.status() === 200,
      );
      await page.clock.fastForward(5100);
      await retryCloseGet;
      await expect(status).toHaveText("Meal closed.");
      await expect(status).toMatchAriaSnapshot("- status: Meal closed.");

      // 2. Cancel: 200 PATCH, 500 first GET, 200 retry GET -> "Dinner cancelled.".
      await page.clock.fastForward(5100);
      await expect(status).toHaveText("");
      failNextCooksGet = true;
      await tabTo(page, cancelBtn);
      const firstCancelGet = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks") &&
          res.status() === 500,
      );
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");
      await firstCancelGet;

      await expect(cancelBtn).not.toHaveAttribute("aria-disabled");
      await expect(cancelBtn).toBeFocused();
      await expect(status).toHaveText("");

      const retryCancelGet = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks") &&
          res.status() === 200,
      );
      await page.clock.fastForward(5100);
      await retryCancelGet;
      await expect(status).toHaveText("Dinner cancelled.");
      await expect(status).toMatchAriaSnapshot("- status: Dinner cancelled.");
    });

    test("a failed bills save (422 or 500) after Yes on No cost or a cook menu shows the error and restores focus to that control", async ({
      page,
      context,
    }) => {
      await setupAuthenticatedPage(page, context, {
        mealData: mealWithAllFourConfirms(),
      });

      let billsFailure = "422";
      await page.route("**/api/v1/meals/42/bills*", (route) => {
        if (billsFailure === "500") return rails500(route);
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ message: "Bills save refused for test." }),
        });
      });

      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      const bar = page.getByRole("alertdialog");
      const noCost = () => page.getByLabel("No cost for Jane Smith");
      const carolMenu = () =>
        page.getByRole("combobox", { name: "Select meal cook" }).nth(2);

      const waitForReload = () =>
        page.waitForResponse(
          (res) =>
            res.request().method() === "GET" &&
            res.url().includes("/api/v1/meals/42/cooks"),
        );

      // 1. No cost switch, 422.
      billsFailure = "422";
      await tabTo(page, noCost());
      await page.keyboard.press(" ");
      await page.keyboard.press(prevKey(page));
      await page.clock.fastForward(450);
      await page.keyboard.press("Enter");
      await expect(bar).toBeHidden();
      await expect(noCost()).toBeFocused();
      let reload = waitForReload();
      await page.clock.fastForward(2100);
      await reload;
      await expect(page.locator(".toast--error").first()).toContainText(
        "Bills save refused for test.",
      );
      await expect(noCost()).toBeEnabled();
      await expect(noCost()).toBeFocused();

      // 2. No cost switch, 500 (retried once, then shows error and reloads).
      billsFailure = "500";
      await page.keyboard.press(" ");
      await page.keyboard.press(prevKey(page));
      await page.clock.fastForward(450);
      await page.keyboard.press("Enter");
      await expect(bar).toBeHidden();
      await expect(noCost()).toBeFocused();
      reload = waitForReload();
      await page.clock.fastForward(2100);
      await reload;
      await expect(page.locator(".toast--error").first()).toContainText(
        "may not have been saved",
      );
      await expect(noCost()).toBeEnabled();
      await expect(noCost()).toBeFocused();

      // 3. Retired cook menu (Carol), 422.
      billsFailure = "422";
      await tabTo(page, carolMenu());
      await carolMenu().selectOption("");
      await page.keyboard.press(prevKey(page));
      await page.clock.fastForward(450);
      await page.keyboard.press("Enter");
      await expect(bar).toBeHidden();
      await expect(carolMenu()).toBeFocused();
      reload = waitForReload();
      await page.clock.fastForward(2100);
      await reload;
      await expect(page.locator(".toast--error").first()).toContainText(
        "Bills save refused for test.",
      );
      await expect(carolMenu()).toBeEnabled();
      await expect(carolMenu()).toBeFocused();

      // 4. Retired cook menu (Carol), 500.
      billsFailure = "500";
      await carolMenu().selectOption("");
      await page.keyboard.press(prevKey(page));
      await page.clock.fastForward(450);
      await page.keyboard.press("Enter");
      await expect(bar).toBeHidden();
      await expect(carolMenu()).toBeFocused();
      reload = waitForReload();
      await page.clock.fastForward(2100);
      await reload;
      await expect(page.locator(".toast--error").first()).toContainText(
        "may not have been saved",
      );
      await expect(carolMenu()).toBeEnabled();
      await expect(carolMenu()).toBeFocused();
    });

    test("a failed bills save reload keeps focus on a reordered cook, moves focus to the Cooks heading when the cook is gone, and leaves focus moved elsewhere alone", async ({
      page,
      context,
    }) => {
      const { mealState } = await setupAuthenticatedPage(page, context, {
        mealData: mealWithAllFourConfirms(),
      });

      await page.route("**/api/v1/meals/42/bills*", (route) =>
        route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ message: "Bills save refused for test." }),
        }),
      );

      let holdNextGet = false;
      let releaseHeldGet = null;
      let markHeldGetStarted = null;
      let heldGetStarted = null;
      await page.route("**/api/v1/meals/42/cooks*", async (route) => {
        if (holdNextGet) {
          holdNextGet = false;
          markHeldGetStarted();
          await new Promise((resolve) => {
            releaseHeldGet = resolve;
          });
        }
        await route.fallback();
      });

      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      const waitForReload = () =>
        page.waitForResponse(
          (res) =>
            res.request().method() === "GET" &&
            res.url().includes("/api/v1/meals/42/cooks"),
        );

      // 1. Reordered rows: Jane starts at row 0 and comes back at row 2.
      const janeNoCost = () => page.getByLabel("No cost for Jane Smith");
      await tabTo(page, janeNoCost());
      await page.keyboard.press(" ");
      await page.keyboard.press(prevKey(page));
      await page.clock.fastForward(450);
      await page.keyboard.press("Enter");
      await expect(janeNoCost()).toBeFocused();

      const originalBills = mealState.bills.slice();
      mealState.bills = [originalBills[1], originalBills[2], originalBills[0]];
      let reload = waitForReload();
      await page.clock.fastForward(2100);
      await reload;
      await expect(janeNoCost()).toBeEnabled();
      await expect(janeNoCost()).toBeFocused();

      // 2. Removed cook: restore Jane at row 0, then reload without Jane so
      // Bob shifts into row 0. Focus must move to the Cooks heading with an
      // announcement, never to Bob's No cost switch.
      mealState.bills = originalBills.slice();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      await tabTo(page, janeNoCost());
      await page.keyboard.press(" ");
      await page.keyboard.press(prevKey(page));
      await page.clock.fastForward(450);
      await page.keyboard.press("Enter");
      await expect(janeNoCost()).toBeFocused();

      mealState.bills = [originalBills[1], originalBills[2]];
      reload = waitForReload();
      await page.clock.fastForward(2100);
      await reload;
      await expect(
        page.getByLabel("No cost for Bob Johnson"),
      ).not.toBeFocused();
      await expect(page.getByRole("heading", { name: "Cooks" })).toBeFocused();
      await expect(page.getByRole("status")).toHaveText(
        "Jane Smith is no longer a cook for this meal.",
      );

      // 3. While the failed-save reload is waiting for an answer, moving focus to
      // another control and then clicking empty space must not move focus back
      // to the cook row once the reload finishes.
      mealState.bills = originalBills.slice();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      await tabTo(page, janeNoCost());
      await page.keyboard.press(" ");
      await page.keyboard.press(prevKey(page));
      await page.clock.fastForward(450);
      await page.keyboard.press("Enter");
      await expect(janeNoCost()).toBeFocused();

      holdNextGet = true;
      heldGetStarted = new Promise((resolve) => {
        markHeldGetStarted = resolve;
      });
      reload = waitForReload();
      await page.clock.fastForward(2100);
      await heldGetStarted;

      const calendarBtn = page.getByRole("button", { name: "Calendar" });
      await calendarBtn.focus();
      await expect(calendarBtn).toBeFocused();
      // Click the non-focusable meal date heading so focus blurs to body.
      await page.locator(".meal-date").click();
      expect(
        await page.evaluate(() => window.document.activeElement?.tagName),
      ).toBe("BODY");

      releaseHeldGet();
      await reload;
      await expect(janeNoCost()).toBeEnabled();
      expect(
        await page.evaluate(() => window.document.activeElement?.tagName),
      ).toBe("BODY");
    });

    test("a failed bills save reload keeps focus on a blank row's cook menu when another cook is added and when the row stays at the same place", async ({
      page,
      context,
    }) => {
      const baseMeal = mealWithAllFourConfirms();
      const oneCookBills = [baseMeal.bills[0]];
      const twoCookBills = [baseMeal.bills[0], baseMeal.bills[1]];
      const { mealState } = await setupAuthenticatedPage(page, context, {
        mealData: { ...baseMeal, bills: oneCookBills },
      });

      await page.route("**/api/v1/meals/42/bills*", (route) =>
        route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ message: "Bills save refused for test." }),
        }),
      );

      const waitForReload = () =>
        page.waitForResponse(
          (res) =>
            res.request().method() === "GET" &&
            res.url().includes("/api/v1/meals/42/cooks"),
        );

      // 1. Focus blank row 1's cook menu while Jane's save fails and reloads
      //    with Bob added -> Bob gets a new row at index 1 (not focused), and
      //    the blank row keeps its id and focus at index 2.
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      const janeCost = page.getByLabel("Set meal cost for Jane Smith");
      const menus = page.getByLabel("Select meal cook");
      await janeCost.fill("40");
      mealState.bills = twoCookBills;
      let reload = waitForReload();
      await menus.nth(1).focus();
      await reload;
      await expect(
        page.getByLabel("Set meal cost for Bob Johnson"),
      ).toBeVisible();
      await expect(menus.nth(1)).toHaveValue("2");
      await expect(menus.nth(1)).not.toBeFocused();
      await expect(menus.nth(2)).toHaveValue("");
      await expect(menus.nth(2)).toBeFocused();

      // 2. Focus blank row 1's cook menu while Jane's save fails and reloads
      //    with row 1 still blank -> focus stays on blank row 1's menu.
      mealState.bills = oneCookBills;
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      await janeCost.fill("41");
      reload = waitForReload();
      await menus.nth(1).focus();
      await reload;
      await expect(menus.nth(1)).toBeEnabled();
      await expect(menus.nth(1)).toHaveValue("");
      await expect(menus.nth(1)).toBeFocused();
    });
  });

  test("a fast second Space after Yes on the No cost question leaves No cost on and sends one save", async ({
    page,
    context,
  }) => {
    await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });

    const savedPayloads = [];
    await page.route("**/api/v1/meals/42/bills*", async (route) => {
      savedPayloads.push(route.request().postDataJSON());
      await route.fallback();
    });

    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    const janeNoCost = page.getByLabel("No cost for Jane Smith");
    const janeCost = page.getByLabel("Set meal cost for Jane Smith");
    await expect(janeCost).toHaveValue("25.50");

    await tabTo(page, janeNoCost);
    await page.keyboard.press(" ");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.keyboard.press(prevKey(page));
    await expect(page.getByRole("button", { name: "Yes" })).toBeFocused();
    await page.clock.fastForward(450);

    // Press Space on Yes and immediately press Space again while focus is
    // back on the No cost switch (within 400 ms).
    await page.keyboard.press(" ");
    await page.keyboard.press(" ");

    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(janeNoCost).toBeFocused();
    await expect(janeNoCost).toBeChecked();
    await expect(janeNoCost).not.toHaveAttribute("aria-disabled");
    await expect(janeCost).toHaveValue("");

    const saveDone = page.waitForResponse(
      (res) =>
        res.request().method() === "PATCH" &&
        res.url().includes("/api/v1/meals/42/bills"),
    );
    await page.clock.fastForward(2100);
    await saveDone;

    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0].edits).toEqual([
      {
        op: "change",
        resident_id: 1,
        from: { amount: "25.50", no_cost: false },
        to: { amount: "", no_cost: true },
      },
    ]);
    await expect(janeNoCost).toBeChecked();
    await expect(janeNoCost).toBeFocused();
  });

  test("a save after Yes that ends with the meal settled moves focus to the status heading with no ring after a mouse click", async ({
    page,
    context,
  }) => {
    // Case 1: CloseButton turns HTML-disabled when the reload says the
    // meal is settled (meal.frozen becomes true).
    const { mealState } = await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    const closedGate = makeRequestGate(
      page,
      "**/api/v1/meals/42/closed*",
      async (route) => {
        mealState.reconciled = true;
        await route.fulfill({ status: 200, body: "{}" });
      },
    );
    await closedGate.ready;
    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    const statusHeading = page.getByRole("heading", { level: 1 });
    await closeBtn.click();
    await page.getByRole("button", { name: "Yes" }).click();
    await closedGate.waitForStart();
    await expect(closeBtn).toBeFocused();

    const afterClose = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    closedGate.release();
    await afterClose;
    await expect(closeBtn).toHaveAttribute("disabled", "");
    await expect(closeBtn).not.toHaveAttribute("aria-disabled");
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(statusHeading).toBeFocused();
    // After mouse Yes, no ring and no outline is drawn on the status heading.
    const closeMouseOutline = await statusHeading.evaluate((el) => {
      const s = window.getComputedStyle(el);
      return { style: s.outlineStyle, width: s.outlineWidth };
    });
    expect(closeMouseOutline.style).toBe("none");

    // Case 2: CancelButton unmounts when the reload says the meal is
    // settled (CancelButton returns null).
    mealState.reconciled = false;
    const cancelledGate = makeRequestGate(
      page,
      "**/api/v1/meals/42/cancelled*",
      async (route) => {
        mealState.reconciled = true;
        await route.fulfill({ status: 200, body: "{}" });
      },
    );
    await cancelledGate.ready;
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    const cancelBtn = page.getByRole("button", { name: "Cancel this dinner" });
    await cancelBtn.click();
    await page.getByRole("button", { name: "Yes" }).click();
    await cancelledGate.waitForStart();
    await expect(cancelBtn).toBeFocused();

    const afterCancel = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    cancelledGate.release();
    await afterCancel;
    await expect(cancelBtn).toHaveCount(0);
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(statusHeading).toBeFocused();
    const cancelMouseOutline = await statusHeading.evaluate((el) => {
      const s = window.getComputedStyle(el);
      return { style: s.outlineStyle, width: s.outlineWidth };
    });
    expect(cancelMouseOutline.style).toBe("none");
  });

  test.describe("moving focus to the status heading", () => {
    async function setupStatusHeadingPage(page, context) {
      const { mealState } = await setupAuthenticatedPage(page, context, {
        mealData: mealWithAllFourConfirms(),
      });
      // Capture meal channel update callbacks so these tests can send live
      // updates without adding any test-only hooks to app code.
      await page.addInitScript(() => {
        window.__pusherChannels = {};
        window.Pusher = function () {
          this.connection = {
            socket_id: "test-socket-id",
            bind: function () {},
          };
          this.subscribe = function (name) {
            const handlers = (window.__pusherChannels[name] =
              window.__pusherChannels[name] || {});
            return {
              name,
              bind: function (event, cb) {
                handlers[event] = handlers[event] || [];
                handlers[event].push(cb);
              },
              unbind_all: function () {},
            };
          };
          this.unsubscribe = function () {};
        };
      });

      const outcomes = {
        close: "cancelled",
        cancel: "cancelled_and_reconciled",
      };
      await page.route("**/api/v1/meals/42/closed*", async (route) => {
        const body = route.request().postDataJSON();
        mealState.closed = body.closed;
        if (outcomes.close === "cancelled") {
          mealState.cancelled = true;
        } else {
          mealState.reconciled = true;
        }
        await route.fulfill({ status: 200, body: "{}" });
      });
      await page.route("**/api/v1/meals/42/cancelled*", async (route) => {
        const body = route.request().postDataJSON();
        mealState.cancelled =
          outcomes.cancel === "reconciled_only" ? false : body.cancelled;
        mealState.reconciled = true;
        await route.fulfill({ status: 200, body: "{}" });
      });

      const resetMealState = () => {
        mealState.closed = false;
        mealState.closed_at = null;
        mealState.cancelled = false;
        mealState.reconciled = false;
      };

      const triggerLiveUpdate = async () => {
        const refetch = page.waitForResponse(
          (res) =>
            res.request().method() === "GET" &&
            res.url().includes("/api/v1/meals/42/cooks"),
        );
        await page.evaluate(() => {
          for (const cb of window.__pusherChannels["meal-42"]?.update || []) {
            cb({ socket_id: "other-socket" });
          }
        });
        await refetch;
      };

      const expectHeadingRing = async (heading) => {
        const outline = await heading.evaluate((el) => {
          const s = window.getComputedStyle(el);
          return {
            style: s.outlineStyle,
            width: s.outlineWidth,
            focusVisible: el.matches(":focus-visible"),
          };
        });
        expect(outline).toEqual({
          style: "solid",
          width: "3px",
          focusVisible: true,
        });
      };

      await page.clock.setFixedTime(FROZEN_NOW);

      return {
        mealState,
        outcomes,
        resetMealState,
        triggerLiveUpdate,
        expectHeadingRing,
        statusHeading: page.locator("[data-meal-status]"),
        statusLive: page.getByRole("status"),
        closeBtn: page.getByRole("button", { name: "Open / Close Meal" }),
        cancelBtn: page.getByRole("button", { name: "Cancel this dinner" }),
        restoreBtn: page.getByRole("button", { name: "Restore this dinner" }),
        nextMealBtn: page.getByRole("button", { name: "Next meal" }),
        calendarBtn: page.getByRole("button", { name: "Calendar" }),
      };
    }

    test("keyboard Yes on Open / Close Meal moves focus to CANCELLED or RECONCILED with the 3px ring and working Tab", async ({
      page,
      context,
    }) => {
      const {
        outcomes,
        resetMealState,
        expectHeadingRing,
        statusHeading,
        statusLive,
        closeBtn,
        restoreBtn,
        nextMealBtn,
        calendarBtn,
      } = await setupStatusHeadingPage(page, context);

      // 1. Keyboard Yes on Open / Close Meal -> reload shows CANCELLED.
      // Focus goes to <h1>CANCELLED</h1> with 3px ring, the status line says
      // nothing, forward Tab reaches Restore, Shift+Tab reaches Next meal.
      resetMealState();
      outcomes.close = "cancelled";
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      await tabTo(page, closeBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");

      await expect(closeBtn).toBeDisabled();
      await expect(statusHeading).toHaveText("CANCELLED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);
      expect(await statusLive.textContent()).toBe("");

      await page.keyboard.press(nextKey(page));
      await expect(restoreBtn).toBeFocused();
      await page.keyboard.press(prevKey(page));
      // statusHeading has tabindex=-1 so Shift+Tab skips it and goes to Next meal.
      await expect(nextMealBtn).toBeFocused();

      // 2. Keyboard Yes on Open / Close Meal -> reload shows RECONCILED.
      // Focus goes to <h1>RECONCILED</h1> with 3px ring. No enabled control
      // follows it on a reconciled meal: in WebKit forward Tab goes to
      // Calendar, the first control of the page (1 press, both Option+Tab and
      // plain Tab); in Chromium the 1st Tab leaves the page for the browser's
      // own buttons (the page reports BODY) and the 2nd goes to Calendar.
      resetMealState();
      outcomes.close = "reconciled";
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      await tabTo(page, closeBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");

      await expect(closeBtn).toBeDisabled();
      await expect(statusHeading).toHaveText("RECONCILED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);
      expect(await statusLive.textContent()).toBe("");

      await page.keyboard.press(nextKey(page));
      const afterReconciledTab = await page.evaluate(
        () => window.document.activeElement?.tagName,
      );
      if (afterReconciledTab === "BODY") {
        await page.keyboard.press(nextKey(page));
      }
      await expect(calendarBtn).toBeFocused();
      if (page.context().browser().browserType().name() === "webkit") {
        await statusHeading.focus();
        await page.keyboard.press("Tab");
        await expect(calendarBtn).toBeFocused();
      }
    });

    test("keyboard Yes on Cancel moves focus to CANCELLED or RECONCILED with matching status words and working Shift+Tab", async ({
      page,
      context,
    }) => {
      const {
        outcomes,
        resetMealState,
        expectHeadingRing,
        statusHeading,
        statusLive,
        cancelBtn,
        nextMealBtn,
      } = await setupStatusHeadingPage(page, context);

      // 3. Keyboard Yes on Cancel -> reload shows reconciled (and cancelled).
      // Cancel button is removed, focus goes to <h1> with 3px ring, the status line speaks,
      // Shift+Tab reaches Next meal.
      resetMealState();
      outcomes.cancel = "cancelled_and_reconciled";
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      await tabTo(page, cancelBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");

      await expect(cancelBtn).toHaveCount(0);
      await expect(statusHeading).toHaveText("CANCELLED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);
      await expect(statusLive).toHaveText("Dinner cancelled.");

      await page.keyboard.press(prevKey(page));
      await expect(nextMealBtn).toBeFocused();

      // 3b. Keyboard Yes on Cancel -> reload shows RECONCILED (not cancelled):
      // Cancel button is removed, focus goes to <h1>RECONCILED</h1> with 3px
      // ring, and the status line says nothing; it does not say "Dinner restored."
      resetMealState();
      outcomes.cancel = "reconciled_only";
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");

      await tabTo(page, cancelBtn);
      await page.keyboard.press("Enter");
      await page.keyboard.press(prevKey(page));
      await page.keyboard.press("Enter");

      await expect(cancelBtn).toHaveCount(0);
      await expect(statusHeading).toHaveText("RECONCILED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);
      expect(await statusLive.textContent()).toBe("");
    });

    test("a live update cancelling the dinner moves focus from Open / Close Meal or its open confirm bar to CANCELLED", async ({
      page,
      context,
    }) => {
      const {
        mealState,
        resetMealState,
        triggerLiveUpdate,
        expectHeadingRing,
        statusHeading,
        closeBtn,
      } = await setupStatusHeadingPage(page, context);

      // 4. Focus is on Open / Close Meal -> live update cancels the dinner.
      resetMealState();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");
      await tabTo(page, closeBtn);
      mealState.cancelled = true;
      await triggerLiveUpdate();
      await expect(closeBtn).toBeDisabled();
      await expect(statusHeading).toHaveText("CANCELLED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);

      // 5. Confirm bar of Open / Close Meal is open with focus inside -> live update cancels.
      resetMealState();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");
      await tabTo(page, closeBtn);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "No" })).toBeFocused();
      mealState.cancelled = true;
      await triggerLiveUpdate();
      await expect(page.getByRole("alertdialog")).toBeHidden();
      await expect(statusHeading).toHaveText("CANCELLED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);
    });

    test("a live update reconciling the meal moves focus from Cancel or its open confirm bar to RECONCILED", async ({
      page,
      context,
    }) => {
      const {
        mealState,
        resetMealState,
        triggerLiveUpdate,
        expectHeadingRing,
        statusHeading,
        cancelBtn,
      } = await setupStatusHeadingPage(page, context);

      // 6. Focus is on Cancel -> live update reconciles the meal.
      resetMealState();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");
      await tabTo(page, cancelBtn);
      mealState.reconciled = true;
      await triggerLiveUpdate();
      await expect(cancelBtn).toHaveCount(0);
      await expect(statusHeading).toHaveText("RECONCILED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);

      // 7. Confirm bar of Cancel is open with focus inside -> live update reconciles.
      resetMealState();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");
      await tabTo(page, cancelBtn);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "No" })).toBeFocused();
      mealState.reconciled = true;
      await triggerLiveUpdate();
      await expect(page.getByRole("alertdialog")).toBeHidden();
      await expect(cancelBtn).toHaveCount(0);
      await expect(statusHeading).toHaveText("RECONCILED");
      await expect(statusHeading).toBeFocused();
      await expectHeadingRing(statusHeading);
    });

    test("a live update reconciling the meal leaves focus alone when it is on Calendar or inside Meal History", async ({
      page,
      context,
    }) => {
      const {
        mealState,
        resetMealState,
        triggerLiveUpdate,
        statusHeading,
        calendarBtn,
      } = await setupStatusHeadingPage(page, context);

      // 8. Focus is elsewhere (Calendar button, or inside Meal History dialog)
      // when a live update reconciles the meal -> focus stays where it is.
      resetMealState();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");
      await tabTo(page, calendarBtn);
      mealState.reconciled = true;
      await triggerLiveUpdate();
      await expect(statusHeading).toHaveText("RECONCILED");
      await expect(calendarBtn).toBeFocused();

      resetMealState();
      await page.goto("/meals/42/edit/");
      await page.waitForLoadState("networkidle");
      const historyBtn = page.getByRole("button", { name: "history" });
      await tabTo(page, historyBtn);
      await page.keyboard.press("Enter");
      const historyDialog = page.getByRole("dialog", { name: "Meal History" });
      await expect(historyDialog).toBeVisible();
      mealState.reconciled = true;
      await triggerLiveUpdate();
      await expect(statusHeading).toHaveText("RECONCILED");
      const inDialog = await historyDialog.evaluate((d) =>
        d.contains(window.document.activeElement),
      );
      expect(inDialog).toBe(true);
    });
  });

  test("switching meals by mouse or keyboard never moves focus to the status heading on the new meal, and returning to the first meal still works", async ({
    page,
    context,
  }) => {
    await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    await page.addInitScript(() => {
      window.__pusherChannels = {};
      window.Pusher = function () {
        this.connection = {
          socket_id: "test-socket-id",
          bind: function () {},
        };
        this.subscribe = function (name) {
          const handlers = (window.__pusherChannels[name] =
            window.__pusherChannels[name] || {});
          return {
            name,
            bind: function (event, cb) {
              handlers[event] = handlers[event] || [];
              handlers[event].push(cb);
            },
            unbind_all: function () {},
          };
        };
        this.unsubscribe = function () {};
      };
    });

    const makeMeal = (id, overrides = {}) => ({
      ...mealWithAllFourConfirms(),
      id,
      date: id === 43 ? "2026-01-16" : "2026-01-15",
      description: id === 43 ? "Taco night" : "Pasta night with garlic bread",
      next_id: id === 42 ? 43 : 43,
      prev_id: id === 43 ? 42 : 42,
      ...overrides,
    });

    let meal42 = makeMeal(42);
    let meal43 = makeMeal(43);
    await page.route("**/api/v1/meals/42/cooks*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal42),
      }),
    );
    await page.route("**/api/v1/meals/43/cooks*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal43),
      }),
    );

    const triggerUpdate = async (mealId) => {
      const refetch = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes(`/api/v1/meals/${mealId}/cooks`),
      );
      await page.evaluate((id) => {
        for (const cb of window.__pusherChannels[`meal-${id}`]?.update || []) {
          cb({ socket_id: "other-socket" });
        }
      }, mealId);
      await refetch;
    };

    const statusHeading = page.locator("[data-meal-status]");
    const cancelBtn = page.getByRole("button", { name: "Cancel this dinner" });
    const nextMealBtn = page.getByRole("button", { name: "Next meal" });
    const prevMealBtn = page.getByRole("button", { name: "Previous meal" });

    // 1. Mouse click on Next meal while Cancel has focus: Next meal calls
    // preventDefault on mousedown so Cancel keeps focus until Meal 43 unmounts
    // it. Focus goes to body and must not move to RECONCILED when Meal 43 settles.
    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    await tabTo(page, cancelBtn);
    await expect(cancelBtn).toBeFocused();
    await nextMealBtn.click();
    await expect(page.getByLabel("Enter meal description")).toHaveValue(
      "Taco night",
    );
    expect(
      await page.evaluate(() => window.document.activeElement?.tagName),
    ).toBe("BODY");

    meal43 = makeMeal(43, { closed: true, reconciled: true });
    await triggerUpdate(43);
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(statusHeading).not.toBeFocused();
    expect(
      await page.evaluate(() => window.document.activeElement?.tagName),
    ).toBe("BODY");

    // 2. Switch to Meal 43 by keyboard, settle it (focus stays on Next meal),
    // then return to Meal 42 by keyboard and verify focus still moves to RECONCILED on Meal 42.
    meal42 = makeMeal(42);
    meal43 = makeMeal(43);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    await tabTo(page, nextMealBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Enter meal description")).toHaveValue(
      "Taco night",
    );
    meal43 = makeMeal(43, { closed: true, reconciled: true });
    await triggerUpdate(43);
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(statusHeading).not.toBeFocused();

    await tabTo(page, prevMealBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Enter meal description")).toHaveValue(
      "Pasta night with garlic bread",
    );
    await tabTo(page, cancelBtn);
    meal42 = makeMeal(42, { closed: true, reconciled: true });
    await triggerUpdate(42);
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(statusHeading).toBeFocused();
  });

  test("clicking Next meal while Open / Close Meal has focus never moves focus to the new meal's status heading", async ({
    page,
    context,
  }) => {
    await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });

    const makeMeal = (id, overrides = {}) => ({
      ...mealWithAllFourConfirms(),
      id,
      date: id === 43 ? "2026-01-16" : "2026-01-15",
      description: id === 43 ? "Taco night" : "Pasta night with garlic bread",
      next_id: 43,
      prev_id: 42,
      ...overrides,
    });

    const meal42 = makeMeal(42);
    let meal43 = makeMeal(43, { closed: true, reconciled: true });
    let hold43 = false;
    let release43 = null;
    let mark43Started = null;

    await page.route("**/api/v1/meals/42/cooks*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal42),
      }),
    );
    await page.route("**/api/v1/meals/43/cooks*", async (route) => {
      if (hold43) {
        hold43 = false;
        mark43Started();
        await new Promise((resolve) => {
          release43 = resolve;
        });
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal43),
      });
    });

    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    const nextMealBtn = page.getByRole("button", { name: "Next meal" });
    const statusHeading = page.locator("[data-meal-status]");

    // 1. Keyboard focus on Open / Close Meal -> mouse click Next meal ->
    //    uncached Meal 43 loads as RECONCILED -> focus must go to body, not H1.
    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    await tabTo(page, closeBtn);
    await expect(closeBtn).toBeFocused();
    hold43 = true;
    const req43Started = new Promise((resolve) => {
      mark43Started = resolve;
    });
    const load43 = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/43/cooks"),
    );
    await nextMealBtn.click();
    await req43Started;
    await expect(closeBtn).toHaveClass(/button-loader/);
    release43();
    await load43;
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(closeBtn).toBeDisabled();
    await expect(statusHeading).not.toBeFocused();
    await expect
      .poll(() => page.evaluate(() => window.document.activeElement?.tagName))
      .toBe("BODY");
    expect(
      await statusHeading.evaluate(
        (el) => window.getComputedStyle(el).outlineStyle,
      ),
    ).toBe("none");

    // 2. Mouse click Open / Close Meal -> mouse click No -> mouse click Next
    //    meal -> Meal 43 is RECONCILED -> focus must go to body, not H1.
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await closeBtn.click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "No" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(closeBtn).toBeFocused();

    const load43Second = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/43/cooks"),
    );
    await nextMealBtn.click();
    await load43Second;
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(closeBtn).toBeDisabled();
    await expect(statusHeading).not.toBeFocused();
    await expect
      .poll(() => page.evaluate(() => window.document.activeElement?.tagName))
      .toBe("BODY");

    // 3. Meal 43 is now cached in IndexedDB as RECONCILED, while the server
    //    now answers OPEN -> neither the cached RECONCILED copy nor the server
    //    OPEN answer may focus the heading or draw a ring on it.
    meal43 = makeMeal(43, { closed: false, reconciled: false });
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await expect(closeBtn).toBeFocused();

    hold43 = true;
    const req43OpenStarted = new Promise((resolve) => {
      mark43Started = resolve;
    });
    const load43Open = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/43/cooks"),
    );
    await nextMealBtn.click();
    await req43OpenStarted;
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(closeBtn).toBeDisabled();
    await expect(statusHeading).not.toBeFocused();
    await expect
      .poll(() => page.evaluate(() => window.document.activeElement?.tagName))
      .toBe("BODY");

    release43();
    await load43Open;
    await expect(statusHeading).toHaveText("OPEN");
    await expect(page.getByLabel("Enter meal description")).toHaveValue(
      "Taco night",
    );
    await expect(statusHeading).not.toBeFocused();
    expect(
      await page.evaluate(() => window.document.activeElement?.tagName),
    ).toBe("BODY");
    expect(
      await statusHeading.evaluate(
        (el) => window.getComputedStyle(el).outlineStyle,
      ),
    ).toBe("none");
  });

  test("when focus stays on Open / Close Meal while the page goes to a new OPEN meal, a later cancel, or a server answer of RECONCILED after a cached OPEN, moves focus to the heading", async ({
    page,
    context,
  }) => {
    await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    await page.addInitScript(() => {
      window.__pusherChannels = {};
      window.Pusher = function () {
        this.connection = {
          socket_id: "test-socket-id",
          bind: function () {},
        };
        this.subscribe = function (name) {
          const handlers = (window.__pusherChannels[name] =
            window.__pusherChannels[name] || {});
          return {
            name,
            bind: function (event, cb) {
              handlers[event] = handlers[event] || [];
              handlers[event].push(cb);
            },
            unbind_all: function () {},
          };
        };
        this.unsubscribe = function () {};
      };
    });

    const makeMeal = (id, overrides = {}) => ({
      ...mealWithAllFourConfirms(),
      id,
      date: id === 42 ? "2026-01-15" : "2026-01-16",
      description:
        id === 42
          ? "Pasta night with garlic bread"
          : id === 44
            ? "Curry night"
            : "Taco night",
      next_id: 44,
      prev_id: 42,
      ...overrides,
    });

    let meal42 = makeMeal(42, { next_id: 44 });
    let meal44 = makeMeal(44);
    let meal45 = makeMeal(45);
    let hold45 = false;
    let release45 = null;
    let mark45Started = null;

    await page.route("**/api/v1/meals/42/cooks*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal42),
      }),
    );
    await page.route("**/api/v1/meals/44/cooks*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal44),
      }),
    );
    await page.route("**/api/v1/meals/45/cooks*", async (route) => {
      if (hold45) {
        hold45 = false;
        mark45Started();
        await new Promise((resolve) => {
          release45 = resolve;
        });
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(meal45),
      });
    });

    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    const nextMealBtn = page.getByRole("button", { name: "Next meal" });
    const statusHeading = page.locator("[data-meal-status]");

    // 1. Focus stays on Open / Close Meal while the page goes to uncached OPEN Meal 44 -> later
    //    live update cancels Meal 44 -> focus moves to CANCELLED.
    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await expect(closeBtn).toBeFocused();

    const load44 = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/44/cooks"),
    );
    await nextMealBtn.click();
    await load44;
    await expect(page.getByLabel("Enter meal description")).toHaveValue(
      "Curry night",
    );
    await expect(statusHeading).toHaveText("OPEN");
    await expect(closeBtn).toBeFocused();

    meal44 = makeMeal(44, { cancelled: true });
    const liveCancel44 = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/44/cooks"),
    );
    await page.evaluate(() => {
      for (const cb of window.__pusherChannels["meal-44"]?.update || []) {
        cb({ socket_id: "other-socket" });
      }
    });
    await liveCancel44;
    await expect(statusHeading).toHaveText("CANCELLED");
    await expect(closeBtn).toBeDisabled();
    await expect(statusHeading).toBeFocused();

    // 2. Cached copy of Meal 45 says OPEN, focus stays on Open / Close
    //    Meal, and the server's answer says RECONCILED: because the device copy
    //    already loaded and showed Meal 45 as OPEN with the button focused, the
    //    server update that freezes Meal 45 moves focus to RECONCILED.
    await page.goto("/meals/45/edit/");
    await page.waitForLoadState("networkidle");
    await expect(statusHeading).toHaveText("OPEN");

    meal42 = makeMeal(42, { next_id: 45 });
    meal45 = makeMeal(45, { closed: true, reconciled: true });
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await expect(closeBtn).toBeFocused();

    hold45 = true;
    const req45Started = new Promise((resolve) => {
      mark45Started = resolve;
    });
    const load45Server = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/45/cooks"),
    );
    await nextMealBtn.click();
    await req45Started;
    // Cached device copy of Meal 45 is now shown as OPEN with focus on the button.
    await expect(page.getByLabel("Enter meal description")).toHaveValue(
      "Taco night",
    );
    await expect(statusHeading).toHaveText("OPEN");
    await expect(closeBtn).toBeFocused();

    release45();
    await load45Server;
    await expect(statusHeading).toHaveText("RECONCILED");
    await expect(closeBtn).toBeDisabled();
    await expect(statusHeading).toBeFocused();
  });

  test("at 320px wide scrolled down, moving focus to the status heading keeps its full 5px focus ring on screen", async ({
    page,
    context,
  }) => {
    const { mealState } = await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    await page.addInitScript(() => {
      window.__pusherChannels = {};
      window.Pusher = function () {
        this.connection = {
          socket_id: "test-socket-id",
          bind: function () {},
        };
        this.subscribe = function (name) {
          const handlers = (window.__pusherChannels[name] =
            window.__pusherChannels[name] || {});
          return {
            name,
            bind: function (event, cb) {
              handlers[event] = handlers[event] || [];
              handlers[event].push(cb);
            },
            unbind_all: function () {},
          };
        };
        this.unsubscribe = function () {};
      };
    });

    await page.setViewportSize({ width: 320, height: 320 });
    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    const statusHeading = page.locator("[data-meal-status]");
    await closeBtn.scrollIntoViewIfNeeded();
    await tabTo(page, closeBtn);
    await expect(closeBtn).toBeFocused();

    // Confirm the heading is scrolled above the viewport before the move.
    const topBefore = await statusHeading.evaluate(
      (el) => el.getBoundingClientRect().top,
    );
    expect(topBefore).toBeLessThan(0);

    mealState.cancelled = true;
    const refetch = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    await page.evaluate(() => {
      for (const cb of window.__pusherChannels["meal-42"]?.update || []) {
        cb({ socket_id: "other-socket" });
      }
    });
    await refetch;

    await expect(statusHeading).toHaveText("CANCELLED");
    await expect(statusHeading).toBeFocused();
    const boxAndRing = await statusHeading.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const s = window.getComputedStyle(el);
      return {
        top: r.top,
        bottom: r.bottom,
        innerHeight: window.innerHeight,
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
      };
    });
    expect(boxAndRing.outlineStyle).toBe("solid");
    expect(boxAndRing.outlineWidth).toBe("3px");
    // 3px outline + 2px offset = 5px ring around the heading must fit on screen.
    expect(boxAndRing.top).toBeGreaterThanOrEqual(5);
    expect(boxAndRing.bottom + 5).toBeLessThanOrEqual(boxAndRing.innerHeight);
  });

  test("a confirm bar on Cancel or Open / Close Meal that closes by itself moves focus back to its button when available", async ({
    page,
    context,
  }) => {
    const { mealState } = await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    await page.addInitScript(() => {
      window.__pusherChannels = {};
      window.Pusher = function () {
        this.connection = {
          socket_id: "test-socket-id",
          bind: function () {},
        };
        this.subscribe = function (name) {
          const handlers = (window.__pusherChannels[name] =
            window.__pusherChannels[name] || {});
          return {
            name,
            bind: function (event, cb) {
              handlers[event] = handlers[event] || [];
              handlers[event].push(cb);
            },
            unbind_all: function () {},
          };
        };
        this.unsubscribe = function () {};
      };
    });

    const originalBills = mealState.bills.map((b) => ({ ...b }));
    const triggerLiveUpdate = async () => {
      const refetch = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks"),
      );
      await page.evaluate(() => {
        for (const cb of window.__pusherChannels["meal-42"]?.update || []) {
          cb({ socket_id: "other-socket" });
        }
      });
      await refetch;
    };

    const cancelBtn = page.getByRole("button", { name: "Cancel this dinner" });
    const restoreBtn = page.getByRole("button", {
      name: "Restore this dinner",
    });
    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    const calendarBtn = page.getByRole("button", { name: "Calendar" });

    // 1. Cancel bar open with focus on No -> another person cancels dinner -> Restore gets focus.
    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, cancelBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();
    mealState.cancelled = true;
    await triggerLiveUpdate();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(restoreBtn).toBeFocused();

    // 2. Close bar open with focus on No -> another person fills missing cost -> Open / Close Meal gets focus.
    mealState.cancelled = false;
    mealState.closed = false;
    mealState.bills = originalBills.map((b) => ({ ...b }));
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();
    mealState.bills = originalBills.map((b) =>
      b.resident_id === 2 ? { ...b, amount: "12.00" } : { ...b },
    );
    await triggerLiveUpdate();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(closeBtn).toBeFocused();

    // 3. Close bar open with focus on No -> another person closes meal -> Open / Close Meal gets focus.
    mealState.closed = false;
    mealState.bills = originalBills.map((b) => ({ ...b }));
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();
    mealState.closed = true;
    await triggerLiveUpdate();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(closeBtn).toBeFocused();

    // 4. Close bar open, focus moved to Calendar -> missing cost filled -> focus stays on Calendar.
    mealState.closed = false;
    mealState.bills = originalBills.map((b) => ({ ...b }));
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();
    await calendarBtn.focus();
    await expect(calendarBtn).toBeFocused();
    mealState.bills = originalBills.map((b) =>
      b.resident_id === 2 ? { ...b, amount: "12.00" } : { ...b },
    );
    await triggerLiveUpdate();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(calendarBtn).toBeFocused();
  });

  test("an immediate Enter after Open / Close Meal's confirm bar closes by itself sends no request and leaves the meal state unchanged", async ({
    page,
    context,
  }) => {
    const { mealState } = await setupAuthenticatedPage(page, context, {
      mealData: mealWithAllFourConfirms(),
    });
    await page.addInitScript(() => {
      window.__pusherChannels = {};
      window.Pusher = function () {
        this.connection = {
          socket_id: "test-socket-id",
          bind: function () {},
        };
        this.subscribe = function (name) {
          const handlers = (window.__pusherChannels[name] =
            window.__pusherChannels[name] || {});
          return {
            name,
            bind: function (event, cb) {
              handlers[event] = handlers[event] || [];
              handlers[event].push(cb);
            },
            unbind_all: function () {},
          };
        };
        this.unsubscribe = function () {};
      };
    });

    let closedPatchCount = 0;
    await page.route("**/api/v1/meals/42/closed*", async (route) => {
      closedPatchCount += 1;
      const body = route.request().postDataJSON();
      mealState.closed = body.closed;
      await route.fulfill({ status: 200, body: "{}" });
    });

    const originalBills = mealState.bills.map((b) => ({ ...b }));
    const triggerLiveUpdate = async () => {
      const refetch = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks"),
      );
      await page.evaluate(() => {
        for (const cb of window.__pusherChannels["meal-42"]?.update || []) {
          cb({ socket_id: "other-socket" });
        }
      });
      await refetch;
    };

    const closeBtn = page.getByRole("button", { name: "Open / Close Meal" });
    const statusHeading = page.getByRole("heading", { level: 1 });

    // 1. Focus is on No; another person fills in the missing cost; Enter right
    // after it must leave the meal open and send no PATCH. After 400 ms, Enter
    // closes the meal as normal.
    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();

    mealState.bills = originalBills.map((b) =>
      b.resident_id === 2 ? { ...b, amount: "12.00" } : { ...b },
    );
    await triggerLiveUpdate();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(closeBtn).toBeFocused();
    await expect(closeBtn).not.toHaveAttribute("aria-disabled");

    await page.keyboard.press("Enter");
    await expect(statusHeading).toHaveText("OPEN");
    expect(closedPatchCount).toBe(0);
    await expect(closeBtn).toBeFocused();

    // Once 400 ms have passed, Enter closes the meal.
    const patchDone = page.waitForResponse(
      (res) =>
        res.request().method() === "PATCH" &&
        res.url().includes("/api/v1/meals/42/closed"),
    );
    const reloadDone = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    await page.clock.fastForward(400);
    await page.keyboard.press("Enter");
    await patchDone;
    await reloadDone;
    expect(closedPatchCount).toBe(1);
    await expect(statusHeading).toHaveText("CLOSED");

    // 2. Focus is on No; another person closes the meal; Enter right after it
    // must leave the meal closed and send no PATCH.
    closedPatchCount = 0;
    mealState.closed = false;
    mealState.bills = originalBills.map((b) => ({ ...b }));
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");
    await tabTo(page, closeBtn);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();

    mealState.closed = true;
    await triggerLiveUpdate();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(closeBtn).toBeFocused();
    await expect(closeBtn).not.toHaveAttribute("aria-disabled");

    await page.keyboard.press("Enter");
    await expect(statusHeading).toHaveText("CLOSED");
    expect(closedPatchCount).toBe(0);
    await expect(closeBtn).toBeFocused();
  });

  test("clicking a switch or an Extras box shows no focus ring or shadow", async ({
    page,
    context,
  }) => {
    await open(page, context, "/meals/42/edit/", {
      api: {
        mealData: {
          ...mealFixture,
          closed: true,
          closed_at: "2026-01-15T08:00:00Z",
        },
      },
    });
    // Check every element and pseudo-element inside a control wrapper so
    // a ring or shadow drawn on any part of the control is caught.
    const visibleCues = (wrapper) =>
      wrapper.evaluate((root) => {
        const cues = [];
        for (const el of [root, ...root.querySelectorAll("*")]) {
          for (const pseudo of [null, "::before", "::after"]) {
            const s = window.getComputedStyle(el, pseudo);
            const hasOutline =
              s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
            const hasShadow = s.boxShadow && s.boxShadow !== "none";
            if (hasOutline || hasShadow) {
              cues.push({
                tag: el.tagName,
                pseudo,
                outlineStyle: s.outlineStyle,
                outlineWidth: s.outlineWidth,
                boxShadow: s.boxShadow,
              });
            }
          }
        }
        return cues;
      });

    const lateInput = page.locator(
      'input[aria-label="Toggle Late for A - Jane Smith"]',
    );
    const lateSwitch = lateInput.locator("xpath=..");
    const lateLabel = lateSwitch.locator("label");
    await lateLabel.click();
    expect(await visibleCues(lateSwitch)).toEqual([]);

    // Clicking a checkbox label does not focus the input in WebKit, so a
    // click alone cannot trigger the old .switch input:focus red shadow
    // there. Focusing the input explicitly tests that :focus never draws
    // that shadow in either browser.
    await lateInput.focus();
    const focusedSwitchShadows = await lateSwitch.evaluate((root) => {
      const shadows = [];
      for (const el of [root, ...root.querySelectorAll("*")]) {
        for (const pseudo of [null, "::before", "::after"]) {
          const s = window.getComputedStyle(el, pseudo);
          if (s.boxShadow && s.boxShadow !== "none") {
            shadows.push({ tag: el.tagName, pseudo, boxShadow: s.boxShadow });
          }
        }
      }
      return shadows;
    });
    expect(focusedSwitchShadows).toEqual([]);

    const extraInput = page.locator('input[aria-label="Set Extras to 1"]');
    const extraControl = extraInput.locator("xpath=..");
    await extraInput.click();
    expect(await visibleCues(extraControl)).toEqual([]);

    // In WebKit clicking a checkbox does not focus it; focus it
    // explicitly after the click so both :focus outline and :focus
    // shadow regressions fail in both browsers.
    await extraInput.focus();
    expect(await visibleCues(extraControl)).toEqual([]);
  });

  test("pressing Space on an Extras box keeps focus on that box during and after the save, and blocks a second press", async ({
    page,
    context,
  }) => {
    let mealMax = 6;
    let releaseSave;
    const saveStarted = new Promise((resolve) => {
      page.saveStartedResolve = resolve;
    });
    let patchCount = 0;

    await setupAuthenticatedPage(page, context, {
      mealData: {
        ...mealFixture,
        closed: true,
        closed_at: "2026-01-15T08:00:00Z",
        max: mealMax,
      },
    });
    await page.route("**/api/v1/meals/42/max", async (route) => {
      patchCount += 1;
      const body = route.request().postDataJSON();
      mealMax = body.max;
      page.saveStartedResolve();
      await new Promise((resolve) => {
        releaseSave = resolve;
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ status: "ok" }),
      });
    });
    await page.route("**/api/v1/meals/42/cooks*", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...mealFixture,
          closed: true,
          closed_at: "2026-01-15T08:00:00Z",
          max: mealMax,
        }),
      });
    });

    await page.clock.setFixedTime(FROZEN_NOW);
    await page.goto("/meals/42/edit/");
    await page.waitForLoadState("networkidle");

    const extraBox = page.getByLabel("Set Extras to 1");
    const readExtrasStyle = () =>
      extraBox.evaluate((input) => {
        const state = input.parentElement.querySelector(".state");
        return {
          cursor: window.getComputedStyle(input).cursor,
          opacity: parseFloat(window.getComputedStyle(state).opacity),
        };
      });

    const unlockedStyle = await readExtrasStyle();
    expect(unlockedStyle.cursor).not.toBe("not-allowed");
    expect(unlockedStyle.opacity).toBeCloseTo(1, 2);

    await tabTo(page, extraBox);
    await expect(extraBox).toBeFocused();

    await page.keyboard.press(" ");
    await saveStarted;

    // While the save is running, focus stays on the same box, the box
    // reports aria-disabled, shows the dimmed cursor/opacity look, and
    // pressing Space again sends no second request.
    await expect(extraBox).toBeFocused();
    await expect(extraBox).toHaveAttribute("aria-disabled", "true");
    const lockedStyle = await readExtrasStyle();
    expect(lockedStyle.cursor).toBe("not-allowed");
    expect(lockedStyle.cursor).not.toBe(unlockedStyle.cursor);
    expect(lockedStyle.opacity).toBeCloseTo(0.5, 2);
    expect(lockedStyle.opacity).toBeLessThan(unlockedStyle.opacity);
    await page.keyboard.press(" ");
    expect(patchCount).toBe(1);

    const refetched = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    releaseSave();
    await refetched;

    await expect(extraBox).not.toHaveAttribute("aria-disabled");
    await expect(extraBox).toBeChecked();
    await expect(extraBox).toBeFocused();
    const afterStyle = await readExtrasStyle();
    expect(afterStyle.cursor).toBe(unlockedStyle.cursor);
    expect(afterStyle.opacity).toBeCloseTo(unlockedStyle.opacity, 2);
    expect(patchCount).toBe(1);
  });
});

// Every screen: Tab reaches everything that takes a click, and every
// stop shows the focus ring. `scope` limits the check to a dialog,
// whose focus stays inside it.
const SCREENS = [
  {
    name: "login",
    url: "/",
    signedIn: false,
    ready: 'input[aria-label="email"]',
  },
  {
    name: "password reset",
    url: "/reset-password#token=t",
    signedIn: false,
    ready: "input",
  },
  { name: "calendar", url: CALENDAR, ready: ".rbc-event" },
  { name: "meal", url: "/meals/42/edit/", ready: "table" },
  {
    // A closed dinner shows Extras.
    name: "closed meal",
    url: "/meals/42/edit/",
    ready: "input[aria-label='Set Extras to 0']",
    api: {
      mealData: {
        ...mealFixture,
        closed: true,
        closed_at: "2026-01-15T08:00:00Z",
      },
    },
  },
  {
    name: "new event",
    url: `${CALENDAR}events/new/`,
    ready: "form",
    scope: "[role='dialog']",
  },
  {
    name: "event edit",
    url: `${CALENDAR}events/edit/70/`,
    ready: "form",
    scope: "[role='dialog']",
  },
  {
    name: "new Common House booking",
    url: `${CALENDAR}common-house-reservations/new/`,
    ready: "form",
    scope: "[role='dialog']",
  },
  {
    name: "new guest room booking",
    url: `${CALENDAR}guest-room-reservations/new/`,
    ready: "form",
    scope: "[role='dialog']",
  },
  {
    name: "profile",
    url: `${CALENDAR}profile/edit/`,
    ready: "form",
    scope: "[role='dialog']",
  },
  {
    name: "rotation",
    url: `${CALENDAR}rotations/show/10/`,
    ready: "[data-populated='true']",
    scope: "[role='dialog']",
  },
];

test.describe("Tab on every screen", () => {
  for (const screen of SCREENS) {
    test(screen.name, async ({ page, context }) => {
      await open(page, context, screen.url, screen);
      await expect(page.locator(screen.ready).first()).toBeVisible({
        timeout: 10000,
      });
      await stopTransitions(page);
      const stops = await walkWithTab(page);
      expect(stops.length).toBeGreaterThan(0);
      expect(
        stops.filter((stop) => !stop.ring),
        "Tab stops that show no focus ring",
      ).toEqual([]);
      expect(
        await missedByTab(page, screen.scope),
        "elements a mouse can click that Tab never reached",
      ).toEqual([]);
    });
  }
});

// The axe check runs in the visual suite, before each screenshot. A
// screenshot added without it would leave that screen unchecked, so
// the two are counted here.
test("every screenshot in the visual suite is checked by axe", () => {
  const source = require("fs").readFileSync(
    require("path").join(__dirname, "visual.spec.js"),
    "utf8",
  );
  const lines = source.split("\n");
  const unchecked = [];
  lines.forEach((line, i) => {
    if (!line.includes(".toHaveScreenshot(")) return;
    if (lines[i - 1].trim() !== "await expectAccessible(page);") {
      unchecked.push(`visual.spec.js:${i + 1}`);
    }
  });
  expect(unchecked, "screenshots with no axe check just before").toEqual([]);
});

test("expectAccessible catches a CSS orientation lock", async ({ page }) => {
  await page.setContent(`<!doctype html>
    <html lang="en">
      <head>
        <title>Orientation lock test</title>
        <style>
          @media screen and (min-width: 320px) and (max-width: 767px) and (orientation: landscape) {
            html { transform: rotate(-90deg); }
          }
        </style>
      </head>
      <body><main><h1>Locked</h1></main></body>
    </html>`);
  await expect(expectAccessible(page)).rejects.toThrow(/css-orientation-lock/);
});
