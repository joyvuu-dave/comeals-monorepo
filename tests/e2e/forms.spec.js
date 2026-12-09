const { devices } = require("@playwright/test");
const { test, expect } = require("../helpers/test");
const { FROZEN_NOW, setupAuthenticatedPage } = require("../helpers/setup");
const { nextKey } = require("../helpers/accessibility");
const eventFixture = require("../fixtures/event.json");

// A create answered the way the server answers it: 200 and a message.
// The forms ignore the body on success, but it still matches the server's.
function fulfillCreated(route, message) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ message }),
  });
}

test.describe("Form CRUD", () => {
  test.describe("Events", () => {
    test.beforeEach(async ({ page, context }) => {
      await setupAuthenticatedPage(page, context);
    });

    test("create a new event sends POST with form data", async ({ page }) => {
      let eventPayload = null;
      let eventMethod = null;
      await page.route(/\/api\/v1\/events(\?.*)?$/, (route) => {
        eventMethod = route.request().method();
        if (eventMethod === "POST") {
          eventPayload = route.request().postDataJSON();
        }
        fulfillCreated(route, "Event has been created");
      });

      await page.goto("/calendar/all/2026-01-15/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator(".rbc-calendar")).toBeVisible({
        timeout: 10000,
      });

      // Click "Event" button in sidebar to open create modal
      await page.locator("text=Event").first().click();
      const modal = page.locator(".ReactModal__Content--after-open");
      await expect(modal).toBeVisible({ timeout: 5000 });

      // Fill in every field the server needs: a title, a day, and the
      // start and end times.
      await modal.locator("#event-new-title").fill("Test Event");
      await modal.locator("#event-new-day").click();
      await modal.getByRole("button", { name: /January 20/ }).click();
      await modal
        .locator("#event-new-start-time")
        .selectOption({ label: "7:00 PM" });
      await modal
        .locator("#event-new-end-time")
        .selectOption({ label: "9:00 PM" });

      // Submit
      const submitButton = modal.locator("button:has-text('Create')");
      await expect(submitButton).toBeVisible();
      await submitButton.click();

      // API: POST with every field, each from its own input
      await expect.poll(() => eventPayload, { timeout: 5000 }).toBeTruthy();
      expect(eventMethod).toBe("POST");
      expect(eventPayload).toEqual({
        title: "Test Event",
        description: "",
        start_year: 2026,
        start_month: 1,
        start_day: 20,
        start_hours: "19",
        start_minutes: "00",
        end_hours: "21",
        end_minutes: "00",
        all_day: false,
      });

      // Saved: the form closes without asking.
      await expect(modal).toHaveCount(0);
    });

    // The discard gate (ADR 0006): a dirty form never closes without asking.
    test("dismissing a dirty form asks, Keep editing keeps it, Discard closes it", async ({
      page,
    }) => {
      await page.goto("/calendar/all/2026-01-15/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator(".rbc-calendar")).toBeVisible({
        timeout: 10000,
      });

      await page.locator("text=Event").first().click();
      const modal = page.locator(".ReactModal__Content--after-open").first();
      await expect(modal).toBeVisible({ timeout: 5000 });
      await modal.locator("#event-new-title").fill("Movie Night");

      // Escape on a dirty form asks instead of closing.
      await page.keyboard.press("Escape");
      const confirmOverlay = page.locator(".ReactModal__Overlay").last();
      await expect(
        confirmOverlay.locator("text=Discard your changes?"),
      ).toBeVisible({ timeout: 5000 });

      // Keep editing returns to the form with the changes intact.
      await confirmOverlay.locator('button:has-text("Keep editing")').click();
      await expect(modal.locator("#event-new-title")).toHaveValue(
        "Movie Night",
      );

      // The X asks too; Discard (armed after 400ms) closes the modal.
      await modal.locator(".close-button").click();
      await expect(
        page
          .locator(".ReactModal__Overlay")
          .last()
          .locator("text=Discard your changes?"),
      ).toBeVisible({ timeout: 5000 });
      await page.waitForTimeout(450);
      await page
        .locator(".ReactModal__Overlay")
        .last()
        .locator('button:has-text("Discard")')
        .click();
      await page.waitForSelector(".ReactModal__Content--after-open", {
        state: "detached",
      });
    });

    // The whole gate must work without a mouse: Escape asks, Enter is
    // a no that puts focus back in the field, Tab + Enter is a
    // deliberate yes.
    test("keyboard only: Escape asks, Enter keeps editing with focus restored, Tab+Enter discards", async ({
      page,
    }) => {
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const modal = page.locator(".ReactModal__Content--after-open").first();
      await expect(modal.locator("#event-new-title")).toBeVisible();

      await modal.locator("#event-new-title").focus();
      await page.keyboard.type("Movie Night");

      await page.keyboard.press("Escape");
      await expect(page.locator("text=Discard your changes?")).toBeVisible();

      // Keep editing holds focus, so Enter is a no — and focus goes
      // back to the field the user was typing in.
      await page.keyboard.press("Enter");
      await expect(
        page.locator("text=Discard your changes?"),
      ).not.toBeVisible();
      await expect(modal.locator("#event-new-title")).toBeFocused();

      // Escape again, Tab to Discard (armed after 400ms), Enter closes.
      await page.keyboard.press("Escape");
      await expect(page.locator("text=Discard your changes?")).toBeVisible();
      await page.waitForTimeout(450);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await page.waitForSelector(".ReactModal__Content--after-open", {
        state: "detached",
      });
    });

    test("edit an existing event loads its data into the form", async ({
      page,
    }) => {
      // The shared mock serves the generated event fixture; this route
      // only records the GET and hands it on.
      let eventGetUrl = null;
      await page.route("**/api/v1/events/**", (route) => {
        if (route.request().method() === "GET") {
          eventGetUrl = route.request().url();
        }
        route.fallback();
      });

      await page.goto("/calendar/all/2026-01-15/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator(".rbc-calendar")).toBeVisible({
        timeout: 10000,
      });

      // Click event to open edit modal
      await page.locator("text=Community Meeting").click();
      const modal = page.locator(".ReactModal__Content--after-open");
      await expect(modal).toBeVisible({ timeout: 10000 });
      await expect(modal.locator("h2:has-text('Edit Event')")).toBeVisible({
        timeout: 10000,
      });

      // The fields show the loaded event: 2026-01-28, 7:00 PM to
      // 9:00 PM in the community's zone.
      await expect(modal.locator("#event-edit-title")).toHaveValue(
        eventFixture.title,
      );
      await expect(modal.locator("#event-edit-description")).toHaveValue(
        eventFixture.description,
      );
      await expect(modal.locator("#event-edit-day")).toHaveValue("01/28/2026");
      await expect(modal.locator("#event-edit-start-time")).toHaveValue(
        "19:00",
      );
      await expect(modal.locator("#event-edit-end-time")).toHaveValue("21:00");
      await expect(modal.locator("#event-edit-all-day")).not.toBeChecked();

      // API: GET for event 70, the id the calendar tile links to
      expect(eventGetUrl).toMatch(
        new RegExp(`/api/v1/events/${eventFixture.id}$`),
      );
    });

    test("delete an event sends DELETE after confirmation", async ({
      page,
    }) => {
      let deleteUrl = null;
      let deleteMethod = null;
      await page.route("**/api/v1/events/**", (route) => {
        const method = route.request().method();
        if (method === "DELETE") {
          deleteMethod = method;
          deleteUrl = route.request().url();
          fulfillCreated(route, "Event has been removed");
          return;
        }
        // The GET falls through to the shared mock and its fixture.
        route.fallback();
      });

      await page.goto("/calendar/all/2026-01-15/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator(".rbc-calendar")).toBeVisible({
        timeout: 10000,
      });

      // Open event edit modal
      await page.locator("text=Community Meeting").click();
      const modal = page.locator(".ReactModal__Content--after-open");
      await expect(modal).toBeVisible({ timeout: 10000 });
      await expect(modal.locator("#event-edit-title")).toHaveValue(
        eventFixture.title,
        { timeout: 10000 },
      );

      // Click delete
      await modal.locator("button:has-text('Delete')").click();

      // Confirmation modal should appear
      const confirmOverlay = page.locator(".ReactModal__Overlay").last();
      await expect(
        confirmOverlay.locator("text=Do you really want to delete this event?"),
      ).toBeVisible({ timeout: 5000 });
      // The confirm button is armed only after 400ms (ConfirmModal's
      // armMs), so a click cannot land before a person could read the
      // question. Wait past the delay, then click.
      await page.waitForTimeout(450);
      await confirmOverlay
        .locator('.button-warning:has-text("Delete")')
        .click();

      // API: DELETE to /events/70/delete, the only delete route the
      // server has for an event (config/routes.rb)
      await expect.poll(() => deleteMethod, { timeout: 5000 }).toBe("DELETE");
      expect(deleteUrl).toMatch(
        new RegExp(`/api/v1/events/${eventFixture.id}/delete$`),
      );

      // Deleted: every modal closes.
      await expect(
        page.locator(".ReactModal__Content--after-open"),
      ).toHaveCount(0);
    });
  });

  test.describe("Common House Reservations", () => {
    test.beforeEach(async ({ page, context }) => {
      await setupAuthenticatedPage(page, context);
    });

    test("create a new common house reservation sends POST", async ({
      page,
    }) => {
      let postPayload = null;
      let postMethod = null;
      await page.route(
        /\/api\/v1\/common-house-reservations(\?.*)?$/,
        (route) => {
          postMethod = route.request().method();
          if (postMethod === "POST") {
            postPayload = route.request().postDataJSON();
          }
          fulfillCreated(route, "Common House Reservation has been created");
        },
      );

      await page.goto("/calendar/all/2026-01-15/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator(".rbc-calendar")).toBeVisible({
        timeout: 10000,
      });

      // Click "Common House" button in sidebar
      await page.locator("text=Common House").first().click();
      const modal = page.locator(".ReactModal__Content--after-open");
      await expect(modal).toBeVisible({ timeout: 5000 });

      // Pick Bob (id 2 in hosts.json), not the first host, so a select
      // that always sent the first option would fail.
      const residentSelect = modal.locator("#ch-new-resident");
      await expect(residentSelect).toBeVisible({ timeout: 3000 });
      await residentSelect.selectOption({ label: "B - Bob Johnson" });
      await modal.locator("#ch-new-title").fill("Book Club");
      await modal.locator("#ch-new-day").click();
      await modal.getByRole("button", { name: /January 20/ }).click();
      await modal
        .locator("#ch-new-start-time")
        .selectOption({ label: "7:00 PM" });
      await modal
        .locator("#ch-new-end-time")
        .selectOption({ label: "9:00 PM" });

      // Submit
      const submitButton = modal.locator("button:has-text('Create')");
      await expect(submitButton).toBeVisible();
      await submitButton.click();

      // API: POST with every field, each from its own input
      await expect.poll(() => postPayload, { timeout: 5000 }).toBeTruthy();
      expect(postMethod).toBe("POST");
      expect(postPayload).toEqual({
        resident_id: "2",
        title: "Book Club",
        start_year: 2026,
        start_month: 1,
        start_day: 20,
        start_hours: "19",
        start_minutes: "00",
        end_hours: "21",
        end_minutes: "00",
      });

      // Saved: the form closes without asking.
      await expect(modal).toHaveCount(0);
    });
  });

  test.describe("Guest Room Reservations", () => {
    test.beforeEach(async ({ page, context }) => {
      await setupAuthenticatedPage(page, context);
    });

    test("create a new guest room reservation sends POST", async ({ page }) => {
      let postPayload = null;
      let postMethod = null;
      await page.route(
        /\/api\/v1\/guest-room-reservations(\?.*)?$/,
        (route) => {
          postMethod = route.request().method();
          if (postMethod === "POST") {
            postPayload = route.request().postDataJSON();
          }
          fulfillCreated(route, "Guest Room Reservation has been created");
        },
      );

      await page.goto("/calendar/all/2026-01-15/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator(".rbc-calendar")).toBeVisible({
        timeout: 10000,
      });

      // Click "Guest Room" button in sidebar
      await page
        .getByRole("button", { name: "Guest Room", exact: true })
        .click();
      const modal = page.locator(".ReactModal__Content--after-open");
      await expect(modal).toBeVisible({ timeout: 5000 });

      // Pick Bob (id 2 in hosts.json), not the first host, and a day.
      const hostSelect = modal.locator("#guest-room-new-host");
      await expect(hostSelect).toBeVisible({ timeout: 3000 });
      await hostSelect.selectOption({ label: "B - Bob Johnson" });
      await modal.locator("#guest-room-new-day").click();
      await modal.getByRole("button", { name: /January 20/ }).click();

      // Submit
      const submitButton = modal.locator("button:has-text('Create')");
      await expect(submitButton).toBeVisible();
      await submitButton.click();

      // API: POST with the picked host and day
      await expect.poll(() => postPayload, { timeout: 5000 }).toBeTruthy();
      expect(postMethod).toBe("POST");
      expect(postPayload).toEqual({ resident_id: "2", date: "2026-01-20" });

      // Saved: the form closes without asking.
      await expect(modal).toHaveCount(0);
    });

    // Regression: react-day-picker stops its day click's propagation,
    // which used to leave react-modal's shouldClose flag at false —
    // after picking a day, the first click outside the form did nothing
    // and showed nothing, and only the second one raised the discard
    // question. The overlay now tracks press and release itself (see
    // calendar/show.jsx), so ONE full click outside must ask.
    test("after picking a day, one click outside the form asks", async ({
      page,
    }) => {
      await page.goto("/calendar/all/2026-01-15/guest-room-reservations/new/");
      await page.waitForLoadState("networkidle");
      const modal = page.locator(".ReactModal__Content--after-open").first();
      await expect(modal.locator("#guest-room-new-day")).toBeVisible({
        timeout: 5000,
      });

      await modal.locator("#guest-room-new-day").click();
      await modal.getByRole("button", { name: /January 20/ }).click();

      await page
        .locator(".ReactModal__Overlay")
        .first()
        .click({ position: { x: 8, y: 8 } });

      await expect(
        page
          .locator(".ReactModal__Overlay")
          .last()
          .locator("text=Discard your changes?"),
      ).toBeVisible({ timeout: 3000 });
    });

    test("closes only when the press and release are both on the overlay", async ({
      page,
    }) => {
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const modal = page.locator(".ReactModal__Content--after-open").first();
      await expect(modal).toBeVisible({ timeout: 5000 });
      const box = await modal.boundingBox();
      const insideX = box.x + box.width / 2;
      const insideY = box.y + box.height / 2;

      // Press on the overlay, move inside the form, release: stays open.
      await page.mouse.move(8, 8);
      await page.mouse.down();
      await page.mouse.move(insideX, insideY);
      await page.mouse.up();
      await expect(modal).toBeVisible();

      // Press inside the form, move to the overlay, release: stays open.
      await page.mouse.move(insideX, insideY);
      await page.mouse.down();
      await page.mouse.move(8, 8);
      await page.mouse.up();
      await expect(modal).toBeVisible();

      // Right-click and middle-click on the overlay do not close a clean
      // form, nor does pressing one button and releasing another.
      await page.mouse.click(8, 8, { button: "right" });
      await expect(modal).toBeVisible();
      await page.mouse.click(8, 8, { button: "middle" });
      await expect(modal).toBeVisible();

      await page.mouse.move(8, 8);
      await page.mouse.down({ button: "left" });
      await page.mouse.up({ button: "right" });
      await page.mouse.move(insideX, insideY);
      await page.mouse.up({ button: "left" });
      await expect(modal).toBeVisible();

      await page.mouse.move(8, 8);
      await page.mouse.down({ button: "right" });
      await page.mouse.up({ button: "left" });
      await page.mouse.move(insideX, insideY);
      await page.mouse.up({ button: "right" });
      await expect(modal).toBeVisible();

      // Right-click, middle-click, and mixed buttons on the overlay do
      // not open the discard question on a changed form.
      await modal.getByLabel("Title").fill("Changed");
      await page.mouse.click(8, 8, { button: "right" });
      await expect(page.getByText("Discard your changes?")).toHaveCount(0);
      await page.mouse.click(8, 8, { button: "middle" });
      await expect(page.getByText("Discard your changes?")).toHaveCount(0);

      await page.mouse.move(8, 8);
      await page.mouse.down({ button: "left" });
      await page.mouse.up({ button: "right" });
      await page.mouse.move(insideX, insideY);
      await page.mouse.up({ button: "left" });
      await expect(page.getByText("Discard your changes?")).toHaveCount(0);

      await page.mouse.move(8, 8);
      await page.mouse.down({ button: "right" });
      await page.mouse.up({ button: "left" });
      await page.mouse.move(insideX, insideY);
      await page.mouse.up({ button: "right" });
      await expect(page.getByText("Discard your changes?")).toHaveCount(0);

      // Clear the change and do a main-button press and release on the
      // overlay: closes.
      await modal.getByLabel("Title").fill("");
      await page.mouse.move(8, 8);
      await page.mouse.down();
      await page.mouse.up();
      await expect(modal).toHaveCount(0);
    });

    test("day picker stays open on clicks inside it in a real dialog and shows no day focus on click", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const dialog = page.getByRole("dialog", { name: "New Event" });
      const dayField = dialog.getByLabel("Day", { exact: true });

      // Opening with a mouse click leaves no day focused and draws no
      // shadow or focus ring on any day button.
      await dayField.click();
      const grid = dialog.getByRole("grid");
      await expect(grid).toBeVisible();
      const todayBtn = dialog.getByRole("button", {
        name: /Today, Thursday, January 15, 2026/,
      });
      await expect(todayBtn).not.toBeFocused();
      const todayCue = await todayBtn.evaluate((el) => {
        const s = window.getComputedStyle(el);
        return { outlineStyle: s.outlineStyle, boxShadow: s.boxShadow };
      });
      expect(todayCue).toEqual({ outlineStyle: "none", boxShadow: "none" });

      // Clicking Next Month, Previous Month, month heading, and weekday
      // heading keeps the picker open in both Chromium and WebKit.
      await dialog
        .getByRole("button", { name: "Go to the Next Month" })
        .click();
      await expect(grid).toHaveAttribute("aria-label", "February 2026");

      await dialog
        .getByRole("button", { name: "Go to the Previous Month" })
        .click();
      await expect(grid).toHaveAttribute("aria-label", "January 2026");

      await dialog.getByText("January 2026").click();
      await expect(grid).toBeVisible();

      await dialog.locator("th", { hasText: "Mo" }).click();
      await expect(grid).toBeVisible();

      // Clicking a disabled day keeps the picker open (Jan 10, 2016 is
      // before the 10-year window starting 2016-01-15).
      await page.goto("/calendar/all/2016-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const oldDialog = page.getByRole("dialog", { name: "New Event" });
      await oldDialog.getByLabel("Day", { exact: true }).click();
      const oldGrid = oldDialog.getByRole("grid");
      await expect(oldGrid).toBeVisible();
      const disabledBox = await oldDialog
        .getByRole("button", { name: /January 10, 2016/ })
        .boundingBox();
      await page.mouse.click(
        disabledBox.x + disabledBox.width / 2,
        disabledBox.y + disabledBox.height / 2,
      );
      await expect(oldGrid).toBeVisible();

      // Clicking a valid day picks it and closes the picker.
      await oldDialog.getByRole("button", { name: /January 20, 2016/ }).click();
      await expect(oldGrid).toBeHidden();
      await expect(oldDialog.getByLabel("Day", { exact: true })).toHaveValue(
        "01/20/2016",
      );

      // Clicking outside the picker closes it.
      await oldDialog.getByLabel("Day", { exact: true }).click();
      await expect(oldGrid).toBeVisible();
      await oldDialog.getByLabel("Title").click();
      await expect(oldGrid).toBeHidden();
    });

    test("day picker stays open on touch taps inside it in a real dialog", async ({
      browser,
    }) => {
      const touchCtx = await browser.newContext({
        hasTouch: true,
        viewport: { width: 390, height: 844 },
      });
      const touchPage = await touchCtx.newPage();
      await setupAuthenticatedPage(touchPage, touchCtx);
      await touchPage.clock.setFixedTime(FROZEN_NOW);
      await touchPage.goto("/calendar/all/2026-01-15/events/new/");
      await touchPage.waitForLoadState("networkidle");
      const dialog = touchPage.getByRole("dialog", { name: "New Event" });
      const dayField = dialog.getByLabel("Day", { exact: true });

      await dayField.tap();
      const grid = dialog.getByRole("grid");
      await expect(grid).toBeVisible();
      await expect(
        dialog.getByRole("button", {
          name: /Today, Thursday, January 15, 2026/,
        }),
      ).not.toBeFocused();

      const expectTouchNormalStop = async () => {
        const state = await touchPage.evaluate(() => ({
          tag: window.document.activeElement?.tagName,
          tabIndex: window.document.activeElement?.getAttribute("tabindex"),
        }));
        expect(state.tag).not.toBe("BODY");
        expect(state.tabIndex).not.toBe("-1");
      };

      await dialog.getByRole("button", { name: "Go to the Next Month" }).tap();
      await expect(grid).toHaveAttribute("aria-label", "February 2026");
      await expectTouchNormalStop();

      await dialog
        .getByRole("button", { name: "Go to the Previous Month" })
        .tap();
      await expect(grid).toHaveAttribute("aria-label", "January 2026");
      await expectTouchNormalStop();

      await dialog.getByText("January 2026").tap();
      await expect(grid).toBeVisible();
      await expectTouchNormalStop();

      await dialog.locator("th", { hasText: "Mo" }).tap();
      await expect(grid).toBeVisible();
      await expectTouchNormalStop();

      await dialog.getByRole("button", { name: /January 20, 2026/ }).tap();
      await expect(grid).toBeHidden();
      await expect(dayField).toHaveValue("01/20/2026");

      // Tapping outside the picker closes it and focuses the tapped field.
      await dayField.tap();
      await expect(grid).toBeVisible();
      await dialog.getByLabel("Title").tap();
      await expect(grid).toBeHidden();
      await expect(dialog.getByLabel("Title")).toBeFocused();

      // On a wider touch viewport with Delete visible beside the picker
      // while overscrolled, a single tap on Delete opens the confirm modal.
      await touchPage.setViewportSize({ width: 1280, height: 720 });
      await touchPage.goto(
        "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
      );
      await touchPage.waitForLoadState("networkidle");
      const chDialog = touchPage.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const chDay = chDialog.getByLabel("Day", { exact: true });
      const chGrid = chDialog.getByRole("grid");
      await expect(chDay).toBeEnabled();
      const closedMaxScroll = await touchPage.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        return Math.round(modal.scrollHeight - modal.clientHeight);
      });
      await chDay.tap();
      await expect(chGrid).toBeVisible();
      const scrollTopBeforeTap = await touchPage.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = modal.scrollHeight;
        return Math.round(modal.scrollTop);
      });
      expect(scrollTopBeforeTap).toBeGreaterThan(closedMaxScroll);
      const delBox = await chDialog
        .getByRole("button", { name: "Delete" })
        .boundingBox();
      await touchPage.touchscreen.tap(
        delBox.x + delBox.width / 2,
        delBox.y + delBox.height / 2,
      );
      await expect(
        touchPage.getByRole("dialog", {
          name: "Do you really want to delete this reservation?",
        }),
      ).toBeVisible();
      await expect(chGrid).toBeHidden();

      await touchCtx.close();
    });

    test("day picker clicks never leave focus on body or a tabindex=-1 popup, and Tab, Shift+Tab, and ArrowDown stay in normal order", async ({
      page,
    }) => {
      const key = nextKey(page);
      const prevKey = key === "Alt+Tab" ? "Alt+Shift+Tab" : "Shift+Tab";
      const readFocusState = () =>
        page.evaluate(() => {
          for (const animation of window.document.getAnimations()) {
            const timing =
              animation.effect && animation.effect.getComputedTiming();
            if (timing && timing.endTime === Infinity) continue;
            animation.finish();
          }
          const el = window.document.activeElement;
          const style = el ? window.getComputedStyle(el) : null;
          return {
            tag: el ? el.tagName : null,
            id: el ? el.id : "",
            ariaLabel: el ? el.getAttribute("aria-label") || "" : "",
            tabIndex: el ? el.getAttribute("tabindex") : null,
            inGrid: Boolean(el && el.closest('[role="grid"]')),
            focusVisible: Boolean(el && el.matches(":focus-visible")),
            outlineStyle: style ? style.outlineStyle : "",
            outlineWidth: style ? style.outlineWidth : "",
          };
        });
      const expectNormalStop = async () => {
        const state = await readFocusState();
        expect(state.tag).not.toBe("BODY");
        expect(state.tabIndex).not.toBe("-1");
        return state;
      };

      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const dialog = page.getByRole("dialog", { name: "New Event" });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");

      // Mouse open, then click Next Month, Previous Month, month heading,
      // and weekday heading: focus stays on a normal stop every time.
      await dayField.click();
      await expect(grid).toBeVisible();

      await dialog
        .getByRole("button", { name: "Go to the Next Month" })
        .click();
      await expect(grid).toHaveAttribute("aria-label", "February 2026");
      await expectNormalStop();

      // Tab (and Option+Tab in WebKit) after clicking Next Month stays in
      // the picker in normal order (never jumps to the dialog's Close
      // button) and shows the 3px ring.
      await page.keyboard.press(key);
      await expect(grid).toBeVisible();
      const afterTabFromNext = await expectNormalStop();
      expect(afterTabFromNext.ariaLabel).not.toBe("Close");
      expect(afterTabFromNext.outlineStyle).toBe("solid");
      expect(afterTabFromNext.outlineWidth).toBe("3px");

      // Click month heading -> Shift+Tab moves to the previous form field
      // (Description), never to Create, and closes the picker.
      await dayField.click();
      await expect(grid).toBeVisible();
      await dialog.getByText("February 2026").click();
      await expect(grid).toBeVisible();
      await expectNormalStop();
      await page.keyboard.press(prevKey);
      await expect(grid).toBeHidden();
      const afterShiftTab = await expectNormalStop();
      expect(afterShiftTab.id).toBe("event-new-description");

      // Click month heading -> ArrowDown moves into the days with the 3px ring.
      await dayField.click();
      await expect(grid).toBeVisible();
      await dialog.getByText("January 2026").click();
      await expect(grid).toBeVisible();
      await expectNormalStop();
      await page.keyboard.press("ArrowDown");
      await expect(grid).toBeVisible();
      const afterArrowDown = await expectNormalStop();
      expect(afterArrowDown.inGrid).toBe(true);
      expect(afterArrowDown.outlineStyle).toBe("solid");
      expect(afterArrowDown.outlineWidth).toBe("3px");

      // Keyboard open (day focused), then change month by mouse: removing
      // the focused day button never drops focus to body.
      await page.keyboard.press("Escape");
      await expect(grid).toBeHidden();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await expect(
        dialog.getByRole("button", {
          name: /Today, Thursday, January 15, 2026/,
        }),
      ).toBeFocused();
      await dialog
        .getByRole("button", { name: "Go to the Next Month" })
        .click();
      await expect(grid).toHaveAttribute("aria-label", "February 2026");
      await expectNormalStop();

      // Same month-change check when the new month has every day disabled
      // (Jan 2016 -> Previous Month -> Dec 2015, outside the 10-year window).
      await page.goto("/calendar/all/2016-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const oldDialog = page.getByRole("dialog", { name: "New Event" });
      const oldDay = oldDialog.getByLabel("Day", { exact: true });
      const oldGrid = oldDialog.getByRole("grid");
      await oldDay.focus();
      await page.keyboard.press("Enter");
      await expect(oldGrid).toBeVisible();
      await oldDialog
        .getByRole("button", { name: "Go to the Previous Month" })
        .click();
      await expect(oldGrid).toHaveAttribute("aria-label", "December 2015");
      await expectNormalStop();

      // Clicking a disabled day keeps the picker open and keeps focus on
      // a normal stop.
      const disabledBox = await oldDialog
        .getByRole("button", { name: /December 10, 2015/ })
        .boundingBox();
      await page.mouse.click(
        disabledBox.x + disabledBox.width / 2,
        disabledBox.y + disabledBox.height / 2,
      );
      await expect(oldGrid).toBeVisible();
      await expectNormalStop();

      // On a page with no tabindex="-1" dialog, clicks inside still keep
      // the picker open on a normal stop and ArrowDown still works.
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => {
        window.document
          .querySelector(".ReactModal__Content")
          .removeAttribute("tabindex");
      });
      const plainDay = page.getByLabel("Day", { exact: true });
      const plainGrid = page.getByRole("grid");
      await plainDay.click();
      await expect(plainGrid).toBeVisible();
      await page.getByRole("button", { name: "Go to the Next Month" }).click();
      await expect(plainGrid).toHaveAttribute("aria-label", "February 2026");
      await expectNormalStop();
      await page.getByText("February 2026").click();
      await expect(plainGrid).toBeVisible();
      await expectNormalStop();
      await page.keyboard.press("ArrowDown");
      const plainArrow = await expectNormalStop();
      expect(plainArrow.inGrid).toBe(true);
      await page.getByRole("heading", { name: "New Event" }).click();
      await expect(plainGrid).toBeHidden();
    });

    test("Tab and Shift+Tab out of an open Day picker land on the neighboring form control in real desktop Chrome and WebKit", async ({
      page,
      browser,
    }, testInfo) => {
      if (testInfo.project.name === "chromium") {
        const ua = await page.evaluate(() => window.navigator.userAgent);
        expect(ua).toMatch(/\bChrome\//);
      }

      const forms = [
        {
          url: "/calendar/all/2026-01-15/events/new/",
          dialogName: "New Event",
          prev: { id: "event-new-description" },
          next: { id: "event-new-start-time" },
        },
        {
          url: "/calendar/all/2026-01-15/events/edit/70/",
          dialogName: "Edit Event",
          prev: { id: "event-edit-description" },
          next: { id: "event-edit-start-time" },
        },
        {
          url: "/calendar/all/2026-01-15/common-house-reservations/new/",
          dialogName: "New Common House Reservation",
          prev: { id: "ch-new-title" },
          next: { id: "ch-new-start-time" },
        },
        {
          url: "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
          dialogName: "Edit Common House Reservation",
          prev: { id: "ch-edit-title" },
          next: { id: "ch-edit-start-time" },
        },
        {
          url: "/calendar/all/2026-01-15/guest-room-reservations/new/",
          dialogName: "New Guest Room Reservation",
          prev: { id: "guest-room-new-host" },
          next: { buttonText: "Create" },
        },
        {
          url: "/calendar/all/2026-01-15/guest-room-reservations/edit/70/",
          dialogName: "Edit Guest Room Reservation",
          prev: { id: "guest-room-edit-host" },
          next: { buttonText: "Update" },
        },
      ];

      async function runTabOutChecks(targetPage, key, prevKey) {
        await targetPage.clock.setFixedTime(FROZEN_NOW);

        const readActive = () =>
          targetPage.evaluate(() => {
            for (const animation of window.document.getAnimations()) {
              const timing =
                animation.effect && animation.effect.getComputedTiming();
              if (timing && timing.endTime === Infinity) continue;
              animation.finish();
            }
            const el = window.document.activeElement;
            const s = el ? window.getComputedStyle(el) : null;
            return {
              tag: el ? el.tagName : null,
              id: el ? el.id : "",
              text: el ? (el.textContent || "").trim() : "",
              isModalContent: Boolean(
                el && el.classList.contains("ReactModal__Content"),
              ),
              outlineStyle: s ? s.outlineStyle : "",
              outlineWidth: s ? s.outlineWidth : "",
            };
          });

        const expectFocusedControl = async (expected) => {
          const active = await readActive();
          expect(active.isModalContent).toBe(false);
          if (expected.id) {
            expect(active.id).toBe(expected.id);
          } else {
            expect(active.tag).toBe("BUTTON");
            expect(active.text).toBe(expected.buttonText);
          }
          expect(active.outlineStyle).toBe("solid");
          expect(active.outlineWidth).toBe("3px");
        };

        for (const form of forms) {
          await targetPage.goto(form.url);
          await targetPage.waitForLoadState("networkidle");
          const dialog = targetPage.getByRole("dialog", {
            name: form.dialogName,
          });
          const dayField = dialog.getByLabel("Day", { exact: true });
          const grid = dialog.getByRole("grid");
          await expect(dayField).toBeEnabled();

          // Shift+Tab from the Day field while the picker is open -> previous control.
          await dayField.click();
          await expect(grid).toBeVisible();
          await targetPage.keyboard.press(prevKey);
          await expect(grid).toBeHidden();
          await expectFocusedControl(form.prev);

          // Tab past the last stop of the open picker -> next control.
          await dayField.focus();
          await targetPage.keyboard.press("Enter");
          await expect(grid).toBeVisible();
          await targetPage.keyboard.press(key);
          await expect(grid).toBeHidden();
          await expectFocusedControl(form.next);
        }

        // All-disabled month (Dec 2015, outside the 10-year window):
        // Tab past Next Month -> Start Time; Shift+Tab from Day -> Description.
        await targetPage.goto("/calendar/all/2015-12-01/events/new/");
        await targetPage.waitForLoadState("networkidle");
        const disabledDialog = targetPage.getByRole("dialog", {
          name: "New Event",
        });
        const disabledDay = disabledDialog.getByLabel("Day", { exact: true });
        const disabledGrid = disabledDialog.getByRole("grid");
        await disabledDay.focus();
        await targetPage.keyboard.press("Enter");
        await expect(disabledGrid).toBeVisible();
        await targetPage.keyboard.press(key); // Previous Month -> Next Month
        await targetPage.keyboard.press(key); // Next Month -> Start Time
        await expect(disabledGrid).toBeHidden();
        await expectFocusedControl({ id: "event-new-start-time" });

        await disabledDay.click();
        await expect(disabledGrid).toBeVisible();
        await targetPage.keyboard.press(prevKey);
        await expect(disabledGrid).toBeHidden();
        await expectFocusedControl({ id: "event-new-description" });

        // General watchDialogFocus case: any blur handler that mutates
        // dialog children during a native Tab must not pull focus to the
        // dialog itself.
        await targetPage.goto("/calendar/all/2026-01-15/events/new/");
        await targetPage.waitForLoadState("networkidle");
        const generalDialog = targetPage.getByRole("dialog", {
          name: "New Event",
        });
        const titleField = generalDialog.getByLabel("Title");
        await titleField.evaluate((el) => {
          const marker = window.document.createElement("span");
          el.parentElement.appendChild(marker);
          el.addEventListener(
            "blur",
            () => {
              marker.remove();
            },
            { once: true },
          );
        });
        await titleField.focus();
        await targetPage.keyboard.press(key);
        await expectFocusedControl({ id: "event-new-description" });

        // Day field outside a dialog (no tabindex="-1" dialog wrapper).
        await targetPage.evaluate(() => {
          window.document
            .querySelector(".ReactModal__Content")
            .removeAttribute("tabindex");
        });
        const plainDay = targetPage.getByLabel("Day", { exact: true });
        const plainGrid = targetPage.getByRole("grid");
        await plainDay.focus();
        await targetPage.keyboard.press("Enter");
        await expect(plainGrid).toBeVisible();
        await targetPage.keyboard.press(key);
        await expect(plainGrid).toBeHidden();
        await expectFocusedControl({ id: "event-new-start-time" });

        await plainDay.click();
        await expect(plainGrid).toBeVisible();
        await targetPage.keyboard.press(prevKey);
        await expect(plainGrid).toBeHidden();
        await expectFocusedControl({ id: "event-new-description" });
      }

      const key = nextKey(page);
      const prevKey = key === "Alt+Tab" ? "Alt+Shift+Tab" : "Shift+Tab";
      await runTabOutChecks(page, key, prevKey);

      // In WebKit with an iPad user agent, react-modal leaves Tab to
      // WebKit itself (scopeTab.js excludes iPad). Run the same checks
      // with Option+Tab so native WebKit Tab moves are covered too.
      if (testInfo.project.name === "webkit") {
        const ipadCtx = await browser.newContext({
          userAgent: devices["iPad (gen 11)"].userAgent,
        });
        try {
          const ipadPage = await ipadCtx.newPage();
          await setupAuthenticatedPage(ipadPage, ipadCtx);
          const ipadUa = await ipadPage.evaluate(
            () => window.navigator.userAgent,
          );
          expect(ipadUa).toMatch(/\biPad\b/);
          await runTabOutChecks(ipadPage, "Alt+Tab", "Alt+Shift+Tab");
        } finally {
          await ipadCtx.close();
        }
      }
    });

    test("clicking the Day field opens the picker on the first click after keyboard open and Tab out", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const key = nextKey(page);
      await page.goto(
        "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
      );
      await page.waitForLoadState("networkidle");
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");
      await expect(dayField).toBeEnabled();

      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await page.keyboard.press(key);
      await expect(grid).toBeHidden();
      await expect(dialog.getByLabel("Start Time")).toBeFocused();

      const box = await dayField.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(grid).toBeVisible();
    });

    test("clicking the Day field opens the picker on the first click after scrolling the dialog down and Tabbing out", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const key = nextKey(page);
      await page.goto(
        "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
      );
      await page.waitForLoadState("networkidle");
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");
      await expect(dayField).toBeEnabled();

      await dayField.click();
      await expect(grid).toBeVisible();
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = modal.scrollHeight;
      });
      for (let i = 0; i < 5; i++) {
        if (!(await grid.isVisible())) break;
        await page.keyboard.press(key);
      }
      await expect(grid).toBeHidden();
      await expect(dialog.getByLabel("Start Time")).toBeFocused();

      const box = await dayField.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(grid).toBeVisible();
    });

    test("clicking the Day field opens the picker on the first click after keyboard open and clicking outside", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");

      for (const outside of [
        () => dialog.getByLabel("Title"),
        () => dialog.getByLabel("Start Time"),
      ]) {
        await page.goto(url);
        await page.waitForLoadState("networkidle");
        await expect(dayField).toBeEnabled();

        await dayField.focus();
        await page.keyboard.press("Enter");
        await expect(grid).toBeVisible();
        await page.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          modal.scrollTop = modal.scrollHeight;
        });

        const outBox = await outside().boundingBox();
        await page.mouse.click(
          outBox.x + outBox.width - 10,
          outBox.y + outBox.height / 2,
        );
        await expect(grid).toBeHidden();

        const dayBox = await dayField.boundingBox();
        await page.mouse.click(
          dayBox.x + dayBox.width / 2,
          dayBox.y + dayBox.height / 2,
        );
        await expect(grid).toBeVisible();
      }
    });

    test("Escape still closes a dialog after focus leaves to an outside control that is later removed", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const dialog = page.getByRole("dialog", { name: "New Event" });
      await dialog.getByLabel("Title").focus();

      // Move focus to a control outside the dialog (so no focusin
      // reaches the dialog), wait one timer turn so watchDialogFocus's
      // timer clears its moving-focus flag, remove that outside control,
      // and mutate a child of the dialog so its observer runs.
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            const outside = window.document.createElement("button");
            outside.textContent = "Outside";
            window.document.body.appendChild(outside);
            outside.focus();
            window.setTimeout(() => {
              outside.remove();
              const modal = window.document.querySelector(
                ".ReactModal__Content",
              );
              const marker = window.document.createElement("span");
              modal.appendChild(marker);
              marker.remove();
              resolve();
            }, 0);
          }),
      );

      await expect(dialog).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("plain Tab moves through a closed calendar form and onto a button with a 3px focus ring", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const dialog = page.getByRole("dialog", { name: "New Event" });
      await dialog.getByLabel("Title").click();

      const expected = [
        { id: "event-new-description" },
        { id: "event-new-day" },
        { id: "event-new-start-time" },
        { id: "event-new-end-time" },
        { id: "event-new-all-day" },
        { tag: "BUTTON", text: "Create" },
      ];
      for (const stop of expected) {
        await page.keyboard.press("Tab");
        const active = await page.evaluate(() => {
          for (const animation of window.document.getAnimations()) {
            const timing =
              animation.effect && animation.effect.getComputedTiming();
            if (timing && timing.endTime === Infinity) continue;
            animation.finish();
          }
          const el = window.document.activeElement;
          const s = el ? window.getComputedStyle(el) : null;
          return {
            tag: el ? el.tagName : null,
            id: el ? el.id : "",
            text: el ? (el.textContent || "").trim() : "",
            outlineStyle: s ? s.outlineStyle : "",
            outlineWidth: s ? s.outlineWidth : "",
            pickerOpen: Boolean(window.document.querySelector('[role="grid"]')),
          };
        });
        expect(active.pickerOpen).toBe(false);
        if (stop.id) {
          expect(active.id).toBe(stop.id);
        } else {
          expect(active.tag).toBe(stop.tag);
          expect(active.text).toBe(stop.text);
        }
        expect(active.outlineStyle).toBe("solid");
        expect(active.outlineWidth).toBe("3px");
      }
    });

    test("plain Tab and Shift+Tab move through and out of an open Day picker with a 3px focus ring", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      const dialog = page.getByRole("dialog", { name: "New Event" });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");

      const readState = () =>
        page.evaluate(() => {
          for (const animation of window.document.getAnimations()) {
            const timing =
              animation.effect && animation.effect.getComputedTiming();
            if (timing && timing.endTime === Infinity) continue;
            animation.finish();
          }
          const el = window.document.activeElement;
          const s = el ? window.getComputedStyle(el) : null;
          return {
            tag: el ? el.tagName : null,
            id: el ? el.id : "",
            ariaLabel: el ? el.getAttribute("aria-label") || "" : "",
            text: el ? (el.textContent || "").trim() : "",
            inDialog: Boolean(el && el.closest(".ReactModal__Content")),
            isModalContent: Boolean(
              el && el.classList.contains("ReactModal__Content"),
            ),
            isBody: el === window.document.body,
            inGrid: Boolean(el && el.closest('[role="grid"]')),
            pickerOpen: Boolean(window.document.querySelector('[role="grid"]')),
            outlineStyle: s ? s.outlineStyle : "",
            outlineWidth: s ? s.outlineWidth : "",
          };
        });

      const expectRing = (state) => {
        expect(state.isBody).toBe(false);
        expect(state.isModalContent).toBe(false);
        expect(state.inDialog).toBe(true);
        expect(state.outlineStyle).toBe("solid");
        expect(state.outlineWidth).toBe("3px");
      };

      // Keyboard open: plain Shift+Tab walks backward through the month
      // arrows, Day field, and out to Description, then closes the picker.
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      expectRing(await readState());

      await page.keyboard.press("Shift+Tab");
      let st = await readState();
      expectRing(st);
      expect(st.ariaLabel).toBe("Go to the Next Month");
      expect(st.pickerOpen).toBe(true);

      await page.keyboard.press("Shift+Tab");
      st = await readState();
      expectRing(st);
      expect(st.ariaLabel).toBe("Go to the Previous Month");
      expect(st.pickerOpen).toBe(true);

      await page.keyboard.press("Shift+Tab");
      st = await readState();
      expectRing(st);
      expect(st.id).toBe("event-new-day");
      expect(st.pickerOpen).toBe(true);

      await page.keyboard.press("Shift+Tab");
      st = await readState();
      expectRing(st);
      expect(st.id).toBe("event-new-description");
      expect(st.pickerOpen).toBe(false);

      // Reopen with Enter, move back to Day, then walk forward with plain
      // Tab through Previous Month, Next Month, active day, and out to Start Time.
      await dayField.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");

      await page.keyboard.press("Tab");
      st = await readState();
      expectRing(st);
      expect(st.ariaLabel).toBe("Go to the Previous Month");
      expect(st.pickerOpen).toBe(true);

      await page.keyboard.press("Tab");
      st = await readState();
      expectRing(st);
      expect(st.ariaLabel).toBe("Go to the Next Month");
      expect(st.pickerOpen).toBe(true);

      await page.keyboard.press("Tab");
      st = await readState();
      expectRing(st);
      expect(st.inGrid).toBe(true);
      expect(st.pickerOpen).toBe(true);

      await page.keyboard.press("Tab");
      st = await readState();
      expectRing(st);
      expect(st.id).toBe("event-new-start-time");
      expect(st.pickerOpen).toBe(false);

      // Mouse open + click Next Month: plain Tab enters the picker with a
      // 3px ring; plain Shift+Tab leaves to Description and closes it.
      await dayField.click();
      await expect(grid).toBeVisible();
      await dialog
        .getByRole("button", { name: "Go to the Next Month" })
        .click();
      await page.keyboard.press("Tab");
      st = await readState();
      expectRing(st);
      expect(st.ariaLabel).toBe("Go to the Previous Month");
      expect(st.pickerOpen).toBe(true);

      await dayField.click();
      await dialog
        .getByRole("button", { name: "Go to the Next Month" })
        .click();
      await page.keyboard.press("Shift+Tab");
      st = await readState();
      expectRing(st);
      expect(st.id).toBe("event-new-description");
      expect(st.pickerOpen).toBe(false);

      // Plain Tab all the way round from mouse-open Day back to Day:
      // every stop stays inside the dialog and shows the 3px ring.
      await dayField.click();
      await expect(grid).toBeVisible();
      for (let i = 0; i < 15; i++) {
        await page.keyboard.press("Tab");
        st = await readState();
        expectRing(st);
        if (st.id === "event-new-day") break;
      }
      expect(st.id).toBe("event-new-day");

      // Plain Shift+Tab all the way round from keyboard-open Day back to Day:
      // every stop stays inside the dialog and shows the 3px ring.
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      let wrappedBack = false;
      for (let i = 0; i < 15; i++) {
        await page.keyboard.press("Shift+Tab");
        st = await readState();
        expectRing(st);
        if (i > 3 && st.id === "event-new-day") {
          wrappedBack = true;
          break;
        }
      }
      expect(wrappedBack).toBe(true);
    });

    test("clicking Delete, Start Time, or Day works on the first click after changing to a shorter month while scrolled to the end", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");
      const nextBtn = dialog.getByRole("button", {
        name: "Go to the Next Month",
      });
      const readScroll = () =>
        page.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          return {
            scrollTop: Math.round(modal.scrollTop),
            scrollHeight: Math.round(modal.scrollHeight),
            clientHeight: Math.round(modal.clientHeight),
          };
        });

      // 1. 5-row Jan 2026 -> 4-row Feb 2026 (mouse), then real click on Delete.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      const closedScroll = await readScroll();
      await dayField.click();
      await expect(grid).toHaveAttribute("aria-label", "January 2026");
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = modal.scrollHeight;
      });
      const janScroll = await readScroll();
      expect(janScroll.scrollHeight).toBeGreaterThan(closedScroll.scrollHeight);

      await nextBtn.click();
      await expect(grid).toHaveAttribute("aria-label", "February 2026");
      const febScroll = await readScroll();
      expect(febScroll.scrollHeight).toBeLessThan(janScroll.scrollHeight);
      expect(febScroll.scrollTop).toBeLessThan(janScroll.scrollTop);

      const deleteBox = await dialog
        .getByRole("button", { name: "Delete" })
        .boundingBox();
      await page.mouse.click(
        deleteBox.x + deleteBox.width / 2,
        deleteBox.y + deleteBox.height / 2,
      );
      await expect(
        page.getByRole("dialog", {
          name: "Do you really want to delete this reservation?",
        }),
      ).toBeVisible();

      // 2. 5-row Jan 2026 -> 4-row Feb 2026 (mouse), then real click on Start Time.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      await dayField.click();
      await expect(grid).toHaveAttribute("aria-label", "January 2026");
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = modal.scrollHeight;
      });
      await nextBtn.click();
      await expect(grid).toHaveAttribute("aria-label", "February 2026");

      await page.evaluate(() => {
        window.__clickTargets = {};
        for (const type of ["mousedown", "mouseup", "click"]) {
          window.document.addEventListener(
            type,
            (e) => {
              window.__clickTargets[type] = e.target ? e.target.id : "";
            },
            { capture: true, once: true },
          );
        }
      });
      const startBox = await dialog.getByLabel("Start Time").boundingBox();
      await page.mouse.click(
        startBox.x + startBox.width - 10,
        startBox.y + startBox.height / 2,
      );
      await expect(grid).toBeHidden();
      const startTargets = await page.evaluate(() => window.__clickTargets);
      expect(startTargets).toEqual({
        mousedown: "ch-edit-start-time",
        mouseup: "ch-edit-start-time",
        click: "ch-edit-start-time",
      });

      // 3. 6-row May 2026 -> 5-row June 2026 (keyboard arrow), then real click on Day.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toHaveAttribute("aria-label", "January 2026");
      await nextBtn.focus();
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("Enter");
      }
      await expect(grid).toHaveAttribute("aria-label", "May 2026");
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = modal.scrollHeight;
      });
      const mayScroll = await readScroll();
      await page.keyboard.press("Enter");
      await expect(grid).toHaveAttribute("aria-label", "June 2026");
      const juneScroll = await readScroll();
      expect(juneScroll.scrollHeight).toBeLessThan(mayScroll.scrollHeight);
      expect(juneScroll.scrollTop).toBeLessThan(mayScroll.scrollTop);

      await page.evaluate(() => {
        window.__dayTargets = {};
        for (const type of ["mousedown", "mouseup", "click"]) {
          window.document.addEventListener(
            type,
            (e) => {
              window.__dayTargets[type] = e.target ? e.target.id : "";
            },
            { capture: true, once: true },
          );
        }
      });
      const dayBox = await dayField.boundingBox();
      await page.mouse.click(
        dayBox.x + dayBox.width / 2,
        dayBox.y + dayBox.height / 2,
      );
      const dayTargets = await page.evaluate(() => window.__dayTargets);
      expect(dayTargets).toEqual({
        mousedown: "ch-edit-day",
        mouseup: "ch-edit-day",
        click: "ch-edit-day",
      });
    });

    // WebKit defers scroll-into-view on DayButton.focus() to the next
    // frame (2-14 ms after focusin). Wait until that scroll finishes
    // before measuring boxes or pressing the mouse in overscroll tests.
    async function waitForDialogOverscroll(page, closedMaxScroll) {
      await expect
        .poll(() =>
          page.evaluate(() =>
            Math.round(
              window.document.querySelector(".ReactModal__Content").scrollTop,
            ),
          ),
        )
        .toBeGreaterThan(closedMaxScroll);
    }

    test("clicking Delete while the Day picker is open and overscrolled works on the first click without shifting the dialog", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");
      const deleteBtn = dialog.getByRole("button", { name: "Delete" });

      for (const openHow of ["keyboard", "mouse_scrolled"]) {
        await page.goto(url);
        await page.waitForLoadState("networkidle");
        await expect(dayField).toBeEnabled();
        const closedMaxScroll = await page.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          return Math.round(modal.scrollHeight - modal.clientHeight);
        });

        if (openHow === "keyboard") {
          await dayField.focus();
          await page.keyboard.press("Enter");
          await expect(grid).toBeVisible();
          await waitForDialogOverscroll(page, closedMaxScroll);
        } else {
          await dayField.click();
          await expect(grid).toBeVisible();
          await page.evaluate(() => {
            const modal = window.document.querySelector(".ReactModal__Content");
            modal.scrollTop = modal.scrollHeight;
          });
        }

        await page.evaluate(() => {
          window.__pressLog = {};
          const modal = window.document.querySelector(".ReactModal__Content");
          for (const type of ["mousedown", "mouseup", "click"]) {
            window.document.addEventListener(
              type,
              (e) => {
                window.__pressLog[type] = {
                  tag: e.target ? e.target.tagName : "",
                  text: e.target ? (e.target.textContent || "").trim() : "",
                  scrollTop: Math.round(modal.scrollTop),
                };
              },
              { capture: true, once: true },
            );
          }
        });

        const box = await deleteBtn.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

        await expect(
          page.getByRole("dialog", {
            name: "Do you really want to delete this reservation?",
          }),
        ).toBeVisible();
        await expect(grid).toBeHidden();
        const log = await page.evaluate(() => window.__pressLog);
        expect(log.mousedown.scrollTop).toBeGreaterThan(closedMaxScroll);
        expect(log.mousedown.text).toBe("Delete");
        expect(log.mouseup.text).toBe("Delete");
        expect(log.click.text).toBe("Delete");
        expect(log.mouseup.scrollTop).toBe(log.mousedown.scrollTop);
      }
    });

    test("clicking Title while the Day picker is open and overscrolled lands mouseup and click on Title without shifting", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const titleField = dialog.getByLabel("Title");
      const grid = dialog.getByRole("grid");

      for (const openHow of ["keyboard", "mouse_scrolled"]) {
        await page.goto(url);
        await page.waitForLoadState("networkidle");
        await expect(dayField).toBeEnabled();
        const closedMaxScroll = await page.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          return Math.round(modal.scrollHeight - modal.clientHeight);
        });

        if (openHow === "keyboard") {
          await dayField.focus();
          await page.keyboard.press("Enter");
          await expect(grid).toBeVisible();
          await waitForDialogOverscroll(page, closedMaxScroll);
        } else {
          await dayField.click();
          await expect(grid).toBeVisible();
          await page.evaluate(() => {
            const modal = window.document.querySelector(".ReactModal__Content");
            modal.scrollTop = modal.scrollHeight;
          });
        }

        await page.evaluate(() => {
          window.__pressLog = {};
          const modal = window.document.querySelector(".ReactModal__Content");
          for (const type of ["mousedown", "mouseup", "click"]) {
            window.document.addEventListener(
              type,
              (e) => {
                window.__pressLog[type] = {
                  id: e.target ? e.target.id : "",
                  scrollTop: Math.round(modal.scrollTop),
                };
              },
              { capture: true, once: true },
            );
          }
        });

        const box = await titleField.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

        await expect(titleField).toBeFocused();
        await expect(grid).toBeHidden();
        const log = await page.evaluate(() => window.__pressLog);
        expect(log.mousedown.scrollTop).toBeGreaterThan(closedMaxScroll);
        expect(log.mousedown.id).toBe("ch-edit-title");
        expect(log.mouseup.id).toBe("ch-edit-title");
        expect(log.click.id).toBe("ch-edit-title");
        expect(log.mouseup.scrollTop).toBe(log.mousedown.scrollTop);
      }
    });

    test("clicking Start Time while the Day picker is open and overscrolled lands mouseup and click on Start Time without shifting", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const startTimeField = dialog.getByLabel("Start Time");
      const grid = dialog.getByRole("grid");

      for (const openHow of ["keyboard", "mouse_scrolled"]) {
        await page.goto(url);
        await page.waitForLoadState("networkidle");
        await expect(dayField).toBeEnabled();
        const closedMaxScroll = await page.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          return Math.round(modal.scrollHeight - modal.clientHeight);
        });

        if (openHow === "keyboard") {
          await dayField.focus();
          await page.keyboard.press("Enter");
          await expect(grid).toBeVisible();
          await waitForDialogOverscroll(page, closedMaxScroll);
        } else {
          await dayField.click();
          await expect(grid).toBeVisible();
          await page.evaluate(() => {
            const modal = window.document.querySelector(".ReactModal__Content");
            modal.scrollTop = modal.scrollHeight;
          });
        }

        await page.evaluate(() => {
          window.__pressLog = {};
          const modal = window.document.querySelector(".ReactModal__Content");
          for (const type of ["mousedown", "mouseup", "click"]) {
            window.document.addEventListener(
              type,
              (e) => {
                window.__pressLog[type] = {
                  id: e.target ? e.target.id : "",
                  scrollTop: Math.round(modal.scrollTop),
                };
              },
              { capture: true, once: true },
            );
          }
        });

        const box = await startTimeField.boundingBox();
        await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);

        await expect(startTimeField).toBeFocused();
        await expect(grid).toBeHidden();
        const log = await page.evaluate(() => window.__pressLog);
        expect(log.mousedown.scrollTop).toBeGreaterThan(closedMaxScroll);
        expect(log.mousedown.id).toBe("ch-edit-start-time");
        expect(log.mouseup.id).toBe("ch-edit-start-time");
        expect(log.click.id).toBe("ch-edit-start-time");
        expect(log.mouseup.scrollTop).toBe(log.mousedown.scrollTop);
      }
    });

    test("clicking Delete at 640x360 while the Day picker is open and overscrolled works on the first click", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 640, height: 360 });
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const grid = dialog.getByRole("grid");
      const deleteBtn = dialog.getByRole("button", { name: "Delete" });

      for (const openHow of ["keyboard", "mouse_scrolled"]) {
        await page.goto(url);
        await page.waitForLoadState("networkidle");
        await expect(dayField).toBeEnabled();
        const closedMaxScroll = await page.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          return Math.round(modal.scrollHeight - modal.clientHeight);
        });

        if (openHow === "keyboard") {
          await dayField.focus();
          await page.keyboard.press("Enter");
          await expect(grid).toBeVisible();
          await waitForDialogOverscroll(page, closedMaxScroll);
        } else {
          await dayField.click();
          await expect(grid).toBeVisible();
          await page.evaluate(() => {
            const modal = window.document.querySelector(".ReactModal__Content");
            modal.scrollTop = modal.scrollHeight;
          });
        }

        await page.evaluate(() => {
          window.__pressLog = {};
          const modal = window.document.querySelector(".ReactModal__Content");
          for (const type of ["mousedown", "mouseup", "click"]) {
            window.document.addEventListener(
              type,
              (e) => {
                window.__pressLog[type] = {
                  text: e.target ? (e.target.textContent || "").trim() : "",
                  scrollTop: Math.round(modal.scrollTop),
                };
              },
              { capture: true, once: true },
            );
          }
        });

        const box = await deleteBtn.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

        await expect(
          page.getByRole("dialog", {
            name: "Do you really want to delete this reservation?",
          }),
        ).toBeVisible();
        await expect(grid).toBeHidden();
        const log = await page.evaluate(() => window.__pressLog);
        expect(log.mousedown.scrollTop).toBeGreaterThan(closedMaxScroll);
        expect(log.mousedown.text).toBe("Delete");
        expect(log.mouseup.text).toBe("Delete");
        expect(log.click.text).toBe("Delete");
        expect(log.mouseup.scrollTop).toBe(log.mousedown.scrollTop);
      }
    });

    test("Keep editing puts focus back in the calendar dialog when the focused control was removed", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto(
        "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
      );
      await page.waitForLoadState("networkidle");

      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      await expect(dayField).toBeEnabled();

      // Make the form dirty, open the Day picker with Enter so a day
      // button has focus, then click the dark overlay to ask to discard.
      await dialog.getByLabel("Title").fill("Edited title");
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(dialog.getByRole("grid")).toBeVisible();

      await page.mouse.click(5, 5);
      const discardDialog = page.getByRole("dialog", {
        name: "Discard your changes?",
      });
      await expect(discardDialog).toBeVisible();

      await discardDialog.getByRole("button", { name: "Keep editing" }).click();
      await expect(discardDialog).toBeHidden();

      const focusState = await page.evaluate(() => {
        const active = window.document.activeElement;
        return {
          isBody: active === window.document.body,
          inDialog: Boolean(active && active.closest('[role="dialog"]')),
        };
      });
      expect(focusState.isBody).toBe(false);
      expect(focusState.inDialog).toBe(true);

      // Escape must still reach the calendar dialog and ask to discard again.
      await page.keyboard.press("Escape");
      await expect(discardDialog).toBeVisible();

      // Case 2: if the focused control inside the calendar dialog is
      // removed while ConfirmModal is open, Keep editing must still put
      // focus on the calendar dialog (not body) so Escape works.
      await discardDialog.getByRole("button", { name: "Keep editing" }).click();
      await expect(discardDialog).toBeHidden();
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        const tempBtn = window.document.createElement("button");
        tempBtn.type = "button";
        tempBtn.id = "temp-focus-control";
        tempBtn.textContent = "Temporary";
        modal.appendChild(tempBtn);
        tempBtn.focus();
      });
      await page.keyboard.press("Escape");
      await expect(discardDialog).toBeVisible();
      await page.evaluate(() => {
        window.document.querySelector("#temp-focus-control").remove();
      });
      await discardDialog.getByRole("button", { name: "Keep editing" }).click();
      await expect(discardDialog).toBeHidden();

      const focusAfterRemoval = await page.evaluate(() => {
        const active = window.document.activeElement;
        return {
          isBody: active === window.document.body,
          inDialog: Boolean(active && active.closest('[role="dialog"]')),
        };
      });
      expect(focusAfterRemoval.isBody).toBe(false);
      expect(focusAfterRemoval.inDialog).toBe(true);
      await page.keyboard.press("Escape");
      await expect(discardDialog).toBeVisible();
    });

    test("a press outside the Day picker that loses its release to another tab hides the picker and leaves later actions working", async ({
      page,
      context,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const titleField = dialog.getByLabel("Title");
      const deleteBtn = dialog.getByRole("button", { name: "Delete" });
      const grid = dialog.getByRole("grid");
      const prevKey =
        nextKey(page) === "Alt+Tab" ? "Alt+Shift+Tab" : "Shift+Tab";

      // Part 1: press outside -> switch to another tab and release there ->
      // return. Picker is gone, and click-open, Enter-open, and Tab out work.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      await dayField.click();
      await expect(grid).toBeVisible();

      const titleBox = await titleField.boundingBox();
      await page.mouse.move(
        titleBox.x + titleBox.width / 2,
        titleBox.y + titleBox.height / 2,
      );
      await page.mouse.down();
      const otherTab = await context.newPage();
      await otherTab.goto("about:blank");
      await otherTab.bringToFront();
      await otherTab.mouse.up();
      await otherTab.close();
      await page.bringToFront();

      await expect(grid).toBeHidden();

      // Click on Day opens it; Shift+Tab / Option+Shift+Tab out closes it.
      await dayField.click();
      await expect(grid).toBeVisible();
      await page.keyboard.press(prevKey);
      await expect(grid).toBeHidden();

      // Enter on Day opens it; Shift+Tab / Option+Shift+Tab backwards and
      // Tab / Option+Tab forwards both close it.
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await dayField.focus();
      await page.keyboard.press(prevKey);
      await expect(grid).toBeHidden();

      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await page.keyboard.press(nextKey(page));
      await expect(grid).toBeHidden();

      // Part 2: after a lost release on an overscrolled dialog, an ordinary
      // click on Delete removes the hidden spacer and activates Delete on
      // the first click.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      const closedMaxScroll = await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        return Math.round(modal.scrollHeight - modal.clientHeight);
      });
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await waitForDialogOverscroll(page, closedMaxScroll);

      const titleBox2 = await titleField.boundingBox();
      await page.mouse.move(
        titleBox2.x + titleBox2.width / 2,
        titleBox2.y + titleBox2.height / 2,
      );
      await page.mouse.down();
      const otherTab2 = await context.newPage();
      await otherTab2.goto("about:blank");
      await otherTab2.bringToFront();
      await otherTab2.mouse.up();
      await otherTab2.close();
      await page.bringToFront();

      await expect(grid).toBeHidden();
      const afterLost = await page.evaluate(() => {
        const wrapper =
          window.document.querySelector("#ch-edit-day").parentElement;
        const modal = window.document.querySelector(".ReactModal__Content");
        return {
          children: wrapper.children.length,
          scrollTop: Math.round(modal.scrollTop),
        };
      });
      expect(afterLost.children).toBe(2);
      expect(afterLost.scrollTop).toBeGreaterThan(closedMaxScroll);

      const delBox = await deleteBtn.boundingBox();
      await page.mouse.click(
        delBox.x + delBox.width / 2,
        delBox.y + delBox.height / 2,
      );
      await expect(
        page.getByRole("dialog", {
          name: "Do you really want to delete this reservation?",
        }),
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const wrapper =
              window.document.querySelector("#ch-edit-day").parentElement;
            const modal = window.document.querySelector(".ReactModal__Content");
            return {
              children: wrapper.children.length,
              scrollTop: Math.round(modal.scrollTop),
            };
          }),
        )
        .toEqual({
          children: 1,
          scrollTop: expect.any(Number),
        });
      const finalScrollTop = await page.evaluate(() =>
        Math.round(
          window.document.querySelector(".ReactModal__Content").scrollTop,
        ),
      );
      expect(finalScrollTop).toBeLessThanOrEqual(closedMaxScroll);
    });

    test("pressing outside hides the Day picker on mousedown without shifting an overscrolled dialog, then removes the spacer on release", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto(
        "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
      );
      await page.waitForLoadState("networkidle");

      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const startTimeField = dialog.getByLabel("Start Time");
      const deleteBtn = dialog.getByRole("button", { name: "Delete" });
      const grid = dialog.getByRole("grid");
      await expect(dayField).toBeEnabled();

      const closedMaxScroll = await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        return Math.round(modal.scrollHeight - modal.clientHeight);
      });

      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await waitForDialogOverscroll(page, closedMaxScroll);

      const scrollBeforeDown = await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        return {
          scrollTop: Math.round(modal.scrollTop),
          scrollHeight: Math.round(modal.scrollHeight),
        };
      });
      expect(scrollBeforeDown.scrollTop).toBeGreaterThan(closedMaxScroll);

      // Confirm that the open picker covers the left part of Start Time.
      const stBox = await startTimeField.boundingBox();
      const coveredPoint = { x: stBox.x + 12, y: stBox.y + stBox.height / 2 };
      const hitBeforeDown = await page.evaluate(({ x, y }) => {
        const el = window.document.elementFromPoint(x, y);
        return Boolean(el && el.closest(".rdp-root"));
      }, coveredPoint);
      expect(hitBeforeDown).toBe(true);

      // Press Delete and hold before releasing.
      const delBox = await deleteBtn.boundingBox();
      await page.mouse.move(
        delBox.x + delBox.width / 2,
        delBox.y + delBox.height / 2,
      );
      await page.mouse.down();

      // While held: the grid is gone right away, scrollTop and
      // scrollHeight have not moved, the hidden spacer stays in the
      // wrapper, and the previously covered Start Time field is exposed
      // under the pointer.
      await expect(grid).toBeHidden();
      const whileHeld = await page.evaluate(({ x, y }) => {
        const modal = window.document.querySelector(".ReactModal__Content");
        const wrapper =
          window.document.querySelector("#ch-edit-day").parentElement;
        const hit = window.document.elementFromPoint(x, y);
        return {
          scrollTop: Math.round(modal.scrollTop),
          scrollHeight: Math.round(modal.scrollHeight),
          wrapperChildren: wrapper.children.length,
          hitId: hit ? hit.id : "",
          hitInPicker: Boolean(hit && hit.closest(".rdp-root")),
        };
      }, coveredPoint);
      expect(whileHeld.scrollTop).toBe(scrollBeforeDown.scrollTop);
      expect(whileHeld.scrollHeight).toBe(scrollBeforeDown.scrollHeight);
      expect(whileHeld.wrapperChildren).toBe(2);
      expect(whileHeld.hitInPicker).toBe(false);
      expect(whileHeld.hitId).toBe("ch-edit-start-time");

      // Releasing finishes Delete on the first click and removes the spacer.
      await page.mouse.up();
      await expect(
        page.getByRole("dialog", {
          name: "Do you really want to delete this reservation?",
        }),
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const wrapper =
              window.document.querySelector("#ch-edit-day").parentElement;
            const modal = window.document.querySelector(".ReactModal__Content");
            return {
              wrapperChildren: wrapper.children.length,
              scrollTop: Math.round(modal.scrollTop),
            };
          }),
        )
        .toEqual({
          wrapperChildren: 1,
          scrollTop: expect.any(Number),
        });
      const scrollAfterUp = await page.evaluate(() =>
        Math.round(
          window.document.querySelector(".ReactModal__Content").scrollTop,
        ),
      );
      expect(scrollAfterUp).toBeLessThanOrEqual(closedMaxScroll);
    });

    test("clicking the Day label keeps an open picker open, and pressing outside while a day button has focus never leaves focus on body", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const dayLabel = dialog.locator('label[for="ch-edit-day"]');
      const titleField = dialog.getByLabel("Title");
      const grid = dialog.getByRole("grid");

      // Clicking the Day label when already open leaves the picker open
      // even after the 0 ms release timer runs.
      for (const openHow of ["mouse", "keyboard"]) {
        await page.goto(url);
        await page.waitForLoadState("networkidle");
        await expect(dayField).toBeEnabled();
        if (openHow === "mouse") {
          await dayField.click();
        } else {
          await dayField.focus();
          await page.keyboard.press("Enter");
        }
        await expect(grid).toBeVisible();

        const labelBox = await dayLabel.boundingBox();
        await page.mouse.click(
          labelBox.x + 10,
          labelBox.y + labelBox.height / 2,
        );
        await expect(grid).toBeVisible();
        await page.waitForTimeout(50);
        await expect(grid).toBeVisible();
      }

      const readFocus = () =>
        page.evaluate(() => {
          const active = window.document.activeElement;
          return {
            isBody: active === window.document.body,
            id: active ? active.id : "",
            isDialog: Boolean(
              active && active.classList.contains("ReactModal__Content"),
            ),
            inDialog: Boolean(active && active.closest(".ReactModal__Content")),
          };
        });

      // Focus on a day button -> press on a field (Title).
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await titleField.click();
      await expect(grid).toBeHidden();
      expect(await readFocus()).toEqual({
        isBody: false,
        id: "ch-edit-title",
        isDialog: false,
        inDialog: true,
      });

      // Focus on a day button -> press on empty space in the dialog (heading).
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      const h2Box = await dialog.locator("h2").boundingBox();
      await page.mouse.click(h2Box.x + 20, h2Box.y + h2Box.height / 2);
      await expect(grid).toBeHidden();
      const afterEmptySpace = await readFocus();
      expect(afterEmptySpace.isBody).toBe(false);
      expect(afterEmptySpace.isDialog).toBe(true);

      // Focus on a day button -> press on the dark overlay (held, then dragged
      // back inside so the dialog stays open).
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await page.mouse.move(5, 5);
      await page.mouse.down();
      await expect(grid).toBeHidden();
      await expect
        .poll(() => readFocus())
        .toEqual({
          isBody: false,
          id: "",
          isDialog: true,
          inDialog: true,
        });
      await page.mouse.move(h2Box.x + 20, h2Box.y + h2Box.height / 2);
      await page.mouse.up();
      expect(await readFocus()).toEqual({
        isBody: false,
        id: "",
        isDialog: true,
        inDialog: true,
      });
    });

    test("an outside control that stops mousedown propagation still works on the first click while overscrolled", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const titleField = dialog.getByLabel("Title");
      const deleteBtn = dialog.getByRole("button", { name: "Delete" });
      const grid = dialog.getByRole("grid");

      // Case 1: Title stops mousedown propagation in the bubble phase.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      const closedMaxScroll = await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        return Math.round(modal.scrollHeight - modal.clientHeight);
      });
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await waitForDialogOverscroll(page, closedMaxScroll);

      await page.evaluate(() => {
        const title = window.document.querySelector("#ch-edit-title");
        title.addEventListener("mousedown", (e) => e.stopPropagation());
        window.__pressLog = {};
        const modal = window.document.querySelector(".ReactModal__Content");
        for (const type of ["mousedown", "mouseup", "click"]) {
          window.document.addEventListener(
            type,
            (e) => {
              window.__pressLog[type] = {
                id: e.target ? e.target.id : "",
                scrollTop: Math.round(modal.scrollTop),
              };
            },
            { capture: true, once: true },
          );
        }
      });

      const titleBox = await titleField.boundingBox();
      await page.mouse.click(
        titleBox.x + titleBox.width / 2,
        titleBox.y + titleBox.height / 2,
      );
      await expect(titleField).toBeFocused();
      await expect(grid).toBeHidden();
      const titleLog = await page.evaluate(() => window.__pressLog);
      expect(titleLog.mousedown.scrollTop).toBeGreaterThan(closedMaxScroll);
      expect(titleLog.mousedown.id).toBe("ch-edit-title");
      expect(titleLog.mouseup.id).toBe("ch-edit-title");
      expect(titleLog.click.id).toBe("ch-edit-title");
      expect(titleLog.mouseup.scrollTop).toBe(titleLog.mousedown.scrollTop);

      // Case 2: Delete stops mousedown propagation in the bubble phase.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      const closedMaxScroll2 = await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        return Math.round(modal.scrollHeight - modal.clientHeight);
      });
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await waitForDialogOverscroll(page, closedMaxScroll2);

      await page.evaluate(() => {
        const buttons = [
          ...window.document.querySelectorAll(".ReactModal__Content button"),
        ];
        const del = buttons.find((b) => b.textContent.trim() === "Delete");
        del.addEventListener("mousedown", (e) => e.stopPropagation());
      });
      const delScrollBefore = await page.evaluate(() =>
        Math.round(
          window.document.querySelector(".ReactModal__Content").scrollTop,
        ),
      );
      expect(delScrollBefore).toBeGreaterThan(closedMaxScroll2);

      const delBox = await deleteBtn.boundingBox();
      await page.mouse.click(
        delBox.x + delBox.width / 2,
        delBox.y + delBox.height / 2,
      );
      await expect(
        page.getByRole("dialog", {
          name: "Do you really want to delete this reservation?",
        }),
      ).toBeVisible();
      await expect(grid).toBeHidden();
    });

    test("dragging an outside press off the control and releasing with no click removes the hidden scroll spacer", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const titleField = dialog.getByLabel("Title");
      const deleteBtn = dialog.getByRole("button", { name: "Delete" });
      const grid = dialog.getByRole("grid");

      // Part 1: press Delete, drag off onto Title, and release. Delete
      // must not open its confirmation, and the hidden spacer must leave
      // the document.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      const closedMaxScroll = await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        return Math.round(modal.scrollHeight - modal.clientHeight);
      });
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await waitForDialogOverscroll(page, closedMaxScroll);

      const delBox = await deleteBtn.boundingBox();
      const titleBox = await titleField.boundingBox();
      await page.mouse.move(
        delBox.x + delBox.width / 2,
        delBox.y + delBox.height / 2,
      );
      await page.mouse.down();
      await expect(grid).toBeHidden();
      const whileDragging = await page.evaluate(() => {
        const wrapper =
          window.document.querySelector("#ch-edit-day").parentElement;
        const modal = window.document.querySelector(".ReactModal__Content");
        return {
          children: wrapper.children.length,
          scrollTop: Math.round(modal.scrollTop),
        };
      });
      expect(whileDragging.children).toBe(2);
      expect(whileDragging.scrollTop).toBeGreaterThan(closedMaxScroll);

      await page.mouse.move(
        titleBox.x + titleBox.width / 2,
        titleBox.y + titleBox.height / 2,
      );
      await page.mouse.up();

      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.document.querySelector("#ch-edit-day").parentElement
                .children.length,
          ),
        )
        .toBe(1);
      await expect(
        page.getByRole("dialog", {
          name: "Do you really want to delete this reservation?",
        }),
      ).toBeHidden();
      const scrollAfterDrag = await page.evaluate(() =>
        Math.round(
          window.document.querySelector(".ReactModal__Content").scrollTop,
        ),
      );
      expect(scrollAfterDrag).toBeLessThanOrEqual(closedMaxScroll);

      // Part 2: a middle-button press and drag off fires mouseup without
      // any click event on document, so the window mouseup 0 ms timer
      // removes the hidden spacer.
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await waitForDialogOverscroll(page, closedMaxScroll);

      await page.evaluate(() => {
        window.__clickFired = false;
        window.document.addEventListener("click", () => {
          window.__clickFired = true;
        });
      });

      const titleBox2 = await titleField.boundingBox();
      await page.mouse.move(
        titleBox2.x + titleBox2.width / 2,
        titleBox2.y + titleBox2.height / 2,
      );
      await page.mouse.down({ button: "middle" });
      await expect(grid).toBeHidden();
      const whileMiddleDown = await page.evaluate(() => {
        const wrapper =
          window.document.querySelector("#ch-edit-day").parentElement;
        const modal = window.document.querySelector(".ReactModal__Content");
        return {
          children: wrapper.children.length,
          scrollTop: Math.round(modal.scrollTop),
        };
      });
      expect(whileMiddleDown.children).toBe(2);
      expect(whileMiddleDown.scrollTop).toBeGreaterThan(closedMaxScroll);

      await page.mouse.move(-20, -20);
      await page.mouse.up({ button: "middle" });

      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.document.querySelector("#ch-edit-day").parentElement
                .children.length,
          ),
        )
        .toBe(1);
      const afterMiddle = await page.evaluate(() => ({
        clickFired: window.__clickFired,
        scrollTop: Math.round(
          window.document.querySelector(".ReactModal__Content").scrollTop,
        ),
      }));
      expect(afterMiddle.clickFired).toBe(false);
      expect(afterMiddle.scrollTop).toBeLessThanOrEqual(closedMaxScroll);
    });

    test("outside mousedown that calls preventDefault still allows reopening and Tab out to close", async ({
      page,
    }) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      await page.goto(
        "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
      );
      await page.waitForLoadState("networkidle");

      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const titleField = dialog.getByLabel("Title");
      const grid = dialog.getByRole("grid");
      const prevKey =
        nextKey(page) === "Alt+Tab" ? "Alt+Shift+Tab" : "Shift+Tab";
      await expect(dayField).toBeEnabled();

      await dayField.click();
      await expect(grid).toBeVisible();

      await page.evaluate(() => {
        const title = window.document.querySelector("#ch-edit-title");
        title.addEventListener("mousedown", (e) => e.preventDefault());
      });

      const titleBox = await titleField.boundingBox();
      await page.mouse.move(
        titleBox.x + titleBox.width / 2,
        titleBox.y + titleBox.height / 2,
      );
      await page.mouse.down();
      await expect(grid).toBeHidden();

      // Reopen before releasing, then leave the picker with keyboard.
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await dayField.focus();
      await page.keyboard.press(prevKey);
      await expect(grid).toBeHidden();
      await page.mouse.up();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.document.querySelector("#ch-edit-day").parentElement
                .children.length,
          ),
        )
        .toBe(1);

      // A preventDefault outside press that releases without reopening
      // must also remove the hidden spacer after mouseup.
      await dayField.click();
      await expect(grid).toBeVisible();
      await page.mouse.move(
        titleBox.x + titleBox.width / 2,
        titleBox.y + titleBox.height / 2,
      );
      await page.mouse.down();
      await expect(grid).toBeHidden();
      await page.mouse.up();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.document.querySelector("#ch-edit-day").parentElement
                .children.length,
          ),
        )
        .toBe(1);
    });

    test("pressing Close, Title, or Resident while a narrow dialog is scrolled sideways does not shift between mousedown and mouseup", async ({
      page,
      browser,
    }, testInfo) => {
      await page.clock.setFixedTime(FROZEN_NOW);
      const url = "/calendar/all/2026-01-15/common-house-reservations/edit/70/";
      const dialog = page.getByRole("dialog", {
        name: "Edit Common House Reservation",
      });
      const dayField = dialog.getByLabel("Day", { exact: true });
      const titleField = dialog.getByLabel("Title");
      const residentField = dialog.getByLabel("Resident");
      const closeBtn = dialog.getByRole("button", { name: "Close" });
      const grid = dialog.getByRole("grid");

      // Narrow the dialog below the picker's width so the test forces
      // sideways overflow on its own, independent of how wide the picker
      // is on a phone later (#331).
      const forceNarrowDialog = (targetPage) =>
        targetPage.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          const popup = window.document.querySelector(".rdp-root");
          const popupWidth = popup
            ? Math.ceil(popup.getBoundingClientRect().width)
            : 320;
          const narrowWidth = Math.max(180, popupWidth - 110);
          modal.style.setProperty("width", `${narrowWidth}px`, "important");
          modal.style.setProperty("max-width", `${narrowWidth}px`, "important");
        });

      const readBoxAndScroll = (targetPage, selector) =>
        targetPage.evaluate((sel) => {
          const modal = window.document.querySelector(".ReactModal__Content");
          const el = window.document.querySelector(sel);
          const rect = el ? el.getBoundingClientRect() : null;
          return {
            scrollLeft: Math.round(modal.scrollLeft),
            scrollWidth: Math.round(modal.scrollWidth),
            scrollTop: Math.round(modal.scrollTop),
            scrollHeight: Math.round(modal.scrollHeight),
            closedOverflowX: modal.scrollWidth - modal.clientWidth,
            left: rect ? Math.round(rect.left) : null,
            top: rect ? Math.round(rect.top) : null,
          };
        }, selector);

      // Case 1: Enter on Day then ArrowRight scrolls the narrow dialog
      // sideways on its own. Pressing Close must keep the box and scroll
      // steady while held and close the dialog on the first click.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      await dayField.focus();
      await page.keyboard.press("Enter");
      await expect(grid).toBeVisible();
      await forceNarrowDialog(page);
      // Scroll top back to 0 so Close is visible, then move to Saturday
      // via ArrowRight so the browser scrolls the dialog right itself.
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = 0;
        modal.scrollLeft = 0;
      });
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.evaluate(() => {
        window.document.querySelector(".ReactModal__Content").scrollTop = 0;
      });

      const beforeClose = await readBoxAndScroll(
        page,
        '.ReactModal__Content button[aria-label="Close"]',
      );
      expect(beforeClose.scrollLeft).toBeGreaterThan(0);

      const closeBox = await closeBtn.boundingBox();
      await page.mouse.move(
        closeBox.x + closeBox.width / 2,
        closeBox.y + closeBox.height / 2,
      );
      await page.mouse.down();
      await expect(grid).toBeHidden();
      const duringClose = await readBoxAndScroll(
        page,
        '.ReactModal__Content button[aria-label="Close"]',
      );
      expect(duringClose.scrollLeft).toBe(beforeClose.scrollLeft);
      expect(duringClose.scrollWidth).toBe(beforeClose.scrollWidth);
      expect(duringClose.scrollTop).toBe(beforeClose.scrollTop);
      expect(duringClose.scrollHeight).toBe(beforeClose.scrollHeight);
      expect(duringClose.left).toBe(beforeClose.left);
      expect(duringClose.top).toBe(beforeClose.top);

      await page.mouse.up();
      await expect(dialog).toBeHidden();

      // Case 2: Scroll sideways and click Title (text field). Keep Title's
      // left edge inside the modal's viewport so WebKit does not
      // focus-scroll it left on its own, while scrollLeft is still positive
      // and would snap to 0 without the spacer's width.
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(dayField).toBeEnabled();
      await dayField.click();
      await expect(grid).toBeVisible();
      await forceNarrowDialog(page);
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = 0;
        modal.scrollLeft = Math.min(25, modal.scrollWidth - modal.clientWidth);
      });

      const beforeTitle = await readBoxAndScroll(page, "#ch-edit-title");
      expect(beforeTitle.scrollLeft).toBeGreaterThan(0);

      await page.evaluate(() => {
        window.__titlePressLog = {};
        const modal = window.document.querySelector(".ReactModal__Content");
        for (const type of ["mousedown", "mouseup", "click"]) {
          window.document.addEventListener(
            type,
            (e) => {
              window.__titlePressLog[type] = {
                id: e.target ? e.target.id : "",
                scrollLeft: Math.round(modal.scrollLeft),
              };
            },
            { capture: true, once: true },
          );
        }
      });

      const titleBox = await titleField.boundingBox();
      await page.mouse.move(
        titleBox.x + titleBox.width - 10,
        titleBox.y + titleBox.height / 2,
      );
      await page.mouse.down();
      await expect(grid).toBeHidden();
      const duringTitle = await readBoxAndScroll(page, "#ch-edit-title");
      expect(duringTitle.scrollLeft).toBe(beforeTitle.scrollLeft);
      expect(duringTitle.scrollWidth).toBe(beforeTitle.scrollWidth);
      expect(duringTitle.scrollTop).toBe(beforeTitle.scrollTop);
      expect(duringTitle.scrollHeight).toBe(beforeTitle.scrollHeight);
      expect(duringTitle.left).toBe(beforeTitle.left);
      expect(duringTitle.top).toBe(beforeTitle.top);

      await page.mouse.up();
      await expect(titleField).toBeFocused();
      const titleLog = await page.evaluate(() => window.__titlePressLog);
      expect(titleLog.mousedown.id).toBe("ch-edit-title");
      expect(titleLog.mouseup.id).toBe("ch-edit-title");
      expect(titleLog.click.id).toBe("ch-edit-title");
      expect(titleLog.mousedown.scrollLeft).toBe(beforeTitle.scrollLeft);
      expect(titleLog.mouseup.scrollLeft).toBe(beforeTitle.scrollLeft);
      expect(titleLog.click.scrollLeft).toBe(beforeTitle.scrollLeft);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.document.querySelector("#ch-edit-day").parentElement
                .children.length,
          ),
        )
        .toBe(1);

      // Case 3: Scroll sideways and click Resident (select). Keep
      // Resident's left edge inside the modal's viewport so WebKit does
      // not focus-scroll it left on its own, while scrollLeft is still
      // positive and would snap to 0 without the spacer's width.
      await dayField.click();
      await expect(grid).toBeVisible();
      await page.evaluate(() => {
        const modal = window.document.querySelector(".ReactModal__Content");
        modal.scrollTop = 0;
        modal.scrollLeft = Math.min(40, modal.scrollWidth - modal.clientWidth);
      });

      const beforeResident = await readBoxAndScroll(page, "#ch-edit-resident");
      expect(beforeResident.scrollLeft).toBeGreaterThan(0);

      await page.evaluate(() => {
        window.__selectPressLog = {};
        const modal = window.document.querySelector(".ReactModal__Content");
        const res = window.document.querySelector("#ch-edit-resident");
        for (const type of ["mousedown", "mouseup", "click"]) {
          window.document.addEventListener(
            type,
            (e) => {
              const r = res.getBoundingClientRect();
              window.__selectPressLog[type] = {
                id: e.target ? e.target.id : "",
                scrollLeft: Math.round(modal.scrollLeft),
                scrollWidth: Math.round(modal.scrollWidth),
                scrollTop: Math.round(modal.scrollTop),
                scrollHeight: Math.round(modal.scrollHeight),
                left: Math.round(r.left),
                top: Math.round(r.top),
              };
            },
            { capture: true, once: true },
          );
        }
      });

      const resBox = await residentField.boundingBox();
      await page.mouse.click(
        resBox.x + resBox.width - 10,
        resBox.y + resBox.height / 2,
      );
      await expect(residentField).toBeFocused();
      await expect(grid).toBeHidden();
      const selectLog = await page.evaluate(() => window.__selectPressLog);
      expect(selectLog.mousedown.id).toBe("ch-edit-resident");
      expect(selectLog.mouseup.id).toBe("ch-edit-resident");
      expect(selectLog.click.id).toBe("ch-edit-resident");
      expect(selectLog.mouseup.scrollLeft).toBe(selectLog.mousedown.scrollLeft);
      expect(selectLog.mouseup.scrollWidth).toBe(
        selectLog.mousedown.scrollWidth,
      );
      expect(selectLog.mouseup.scrollTop).toBe(selectLog.mousedown.scrollTop);
      expect(selectLog.mouseup.scrollHeight).toBe(
        selectLog.mousedown.scrollHeight,
      );
      expect(selectLog.mouseup.left).toBe(selectLog.mousedown.left);
      expect(selectLog.mouseup.top).toBe(selectLog.mousedown.top);

      // Case 4: Touch tap on Close while the narrow dialog is scrolled sideways.
      const touchCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        ...(testInfo.project.use.userAgent
          ? { userAgent: testInfo.project.use.userAgent }
          : {}),
      });
      const touchPage = await touchCtx.newPage();
      try {
        await setupAuthenticatedPage(touchPage, touchCtx);
        await touchPage.clock.setFixedTime(FROZEN_NOW);
        await touchPage.goto(url);
        await touchPage.waitForLoadState("networkidle");
        const touchDialog = touchPage.getByRole("dialog", {
          name: "Edit Common House Reservation",
        });
        const touchDay = touchDialog.getByLabel("Day", { exact: true });
        const touchGrid = touchDialog.getByRole("grid");
        await expect(touchDay).toBeEnabled();
        await touchDay.tap();
        await expect(touchGrid).toBeVisible();
        await forceNarrowDialog(touchPage);
        // Let WebKit finish any focus-reveal scroll triggered by
        // touchDay.tap() before scrolling the narrow dialog right.
        await touchPage.evaluate(
          () =>
            new Promise((resolve) =>
              window.requestAnimationFrame(() =>
                window.requestAnimationFrame(resolve),
              ),
            ),
        );

        // Case 4a: Touch tap on Title (keeps the dialog open) while
        // scrolled sideways. scrollLeft stays steady through the tap,
        // click reaches Title, and no spacer remains after the tap.
        const beforeTitleTap = await touchPage.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          const title = window.document.querySelector("#ch-edit-title");
          modal.scrollTop = 0;
          modal.scrollLeft = Math.min(
            25,
            modal.scrollWidth - modal.clientWidth,
          );
          const r = title.getBoundingClientRect();
          return {
            scrollLeft: Math.round(modal.scrollLeft),
            scrollWidth: Math.round(modal.scrollWidth),
            tapX: r.left + r.width - 10,
            tapY: r.top + r.height / 2,
          };
        });
        expect(beforeTitleTap.scrollLeft).toBeGreaterThan(0);

        await touchPage.evaluate(() => {
          window.__touchTitleLog = {};
          const modal = window.document.querySelector(".ReactModal__Content");
          for (const type of ["mousedown", "mouseup", "click"]) {
            window.document.addEventListener(
              type,
              (e) => {
                window.__touchTitleLog[type] = {
                  id: e.target ? e.target.id : "",
                  scrollLeft: Math.round(modal.scrollLeft),
                  scrollWidth: Math.round(modal.scrollWidth),
                };
              },
              { capture: true, once: true },
            );
          }
        });

        await touchPage.touchscreen.tap(
          beforeTitleTap.tapX,
          beforeTitleTap.tapY,
        );
        await expect(touchDialog).toBeVisible();
        await expect(touchGrid).toBeHidden();
        await expect(touchDialog.getByLabel("Title")).toBeFocused();
        const touchTitleLog = await touchPage.evaluate(
          () => window.__touchTitleLog,
        );
        expect(touchTitleLog.mousedown.id).toBe("ch-edit-title");
        expect(touchTitleLog.mouseup.id).toBe("ch-edit-title");
        expect(touchTitleLog.click.id).toBe("ch-edit-title");
        expect(touchTitleLog.mousedown.scrollLeft).toBe(
          beforeTitleTap.scrollLeft,
        );
        expect(touchTitleLog.mouseup.scrollLeft).toBe(
          beforeTitleTap.scrollLeft,
        );
        expect(touchTitleLog.click.scrollLeft).toBe(beforeTitleTap.scrollLeft);
        expect(touchTitleLog.mousedown.scrollWidth).toBe(
          beforeTitleTap.scrollWidth,
        );
        expect(touchTitleLog.mouseup.scrollWidth).toBe(
          beforeTitleTap.scrollWidth,
        );
        expect(touchTitleLog.click.scrollWidth).toBe(
          beforeTitleTap.scrollWidth,
        );
        await expect
          .poll(() =>
            touchPage.evaluate(
              () =>
                window.document.querySelector("#ch-edit-day").parentElement
                  .children.length,
            ),
          )
          .toBe(1);

        // Case 4b: Touch tap on Close while scrolled sideways.
        await touchDay.tap();
        await expect(touchGrid).toBeVisible();
        await touchPage.evaluate(
          () =>
            new Promise((resolve) =>
              window.requestAnimationFrame(() =>
                window.requestAnimationFrame(resolve),
              ),
            ),
        );
        const beforeTouch = await touchPage.evaluate(() => {
          const modal = window.document.querySelector(".ReactModal__Content");
          const close = modal.querySelector('button[aria-label="Close"]');
          modal.scrollTop = 0;
          modal.scrollLeft = modal.scrollWidth;
          const r = close.getBoundingClientRect();
          return {
            scrollLeft: Math.round(modal.scrollLeft),
            scrollWidth: Math.round(modal.scrollWidth),
            left: Math.round(r.left),
            tapX: r.left + r.width / 2,
            tapY: r.top + r.height / 2,
          };
        });
        expect(beforeTouch.scrollLeft).toBeGreaterThan(0);

        await touchPage.evaluate(() => {
          window.__touchPressLog = {};
          const modal = window.document.querySelector(".ReactModal__Content");
          const close = modal.querySelector('button[aria-label="Close"]');
          for (const type of ["mousedown", "mouseup", "click"]) {
            window.document.addEventListener(
              type,
              (e) => {
                const r = close.getBoundingClientRect();
                window.__touchPressLog[type] = {
                  isClose: Boolean(e.target && close.contains(e.target)),
                  scrollLeft: Math.round(modal.scrollLeft),
                  scrollWidth: Math.round(modal.scrollWidth),
                  left: Math.round(r.left),
                };
              },
              { capture: true, once: true },
            );
          }
        });

        await touchPage.touchscreen.tap(beforeTouch.tapX, beforeTouch.tapY);
        await expect(touchDialog).toBeHidden();
        const touchLog = await touchPage.evaluate(() => window.__touchPressLog);
        expect(touchLog.mousedown.scrollLeft).toBe(beforeTouch.scrollLeft);
        expect(touchLog.mouseup.scrollLeft).toBe(beforeTouch.scrollLeft);
        expect(touchLog.click.scrollLeft).toBe(beforeTouch.scrollLeft);
        expect(touchLog.mouseup.scrollWidth).toBe(beforeTouch.scrollWidth);
        expect(touchLog.mouseup.left).toBe(beforeTouch.left);
        expect(touchLog.click.isClose).toBe(true);
      } finally {
        await touchCtx.close();
      }
    });
  });

  test.describe("Confirm dialog in short windows (#332)", () => {
    test.beforeEach(async ({ page, context }) => {
      await setupAuthenticatedPage(page, context);
    });

    const shortWindows = [
      { width: 640, height: 360 },
      { width: 874, height: 402 },
      { width: 320, height: 180 },
    ];

    async function expectConfirmInsideWindow(page, { width, height }) {
      const dialog = page.locator(".ReactModal__Content").last();
      const message = dialog.locator("p");
      const buttons = dialog.locator("button");

      await expect(dialog).toBeVisible({ timeout: 5000 });
      await expect(message).toBeVisible();
      await expect(buttons).toHaveCount(2);

      const measured = await dialog.evaluate(
        (el, vp) => {
          const toObj = (node) => {
            const r = node.getBoundingClientRect();
            return {
              top: Math.round(r.top * 10) / 10,
              left: Math.round(r.left * 10) / 10,
              right: Math.round(r.right * 10) / 10,
              bottom: Math.round(r.bottom * 10) / 10,
            };
          };
          const dialogRect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const bt = parseFloat(style.borderTopWidth) || 0;
          const bb = parseFloat(style.borderBottomWidth) || 0;
          const bl = parseFloat(style.borderLeftWidth) || 0;
          const br = parseFloat(style.borderRightWidth) || 0;
          const btns = [...el.querySelectorAll("button")];
          return {
            dialog: toObj(el),
            clip: {
              top: Math.max(0, Math.round((dialogRect.top + bt) * 10) / 10),
              left: Math.max(0, Math.round((dialogRect.left + bl) * 10) / 10),
              bottom: Math.min(
                vp.height,
                Math.round((dialogRect.bottom - bb) * 10) / 10,
              ),
              right: Math.min(
                vp.width,
                Math.round((dialogRect.right - br) * 10) / 10,
              ),
            },
            inner: {
              message: toObj(el.querySelector("p")),
              cancel: toObj(btns[0]),
              confirm: toObj(btns[1]),
            },
          };
        },
        { width, height },
      );

      expect(
        measured.dialog.top,
        `dialog.top at ${width}x${height} (${JSON.stringify(measured.dialog)})`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        measured.dialog.left,
        `dialog.left at ${width}x${height} (${JSON.stringify(measured.dialog)})`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        measured.dialog.bottom,
        `dialog.bottom at ${width}x${height} (${JSON.stringify(measured.dialog)})`,
      ).toBeLessThanOrEqual(height);
      expect(
        measured.dialog.right,
        `dialog.right at ${width}x${height} (${JSON.stringify(measured.dialog)})`,
      ).toBeLessThanOrEqual(width);

      // Compare text and buttons against the visible inside of the dialog
      // box (not just 0..window), because overflow: auto clips anything
      // outside the dialog's border box.
      for (const [part, rect] of Object.entries(measured.inner)) {
        expect(
          rect.top,
          `${part}.top at ${width}x${height} (${JSON.stringify(rect)} vs clip ${JSON.stringify(measured.clip)})`,
        ).toBeGreaterThanOrEqual(measured.clip.top);
        expect(
          rect.left,
          `${part}.left at ${width}x${height} (${JSON.stringify(rect)} vs clip ${JSON.stringify(measured.clip)})`,
        ).toBeGreaterThanOrEqual(measured.clip.left);
        expect(
          rect.bottom,
          `${part}.bottom at ${width}x${height} (${JSON.stringify(rect)} vs clip ${JSON.stringify(measured.clip)})`,
        ).toBeLessThanOrEqual(measured.clip.bottom);
        expect(
          rect.right,
          `${part}.right at ${width}x${height} (${JSON.stringify(rect)} vs clip ${JSON.stringify(measured.clip)})`,
        ).toBeLessThanOrEqual(measured.clip.right);
      }
    }

    for (const viewport of shortWindows) {
      test(`discard and delete confirm dialogs fit and work at ${viewport.width}x${viewport.height}`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await page.clock.setFixedTime(FROZEN_NOW);

        let deleteCalled = false;
        await page.route(/\/api\/v1\/events\/70\/delete(\?.*)?$/, (route) => {
          if (route.request().method() === "DELETE") {
            deleteCalled = true;
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ message: "Event has been deleted" }),
            });
          }
          return route.fallback();
        });

        // Discard confirm
        await page.goto("/calendar/all/2026-01-15/events/new/");
        await page.waitForLoadState("networkidle");
        const formModal = page
          .locator(".ReactModal__Content--after-open")
          .first();
        await expect(formModal.locator("#event-new-title")).toBeVisible({
          timeout: 10000,
        });

        // At 640x360, pin that the form dialog itself keeps the 8 px inset
        // short-window rule.
        if (viewport.width === 640 && viewport.height === 360) {
          const formRect = await formModal.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return {
              top: Math.round(r.top),
              left: Math.round(r.left),
              right: Math.round(r.right),
              bottom: Math.round(r.bottom),
            };
          });
          expect(formRect).toEqual({
            top: 8,
            left: 8,
            right: viewport.width - 8,
            bottom: viewport.height - 8,
          });
        }

        await formModal.locator("#event-new-title").fill("Movie Night");
        await page.keyboard.press("Escape");

        const confirmDialog = page.locator(".ReactModal__Content").last();
        await expect(
          confirmDialog.locator("text=Discard your changes?"),
        ).toBeAttached({ timeout: 5000 });
        await expectConfirmInsideWindow(page, viewport);

        await confirmDialog
          .getByRole("button", { name: "Keep editing" })
          .click();
        await expect(formModal.locator("#event-new-title")).toHaveValue(
          "Movie Night",
        );

        await page.keyboard.press("Escape");
        await expect(
          confirmDialog.locator("text=Discard your changes?"),
        ).toBeAttached({ timeout: 5000 });
        await page.waitForTimeout(450);
        await confirmDialog.getByRole("button", { name: "Discard" }).click();
        await expect(page.locator(".ReactModal__Content")).toHaveCount(0);

        // Delete confirm
        await page.goto("/calendar/all/2026-01-15/events/edit/70/");
        await page.waitForLoadState("networkidle");
        const editModal = page
          .locator(".ReactModal__Content--after-open")
          .first();
        await expect(editModal.locator("#event-edit-title")).toHaveValue(
          "Community Meeting",
          { timeout: 10000 },
        );

        await editModal.getByRole("button", { name: "Delete" }).click();
        const deleteDialog = page.locator(".ReactModal__Content").last();
        await expect(
          deleteDialog.locator("text=Do you really want to delete this event?"),
        ).toBeAttached({ timeout: 5000 });
        await expectConfirmInsideWindow(page, viewport);

        await deleteDialog.getByRole("button", { name: "Cancel" }).click();
        await expect(editModal.locator("#event-edit-title")).toHaveValue(
          "Community Meeting",
        );

        await editModal.getByRole("button", { name: "Delete" }).click();
        await expect(
          deleteDialog.locator("text=Do you really want to delete this event?"),
        ).toBeAttached({ timeout: 5000 });
        await page.waitForTimeout(450);
        await deleteDialog.getByRole("button", { name: "Delete" }).click();
        await expect.poll(() => deleteCalled, { timeout: 5000 }).toBe(true);
        await expect(page.locator(".ReactModal__Content")).toHaveCount(0);

        // At 320x180, also check the longest real confirm question
        // ("Do you really want to delete this reservation?").
        if (viewport.width === 320 && viewport.height === 180) {
          await page.goto(
            "/calendar/all/2026-01-15/common-house-reservations/edit/70/",
          );
          await page.waitForLoadState("networkidle");
          const resModal = page
            .locator(".ReactModal__Content--after-open")
            .first();
          await expect(resModal.locator("#ch-edit-title")).toBeVisible({
            timeout: 10000,
          });
          await resModal.getByRole("button", { name: "Delete" }).click();
          const resDeleteDialog = page.locator(".ReactModal__Content").last();
          await expect(
            resDeleteDialog.locator(
              "text=Do you really want to delete this reservation?",
            ),
          ).toBeAttached({ timeout: 5000 });
          await expectConfirmInsideWindow(page, viewport);
          await resDeleteDialog.getByRole("button", { name: "Cancel" }).click();
          await expect(resModal.locator("#ch-edit-title")).toBeVisible();
        }
      });
    }

    test("at 320x180 with 200% text, the confirm dialog stays inside the window and scrolls to both buttons", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 180 });
      await page.clock.setFixedTime(FROZEN_NOW);

      await page.goto("/calendar/all/2026-01-15/events/new/");
      await page.waitForLoadState("networkidle");
      await page.addStyleTag({
        content: "html { font-size: 200% !important; }",
      });

      const formModal = page
        .locator(".ReactModal__Content--after-open")
        .first();
      await expect(formModal.locator("#event-new-title")).toBeVisible({
        timeout: 10000,
      });
      await formModal.locator("#event-new-title").fill("Movie Night");
      await page.keyboard.press("Escape");

      const confirmDialog = page.locator(".ReactModal__Content").last();
      await expect(
        confirmDialog.locator("text=Discard your changes?"),
      ).toBeAttached({ timeout: 5000 });

      // The confirm box stays inside the 320x180 window and can scroll.
      const box = await confirmDialog.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          top: Math.round(r.top * 10) / 10,
          left: Math.round(r.left * 10) / 10,
          right: Math.round(r.right * 10) / 10,
          bottom: Math.round(r.bottom * 10) / 10,
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        };
      });
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(180);
      expect(box.right).toBeLessThanOrEqual(320);
      expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
      expect(box.scrollTop).toBeGreaterThan(0);

      const keepBtn = confirmDialog.getByRole("button", {
        name: "Keep editing",
      });
      const discardBtn = confirmDialog.getByRole("button", { name: "Discard" });

      // Focusing each button (autoFocus on Keep editing, then Tab to
      // Discard and Shift+Tab back) must keep the focused button inside
      // the dialog box vertically and horizontally (not pushed above the
      // top edge by a form scroll-margin-bottom, and not clipped off the
      // left edge).
      await expect(keepBtn).toBeFocused();
      for (const [btn, label] of [
        [keepBtn, "Keep editing (initial)"],
        [discardBtn, "Discard (after Tab)"],
        [keepBtn, "Keep editing (after Shift+Tab)"],
      ]) {
        if (label === "Discard (after Tab)") {
          await page.keyboard.press(nextKey(page));
        } else if (label === "Keep editing (after Shift+Tab)") {
          await page.keyboard.press(`Shift+${nextKey(page)}`);
        }
        await expect(btn).toBeFocused();
        const r = await btn.boundingBox();
        expect(r, label).not.toBeNull();
        expect(r.y, `${label} top`).toBeGreaterThanOrEqual(box.top);
        expect(r.y + r.height, `${label} bottom`).toBeLessThanOrEqual(
          box.bottom,
        );
        expect(r.x, `${label} left`).toBeGreaterThanOrEqual(box.left);
        expect(r.x + r.width, `${label} right`).toBeLessThanOrEqual(box.right);
      }

      // The mouse wheel over the confirm dialog scrolls it from its
      // scrolled button position back to the top so the question text is
      // visible and its first line sits inside the window.
      await page.mouse.move(
        (box.left + box.right) / 2,
        (box.top + box.bottom) / 2,
      );
      await page.mouse.wheel(0, -600);
      await expect
        .poll(() => confirmDialog.evaluate((el) => el.scrollTop))
        .toBe(0);
      const question = confirmDialog.locator("p");
      await expect(question).toBeVisible();
      const firstLine = await question.evaluate((p) => {
        const range = window.document.createRange();
        range.selectNodeContents(p);
        const r = range.getClientRects()[0];
        return r
          ? {
              top: Math.round(r.top * 10) / 10,
              bottom: Math.round(r.bottom * 10) / 10,
              left: Math.round(r.left * 10) / 10,
              right: Math.round(r.right * 10) / 10,
            }
          : null;
      });
      expect(firstLine).not.toBeNull();
      expect(firstLine.top).toBeGreaterThanOrEqual(box.top);
      expect(firstLine.bottom).toBeLessThanOrEqual(box.bottom);
      expect(firstLine.left).toBeGreaterThanOrEqual(box.left);
      expect(firstLine.right).toBeLessThanOrEqual(box.right);

      // Scrolling down inside the confirm dialog brings both buttons into
      // the window so each one can be pressed.
      await confirmDialog.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      for (const btn of [keepBtn, discardBtn]) {
        await btn.scrollIntoViewIfNeeded();
        const r = await btn.boundingBox();
        expect(r).not.toBeNull();
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.y + r.height).toBeLessThanOrEqual(180);
      }

      await keepBtn.click();
      await expect(formModal.locator("#event-new-title")).toHaveValue(
        "Movie Night",
      );

      await page.keyboard.press("Escape");
      await expect(
        confirmDialog.locator("text=Discard your changes?"),
      ).toBeAttached({ timeout: 5000 });
      await page.waitForTimeout(450);
      await discardBtn.scrollIntoViewIfNeeded();
      await discardBtn.click();
      await expect(page.locator(".ReactModal__Content")).toHaveCount(0);
    });

    test("at 320x180 with 200% text, focusing Cancel or Delete keeps the full 5 px focus ring inside the scrolling confirm dialog", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 180 });
      await page.clock.setFixedTime(FROZEN_NOW);

      await page.goto("/calendar/all/2026-01-15/events/edit/70/");
      await page.waitForLoadState("networkidle");
      await page.addStyleTag({
        content: "html { font-size: 200% !important; }",
      });

      const editModal = page
        .locator(".ReactModal__Content--after-open")
        .first();
      await expect(editModal.locator("#event-edit-title")).toHaveValue(
        "Community Meeting",
        { timeout: 10000 },
      );
      await editModal.getByRole("button", { name: "Delete" }).click();

      const deleteDialog = page.locator(".ReactModal__Content").last();
      await expect(
        deleteDialog.locator("text=Do you really want to delete this event?"),
      ).toBeAttached({ timeout: 5000 });

      const clip = await deleteDialog.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const bt = parseFloat(style.borderTopWidth) || 0;
        const bb = parseFloat(style.borderBottomWidth) || 0;
        const bl = parseFloat(style.borderLeftWidth) || 0;
        const br = parseFloat(style.borderRightWidth) || 0;
        return {
          top: r.top + bt,
          bottom: r.bottom - bb,
          left: r.left + bl,
          right: r.right - br,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        };
      });
      expect(clip.scrollHeight).toBeGreaterThan(clip.clientHeight);

      const cancelBtn = deleteDialog.getByRole("button", { name: "Cancel" });
      const deleteBtn = deleteDialog.getByRole("button", { name: "Delete" });
      await expect(cancelBtn).toBeFocused();

      // Move focus to Delete and back to Cancel. The 3 px ring sits 2 px
      // outside the button (5 px on every side), so the button box
      // expanded by 5 px must stay inside the dialog's visible clip box.
      const checkRingInside = async (btn, label) => {
        await expect(btn).toBeFocused();
        const r = await btn.boundingBox();
        expect(r, label).not.toBeNull();
        expect(r.y - 5, `${label} ring top`).toBeGreaterThanOrEqual(clip.top);
        expect(r.y + r.height + 5, `${label} ring bottom`).toBeLessThanOrEqual(
          clip.bottom,
        );
        expect(r.x - 5, `${label} ring left`).toBeGreaterThanOrEqual(clip.left);
        expect(r.x + r.width + 5, `${label} ring right`).toBeLessThanOrEqual(
          clip.right,
        );
      };

      if (page.context().browser().browserType().name() === "webkit") {
        // In WebKit, Tab inside the delete confirm dialog escapes to the
        // underlying edit modal because events/edit.jsx renders ConfirmModal
        // inside the outer Modal tree (pre-existing at 89bebccf). Focus the
        // buttons directly so WebKit still exercises focus-driven scrolling
        // and scroll-margin-block inside the confirm dialog.
        await deleteBtn.focus();
        await checkRingInside(deleteBtn, "Delete (focused)");
        await cancelBtn.focus();
        await checkRingInside(cancelBtn, "Cancel (focused)");
      } else {
        await page.keyboard.press("Tab");
        await checkRingInside(deleteBtn, "Delete (after Tab)");
        await page.keyboard.press("Shift+Tab");
        await checkRingInside(cancelBtn, "Cancel (after Shift+Tab)");
      }
    });
  });
});
