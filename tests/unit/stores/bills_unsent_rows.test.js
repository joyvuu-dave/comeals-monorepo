import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("axios", () => import("../mocks/axios.js"));
vi.mock("js-cookie", () => import("../mocks/js_cookie.js"));
vi.mock("pusher-js", () => import("../mocks/pusher.js"));
vi.mock("idb-keyval", () => import("../mocks/idb_keyval.js"));
vi.mock("../../../app/frontend/src/helpers/bugsnag.js", () => ({
  notifyError: vi.fn(),
}));

import { stubRandomUUID } from "../mocks/uuid.js";
stubRandomUUID();

import axios from "axios";
import * as idbKeyval from "idb-keyval";
import { createDataStore, stubAction } from "../helpers/create_data_store.js";
import {
  BOB,
  CAROL,
  billsServer,
  editsSent,
  residentRow,
} from "../helpers/bills_server.js";
import toastStore from "../../../app/frontend/src/stores/toast_store";
import { expectConsole } from "../helpers/console_output.js";
import { BILL_ROW_SAVE_WAIT_MS } from "../../../app/frontend/src/stores/data_store_bills";
import { setPageSetting } from "../helpers/page_settings_for_tests.js";

function mealPayload(overrides = {}) {
  const id = overrides.id ?? 1;
  return {
    id,
    date: "2023-06-15",
    description: "",
    closed: false,
    closed_at: null,
    reconciled: false,
    cancelled: false,
    max: null,
    next_id: 2,
    prev_id: id,
    residents: [
      {
        id: 11,
        meal_id: id,
        name: "Jane Smith",
        short_name: "Jane",
        attending: true,
        attending_at: null,
        late: false,
        vegetarian: false,
        can_cook: true,
        active: true,
      },
    ],
    guests: [],
    bills: [{ resident_id: 11, amount: "25.50", no_cost: false }],
    ...overrides,
  };
}

