import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
import toastStore from "../../../app/frontend/src/stores/toast_store";
import { createDataStore, stubAction } from "../helpers/create_data_store.js";
import { BOB, CAROL, billsServer, editsSent } from "../helpers/bills_server.js";
import { BILL_ROW_SAVE_WAIT_MS } from "../../../app/frontend/src/stores/data_store_bills";
import { expectConsole } from "../helpers/console_output.js";
import { setPageSetting } from "../helpers/page_settings_for_tests.js";

const DAN = 13;

let server;

beforeEach(() => {
  setPageSetting("comeals-pusher-key", "k");
  vi.useFakeTimers();
  vi.clearAllMocks();
  toastStore.clearAll();
  server = billsServer(axios);
  server.residents.push([DAN, "Dan"]);
  server.install();
});

afterEach(() => {
  vi.useRealTimers();
  [axios, axios.get, idbKeyval.get, idbKeyval.set].forEach((mock) =>
    mock.mockReset(),
  );
});

function createStore() {
  const store = createDataStore({ mealProps: { closed: false } });
  stubAction(store, "loadMonthAsync");
  window.Comeals.socketId = "socket-1";
  store.loadData(server.mealForm(1), "server");
  return store;
}

function rowOf(store, residentId) {
  return Array.from(store.bills.values()).find(
    (bill) => bill.resident !== null && bill.resident.id === residentId,
  );
}

function blankRows(store) {
  return Array.from(store.bills.values()).filter(
    (bill) => bill.resident === null,
  );
}

function patchesSent() {
  return axios.mock.calls
    .filter(([cfg]) => cfg?.method === "patch")
    .map(([cfg]) => ({ url: cfg.url, data: cfg.data }));
}

