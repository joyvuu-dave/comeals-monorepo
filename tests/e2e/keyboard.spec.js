// Keyboard use (challenge 32). Everything a mouse can do on these
// screens must work with Tab, Enter, Space and Escape alone, and the
// control that has the focus must show a ring.
const { test, expect } = require("../helpers/test");
const {
  FROZEN_NOW,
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