describe("a typed cost after a cook was picked in two rows (#342)", () => {
  beforeEach(() => {
    setPageSetting("comeals-pusher-key", "k");
    vi.useFakeTimers();
    vi.clearAllMocks();
    axios.mockResolvedValue({
      status: 200,
      data: {
        message: "Form submitted.",
        bills: [{ resident_id: 11, amount: "40.00", no_cost: false }],
      },
    });
    toastStore.clearAll();
  });

  afterEach(() => {
    vi.useRealTimers();
    [axios, axios.get, idbKeyval.get, idbKeyval.set].forEach((mock) =>
      mock.mockReset(),
    );
    vi.restoreAllMocks();
  });

  // The failing unit test from issue #342.
  it("is saved once the second row is cleared", async () => {
    const store = createDataStore({ mealProps: { id: 1 } });
    store.loadData(mealPayload({ id: 1 }), "server");
    toastStore.clearAll();
    axios.mockClear();

    const bills = Array.from(store.bills.values());
    const janeRow = bills.find((b) => b.resident?.id === 11);
    const emptyRow = bills.find((b) => b.resident === null);

    janeRow.setAmount("40.00");
    emptyRow.setResident(11);

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(toastStore.toasts.some((t) => /two rows/.test(t.message))).toBe(
      true,
    );
    expect(axios).not.toHaveBeenCalled();

    emptyRow.setResident("");
    expect(toastStore.toasts.some((t) => /two rows/.test(t.message))).toBe(
      false,
    );
    expect(janeRow.amount).toBe("40.00");

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);

    const billSaves = axios.mock.calls.filter(
      ([cfg]) =>
        cfg?.method?.toLowerCase() === "patch" &&
        /\/meals\/1\/bills/.test(cfg?.url ?? ""),
    );
    expect(billSaves).toHaveLength(1);
    expect(billSaves[0][0].data.edits).toEqual([
      {
        op: "change",
        resident_id: 11,
        from: { amount: "25.50", no_cost: false },
        to: { amount: "40.00", no_cost: false },
      },
    ]);
  });

  // End-to-end #342 tab-close sequence. Once dropFixedCookInTwoRows restarts
  // waits on unblocked rows, emptyRow.setResident("") already gives janeRow a
  // running wait, so no real edit sequence leaves an unsent non-refused row
  // without a wait. The built-state test right below pins that
  // sendBillsBeforeHidden reads unsentBillRows() directly, not billsSaveTimers.
  it("is sent when the tab closes in the state #342 describes", async () => {
    const store = createDataStore({ mealProps: { id: 1 } });
    store.loadData(mealPayload({ id: 1 }), "server");
    toastStore.clearAll();
    axios.mockClear();

    const bills = Array.from(store.bills.values());
    const janeRow = bills.find((b) => b.resident?.id === 11);
    const emptyRow = bills.find((b) => b.resident === null);

    janeRow.setAmount("40.00");
    emptyRow.setResident(11);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(axios).not.toHaveBeenCalled();

    emptyRow.setResident("");
    store.sendBillsBeforeHidden();

    const billSaves = axios.mock.calls.filter(
      ([cfg]) =>
        cfg?.method?.toLowerCase() === "patch" &&
        /\/meals\/1\/bills/.test(cfg?.url ?? ""),
    );
    expect(billSaves).toHaveLength(1);
    expect(billSaves[0][0].adapter).toBe("fetch");
    expect(billSaves[0][0].fetchOptions).toEqual({ keepalive: true });
    expect(billSaves[0][0].data.edits).toEqual([
      {
        op: "change",
        resident_id: 11,
        from: { amount: "25.50", no_cost: false },
        to: { amount: "40.00", no_cost: false },
      },
    ]);

    // Waiting out the 2-second timer afterwards sends nothing more.
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(axios).toHaveBeenCalledTimes(1);
  });

  // No sequence of user edits can reach an unsent, non-refused row without a
  // running wait once dropFixedCookInTwoRows restarts waits, so this
  // built-state test pins that sendBillsBeforeHidden reads unsentBillRows()
  // instead of billsSaveTimers.
  it("sends an unsent row on tab close even when no save timer is running", () => {
    const store = createDataStore({
      mealProps: { id: 1, date: "2023-06-15", closed: false },
      residents: [residentRow(11, "Jane Smith", 1)],
      bills: [{ id: "b1", resident: 11, amount: "40.00", no_cost: false }],
    });
    axios.mockClear();
    expect(store.billsSaveTimers).toEqual({});

    store.sendBillsBeforeHidden();

    expect(editsSent(axios)).toEqual([
      [{ op: "add", resident_id: 11, to: { amount: "40.00", no_cost: false } }],
    ]);
    expect(axios.mock.calls[0][0].fetchOptions).toEqual({ keepalive: true });
  });

  it("does not send a row refused on this device when the tab hides", () => {
    const store = createDataStore({ mealProps: { id: 1 } });
    store.loadData(mealPayload({ id: 1 }), "server");
    toastStore.clearAll();
    axios.mockClear();

    const bills = Array.from(store.bills.values());
    const janeRow = bills.find((b) => b.resident?.id === 11);
    const emptyRow = bills.find((b) => b.resident === null);

    janeRow.setAmount("40.00");
    emptyRow.setResident(11);

    store.sendBillsBeforeHidden();

    expect(axios).not.toHaveBeenCalled();
    expect(toastStore.toasts).toEqual([]);
  });

  it("tracks two cooks picked in two rows independently so fixing the first saves it right away", async () => {
    const server = billsServer(axios);
    const DAN = 13;
    const EVE = 14;
    server.residents.push([DAN, "Dan"], [EVE, "Eve"]);
    server.stored[1] = {
      [BOB]: { amount: "25.50", no_cost: false },
      [CAROL]: { amount: "10.00", no_cost: false },
      [DAN]: { amount: "5.00", no_cost: false },
      [EVE]: { amount: "6.00", no_cost: false },
    };
    server.install();

    const store = createDataStore({ mealProps: { closed: false } });
    stubAction(store, "loadMonthAsync");
    store.loadData(server.mealForm(1), "server");
    toastStore.clearAll();
    axios.mockClear();

    const rows = Array.from(store.bills.values());
    const bobRow = rows.find((r) => r.resident_id === BOB);
    const carolRow = rows.find((r) => r.resident_id === CAROL);
    const danRow = rows.find((r) => r.resident_id === DAN);
    const eveRow = rows.find((r) => r.resident_id === EVE);

    // Put Bob in two rows and Carol in two rows at the same time.
    bobRow.setAmount("40.00");
    danRow.setResident(BOB);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    carolRow.setAmount("30.00");
    eveRow.setResident(CAROL);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);

    expect(toastStore.toasts.map((t) => t.message)).toEqual([
      "Carol is picked in two rows, so nothing was saved. Pick another cook in one of them.",
      "Bob is picked in two rows, so nothing was saved. Pick another cook in one of them.",
    ]);
    expect(axios).not.toHaveBeenCalled();

    // Fix Bob first: Bob's message goes away, Carol's stays, and Bob's $40 saves.
    danRow.setResident("");
    expect(toastStore.toasts.map((t) => t.message)).toEqual([
      "Carol is picked in two rows, so nothing was saved. Pick another cook in one of them.",
    ]);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();
    await server.answerSave();
    expect(server.stored[1][BOB]).toEqual({ amount: "40.00", no_cost: false });
    expect(server.stored[1][DAN]).toBeUndefined();

    // Fix Carol next: Carol's message goes away and Carol's $30 saves.
    eveRow.setResident("");
    expect(toastStore.toasts).toEqual([]);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();
    await server.answerSave();
    expect(server.stored[1][CAROL]).toEqual({
      amount: "30.00",
      no_cost: false,
    });
  });

  // When the original row is cleared while a second row shows that cook, the
  // second row takes the bill the page saw as its base and sends one change
  // edit; the cleared row has no edit to send (#342).
  it("hands the cook's base to the second row when the original row is cleared", async () => {
    const server = billsServer(axios);
    server.stored[1] = { [BOB]: { amount: "25.50", no_cost: false } };
    server.install();

    const store = createDataStore({ mealProps: { closed: false } });
    stubAction(store, "loadMonthAsync");
    store.loadData(server.mealForm(1), "server");
    toastStore.clearAll();
    axios.mockClear();

    const rows = Array.from(store.bills.values());
    const bobRow = rows.find((r) => r.resident_id === BOB);
    const blankRow = rows.find((r) => r.resident === null);

    blankRow.setResident(BOB);
    blankRow.setAmount("40.00");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(toastStore.toasts).toHaveLength(1);
    expect(axios).not.toHaveBeenCalled();

    // Clear the original row instead of the blank row.
    bobRow.setResident("");
    expect(toastStore.toasts).toEqual([]);
    expect(bobRow.unsent).toBe(false);
    expect(blankRow.baseCookId).toBe(BOB);

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(server.saves).toHaveLength(1);
    expect(editsSent(axios)).toEqual([
      [
        {
          op: "change",
          resident_id: BOB,
          from: { amount: "25.50", no_cost: false },
          to: { amount: "40.00", no_cost: false },
        },
      ],
    ]);

    await server.answerSave();
    expect(server.stored[1][BOB]).toEqual({ amount: "40.00", no_cost: false });
  });

  // Row 2 picks Bob (already in row 0), then row 0 switches to Dan (already
  // in row 1). Row 0 hands Bob's base to row 2 right away, so row 2 saves
  // Bob without waiting while Dan is in two rows. Once row 1 is cleared, row
  // 0 takes Dan's base and saves Dan as one change.
  it("hands bases through a chain of rows so each cook saves as one change", async () => {
    const server = billsServer(axios);
    const DAN = 13;
    server.residents.push([DAN, "Dan"]);
    server.stored[1] = {
      [BOB]: { amount: "25.50", no_cost: false },
      [DAN]: { amount: "10.00", no_cost: false },
    };
    server.install();

    const store = createDataStore({ mealProps: { closed: false } });
    stubAction(store, "loadMonthAsync");
    store.loadData(server.mealForm(1), "server");
    toastStore.clearAll();
    axios.mockClear();

    const rows = Array.from(store.bills.values());
    const bobRow = rows[0];
    const danRow = rows[1];
    const blankRow = rows[2];

    blankRow.setResident(BOB);
    bobRow.setResident(DAN);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(toastStore.toasts.map((t) => t.message)).toEqual([
      "Dan is picked in two rows, so nothing was saved. Pick another cook in one of them.",
    ]);
    // Bob's row already saved as a change while Dan stayed refused.
    expect(server.saves).toHaveLength(1);
    expect(editsSent(axios)).toEqual([
      [
        {
          op: "change",
          resident_id: BOB,
          from: { amount: "25.50", no_cost: false },
          to: { amount: "", no_cost: false },
        },
      ],
    ]);
    await server.answerSave();

    danRow.setResident("");
    expect(toastStore.toasts).toEqual([]);

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(server.saves).toHaveLength(1);
    expect(editsSent(axios)[1]).toEqual([
      {
        op: "change",
        resident_id: DAN,
        from: { amount: "10.00", no_cost: false },
        to: { amount: "25.50", no_cost: false },
      },
    ]);
    await server.answerSave();

    expect(server.stored[1]).toEqual({
      [DAN]: { amount: "25.50", no_cost: false },
      [BOB]: { amount: "0.0", no_cost: false },
    });
  });

  // Tab hide or close after moving a cook to another row: cook saved in row A,
  // picked in row B with a new cost, row A cleared, then the tab hides or closes.
  it("sends the typed cost and keeps the cook when the original row is cleared and the tab hides", async () => {
    const server = billsServer(axios);
    server.stored[1] = { [BOB]: { amount: "25.50", no_cost: false } };
    server.install();

    const store = createDataStore({ mealProps: { closed: false } });
    stubAction(store, "loadMonthAsync");
    store.loadData(server.mealForm(1), "server");
    toastStore.clearAll();
    axios.mockClear();

    const rows = Array.from(store.bills.values());
    const bobRow = rows.find((r) => r.resident_id === BOB);
    const blankRow = rows.find((r) => r.resident === null);

    blankRow.setResident(BOB);
    blankRow.setAmount("40.00");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(toastStore.toasts.some((t) => /two rows/.test(t.message))).toBe(
      true,
    );
    expect(axios).not.toHaveBeenCalled();

    bobRow.setResident("");
    expect(toastStore.toasts).toEqual([]);

    store.sendBillsBeforeHidden();

    const cooksInFlight = store.billsSavesOnTheirWay.flatMap((save) =>
      save.edits.map((edit) => edit.resident_id),
    );
    expect(new Set(cooksInFlight).size).toBe(cooksInFlight.length);
    expect(bobRow.unsent).toBe(false);
    expect(blankRow.unsent).toBe(false);
    expect(server.saves.length).toBeGreaterThanOrEqual(1);
    expect(
      server.saves.every(({ config }) => config.fetchOptions?.keepalive),
    ).toBe(true);

    while (server.saves.length > 0) {
      await server.answerSave(server.saves.length - 1);
    }

    expect(server.stored[1][BOB]).toEqual({ amount: "40.00", no_cost: false });
  });

  // Leaving the meal, logging out, or refreshing after moving a cook to another
  // row: cook saved in row A, picked in row B with a new cost, row A cleared,
  // then the person leaves the meal or clicks Logout / Refresh.
  it("never sends two saves naming the same cook when the original row is cleared and the person leaves or reloads", async () => {
    for (const leaveAction of ["leave", "reload"]) {
      const server = billsServer(axios);
      server.stored[1] = { [BOB]: { amount: "25.50", no_cost: false } };
      server.install();

      const store = createDataStore({ mealProps: { closed: false } });
      stubAction(store, "loadMonthAsync");
      store.loadData(server.mealForm(1), "server");
      toastStore.clearAll();
      axios.mockClear();

      const rows = Array.from(store.bills.values());
      const bobRow = rows.find((r) => r.resident_id === BOB);
      const blankRow = rows.find((r) => r.resident === null);

      blankRow.setResident(BOB);
      blankRow.setAmount("40.00");
      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
      expect(toastStore.toasts.some((t) => /two rows/.test(t.message))).toBe(
        true,
      );
      expect(axios).not.toHaveBeenCalled();

      bobRow.setResident("");
      expect(toastStore.toasts).toEqual([]);

      let reloadPromise = null;
      if (leaveAction === "leave") {
        store.saveBillsBeforeLeaving();
      } else {
        reloadPromise = store.finishBillsSaves();
      }

      const cooksInFlight = store.billsSavesOnTheirWay.flatMap((save) =>
        save.edits.map((edit) => edit.resident_id),
      );
      expect(
        new Set(cooksInFlight).size,
        `two saves in flight named the same cook on ${leaveAction}`,
      ).toBe(cooksInFlight.length);
      expect(bobRow.unsent).toBe(false);
      expect(blankRow.unsent).toBe(false);
      expect(server.saves).toHaveLength(1);

      while (server.saves.length > 0) {
        await server.answerSave(server.saves.length - 1);
      }

      if (reloadPromise) {
        expect(await reloadPromise).toBe(true);
      }

      expect(server.stored[1][BOB]).toEqual({
        amount: "40.00",
        no_cost: false,
      });
    }
  });

  // saveBillRowNow sends an unsent row even when no 2-second wait is running.
  it("sends an unsent row right away on saveBillRowNow even with no running wait", () => {
    const store = createDataStore({
      mealProps: { id: 1, date: "2023-06-15", closed: false },
      residents: [residentRow(11, "Jane Smith", 1)],
      bills: [{ id: "b1", resident: 11, amount: "40.00", no_cost: false }],
    });
    axios.mockClear();
    expect(store.billsSaveTimers).toEqual({});

    store.saveBillRowNow(store.bills.get("b1"));

    expect(editsSent(axios)).toEqual([
      [{ op: "add", resident_id: 11, to: { amount: "40.00", no_cost: false } }],
    ]);
  });

  // saveBillRowNow still runs a row that has a running wait even when the row
  // is refused for a duplicate cook. Without that, leaving the field does not
  // show the error right away and waits 2 seconds.
  it("shows the duplicate-cook message right away when saveBillRowNow runs on a waiting duplicate row", () => {
    const store = createDataStore({ mealProps: { id: 1 } });
    store.loadData(mealPayload({ id: 1 }), "server");
    toastStore.clearAll();
    axios.mockClear();

    const bills = Array.from(store.bills.values());
    const emptyRow = bills.find((b) => b.resident === null);
    emptyRow.setResident(11);
    expect(store.billsSaveTimers[emptyRow.id]).toBeDefined();

    store.saveBillRowNow(emptyRow);

    expect(store.billsSaveTimers[emptyRow.id]).toBeUndefined();
    expect(axios).not.toHaveBeenCalled();
    expect(
      toastStore.toasts.some(
        (t) =>
          t.type === "error" &&
          t.message.includes("Jane is picked in two rows"),
      ),
    ).toBe(true);
  });

  // Clearing one cook's duplicate does not reset a 2-second wait that is
  // already running on another cook's row.
  it("keeps an unrelated row's running 2-second wait intact when a duplicate cook is cleared", async () => {
    const server = billsServer(axios);
    server.stored[1] = {
      [BOB]: { amount: "25.50", no_cost: false },
      [CAROL]: { amount: "10.00", no_cost: false },
    };
    server.install();

    const store = createDataStore({ mealProps: { closed: false } });
    stubAction(store, "loadMonthAsync");
    store.loadData(server.mealForm(1), "server");
    toastStore.clearAll();
    axios.mockClear();

    const rows = Array.from(store.bills.values());
    const bobRow = rows.find((r) => r.resident_id === BOB);
    const carolRow = rows.find((r) => r.resident_id === CAROL);
    const blankRow = rows.find((r) => r.resident === null);

    // Put Bob in two rows and let his duplicate refusal appear.
    bobRow.setAmount("40.00");
    blankRow.setResident(BOB);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(server.saves).toHaveLength(0);

    // Edit Carol at t = 0, then clear Bob's duplicate at t = 1500ms.
    carolRow.setAmount("18.00");
    await vi.advanceTimersByTimeAsync(1500);
    blankRow.setResident("");

    // At t = 2000ms (500ms later), Carol's original 2-second wait must fire,
    // while Bob's newly restarted wait still has 1500ms left.
    await vi.advanceTimersByTimeAsync(500);
    expect(server.saves).toHaveLength(1);
    expect(server.saves[0].config.data.edits[0].resident_id).toBe(CAROL);
  });

  // Leaving the dinner with one cook picked in two rows (the second in a blank
  // row) and another cook cleared must still send the cleared cook's remove
  // while refusing the duplicate rows.
  it("sends a cleared cook's remove when leaving the dinner while another cook is duplicated in a blank row", async () => {
    expectConsole("warn", /Bob is picked in two rows/);
    const server = billsServer(axios);
    server.stored[1] = {
      [BOB]: { amount: "10.00", no_cost: false },
      [CAROL]: { amount: "20.00", no_cost: false },
    };
    server.install();

    const store = createDataStore({ mealProps: { id: 1, closed: false } });
    stubAction(store, "loadMonthAsync");
    store.loadData(server.mealForm(1), "server");
    toastStore.clearAll();
    axios.mockClear();

    const rows = Array.from(store.bills.values());
    const carolRow = rows.find((r) => r.resident_id === CAROL);
    const blankRow = rows.find((r) => r.resident === null);
    expect(blankRow.baseCookId).toBeNull();

    // Pick Bob in the blank row (blank-row duplicate, no replaced-cook
    // duplicate), clear Carol, and leave before the 2-second wait passes.
    blankRow.setResident(BOB);
    carolRow.setResident("");
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(server.saves).toHaveLength(1);
    expect(server.saves[0].config.url).toContain("/meals/1/bills");
    expect(server.saves[0].config.data.edits).toEqual([
      {
        op: "remove",
        resident_id: CAROL,
        from: { amount: "20.00", no_cost: false },
      },
    ]);
    expect(
      toastStore.toasts.some(
        (t) => t.type === "error" && /not saved/i.test(t.message),
      ),
    ).toBe(true);

    await server.answerSave();
    expect(server.stored[1][CAROL]).toBeUndefined();
    expect(server.stored[1][BOB]).toEqual({
      amount: "10.00",
      no_cost: false,
    });
  });
});