// ADR 0009: keeping row ids across reloads must send the exact same bills
// save bodies as before for the same edit sequences.
describe("bills save bodies for a fixed list of edit sequences", () => {
  it("sends the exact expected edit bodies across reloads and row changes", async () => {
    const store = createStore();

    // 1. Change a loaded cook's cost, reload, and change it again.
    rowOf(store, BOB).setAmount("25.50");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();
    store.loadData(server.mealForm(1), "server");

    rowOf(store, BOB).setAmount("30");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    // 2. Pick a cook in a blank row, type a cost, save, reload, then switch No cost on.
    const blank = blankRows(store)[0];
    blank.setResident(store.residents.get(String(CAROL)));
    blank.setAmount("12");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();
    store.loadData(server.mealForm(1), "server");

    rowOf(store, CAROL).toggleNoCost();
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    // 3. Change a row from Bob to Dan (keeping cost), save, reload, then clear Dan.
    rowOf(store, BOB).setResident(store.residents.get(String(DAN)));
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();
    store.loadData(server.mealForm(1), "server");

    rowOf(store, DAN).setResident("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    // 4. Pick Dan back in the same row (cost comes back from clearedByBlank), then save.
    const dansRow = blankRows(store)[0];
    dansRow.setResident(store.residents.get(String(DAN)));
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    // 5. Another person removes Carol on the server; edit Dan without touching Carol.
    delete server.stored[1][CAROL];
    store.loadData(server.mealForm(1), "server");
    rowOf(store, DAN).setAmount("18.25");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    // 6. Leave the meal with an unsent edit: save goes to meal 1 before switching.
    rowOf(store, DAN).setAmount("19.00");
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);
    await server.answerSave();

    expect(patchesSent()).toEqual([
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "change",
              resident_id: BOB,
              from: { amount: "", no_cost: false },
              to: { amount: "25.50", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "change",
              resident_id: BOB,
              from: { amount: "25.50", no_cost: false },
              to: { amount: "30", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "add",
              resident_id: CAROL,
              to: { amount: "12", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "change",
              resident_id: CAROL,
              from: { amount: "12.00", no_cost: false },
              to: { amount: "", no_cost: true },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "remove",
              resident_id: BOB,
              from: { amount: "30.00", no_cost: false },
            },
            {
              op: "add",
              resident_id: DAN,
              to: { amount: "30.00", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "remove",
              resident_id: DAN,
              from: { amount: "30.00", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "add",
              resident_id: DAN,
              to: { amount: "30.00", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "change",
              resident_id: DAN,
              from: { amount: "30.00", no_cost: false },
              to: { amount: "18.25", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
      {
        url: "/api/v1/meals/1/bills",
        data: {
          edits: [
            {
              op: "change",
              resident_id: DAN,
              from: { amount: "18.25", no_cost: false },
              to: { amount: "19.00", no_cost: false },
            },
          ],
          socket_id: "socket-1",
        },
      },
    ]);
  });
});

describe("cook row ids across meal loads (#341)", () => {
  it("keeps the id of a loaded cook row and blank rows across a reload of the same meal", () => {
    const store = createStore();
    const bobId = rowOf(store, BOB).id;
    const [blank1Id, blank2Id] = blankRows(store).map((b) => b.id);

    server.stored[1][BOB] = { amount: "14.25", no_cost: false };
    store.loadData(server.mealForm(1), "server");

    expect(rowOf(store, BOB).id).toBe(bobId);
    expect(rowOf(store, BOB).amount).toBe("14.25");
    expect(blankRows(store).map((b) => b.id)).toEqual([blank1Id, blank2Id]);
  });

  it("keeps the id of a blank row where a cook was picked and saved", async () => {
    const store = createStore();
    const blank = blankRows(store)[0];
    const pickedRowId = blank.id;

    blank.setResident(store.residents.get(String(CAROL)));
    blank.setAmount("20");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    store.loadData(server.mealForm(1), "server");

    expect(rowOf(store, CAROL).id).toBe(pickedRowId);
    expect(rowOf(store, CAROL).loadedCookId).toBe(CAROL);
    expect(rowOf(store, CAROL).amount).toBe("20.00");
  });

  it("keeps the id of a row whose cook was changed from one cook to another and saved", async () => {
    const store = createStore();
    const row = rowOf(store, BOB);
    const rowId = row.id;

    row.setResident(store.residents.get(String(DAN)));
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    store.loadData(server.mealForm(1), "server");

    expect(rowOf(store, DAN).id).toBe(rowId);
    expect(rowOf(store, DAN).loadedCookId).toBe(DAN);
    expect(rowOf(store, BOB)).toBeUndefined();
  });

  it("removes a removed cook's row and never gives its id to a blank row or another cook", () => {
    server.stored[1][CAROL] = { amount: "20.0", no_cost: false };
    const store = createStore();
    const bobId = rowOf(store, BOB).id;
    const carolId = rowOf(store, CAROL).id;
    const blankId = blankRows(store)[0].id;

    // Another person removes Bob and adds Dan.
    delete server.stored[1][BOB];
    server.stored[1][DAN] = { amount: "5.0", no_cost: false };
    store.loadData(server.mealForm(1), "server");

    expect(store.bills.has(bobId)).toBe(false);
    expect(rowOf(store, CAROL).id).toBe(carolId);
    expect(rowOf(store, DAN).id).not.toBe(bobId);
    expect(rowOf(store, DAN).id).not.toBe(carolId);
    expect(rowOf(store, DAN).id).not.toBe(blankId);
    expect(blankRows(store).map((b) => b.id)).toEqual([blankId]);
  });

  // If rows were matched by place in the list instead of by cook, Dan would
  // take Bob's place and Carol would take Dan's place, so an edit on Carol's
  // row id would be sent for the wrong cook.
  it("matches by cook, not by place, so an edit on a row id goes to the same cook", async () => {
    server.stored[1][CAROL] = { amount: "20.0", no_cost: false };
    const store = createStore();
    const bobId = rowOf(store, BOB).id;
    const carolId = rowOf(store, CAROL).id;

    // Server removes Bob and sends [Dan, Carol].
    const form = server.mealForm(1);
    form.bills = [
      { resident_id: DAN, amount: "5.0", no_cost: false },
      { resident_id: CAROL, amount: "20.0", no_cost: false },
    ];
    server.stored[1] = {
      [DAN]: { amount: "5.0", no_cost: false },
      [CAROL]: { amount: "20.0", no_cost: false },
    };
    store.loadData(form, "server");

    expect(store.bills.has(bobId)).toBe(false);
    const carolRow = store.bills.get(carolId);
    expect(carolRow.resident_id).toBe(CAROL);

    carolRow.setAmount("25.00");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(editsSent(axios)).toEqual([
      [
        {
          op: "change",
          resident_id: CAROL,
          from: { amount: "20.00", no_cost: false },
          to: { amount: "25.00", no_cost: false },
        },
      ],
    ]);
  });

  it("never reuses a removed cook's id as a blank row when the last cook is removed", () => {
    const store = createStore();
    const bobId = rowOf(store, BOB).id;
    const [blank1Id, blank2Id] = blankRows(store).map((b) => b.id);

    delete server.stored[1][BOB];
    store.loadData(server.mealForm(1), "server");

    const ids = Array.from(store.bills.values()).map((b) => b.id);
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain(bobId);
    expect(ids.slice(0, 2)).toEqual([blank1Id, blank2Id]);
  });

  it("keeps the id when a failed remove reverts to the cook the row loaded with", async () => {
    const store = createStore();
    const row = rowOf(store, BOB);
    const bobId = row.id;

    row.setResident("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.failSave({
      response: { status: 422, data: { message: "Save refused." } },
    });

    expect(rowOf(store, BOB).id).toBe(bobId);
    expect(rowOf(store, BOB).resident_id).toBe(BOB);
  });

  it("keeps a cleared row blank when the remove succeeded and another person later adds that cook back", async () => {
    const store = createStore();
    const row = rowOf(store, BOB);
    const clearedRowId = row.id;

    row.setResident("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    // Another person adds Bob back on the server; mealLoading is false.
    server.stored[1][BOB] = { amount: "33.0", no_cost: false };
    store.loadData(server.mealForm(1), "server");

    expect(rowOf(store, BOB).id).not.toBe(clearedRowId);
    expect(store.bills.get(clearedRowId).resident).toBeNull();
  });

  it("inserts newly added cooks before kept blank rows and keeps existing rows in screen order", () => {
    const store = createStore();
    const bobId = rowOf(store, BOB).id;
    const [blank1Id, blank2Id] = blankRows(store).map((b) => b.id);

    // Another person adds Carol; only 1 blank row is needed now, so blank1 stays and blank2 goes.
    server.stored[1][CAROL] = { amount: "15.0", no_cost: false };
    store.loadData(server.mealForm(1), "server");

    const rows = Array.from(store.bills.values());
    expect(rows.map((r) => r.resident_id)).toEqual([BOB, CAROL, ""]);
    expect(rows[0].id).toBe(bobId);
    expect(rows[2].id).toBe(blank1Id);
    expect(store.bills.has(blank2Id)).toBe(false);

    // If the server returns existing cooks in another order, kept rows stay in screen order.
    const carolId = rows[1].id;
    const reordered = server.mealForm(1);
    reordered.bills = [
      { resident_id: CAROL, amount: "15.0", no_cost: false },
      { resident_id: BOB, amount: "0.0", no_cost: false },
    ];
    store.loadData(reordered, "server");

    const afterReorder = Array.from(store.bills.values());
    expect(afterReorder.map((r) => r.id)).toEqual([bobId, carolId, blank1Id]);
  });

  it("prefers the base row when two rows hold the same cook before a reload", async () => {
    const store = createStore();
    const bobId = rowOf(store, BOB).id;
    const duplicateRow = blankRows(store)[0];
    const dupId = duplicateRow.id;

    duplicateRow.setResident(store.residents.get(String(BOB)));
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(toastStore.toasts).toHaveLength(1);

    store.loadData(server.mealForm(1), "server");

    expect(rowOf(store, BOB).id).toBe(bobId);
    expect(store.bills.has(dupId)).toBe(false);
    expect(toastStore.toasts).toEqual([]);
  });

  it("creates brand-new row ids when going to another meal, even for the same cook", async () => {
    server.stored[2][BOB] = { amount: "9.0", no_cost: false };
    const store = createStore();
    const meal1BobId = rowOf(store, BOB).id;
    const meal1Ids = new Set(Array.from(store.bills.values()).map((r) => r.id));

    // Start a save on meal 1, then switch to meal 2 while meal 1's save is in flight.
    rowOf(store, BOB).setAmount("5");
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    const meal2Rows = Array.from(store.bills.values());
    expect(meal2Rows.some((r) => meal1Ids.has(r.id))).toBe(false);
    expect(rowOf(store, BOB).id).not.toBe(meal1BobId);
    // Meal 1's in-flight save must not lock Bob's row on meal 2.
    expect(rowOf(store, BOB).saving).toBe(false);
  });

  it("removes Carol's row and gives Bob a new id when a saved Bob-to-Carol row fails stale after another person replaces Carol with Bob", async () => {
    server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const store = createStore();
    const row = rowOf(store, BOB);
    const rowId = row.id;

    // Change Bob to Carol and save.
    row.setResident(CAROL);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();
    expect(row.resident_id).toBe(CAROL);
    expect(row.baseCookId).toBe(CAROL);

    // Another person removes Carol and adds Bob at $50.
    delete server.stored[1][CAROL];
    server.stored[1][BOB] = { amount: "50.0", no_cost: false };

    // Person edits Carol's cost -> 409 stale -> meal reloads.
    row.setAmount("20");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    expect(store.bills.has(rowId)).toBe(false);
    expect(rowOf(store, BOB).id).not.toBe(rowId);
    expect(rowOf(store, BOB).amount).toBe("50.00");
  });

  it("removes Carol's row and gives Bob a new id when an unsaved Bob-to-Carol change fails stale", async () => {
    server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const store = createStore();
    const row = rowOf(store, BOB);
    const rowId = row.id;

    // Another person updates Bob to $15, so removing Bob fails stale.
    server.stored[1][BOB] = { amount: "15.0", no_cost: false };

    row.setResident(CAROL);
    row.setAmount("20");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    expect(store.bills.has(rowId)).toBe(false);
    expect(rowOf(store, BOB).id).not.toBe(rowId);
    expect(rowOf(store, BOB).amount).toBe("15.00");
  });

  it("keeps the cleared row id for Carol when a failed remove happens after a saved Bob-to-Carol change and another person adds Bob", async () => {
    server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const store = createStore();
    const row = rowOf(store, BOB);
    const rowId = row.id;

    // Change Bob to Carol and save.
    row.setResident(CAROL);
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.answerSave();

    // Another person adds Bob on the server while Carol is still there.
    server.stored[1][BOB] = { amount: "50.0", no_cost: false };

    // Clear the row (trying to remove Carol) and have that remove fail.
    row.setResident("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await server.failSave({
      response: { status: 422, data: { message: "Save refused." } },
    });

    // The cleared row reverts to Carol with the same id; Bob gets a new row.
    expect(rowOf(store, CAROL).id).toBe(rowId);
    expect(rowOf(store, BOB).id).not.toBe(rowId);
    expect(rowOf(store, BOB).amount).toBe("50.00");
  });

  // When two rows show the same cook, loadData matches the server bill to
  // the row whose baseCookId matches. Without that check, an earlier row in
  // the list takes the id instead of the original saved row.
  it("keeps the base row's id when a duplicate row for the same cook sits earlier in the list", () => {
    server.stored[1] = {};
    const store = createStore();
    const rows = Array.from(store.bills.values());
    const blank0 = rows[0];
    const row1 = rows[1];

    // Save Bob in row 1 so row 1 has baseCookId = BOB while row 0 is still blank.
    row1.setResident(BOB);
    const row1Id = row1.id;
    const blank0Id = blank0.id;
    server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    store.loadData(server.mealForm(1), "server");
    expect(Array.from(store.bills.values())[0].id).toBe(blank0Id);
    expect(Array.from(store.bills.values())[1].id).toBe(row1Id);
    expect(Array.from(store.bills.values())[1].baseCookId).toBe(BOB);

    // Pick Bob in row 0 (earlier in list, baseCookId = null) so Bob is in row 0
    // and row 1; then reload from server.
    Array.from(store.bills.values())[0].setResident(BOB);
    store.loadData(server.mealForm(1), "server");

    expect(rowOf(store, BOB).id).toBe(row1Id);
    expect(store.bills.has(blank0Id)).toBe(false);
  });

  // syncFromLoad clears clearedByBlank on a kept blank row. Without that
  // reset, a cost typed before the reload returns when the same cook is
  // picked again later.
  it("clears remembered blank-row costs across a meal reload", () => {
    server.stored[1] = {};
    const store = createStore();
    const blank = Array.from(store.bills.values())[0];
    const blankId = blank.id;

    // Pick Bob, enter a cost, then clear back to blank (stores in clearedByBlank).
    blank.setResident(BOB);
    blank.setAmount("33.00");
    blank.setResident("");
    expect(blank.resident).toBeNull();

    // Reload keeps the blank row with the same id and resets clearedByBlank.
    store.loadData(server.mealForm(1), "server");
    const keptBlank = store.bills.get(blankId);
    expect(keptBlank).toBeDefined();

    keptBlank.setResident(BOB);
    expect(keptBlank.amount).toBe("");
    expect(keptBlank.no_cost).toBe(false);
  });

  // syncFromLoad updates baseNoCost on a kept row when a reload changes
  // no_cost. Without that update, the row stays marked unsent.
  it("updates baseNoCost when a reload flips No cost on a kept row", () => {
    server.stored[1] = { [BOB]: { amount: "0.0", no_cost: false } };
    const store = createStore();
    const bobId = rowOf(store, BOB).id;

    server.stored[1] = { [BOB]: { amount: "0.0", no_cost: true } };
    store.loadData(server.mealForm(1), "server");

    const keptBob = rowOf(store, BOB);
    expect(keptBob.id).toBe(bobId);
    expect(keptBob.no_cost).toBe(true);
    expect(keptBob.baseNoCost).toBe(true);
    expect(keptBob.unsent).toBe(false);
    expect(store.billsPendingFor(1)).toBe(false);
  });

  it("reloads cleanly when a remove save fails after returning to the meal before its rows load", async () => {
    server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    server.stored[2] = {};
    const store = createStore();

    // Clear Bob and leave to meal 2 (sends remove Bob), then immediately
    // come back to meal 1 while remove Bob is still in flight (bills is empty).
    rowOf(store, BOB).setResident("");
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);
    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.bills.size).toBe(0);

    // The remove save fails while on meal 1 with no rows on screen yet.
    await server.failSave({
      response: { status: 400, data: { message: "Save refused." } },
    });

    expect(store.mealLoading).toBe(false);
    expect(rowOf(store, BOB).amount).toBe("10.00");
  });

  // After a failed remove, another person may also have removed that cook so
  // the reload keeps the row blank. syncFromLoad must clear failedRemoveCookId
  // then; without clearing it, a later load that adds that cook back puts the
  // cook in this blank row instead of giving it a new row id.
  it("clears the failed-remove mark when a reload keeps the row blank because another person removed that cook", async () => {
    server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const store = createStore();
    const row = rowOf(store, BOB);
    const clearedRowId = row.id;

    // Clear Bob; another person already removed Bob before the save fails.
    row.setResident("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    delete server.stored[1][BOB];
    await server.failSave({
      response: { status: 422, data: { message: "Save refused." } },
    });

    // The reload kept the blank row and cleared failedRemoveCookId.
    const keptBlank = store.bills.get(clearedRowId);
    expect(keptBlank).toBeDefined();
    expect(keptBlank.resident).toBeNull();
    expect(keptBlank.failedRemoveCookId).toBeNull();

    // Another person later adds Bob back; Bob must get a new row id.
    server.stored[1][BOB] = { amount: "15.0", no_cost: false };
    store.loadData(server.mealForm(1), "server");
    expect(rowOf(store, BOB).id).not.toBe(clearedRowId);
    expect(store.bills.get(clearedRowId).resident).toBeNull();
  });

  // If a remove fails and the reload after it also fails, mealLoading stays
  // true. Bill#setResident refuses picking another cook in that row until a
  // retry load succeeds and restores the cook in place.
  it("keeps the cleared row locked after a failed remove and failed reload until a retry load restores the cook", async () => {
    expectConsole("error", /^Error: no response received from server\./);
    server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const store = createStore();
    const row = rowOf(store, BOB);
    const rowId = row.id;

    row.setResident("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);

    // Fail the reload fetch that loadMealAgain starts after the failed remove.
    axios.get.mockRejectedValueOnce({ request: {}, code: "ERR_NETWORK" });
    await server.failSave({
      response: { status: 422, data: { message: "Save refused." } },
    });
    expect(store.mealLoading).toBe(true);

    // Trying to pick Carol while the reload failed is refused by the lock.
    row.setResident(CAROL);
    expect(row.resident).toBeNull();

    // When the retry load succeeds with Bob, the blank row restores Bob.
    store.retryMealLoadNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mealLoading).toBe(false);
    expect(rowOf(store, BOB).id).toBe(rowId);
  });

  // When a load has to remove an empty row and at least one empty row is
  // still needed, keep the empty row that has the focus first.
  it("keeps the focused second empty row when another person adds a cook", () => {
    const JANE = 10;
    server.residents.unshift([JANE, "Jane"]);
    server.stored[1] = { [JANE]: { amount: "25.5", no_cost: false } };
    const store = createStore();

    const janeId = rowOf(store, JANE).id;
    const [firstBlankId, secondBlankId] = blankRows(store).map((b) => b.id);
    store.setFocusedCookRowReader(() => secondBlankId);

    // Another person adds Bob; one empty row must go, so the first empty row
    // is removed and the focused second empty row stays.
    server.stored[1][BOB] = { amount: "15.0", no_cost: false };
    store.loadData(server.mealForm(1), "server");

    const rowsAfter = Array.from(store.bills.values());
    expect(rowsAfter.map((r) => r.resident_id)).toEqual([JANE, BOB, ""]);
    expect(store.bills.has(firstBlankId)).toBe(false);
    expect(rowsAfter[0].id).toBe(janeId);
    expect(rowsAfter[2].id).toBe(secondBlankId);
  });

  it("keeps the focused middle empty row when three empty rows exist and a load adds two cooks", () => {
    const JANE = 10;
    server.residents.unshift([JANE, "Jane"]);
    server.stored[1] = {};
    const store = createStore();

    const [firstBlankId, middleBlankId, lastBlankId] = blankRows(store).map(
      (b) => b.id,
    );
    store.setFocusedCookRowReader(() => middleBlankId);

    server.stored[1][JANE] = { amount: "25.5", no_cost: false };
    server.stored[1][BOB] = { amount: "15.0", no_cost: false };
    store.loadData(server.mealForm(1), "server");

    const rowsAfter = Array.from(store.bills.values());
    expect(rowsAfter.map((r) => r.resident_id)).toEqual([JANE, BOB, ""]);
    expect(store.bills.has(firstBlankId)).toBe(false);
    expect(store.bills.has(lastBlankId)).toBe(false);
    expect(rowsAfter[2].id).toBe(middleBlankId);
  });

  it("removes the focused empty row when a load leaves three cooks and needs no empty row", () => {
    const JANE = 10;
    server.residents.unshift([JANE, "Jane"]);
    server.stored[1] = {
      [JANE]: { amount: "25.5", no_cost: false },
      [BOB]: { amount: "15.0", no_cost: false },
    };
    const store = createStore();

    const [onlyBlankId] = blankRows(store).map((b) => b.id);
    store.setFocusedCookRowReader(() => onlyBlankId);

    server.stored[1][CAROL] = { amount: "10.0", no_cost: false };
    store.loadData(server.mealForm(1), "server");

    const rowsAfter = Array.from(store.bills.values());
    expect(rowsAfter.map((r) => r.resident_id)).toEqual([JANE, BOB, CAROL]);
    expect(store.bills.has(onlyBlankId)).toBe(false);
  });

  // A row restored through failedRemoveCookId had currentCookId null before
  // the load. When keeping empty rows, loadData must skip rows already
  // matched to a bill; without that check, the restored row is counted as an
  // empty row and takes the place of a real empty row.
  it("does not count a row restored by a failed remove as an empty row when keeping empty rows", async () => {
    const JANE = 10;
    server.residents.unshift([JANE, "Jane"]);
    server.stored[1] = { [JANE]: { amount: "25.5", no_cost: false } };
    const store = createStore();

    const janeRow = rowOf(store, JANE);
    const janeRowId = janeRow.id;
    const [firstBlankId, secondBlankId] = blankRows(store).map((b) => b.id);

    // Clear Jane in row 0 and let its remove save fail stale while the server
    // holds both Jane and Bob. No row has the focus.
    janeRow.setResident("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    server.stored[1][JANE] = { amount: "30.0", no_cost: false };
    server.stored[1][BOB] = { amount: "15.0", no_cost: false };
    await server.answerSave();

    const rowsAfter = Array.from(store.bills.values());
    expect(rowsAfter.map((r) => r.resident_id)).toEqual([JANE, BOB, ""]);
    expect(rowsAfter[0].id).toBe(janeRowId);
    expect(rowsAfter[0].amount).toBe("30.00");
    expect(rowsAfter[2].id).toBe(firstBlankId);
    expect(store.bills.has(secondBlankId)).toBe(false);
  });
});
