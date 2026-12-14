const { test, expect, httpFailurePattern } = require("../helpers/test");
const { setupAuthenticatedPage, FROZEN_NOW } = require("../helpers/setup");
const { nextKey } = require("../helpers/accessibility");
const mealFixture = require("../fixtures/meal.json");

function prevKey(page) {
  return page.context().browser().browserType().name() === "webkit"
    ? "Alt+Shift+Tab"
    : "Shift+Tab";
}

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

async function setupMealWithPusher(page, context, options = {}) {
  const { mealState } = await setupAuthenticatedPage(page, context, options);
  await page.addInitScript(() => {
    window.__pusherChannels = {};
    window.Pusher = function () {
      this.connection = {
        socket_id: "me-socket",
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
  await page.clock.setFixedTime(FROZEN_NOW);
  await page.goto("/meals/42/edit/");
  await page.waitForLoadState("networkidle");
  return { mealState };
}

async function sendOtherSocketUpdate(page) {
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
}

function mealWithTwoCooksAndRetired() {
  return {
    ...mealFixture,
    residents: [
      ...mealFixture.residents,
      {
        id: 4,
        meal_id: 42,
        name: "D - Carol Davis",
        short_name: "Carol Davis",
        attending: false,
        attending_at: null,
        late: false,
        vegetarian: false,
        can_cook: true,
        active: false,
        attendance_version: 0,
      },
    ],
    bills: [
      { resident_id: 1, amount: "25.5", no_cost: false },
      { resident_id: 2, amount: "0.0", no_cost: false },
      { resident_id: 4, amount: "40.0", no_cost: false },
    ],
  };
}

test.describe("Live update while focused in CooksBox (#341)", () => {
  test("keeps focus in the cost field across a live update so typed characters are not lost", async ({
    page,
    context,
  }) => {
    await setupMealWithPusher(page, context);

    const costInput = page.getByLabel("Set meal cost for Jane Smith");
    await costInput.focus();
    await expect(costInput).toBeFocused();
    const beforeValue = await costInput.inputValue();

    await sendOtherSocketUpdate(page);

    // Erase the two cent digits and type "99" right after the live update:
    // the field already holds "25.50", and the whole-cents rule refuses a
    // third decimal digit ("25.509"). With focus still in the field, this
    // replaces the cents with "99" ("25.99").
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("99");

    const after = await page.evaluate(() => ({
      activeTag: window.document.activeElement?.tagName,
      activeLabel: window.document.activeElement?.getAttribute("aria-label"),
    }));
    const afterValue = await costInput.inputValue();

    expect(
      after,
      `Focus dropped to ${after.activeTag}; typed "99" lost (before="${beforeValue}", after="${afterValue}")`,
    ).toEqual({
      activeTag: "INPUT",
      activeLabel: "Set meal cost for Jane Smith",
    });
    expect(afterValue).toContain("99");
  });

  test("keeps focus on the No cost switch across a live update", async ({
    page,
    context,
  }) => {
    await setupMealWithPusher(page, context);

    const noCost = page.getByLabel("No cost for Jane Smith");
    await noCost.focus();
    await expect(noCost).toBeFocused();

    await sendOtherSocketUpdate(page);

    await expect(noCost).toBeFocused();
  });

  test("keeps focus in the cost field when a live update arrives while typing and runs after the 2-second save", async ({
    page,
    context,
  }) => {
    await setupMealWithPusher(page, context);

    const costInput = page.getByLabel("Set meal cost for Jane Smith");
    await costInput.focus();
    await costInput.fill("30");

    // Live update arrives while the edit waits 2 seconds to save; it is put off.
    await page.evaluate(() => {
      for (const cb of window.__pusherChannels["meal-42"]?.update || []) {
        cb({ socket_id: "other-socket" });
      }
    });
    await expect(costInput).toBeFocused();

    // After the 2-second save finishes, afterBillsIdle() runs the put-off GET.
    const deferredRefetch = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    await page.clock.fastForward(2100);
    await deferredRefetch;

    // Typing ".50" right after the reload must stay in the field.
    await page.keyboard.type(".50");
    await expect(costInput).toBeFocused();
    await expect(costInput).toHaveValue("30.50");
  });

  test("keeps focus and typed text with the row when another person removes the cook above it", async ({
    page,
    context,
  }) => {
    const mealData = {
      ...mealFixture,
      bills: [
        { resident_id: 1, amount: "25.5", no_cost: false },
        { resident_id: 2, amount: "0.0", no_cost: false },
      ],
    };
    const { mealState } = await setupMealWithPusher(page, context, {
      mealData,
    });

    const bobCost = page.getByLabel("Set meal cost for Bob Johnson");
    await bobCost.focus();
    await bobCost.fill("12");

    // Another person removes Jane while Bob's edit waits 2 seconds to save.
    mealState.bills = [{ resident_id: 2, amount: "0.0", no_cost: false }];
    await page.evaluate(() => {
      for (const cb of window.__pusherChannels["meal-42"]?.update || []) {
        cb({ socket_id: "other-socket" });
      }
    });

    const deferredRefetch = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes("/api/v1/meals/42/cooks"),
    );
    await page.clock.fastForward(2100);
    await deferredRefetch;

    // Bob is now at row 0 and Jane is gone; focus and typed text stay on Bob.
    await expect(page.getByLabel("Set meal cost for Jane Smith")).toHaveCount(
      0,
    );
    await expect(bobCost).toBeFocused();
    await page.keyboard.type(".75");
    await expect(bobCost).toBeFocused();
    await expect(bobCost).toHaveValue("12.75");
  });

  test("keeps focus in a blank row's cook menu when another person adds a cook", async ({
    page,
    context,
  }) => {
    const { mealState } = await setupMealWithPusher(page, context);

    const menus = page.getByRole("combobox", { name: "Select meal cook" });
    await expect(menus.nth(1)).toHaveValue("");
    await menus.nth(1).focus();
    await expect(menus.nth(1)).toBeFocused();

    // Another person adds Bob. Bob appears above the blank row; the blank row keeps focus.
    mealState.bills = [
      { resident_id: 1, amount: "25.5", no_cost: false },
      { resident_id: 2, amount: "15.0", no_cost: false },
    ];
    await sendOtherSocketUpdate(page);

    await expect(menus.nth(1)).toHaveValue("2");
    await expect(menus.nth(1)).not.toBeFocused();
    await expect(menus.nth(2)).toHaveValue("");
    await expect(menus.nth(2)).toBeFocused();
  });

  test("keeps focus on the second empty row's cook menu when another person adds a cook, and saves a cook picked with the keyboard", async ({
    page,
    context,
  }) => {
    const mealData = {
      ...mealFixture,
      residents: [
        ...mealFixture.residents,
        {
          id: 4,
          meal_id: 42,
          name: "D - Carol Davis",
          short_name: "Carol Davis",
          attending: false,
          attending_at: null,
          late: false,
          vegetarian: false,
          can_cook: true,
          active: true,
          attendance_version: 0,
        },
      ],
      bills: [{ resident_id: 1, amount: "25.5", no_cost: false }],
    };
    const { mealState } = await setupMealWithPusher(page, context, {
      mealData,
    });

    const menus = page.getByRole("combobox", { name: "Select meal cook" });
    await expect(menus).toHaveCount(3);
    await expect(menus.nth(0)).toHaveValue("1");
    await expect(menus.nth(1)).toHaveValue("");
    await expect(menus.nth(2)).toHaveValue("");

    await menus.nth(2).focus();
    await expect(menus.nth(2)).toBeFocused();
    await page.evaluate(() => {
      window.__focusedMenuBefore = window.document.activeElement;
    });

    // Another person adds Bob; the first empty row is removed and the focused
    // second empty row stays as the exact same DOM node.
    mealState.bills = [
      { resident_id: 1, amount: "25.5", no_cost: false },
      { resident_id: 2, amount: "15.0", no_cost: false },
    ];
    await sendOtherSocketUpdate(page);

    await expect(menus).toHaveCount(3);
    await expect(menus.nth(0)).toHaveValue("1");
    await expect(menus.nth(1)).toHaveValue("2");
    await expect(menus.nth(2)).toHaveValue("");
    await expect(menus.nth(2)).toBeFocused();

    const sameNode = await page.evaluate(
      () => window.document.activeElement === window.__focusedMenuBefore,
    );
    expect(sameNode).toBe(true);
    await expect(
      page.getByRole("heading", { level: 2, name: /Cooks/i }),
    ).not.toBeFocused();
    await expect(page.getByRole("status")).toHaveText("");

    // Pick Carol with the keyboard in that focused menu and verify the add save.
    const savedEdits = [];
    await page.route("**/api/v1/meals/42/bills", async (route) => {
      const body = route.request().postDataJSON();
      savedEdits.push(body.edits);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          message: "Form submitted.",
          bills: [
            { resident_id: 1, amount: "25.5", no_cost: false },
            { resident_id: 2, amount: "15.0", no_cost: false },
            { resident_id: 4, amount: "0.0", no_cost: false },
          ],
        }),
      });
    });

    await page.keyboard.type("d");
    await expect(menus.nth(2)).toHaveValue("4");
    const saveReq = page.waitForRequest(
      (req) =>
        req.method() === "PATCH" &&
        req.url().includes("/api/v1/meals/42/bills"),
    );
    await page.clock.fastForward(2100);
    await saveReq;

    expect(savedEdits).toEqual([
      [
        {
          op: "add",
          resident_id: 4,
          to: { amount: "", no_cost: false },
        },
      ],
    ]);
  });

  test("moves focus to the Cooks heading with a ring and announces the cook's name when another person removes the focused cook", async ({
    page,
    context,
  }) => {
    const mealData = {
      ...mealFixture,
      bills: [
        { resident_id: 1, amount: "25.5", no_cost: false },
        { resident_id: 2, amount: "10.0", no_cost: false },
      ],
    };
    const { mealState } = await setupMealWithPusher(page, context, {
      mealData,
    });

    const cooksHeading = page.getByRole("heading", { name: "Cooks" });
    const statusLive = page.getByRole("status");
    const janeCost = page.getByLabel("Set meal cost for Jane Smith");
    const bobCost = page.getByLabel("Set meal cost for Bob Johnson");

    // 1. Focus in Jane's cost field via keyboard, then another person removes Jane.
    await tabTo(page, janeCost);
    await expect(janeCost).toBeFocused();

    mealState.bills = [{ resident_id: 2, amount: "10.0", no_cost: false }];
    await sendOtherSocketUpdate(page);

    await expect(janeCost).toHaveCount(0);
    await expect(cooksHeading).toBeFocused();
    await expect(bobCost).not.toBeFocused();
    await expect(statusLive).toHaveText(
      "Jane Smith is no longer a cook for this meal.",
    );

    const outline = await cooksHeading.evaluate((el) => {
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

    // Typing after the removal must not go into Bob's cost field.
    await page.keyboard.type("99");
    await expect(bobCost).toHaveValue("10.00");

    // 2. Focus inside an open question on Bob's row, then another person removes Bob.
    const bobNoCost = page.getByLabel("No cost for Bob Johnson");
    await tabTo(page, bobNoCost);
    await page.keyboard.press(" ");
    await expect(
      page.getByRole("alertdialog", { name: "Erase Bob Johnson's $10.00?" }),
    ).toBeVisible();

    mealState.bills = [];
    await sendOtherSocketUpdate(page);

    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(cooksHeading).toBeFocused();
    await expect(statusLive).toHaveText(
      "Bob Johnson is no longer a cook for this meal.",
    );
  });

  test("does not move focus or announce when another person removes a cook whose row does not have focus", async ({
    page,
    context,
  }) => {
    const mealData = {
      ...mealFixture,
      bills: [
        { resident_id: 1, amount: "25.5", no_cost: false },
        { resident_id: 2, amount: "10.0", no_cost: false },
      ],
    };
    const { mealState } = await setupMealWithPusher(page, context, {
      mealData,
    });

    const bobCost = page.getByLabel("Set meal cost for Bob Johnson");
    const statusLive = page.getByRole("status");
    await bobCost.focus();
    await expect(bobCost).toBeFocused();

    mealState.bills = [{ resident_id: 2, amount: "10.0", no_cost: false }];
    await sendOtherSocketUpdate(page);

    await expect(bobCost).toBeFocused();
    await expect(statusLive).toHaveText("");
  });

  test("keeps an open question open across an unrelated live update, and closes it with focus and press guard when its row changes", async ({
    page,
    context,
  }) => {
    const { mealState } = await setupMealWithPusher(page, context, {
      mealData: mealWithTwoCooksAndRetired(),
    });

    // 1. No cost question on Jane's row.
    const janeNoCost = page.getByLabel("No cost for Jane Smith");
    await tabTo(page, janeNoCost);
    await page.keyboard.press(" ");
    const eraseDialog = page.getByRole("alertdialog", {
      name: "Erase Jane Smith's $25.50?",
    });
    await expect(eraseDialog).toBeVisible();
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();

    // Live update changes Bob's cost only -> Jane's question stays open and focused.
    mealState.bills = [
      { resident_id: 1, amount: "25.5", no_cost: false },
      { resident_id: 2, amount: "15.0", no_cost: false },
      { resident_id: 4, amount: "40.0", no_cost: false },
    ];
    await sendOtherSocketUpdate(page);
    await expect(eraseDialog).toBeVisible();
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();

    // Live update changes Jane's cost -> question closes, focus goes to Jane's
    // No cost switch, and a press within 400 ms is ignored.
    mealState.bills = [
      { resident_id: 1, amount: "30.0", no_cost: false },
      { resident_id: 2, amount: "15.0", no_cost: false },
      { resident_id: 4, amount: "40.0", no_cost: false },
    ];
    await sendOtherSocketUpdate(page);

    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(janeNoCost).toBeFocused();
    await page.keyboard.press(" ");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(janeNoCost).not.toBeChecked();

    // After 400 ms, pressing Space opens the question with the new cost.
    await page.clock.fastForward(450);
    await page.keyboard.press(" ");
    await expect(
      page.getByRole("alertdialog", { name: "Erase Jane Smith's $30.00?" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    // 2. Remove retired cook question on Carol's row.
    const carolMenu = page
      .getByRole("combobox", { name: "Select meal cook" })
      .nth(2);
    await carolMenu.selectOption("");
    const removeDialog = page.getByRole("alertdialog", {
      name: "Remove Carol Davis as a cook?",
    });
    await expect(removeDialog).toBeVisible();
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();

    // Live update changes Bob's cost only -> Carol's question stays open and focused.
    mealState.bills = [
      { resident_id: 1, amount: "30.0", no_cost: false },
      { resident_id: 2, amount: "18.0", no_cost: false },
      { resident_id: 4, amount: "40.0", no_cost: false },
    ];
    await sendOtherSocketUpdate(page);
    await expect(removeDialog).toBeVisible();
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();

    // Live update changes Carol's No cost -> question closes, focus goes to Carol's
    // menu, and a change within 400 ms is ignored.
    mealState.bills = [
      { resident_id: 1, amount: "30.0", no_cost: false },
      { resident_id: 2, amount: "18.0", no_cost: false },
      { resident_id: 4, amount: "0.0", no_cost: true },
    ];
    await sendOtherSocketUpdate(page);

    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(carolMenu).toBeFocused();
    await carolMenu.selectOption("");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(carolMenu).toHaveValue("4");

    // After 400 ms, selecting blank asks again, and Shift+Tab / Enter still work.
    await page.clock.fastForward(450);
    await carolMenu.selectOption("");
    await expect(removeDialog).toBeVisible();
    await page.keyboard.press(prevKey(page));
    await expect(page.getByRole("button", { name: "Yes" })).toBeFocused();
  });

  test.describe("failed save reloads", () => {
    test.use({ allowedConsoleErrors: httpFailurePattern });

    test("moves focus to Cooks heading and does not overwrite Bob's cost when a cook change fails stale", async ({
      page,
      context,
    }) => {
      const { mealState } = await setupMealWithPusher(page, context, {
        mealData: {
          ...mealFixture,
          bills: [{ resident_id: 2, amount: "10.0", no_cost: false }],
        },
      });

      const patches = [];
      let bobServerAmount = "0.0";
      // Another person updated Bob's cost to blank ($0.0) on the server.
      mealState.bills = [{ resident_id: 2, amount: "0.0", no_cost: false }];

      await page.route("**/api/v1/meals/42/bills", async (route) => {
        const body = route.request().postDataJSON();
        patches.push(body);
        if (patches.length === 1) {
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({
              type: "stale",
              message:
                "Nothing was saved, because this meal changed after you loaded it: Bob Johnson's cost changed.",
              bills: mealState.bills,
            }),
          });
          return;
        }
        for (const edit of body.edits) {
          if (edit.resident_id === 2 && edit.to) {
            bobServerAmount = edit.to.amount;
          }
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            message: "Form submitted.",
            bills: [
              { resident_id: 2, amount: bobServerAmount, no_cost: false },
            ],
          }),
        });
      });

      const firstMenu = page
        .getByRole("combobox", { name: "Select meal cook" })
        .first();
      await firstMenu.selectOption("1"); // Jane Smith

      const janeCost = page.getByLabel("Set meal cost for Jane Smith");
      await janeCost.fill("20");
      await janeCost.focus();

      const reload = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/meals/42/cooks"),
      );
      await page.clock.fastForward(2100);
      await reload;

      // Continued typing after the reload must go nowhere and never change Bob's cost.
      await page.keyboard.type("33");
      await page.clock.fastForward(2100);

      expect(bobServerAmount).toBe("0.0");
      expect(patches).toHaveLength(1);
      const heading = page.locator("h2[data-cooks-heading='true']");
      await expect(heading).toBeFocused();
      await expect(page.getByRole("status")).toHaveText(
        "Jane Smith is no longer a cook for this meal.",
      );
      await expect(
        page.getByLabel("Set meal cost for Bob Johnson"),
      ).toHaveValue("");
    });

    test("blocks clicking and typing on the cook menu while the meal reloads after a failed save", async ({
      page,
      context,
    }) => {
      await setupMealWithPusher(page, context, {
        mealData: {
          ...mealFixture,
          bills: [{ resident_id: 1, amount: "25.5", no_cost: false }],
        },
      });

      const patches = [];
      let releaseReload;
      let resolveReloadStarted;
      const reloadStarted = new Promise((resolve) => {
        resolveReloadStarted = resolve;
      });
      await page.route("**/api/v1/meals/42/cooks", async (route) => {
        resolveReloadStarted();
        await new Promise((done) => {
          releaseReload = done;
        });
        await route.fallback();
      });

      await page.route("**/api/v1/meals/42/bills", async (route) => {
        patches.push(route.request().postDataJSON());
        await route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ message: "Save refused for test." }),
        });
      });

      const janeCost = page.getByLabel("Set meal cost for Jane Smith");
      await janeCost.fill("40");
      await page.clock.fastForward(2100);
      await reloadStarted;

      const janeMenu = page
        .getByRole("combobox", { name: "Select meal cook" })
        .first();
      const janeNoCostLabel = page
        .locator('label[for^="no_cost_switch-"]')
        .first();
      await expect(janeMenu).toHaveAttribute("aria-disabled", "true");
      await expect(janeMenu).toHaveValue("1");

      // While mealLoading is true, locked controls look disabled (not-allowed
      // cursor, dimmed No cost switch) while keeping full-contrast text.
      await expect(janeMenu).toHaveCSS("cursor", "not-allowed");
      await expect(janeMenu).toHaveCSS("opacity", "1");
      await expect(janeCost).toHaveCSS("cursor", "not-allowed");
      await expect(janeCost).toHaveCSS("opacity", "1");
      await expect(janeNoCostLabel).toHaveCSS("cursor", "not-allowed");
      await expect(janeNoCostLabel).toHaveCSS("opacity", "0.5");

      // Click the locked cook menu with the mouse (not Playwright's enabled-only
      // click), then focus it and press Space, ArrowDown, and a letter ("b" for
      // Bob). Nothing opens, changes, or sends.
      const box = await janeMenu.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await janeMenu.focus();
      await expect(janeMenu).toBeFocused();
      await page.keyboard.press(" ");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("b");
      await page.clock.fastForward(2100);

      await expect(janeMenu).toHaveValue("1");
      expect(patches).toHaveLength(1);

      releaseReload();
      await expect(janeMenu).not.toHaveAttribute("aria-disabled", "true");
      await expect(janeMenu).toHaveValue("1");
      await expect(janeCost).toHaveValue("25.50");
      await expect(janeNoCostLabel).toHaveCSS("opacity", "1");
      await expect(janeNoCostLabel).toHaveCSS("cursor", "pointer");
    });

    test("formats 5. to 5.00 and 0 to empty when leaving a cost box while its save is on its way", async ({
      page,
      context,
    }) => {
      const serverBills = {
        1: { resident_id: 1, amount: "10.0", no_cost: false },
        2: { resident_id: 2, amount: "10.0", no_cost: false },
      };
      await setupMealWithPusher(page, context, {
        mealData: {
          ...mealFixture,
          bills: Object.values(serverBills),
        },
      });

      let releaseSave = null;
      let notifySaveStarted = null;
      const waitForSaveStarted = () =>
        new Promise((resolve) => {
          notifySaveStarted = resolve;
        });

      await page.route("**/api/v1/meals/42/bills", async (route) => {
        const body = route.request().postDataJSON();
        if (notifySaveStarted) notifySaveStarted();
        await new Promise((done) => {
          releaseSave = done;
        });
        for (const edit of body.edits || []) {
          if (edit.to) {
            serverBills[edit.resident_id] = {
              resident_id: edit.resident_id,
              amount: edit.to.amount === "" ? "0.0" : edit.to.amount,
              no_cost: edit.to.no_cost,
            };
          }
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            message: "Form submitted.",
            bills: Object.values(serverBills),
          }),
        });
      });

      const janeCost = page.getByLabel("Set meal cost for Jane Smith");
      const bobCost = page.getByLabel("Set meal cost for Bob Johnson");
      const heading = page.getByRole("heading", { level: 2, name: /Cooks/i });

      // 1. Type "5.", wait 2s so save starts, click outside, let 200 OK finish with no reload.
      await janeCost.click();
      await janeCost.fill("");
      await page.keyboard.type("5.");
      await expect(janeCost).toHaveValue("5.");
      const save1Started = waitForSaveStarted();
      await page.clock.fastForward(2100);
      await save1Started;
      await expect(janeCost).toHaveAttribute("readonly", "");

      await heading.click();
      await expect(janeCost).toHaveValue("5.00");
      releaseSave();
      releaseSave = null;
      await expect(janeCost).not.toHaveAttribute("readonly", "");
      await expect(janeCost).toHaveValue("5.00");

      // 2. Type "0" over "$10.00", wait 2s so save starts, click outside, let 200 OK finish with no reload.
      await bobCost.click();
      await bobCost.fill("");
      await page.keyboard.type("0");
      await expect(bobCost).toHaveValue("0");
      const save2Started = waitForSaveStarted();
      await page.clock.fastForward(2100);
      await save2Started;
      await expect(bobCost).toHaveAttribute("readonly", "");

      await heading.click();
      await expect(bobCost).toHaveValue("");
      releaseSave();
      releaseSave = null;
      await expect(bobCost).not.toHaveAttribute("readonly", "");
      await expect(bobCost).toHaveValue("");
    });
  });
});
