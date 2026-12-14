// Model-based random test for #342 and #341.
// To run one failing sequence again, pass the seed (and path, if printed)
// as environment variables:
//   FC_SEED=12345 FC_PATH="0:1:2" npx vitest run tests/unit/stores/bills_random_edits.test.js
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fc from "fast-check";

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
import {
  createDataStore,
  stage,
  stubAction,
} from "../helpers/create_data_store.js";
import { billsServer, mealIdOf, residentRow } from "../helpers/bills_server.js";
import {
  isZeroAmountString,
  sameAmount,
} from "../../../app/frontend/src/helpers/money";
import toastStore from "../../../app/frontend/src/stores/toast_store";
import { BILL_ROW_SAVE_WAIT_MS } from "../../../app/frontend/src/stores/data_store_bills";
import { setPageSetting } from "../helpers/page_settings_for_tests.js";

const RESIDENTS = [
  [11, "Jane"],
  [12, "Bob"],
  [13, "Dan"],
  [14, "Carol"],
  [15, "Eve"],
  [16, "Frank"],
];
const COOK_IDS = RESIDENTS.map(([id]) => id);
const RETIRED_COOK_ID = 13;
const AMOUNTS = ["", "5", "40.00"];

function saveKeyTag(config) {
  return `${mealIdOf(config.url)}:${config.headers["Idempotency-Key"]}`;
}

function serverSideMatches(side, bill) {
  if (side === undefined || side === null) return bill === undefined;
  return (
    bill !== undefined &&
    sameAmount(side.amount, bill.amount) &&
    side.no_cost === bill.no_cost
  );
}

function mountFreshPage(real) {
  vi.clearAllTimers();
  toastStore.clearAll();
  real.questions.clear();
  real.pendingExternalCooks.clear();
  real.pendingDeviceReads.length = 0;
  real.rowOwner.clear();
  idbKeyval.get.mockReset();
  idbKeyval.get.mockResolvedValue(undefined);
  idbKeyval.set.mockResolvedValue(undefined);

  const store = createDataStore({ mealProps: { id: 1, closed: false } });
  stubAction(store, "loadMonthAsync");

  // Wrap loadData to check one rule on every load: a row id that existed
  // before and after a load keeps the same cook, unless it was blank.
  const origLoadData = store.loadData.bind(store);
  stage(store, () => {
    store.loadData = (data, source) => {
      const before = new Map(
        Array.from(store.bills.values()).map((row) => [
          row.id,
          row.resident ? row.resident.id : null,
        ]),
      );
      const result = origLoadData(data, source);
      for (const row of store.bills.values()) {
        if (!before.has(row.id)) continue;
        const prevCookId = before.get(row.id);
        const nextCookId = row.resident ? row.resident.id : null;
        if (prevCookId !== null) {
          expect(
            nextCookId,
            `row ${row.id} changed cook across load (${source}) from ${prevCookId} to ${nextCookId}`,
          ).toBe(prevCookId);
        }
      }
      if (source === "server" && data.id === 1) {
        real.serverLoadCount += 1;
        real.pendingExternalCooks.clear();
        real.rowOwner.clear();
        for (const row of store.bills.values()) {
          real.rowOwner.set(row.id, row.resident ? row.resident.id : null);
        }
      }
      return result;
    };
  });

  real.store = store;
  store.loadData(real.server.mealForm(1), "server");
  toastStore.clearAll();
}

function setupWorld(initialCookCount) {
  vi.clearAllTimers();
  vi.clearAllMocks();
  toastStore.clearAll();

  const server = billsServer(axios);
  server.residents.splice(0, server.residents.length, ...RESIDENTS);
  const baseMealForm = server.mealForm;
  server.mealForm = (mealId) => {
    const form = baseMealForm(mealId);
    // Meal 2 is only navigated to and immediately left in SwitchMealAndBack,
    // so it does not need resident rows built and discarded on every switch.
    form.residents =
      mealId === 2
        ? []
        : server.residents.map(([id, name]) =>
            residentRow(id, name, mealId, { active: id !== RETIRED_COOK_ID }),
          );
    return form;
  };
  server.stored[1] = {};
  for (let i = 0; i < initialCookCount; i += 1) {
    const cookId = COOK_IDS[i];
    server.stored[1][cookId] = {
      amount: `${10 + i * 5}.00`,
      no_cost: false,
    };
  }
  server.stored[2] = {};
  server.install();

  const real = {
    store: null,
    server,
    // Open ConfirmBar questions by row id, matching CooksBox's two questions.
    questions: new Map(),
    // Cooks changed by OtherPersonChangeCommand or stale setup since the last
    // server load, while #136 held reloads back.
    pendingExternalCooks: new Set(),
    // Delayed readDeviceCopy promises started on earlier visits to meal 1.
    pendingDeviceReads: [],
    // Keys already written on the server ("mealId:headerKey"), kept across
    // page reloads because the server keeps them.
    writtenKeys: new Set(),
    // Counts authoritative server loads of meal 1 so answerSaveChecked does
    // not overwrite rowOwner after a save answer triggered a fresh load.
    serverLoadCount: 0,
    // Independent tracker of which server cook each row id owns on meal 1
    // (rowId -> cookId | null). Updated only from server loads, accepted
    // wire saves, and the swap rule after cook edits — never from store
    // internals such as baseCookId or unsent.
    rowOwner: new Map(),
    // Scoped console expectations for intentional simulated failures/warnings.
    allowedConsole: [],
    unexpectedConsole: [],
  };

  mountFreshPage(real);
  return real;
}

function withAllowedConsole(real, entries, fn) {
  const start = real.allowedConsole.length;
  real.allowedConsole.push(...entries);
  const cleanup = () => {
    real.allowedConsole.splice(start, entries.length);
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") {
      return out.finally(cleanup);
    }
    cleanup();
    return out;
  } catch (err) {
    cleanup();
    throw err;
  }
}

function assertNoUnexpectedConsole(real) {
  if (real.unexpectedConsole.length > 0) {
    const details = real.unexpectedConsole
      .map(({ method, message }) => `console.${method}: ${message}`)
      .join("\n");
    throw new Error(`Unexpected console output during sequence:\n${details}`);
  }
}

function rowAt(store, index) {
  const rows = Array.from(store.bills.values());
  if (rows.length === 0) return null;
  return rows[index % rows.length];
}

function syncTestRowOwnersOnSwap(real) {
  const rows = Array.from(real.store.bills.values());
  for (const rowThatLetGo of rows) {
    if (rowThatLetGo.saving) continue;
    const movedCookId = real.rowOwner.get(rowThatLetGo.id) ?? null;
    const shownCookId = rowThatLetGo.resident ? rowThatLetGo.resident.id : null;
    if (movedCookId === null || shownCookId === movedCookId) continue;
    const rowThatShows = rows.find(
      (other) =>
        other !== rowThatLetGo &&
        !other.saving &&
        (other.resident ? other.resident.id : null) === movedCookId,
    );
    if (!rowThatShows) continue;
    const otherCookId = real.rowOwner.get(rowThatShows.id) ?? null;
    real.rowOwner.set(rowThatLetGo.id, otherCookId);
    real.rowOwner.set(rowThatShows.id, movedCookId);
    return;
  }
}

function needsRemoveConfirm(real, row) {
  return (
    row.resident !== null &&
    row.resident.id === (real.rowOwner.get(row.id) ?? null) &&
    row.resident.active === false
  );
}

function rowsByCookOnScreen(store) {
  const byCook = new Map();
  for (const row of store.bills.values()) {
    if (row.resident === null) continue;
    const id = row.resident.id;
    if (!byCook.has(id)) byCook.set(id, []);
    byCook.get(id).push(row);
  }
  return byCook;
}

function duplicateCookIdsOnScreen(store) {
  const dups = new Set();
  for (const [cookId, rows] of rowsByCookOnScreen(store).entries()) {
    if (rows.length > 1) dups.add(cookId);
  }
  return dups;
}

function refusedCookIdsOnScreen(server) {
  const refused = new Set();
  for (const toast of toastStore.toasts) {
    if (toast.type !== "error") continue;
    if (!toast.message.includes("is picked in two rows")) continue;
    for (const [id, name] of server.residents) {
      if (toast.message.startsWith(`${name} `)) refused.add(id);
    }
  }
  return refused;
}

function assertNoDuplicateCookInFlight(store) {
  const seenByMeal = new Map();
  for (const save of store.billsSavesOnTheirWay) {
    let seen = seenByMeal.get(save.mealId);
    if (!seen) {
      seen = new Set();
      seenByMeal.set(save.mealId, seen);
    }
    for (const edit of save.edits) {
      expect(
        seen.has(edit.resident_id),
        `two saves in flight for meal ${save.mealId} name cook #${edit.resident_id}`,
      ).toBe(false);
      seen.add(edit.resident_id);
    }
  }
}

// Answer one in-flight save from the stand-in server and verify the real
// BillsPayload would never refuse it as a 400 bad request or 422 key reuse.
async function answerSaveChecked(real, place = 0) {
  const { store, server } = real;
  const pending = server.saves[place];
  const saveMealId = mealIdOf(pending.config.url);
  const keyTag = saveKeyTag(pending.config);
  const saveEdits = pending.config.data.edits;
  const leavingMeal = store.meal?.id !== saveMealId;
  const savingRowIdsBefore =
    saveMealId === 1 && store.meal?.id === 1
      ? new Map(
          Array.from(store.bills.values())
            .filter((row) => row.saving && row.resident !== null)
            .map((row) => [row.resident.id, row.id]),
        )
      : null;
  const allowed = leavingMeal
    ? [
        {
          method: "error",
          pattern: /^Nothing was saved, because this meal changed/,
        },
      ]
    : [];

  const serverLoadsBefore = real.serverLoadCount;
  const answer = await withAllowedConsole(real, allowed, () =>
    server.answerSave(place),
  );
  expect(
    answer.status,
    `server refused save with ${answer.status}: ${answer.data?.message}`,
  ).not.toBe(400);
  expect(
    answer.status,
    `server refused save with ${answer.status}: ${answer.data?.message}`,
  ).not.toBe(422);

  if (answer.status === 200) {
    real.writtenKeys.add(keyTag);
  }

  if (
    answer.status === 200 &&
    real.serverLoadCount === serverLoadsBefore &&
    savingRowIdsBefore !== null &&
    store.meal?.id === 1
  ) {
    for (const edit of saveEdits) {
      if (edit.to !== undefined) continue;
      for (const [rowId, ownerCookId] of real.rowOwner.entries()) {
        if (ownerCookId === edit.resident_id) {
          real.rowOwner.set(rowId, null);
        }
      }
    }
    for (const edit of saveEdits) {
      if (edit.to === undefined) continue;
      const rowId = savingRowIdsBefore.get(edit.resident_id);
      if (rowId !== undefined) {
        real.rowOwner.set(rowId, edit.resident_id);
      }
    }
  }

  assertNoUnexpectedConsole(real);
  return answer;
}

// Independent server-vs-screen oracle (does not read row.unsent, baseCookId,
// or call billEditsOf). Checks that meal 1 is on screen and finished loading,
// then checks both directions:
// - every non-refused cook on screen appears in exactly one row and matches
//   the server's cost and no_cost;
// - every non-refused cook on the server appears in exactly one row on screen
//   with the same cost and no_cost, except the exact server cook owned by a
//   row that currently shows a refused cook.
function assertScreenMatchesServer(real) {
  const { store, server, pendingExternalCooks } = real;
  if (Object.keys(store.billsSaveTimers).length > 0) return;
  if (store.billsSavesOnTheirWay.length > 0 || server.saves.length > 0) return;

  expect(store.meal?.id, "expected meal 1 to be on screen when idle").toBe(1);
  expect(
    store.mealLoading,
    "expected meal to finish loading after all waits and saves ended",
  ).toBe(false);

  const byCook = rowsByCookOnScreen(store);
  const refused = refusedCookIdsOnScreen(server);

  // Every refusal toast on screen must correspond to a cook actually shown in
  // more than one row (otherwise a stale refusal toast was left behind).
  for (const cookId of refused) {
    expect(
      (byCook.get(cookId) ?? []).length,
      `refusal message for cook #${cookId} is still on screen after duplicate was cleared`,
    ).toBeGreaterThan(1);
  }

  // When nothing is refused and idle, every deferred live update must have
  // loaded already.
  if (refused.size === 0) {
    expect(
      Array.from(pendingExternalCooks),
      "deferred server changes did not load after all edits settled",
    ).toEqual([]);
  }

  const stored = server.stored[1];

  // Screen -> server: every cook shown on screen (except those named in a
  // refusal toast) must appear once and match the server.
  for (const [cookId, rows] of byCook.entries()) {
    if (refused.has(cookId)) continue;
    expect(
      rows.length,
      `cook #${cookId} is in ${rows.length} rows with no refusal message on screen`,
    ).toBe(1);
    if (pendingExternalCooks.has(cookId)) continue;
    const row = rows[0];
    const serverBill = stored[cookId];
    expect(
      serverBill,
      `screen shows cook #${cookId} ($${row.amount}) but server has no bill for them`,
    ).toBeDefined();
    expect(
      sameAmount(row.amount, serverBill.amount),
      `cook #${cookId} amount mismatch: screen="${row.amount}", server="${serverBill.amount}"`,
    ).toBe(true);
    expect(
      row.no_cost,
      `cook #${cookId} no_cost mismatch: screen=${row.no_cost}, server=${serverBill.no_cost}`,
    ).toBe(serverBill.no_cost);
  }

  // Server -> screen: every cook on the server (except refused cooks and
  // cooks held back by #136 external updates) must appear on screen with the
  // same bill, unless the row that owns that cook currently shows a refused
  // cook.
  const allowedMissingCooks = new Set();
  for (const row of store.bills.values()) {
    if (row.resident === null || !refused.has(row.resident.id)) continue;
    const owner = real.rowOwner.get(row.id) ?? null;
    if (owner !== null) allowedMissingCooks.add(owner);
  }

  for (const [cookIdStr, serverBill] of Object.entries(stored)) {
    const cookId = Number(cookIdStr);
    if (refused.has(cookId) || pendingExternalCooks.has(cookId)) {
      continue;
    }
    const rows = byCook.get(cookId) ?? [];
    if (rows.length === 0) {
      expect(
        allowedMissingCooks.has(cookId),
        `server still holds cook #${cookId} missing from screen (only [${Array.from(allowedMissingCooks).join(", ")}] may be blocked by refused rows)`,
      ).toBe(true);
      continue;
    }
    expect(
      rows.length,
      `server holds cook #${cookId} ($${serverBill.amount}) but screen shows them in ${rows.length} rows`,
    ).toBe(1);
    const row = rows[0];
    expect(
      sameAmount(row.amount, serverBill.amount),
      `cook #${cookId} amount mismatch: screen="${row.amount}", server="${serverBill.amount}"`,
    ).toBe(true);
    expect(
      row.no_cost,
      `cook #${cookId} no_cost mismatch: screen=${row.no_cost}, server=${serverBill.no_cost}`,
    ).toBe(serverBill.no_cost);
  }
}

// Independent check right after hideTab, leaveMeal, or finishBillsSaves:
// every non-duplicate row whose cook differs from the server (or server cook
// removed from screen) must already be reflected by the pending saves in
// server.saves for meal 1.
function assertEveryNonDuplicateEditIsSent(real, screenRowsSnapshot, label) {
  const { server, pendingExternalCooks } = real;
  const byCook = new Map();
  for (const snap of screenRowsSnapshot) {
    if (snap.cookId === null) continue;
    if (!byCook.has(snap.cookId)) byCook.set(snap.cookId, []);
    byCook.get(snap.cookId).push(snap);
  }
  const dups = new Set();
  for (const [cookId, rows] of byCook.entries()) {
    if (rows.length > 1) dups.add(cookId);
  }

  // Project server.stored[1] forward through all queued saves for meal 1.
  const projected = {};
  for (const [idStr, bill] of Object.entries(server.stored[1])) {
    projected[Number(idStr)] = { ...bill };
  }
  const seenKeys = new Set();
  for (const pending of server.saves) {
    if (mealIdOf(pending.config.url) !== 1) continue;
    const key = pending.config.headers["Idempotency-Key"];
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    for (const edit of pending.config.data.edits) {
      if (edit.to === undefined) {
        delete projected[edit.resident_id];
      } else {
        projected[edit.resident_id] = {
          amount: edit.to.amount === "" ? "0.0" : edit.to.amount,
          no_cost: edit.to.no_cost,
        };
      }
    }
  }

  for (const [cookId, rows] of byCook.entries()) {
    if (dups.has(cookId) || pendingExternalCooks.has(cookId)) continue;
    const snap = rows[0];
    const bill = projected[cookId];
    expect(
      bill,
      `after ${label}: cook #${cookId} ($${snap.amount}) was not sent`,
    ).toBeDefined();
    expect(
      sameAmount(snap.amount, bill.amount),
      `after ${label}: cook #${cookId} amount "${snap.amount}" was not sent (projected "${bill.amount}")`,
    ).toBe(true);
    expect(
      snap.no_cost,
      `after ${label}: cook #${cookId} no_cost ${snap.no_cost} was not sent`,
    ).toBe(bill.no_cost);
  }

  const allowedMissingCooks = new Set();
  for (const snap of screenRowsSnapshot) {
    if (snap.cookId === null || !dups.has(snap.cookId)) continue;
    const owner = real.rowOwner.get(snap.id) ?? null;
    if (owner !== null) allowedMissingCooks.add(owner);
  }

  for (const [cookIdStr] of Object.entries(projected)) {
    const cookId = Number(cookIdStr);
    if (dups.has(cookId) || pendingExternalCooks.has(cookId)) {
      continue;
    }
    const rows = byCook.get(cookId) ?? [];
    if (rows.length === 0) {
      expect(
        allowedMissingCooks.has(cookId),
        `after ${label}: removal of cook #${cookId} was not sent (only [${Array.from(allowedMissingCooks).join(", ")}] may be blocked by duplicate rows)`,
      ).toBe(true);
    }
  }
}

function snapshotScreenRows(store) {
  return Array.from(store.bills.values()).map((row) => ({
    id: row.id,
    cookId: row.resident ? row.resident.id : null,
    amount: row.amount,
    no_cost: row.no_cost,
  }));
}

class TypeCostCommand {
  constructor(rowIndex, amount) {
    this.rowIndex = rowIndex;
    this.amount = amount;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    if (store.mealLoading) return;
    const row = rowAt(store, this.rowIndex);
    if (!row || row.resident === null || row.saving) return;
    const q = questions.get(row.id);
    if (q?.kind === "noCost") questions.delete(row.id);
    row.setAmount(this.amount);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `typeCost(row=${this.rowIndex}, amount="${this.amount}")`;
  }
}

class PickCookCommand {
  constructor(rowIndex, cookId) {
    this.rowIndex = rowIndex;
    this.cookId = cookId;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    if (store.mealLoading) return;
    const row = rowAt(store, this.rowIndex);
    if (!row || row.saving) return;
    if (row.resident_id === this.cookId) return;
    const q = questions.get(row.id);
    if (q?.kind === "noCost") questions.delete(row.id);
    if (needsRemoveConfirm(real, row)) {
      questions.set(row.id, {
        kind: "removeCook",
        nextVal: this.cookId,
        cookId: row.resident_id,
        amount: row.amount,
        no_cost: row.no_cost,
      });
      return;
    }
    row.setResident(this.cookId);
    syncTestRowOwnersOnSwap(real);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `pickCook(row=${this.rowIndex}, cook=${this.cookId})`;
  }
}

class ClearCookCommand {
  constructor(rowIndex) {
    this.rowIndex = rowIndex;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    if (store.mealLoading) return;
    const row = rowAt(store, this.rowIndex);
    if (!row || row.saving) return;
    const q = questions.get(row.id);
    if (q?.kind === "noCost") questions.delete(row.id);
    if (needsRemoveConfirm(real, row)) {
      questions.set(row.id, {
        kind: "removeCook",
        nextVal: "",
        cookId: row.resident_id,
        amount: row.amount,
        no_cost: row.no_cost,
      });
      return;
    }
    row.setResident("");
    syncTestRowOwnersOnSwap(real);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `clearCook(row=${this.rowIndex})`;
  }
}

class SwitchNoCostCommand {
  constructor(rowIndex) {
    this.rowIndex = rowIndex;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    if (store.mealLoading) return;
    const row = rowAt(store, this.rowIndex);
    if (!row || row.resident === null || row.saving) return;
    if (!row.no_cost && !isZeroAmountString(row.amount)) {
      questions.set(row.id, {
        kind: "noCost",
        cookId: row.resident_id,
        amount: row.amount,
        no_cost: row.no_cost,
      });
      return;
    }
    row.toggleNoCost();
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `switchNoCost(row=${this.rowIndex})`;
  }
}

// Start one real non-duplicate row save on meal 1 when a command needs a save
// on its way (CloseWithSaveInFlightCommand or AnswerSaveOutOfOrderCommand).
function startUnsentRowSave(real) {
  const { store, questions } = real;
  if (store.mealLoading) return false;
  const rows = Array.from(store.bills.values());
  const byCook = rowsByCookOnScreen(store);
  const inFlightCooks = new Set(
    store.billsSavesOnTheirWay.flatMap((save) =>
      save.edits.map((edit) => edit.resident_id),
    ),
  );

  // Prefer a non-saving row whose cook is unique on screen and has no save in flight.
  const editableCookRow = rows.find(
    (row) =>
      !row.saving &&
      row.resident !== null &&
      (byCook.get(row.resident.id)?.length ?? 0) === 1 &&
      !inFlightCooks.has(row.resident.id),
  );
  if (editableCookRow) {
    const nextAmount = sameAmount(editableCookRow.amount, "15.00")
      ? "25.00"
      : "15.00";
    editableCookRow.setAmount(nextAmount);
    store.saveBillRowNow(editableCookRow);
    assertNoDuplicateCookInFlight(store);
    if (editableCookRow.saving) {
      questions.delete(editableCookRow.id);
      return true;
    }
  }

  // Otherwise pick an unused cook into a blank non-saving row and save it now.
  const blankRow = rows.find((row) => !row.saving && row.resident === null);
  if (!blankRow) return false;
  const unusedCookId = COOK_IDS.find(
    (id) =>
      !byCook.has(id) &&
      !inFlightCooks.has(id) &&
      !store.cookTakenByAnotherRow(blankRow, id),
  );
  if (unusedCookId === undefined) return false;
  blankRow.setResident(unusedCookId);
  syncTestRowOwnersOnSwap(real);
  blankRow.setAmount("15.00");
  store.saveBillRowNow(blankRow);
  assertNoDuplicateCookInFlight(store);
  if (blankRow.saving) {
    questions.delete(blankRow.id);
    return true;
  }
  return false;
}

class AnswerQuestionCommand {
  constructor(rowIndex, sayYes) {
    this.rowIndex = rowIndex;
    this.sayYes = sayYes;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    if (store.mealLoading) return;
    const rows = Array.from(store.bills.values());
    const preferred = rowAt(store, this.rowIndex);
    let row =
      preferred && !preferred.saving && questions.has(preferred.id)
        ? preferred
        : rows.find((r) => !r.saving && questions.has(r.id));

    // Build an open question when none is open yet so this command exercises
    // confirm bars instead of exiting early.
    if (!row) {
      const retiredRow = rows.find(
        (r) => !r.saving && needsRemoveConfirm(real, r),
      );
      if (retiredRow) {
        row = retiredRow;
        questions.set(row.id, {
          kind: "removeCook",
          nextVal: "",
          cookId: row.resident_id,
          amount: row.amount,
          no_cost: row.no_cost,
        });
      } else {
        let cookRow = rows.find((r) => !r.saving && r.resident !== null);
        if (!cookRow) {
          const blankRow = rows.find((r) => !r.saving && r.resident === null);
          const cookId =
            blankRow &&
            COOK_IDS.find((id) => !store.cookTakenByAnotherRow(blankRow, id));
          if (blankRow && cookId !== undefined) {
            blankRow.setResident(cookId);
            syncTestRowOwnersOnSwap(real);
            cookRow = blankRow;
          }
        }
        if (cookRow && cookRow.resident !== null) {
          if (cookRow.no_cost || isZeroAmountString(cookRow.amount)) {
            cookRow.setAmount("15.00");
          }
          row = cookRow;
          questions.set(row.id, {
            kind: "noCost",
            cookId: row.resident_id,
            amount: row.amount,
            no_cost: row.no_cost,
          });
        }
      }
    }

    if (!row || row.saving) return;
    const q = questions.get(row.id);
    if (!q) return;
    questions.delete(row.id);
    // Mirror CooksBox closing a stale confirm bar if the row changed or the
    // picked cook appeared in another row.
    if (
      row.resident_id !== q.cookId ||
      !sameAmount(row.amount, q.amount) ||
      row.no_cost !== q.no_cost
    ) {
      return;
    }
    if (
      q.kind === "removeCook" &&
      q.nextVal !== "" &&
      Array.from(store.bills.values()).some(
        (other) => other !== row && other.resident_id === q.nextVal,
      )
    ) {
      return;
    }
    if (!this.sayYes) return;
    if (q.kind === "noCost") {
      row.toggleNoCost();
    } else {
      row.setResident(q.nextVal);
      syncTestRowOwnersOnSwap(real);
    }
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `answerQuestion(row=${this.rowIndex}, yes=${this.sayYes})`;
  }
}

class SaveRowNowCommand {
  constructor(rowIndex, viaBlur) {
    this.rowIndex = rowIndex;
    this.viaBlur = viaBlur;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    if (store.mealLoading) return;
    const row = rowAt(store, this.rowIndex);
    if (!row || row.resident === null || row.saving) return;
    if (this.viaBlur) row.normalizeAmountDisplay();
    store.saveBillRowNow(row);
    assertNoDuplicateCookInFlight(store);
    if (row.saving) questions.delete(row.id);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `saveRowNow(row=${this.rowIndex}, ${this.viaBlur ? "blur" : "enter"})`;
  }
}

class FocusCostBoxCommand {
  constructor(rowIndex) {
    this.rowIndex = rowIndex;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store } = real;
    if (store.mealLoading) return;
    const row = rowAt(store, this.rowIndex);
    if (!row || row.resident === null || row.saving) return;
    store.restartBillRowWait(row);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `focusCostBox(row=${this.rowIndex})`;
  }
}

class WaitPartialCommand {
  constructor(ms) {
    this.ms = ms;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    await vi.advanceTimersByTimeAsync(this.ms);
    assertNoDuplicateCookInFlight(store);
    for (const row of store.bills.values()) {
      if (row.saving) questions.delete(row.id);
    }
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `waitPartial(${this.ms}ms)`;
  }
}

class AnswerSaveOutOfOrderCommand {
  constructor(index) {
    this.index = index;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, server } = real;
    while (server.saves.length < 2) {
      if (!startUnsentRowSave(real)) break;
    }
    if (server.saves.length === 0) return;
    // When two or more saves wait, always answer a later save before the oldest.
    const place =
      server.saves.length > 1
        ? 1 + (this.index % (server.saves.length - 1))
        : 0;
    await answerSaveChecked(real, place);
    assertNoDuplicateCookInFlight(store);
  }
  toString() {
    return `answerSaveOutOfOrder(index=${this.index})`;
  }
}

class WaitTwoSecondsCommand {
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, server, questions } = real;
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    assertNoDuplicateCookInFlight(store);
    for (const row of store.bills.values()) {
      if (row.saving) questions.delete(row.id);
    }
    while (server.saves.length > 0) {
      await answerSaveChecked(real, 0);
      assertNoDuplicateCookInFlight(store);
    }
    await vi.advanceTimersByTimeAsync(0);
    assertNoUnexpectedConsole(real);
    // Check screen vs server right here, before any later hideTab or leave
    // could send an edit that was missed.
    assertScreenMatchesServer(real);
  }
  toString() {
    return "waitTwoSeconds()";
  }
}

class OtherPersonChangeCommand {
  constructor(cookId, op, amount, noCost) {
    this.cookId = cookId;
    this.op = op;
    this.amount = amount;
    this.noCost = noCost;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, server, questions, pendingExternalCooks } = real;
    if (this.op === "remove") {
      delete server.stored[1][this.cookId];
    } else {
      server.stored[1][this.cookId] = {
        amount: this.noCost ? "0.0" : this.amount === "" ? "0.0" : this.amount,
        no_cost: this.noCost,
      };
    }
    pendingExternalCooks.add(this.cookId);
    store.loadDataAsync();
    await vi.advanceTimersByTimeAsync(0);
    questions.clear();
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `otherPerson(${this.op}, cook=${this.cookId}, amount="${this.amount}", noCost=${this.noCost})`;
  }
}

class FailSaveCommand {
  constructor(mode, index) {
    this.mode = mode;
    this.index = index;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, server, questions, pendingExternalCooks } = real;
    if (server.saves.length === 0) {
      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    }
    if (server.saves.length === 0) return;
    const place = this.index % server.saves.length;
    const pending = server.saves[place];
    const saveKey = pending.config.headers["Idempotency-Key"].replace(
      /^"|"$/g,
      "",
    );

    if (this.mode === "stale") {
      // Only set up a 409 stale conflict for a save whose key the server has
      // not written yet. If the server already holds the key (for example a
      // retry after a lost answer), the real server answers 200 replayed.
      const unwrittenIndices = server.saves
        .map((s, idx) =>
          real.writtenKeys.has(saveKeyTag(s.config)) ? -1 : idx,
        )
        .filter((idx) => idx !== -1);
      if (unwrittenIndices.length === 0) {
        const answer = await answerSaveChecked(real, place);
        expect(answer.status).toBe(200);
        expect(answer.data?.type).toBe("replayed");
      } else {
        const stalePlace =
          unwrittenIndices[this.index % unwrittenIndices.length];
        const stalePending = server.saves[stalePlace];
        const staleMealId = mealIdOf(stalePending.config.url);
        const firstEdit = stalePending.config.data.edits[0];
        const cookId = firstEdit.resident_id;
        const cur = server.stored[staleMealId][cookId];
        // Pick an amount that matches neither the edit's `from` nor its `to`
        // (nor the current stored amount), so the server genuinely answers 409.
        const staleAmount = ["77.00", "88.00", "99.00"].find(
          (amt) =>
            (!cur || !sameAmount(cur.amount, amt)) &&
            (!firstEdit.from || !sameAmount(firstEdit.from.amount, amt)) &&
            (!firstEdit.to || !sameAmount(firstEdit.to.amount, amt)),
        );
        server.stored[staleMealId][cookId] = {
          amount: staleAmount,
          no_cost: false,
        };
        if (staleMealId === 1) pendingExternalCooks.add(cookId);
        const answer = await answerSaveChecked(real, stalePlace);
        expect(answer.status).toBe(409);
        expect(answer.data?.type).toBe("stale");
      }
    } else if (this.mode === "500_once") {
      await withAllowedConsole(
        real,
        [{ method: "error", pattern: /^Bad response from server/ }],
        () =>
          server.failSave({ response: { status: 500, data: "500" } }, place),
      );
    } else if (this.mode === "500_twice") {
      await withAllowedConsole(
        real,
        [{ method: "error", pattern: /^Bad response from server/ }],
        () =>
          server.failSave({ response: { status: 500, data: "500" } }, place),
      );
      const retryIdx = server.saves.findIndex(
        (s) =>
          s.config.headers["Idempotency-Key"].replace(/^"|"$/g, "") === saveKey,
      );
      if (retryIdx !== -1) {
        await withAllowedConsole(
          real,
          [{ method: "error", pattern: /^Bad response from server/ }],
          () =>
            server.failSave(
              { response: { status: 500, data: "500" } },
              retryIdx,
            ),
        );
      }
    } else if (this.mode === "lost_once") {
      const lostKeyTag = saveKeyTag(pending.config);
      const answer = await withAllowedConsole(
        real,
        [
          {
            method: "error",
            pattern: /^Error: no response received from server\./,
          },
        ],
        () => server.loseAnswer(place),
      );
      expect(answer.status).not.toBe(400);
      expect(answer.status).not.toBe(422);
      if (answer.status === 200) real.writtenKeys.add(lostKeyTag);
    } else {
      const lostKeyTag1 = saveKeyTag(pending.config);
      const answer1 = await withAllowedConsole(
        real,
        [
          {
            method: "error",
            pattern: /^Error: no response received from server\./,
          },
        ],
        () => server.loseAnswer(place),
      );
      expect(answer1.status).not.toBe(400);
      expect(answer1.status).not.toBe(422);
      if (answer1.status === 200) real.writtenKeys.add(lostKeyTag1);
      const retryIdx = server.saves.findIndex(
        (s) =>
          s.config.headers["Idempotency-Key"].replace(/^"|"$/g, "") === saveKey,
      );
      if (retryIdx !== -1) {
        const lostKeyTag2 = saveKeyTag(server.saves[retryIdx].config);
        const answer2 = await withAllowedConsole(
          real,
          [
            {
              method: "error",
              pattern: /^Error: no response received from server\./,
            },
          ],
          () => server.loseAnswer(retryIdx),
        );
        expect(answer2.status).not.toBe(400);
        expect(answer2.status).not.toBe(422);
        if (answer2.status === 200) real.writtenKeys.add(lostKeyTag2);
      }
    }

    if (store.mealLoading) questions.clear();
    assertNoDuplicateCookInFlight(store);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `failSave(${this.mode}, index=${this.index})`;
  }
}

class HideTabCommand {
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, questions } = real;
    if (store.mealLoading) return;
    const screenBefore = snapshotScreenRows(store);
    store.sendBillsBeforeHidden();
    assertNoDuplicateCookInFlight(store);
    assertEveryNonDuplicateEditIsSent(real, screenBefore, "hideTab");
    for (const row of store.bills.values()) {
      if (row.saving) questions.delete(row.id);
    }
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return "hideTab()";
  }
}

// Simulates closing or reloading the tab while a bills save is on its way
// (sendBillsOnPageClose on pagehide with event.persisted === false):
// 1. Sends unsent non-refused rows with keepalive (sendBillsBeforeHidden) and
//    sends keepalive copies of non-keepalive saves on their way
//    (sendBillsAgainBeforeClose).
// 2. Discards the closed page: stops its timers and disconnects its save
//    callbacks so the dead page cannot edit, retry, or reload.
// 3. Delivers the remaining saves and copies to the server in a random order
//    (optionally dropping one non-keepalive original as a browser abort).
// 4. Checks the server invariants that hold for a page that is gone:
//    - every non-keepalive save got one keepalive copy with the same meal id,
//      Idempotency-Key, and edits;
//    - no request gets 400 (bad request) or 422 (key reuse);
//    - each save key is applied at most once (a second arrival gets 200
//      replayed, and a key written before close gets 0 new writes);
//    - every non-stale unwritten save on meal 1 is applied once and its edits
//      match server.stored[1] after all requests finish;
//    - every stale unwritten save on meal 1 gets 409 stale and leaves
//      server.stored[1] unchanged for its cooks.
// 5. Opens a fresh page that loads meal 1 from the server, so any later
//    commands in the sequence continue on a new page load.
class CloseWithSaveInFlightCommand {
  constructor(orderSeed, dropOriginal) {
    this.orderSeed = orderSeed;
    this.dropOriginal = dropOriginal;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, server } = real;
    if (
      !store.mealLoading &&
      !store.billsSavesOnTheirWay.some((save) => !save.keepalive)
    ) {
      startUnsentRowSave(real);
    }
    if (!store.billsSavesOnTheirWay.some((save) => !save.keepalive)) return;

    const wasMealLoading = store.mealLoading;
    const screenBefore = snapshotScreenRows(store);
    store.sendBillsBeforeHidden();
    assertNoDuplicateCookInFlight(store);
    if (!wasMealLoading) {
      assertEveryNonDuplicateEditIsSent(real, screenBefore, "closeTab");
    }

    const expectedCopies = store.billsSavesOnTheirWay
      .filter((save) => !save.keepalive)
      .map((save) => ({
        mealId: save.mealId,
        key: save.key,
        edits: save.edits,
      }));
    const beforeCopyCount = server.saves.length;
    store.sendBillsAgainBeforeClose();
    const copiesSent = server.saves.slice(beforeCopyCount);
    expect(copiesSent).toHaveLength(expectedCopies.length);
    for (let i = 0; i < expectedCopies.length; i += 1) {
      expect(mealIdOf(copiesSent[i].config.url)).toBe(expectedCopies[i].mealId);
      expect(copiesSent[i].config.headers["Idempotency-Key"]).toBe(
        `"${expectedCopies[i].key}"`,
      );
      expect(copiesSent[i].config.data.edits).toEqual(expectedCopies[i].edits);
      expect(copiesSent[i].config.adapter).toBe("fetch");
      expect(copiesSent[i].config.fetchOptions).toEqual({ keepalive: true });
    }
    assertNoDuplicateCookInFlight(store);

    // The old page is now gone: drop its timers and disconnect its callbacks.
    vi.clearAllTimers();
    for (const pending of server.saves) {
      pending.resolve = () => {};
      pending.reject = () => {};
    }

    // Snapshot server state and written keys before delivering the closed
    // page's requests.
    const serverStoredBefore = {};
    for (const [idStr, bill] of Object.entries(server.stored[1])) {
      serverStoredBefore[Number(idStr)] = { ...bill };
    }
    const writtenKeysBefore = new Set(real.writtenKeys);

    // Optionally drop one non-keepalive original whose keepalive copy is on
    // the wire, simulating a browser aborting an XHR on tab close.
    if (this.dropOriginal) {
      const keepaliveKeyTags = new Set(
        server.saves
          .filter((s) => s.config.fetchOptions?.keepalive === true)
          .map((s) => saveKeyTag(s.config)),
      );
      const abortableIndices = server.saves
        .map((s, idx) =>
          s.config.fetchOptions?.keepalive !== true &&
          keepaliveKeyTags.has(saveKeyTag(s.config))
            ? idx
            : -1,
        )
        .filter((idx) => idx !== -1);
      if (abortableIndices.length > 0) {
        const dropIdx =
          abortableIndices[this.orderSeed % abortableIndices.length];
        server.saves.splice(dropIdx, 1);
      }
    }

    // Track per-key metadata for the requests delivered after the page closed.
    const byKeyTag = new Map();
    for (const pending of server.saves) {
      const tag = saveKeyTag(pending.config);
      if (!byKeyTag.has(tag)) {
        byKeyTag.set(tag, {
          mealId: mealIdOf(pending.config.url),
          edits: pending.config.data.edits,
          wasWrittenBefore: writtenKeysBefore.has(tag),
          writes: 0,
          replays: 0,
          stales: 0,
        });
      }
    }

    // Answer all remaining saves and copies in a deterministic random order.
    let rng = this.orderSeed >>> 0;
    while (server.saves.length > 0) {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      const place = rng % server.saves.length;
      const pending = server.saves[place];
      const tag = saveKeyTag(pending.config);
      const info = byKeyTag.get(tag);
      const answer = await server.answerSave(place);

      expect(
        answer.status,
        `closed-page save refused with ${answer.status}: ${answer.data?.message}`,
      ).not.toBe(400);
      expect(
        answer.status,
        `closed-page save refused with ${answer.status}: ${answer.data?.message}`,
      ).not.toBe(422);

      if (answer.status === 200) {
        real.writtenKeys.add(tag);
        if (answer.data?.type === "replayed") {
          info.replays += 1;
        } else {
          info.writes += 1;
        }
      } else {
        expect(answer.status).toBe(409);
        expect(answer.data?.type).toBe("stale");
        info.stales += 1;
      }
    }

    // Verify closed-page server invariants across all delivered keys.
    for (const [tag, info] of byKeyTag.entries()) {
      if (info.wasWrittenBefore) {
        expect(
          info.writes,
          `key ${tag} was already written before close and must not write again`,
        ).toBe(0);
        expect(info.stales).toBe(0);
        continue;
      }
      expect(
        info.writes,
        `key ${tag} must be applied at most once`,
      ).toBeLessThanOrEqual(1);
      if (info.mealId !== 1) continue;

      const isStale = info.edits.some(
        (edit) =>
          !serverSideMatches(edit.to, serverStoredBefore[edit.resident_id]) &&
          !serverSideMatches(edit.from, serverStoredBefore[edit.resident_id]),
      );
      if (isStale) {
        expect(info.writes).toBe(0);
        expect(info.replays).toBe(0);
        expect(info.stales).toBeGreaterThan(0);
        for (const edit of info.edits) {
          expect(server.stored[1][edit.resident_id]).toEqual(
            serverStoredBefore[edit.resident_id],
          );
        }
      } else {
        expect(info.writes).toBe(1);
        expect(info.stales).toBe(0);
        for (const edit of info.edits) {
          const finalBill = server.stored[1][edit.resident_id];
          if (edit.to === undefined || edit.to === null) {
            expect(finalBill).toBeUndefined();
          } else {
            expect(finalBill).toBeDefined();
            expect(sameAmount(edit.to.amount, finalBill.amount)).toBe(true);
            expect(finalBill.no_cost).toBe(edit.to.no_cost);
          }
        }
      }
    }

    // Any further commands continue on a fresh page loaded from the server.
    mountFreshPage(real);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `closeWithSaveInFlight(order=${this.orderSeed}, dropOriginal=${this.dropOriginal})`;
  }
}

class FinishBillsSavesCommand {
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, server } = real;
    if (store.mealLoading) return;
    const screenBefore = snapshotScreenRows(store);
    const waitPromise = store.finishBillsSaves();
    assertNoDuplicateCookInFlight(store);
    assertEveryNonDuplicateEditIsSent(real, screenBefore, "finishBillsSaves");
    expect(
      Object.keys(store.billsSaveTimers),
      "finishBillsSaves left a wait running for a row that is gone",
    ).toEqual([]);
    while (server.saves.length > 0) {
      await answerSaveChecked(real, server.saves.length - 1);
      assertNoDuplicateCookInFlight(store);
    }
    const mayReload = await waitPromise;
    if (mayReload) {
      // Simulate the browser reload after Refresh or Log out.
      mountFreshPage(real);
    } else {
      expect(store.waitingToReload).toBe(false);
    }
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return "finishBillsSaves()";
  }
}

class SwitchMealAndBackCommand {
  constructor(holdDeviceRead) {
    this.holdDeviceRead = holdDeviceRead;
  }
  check() {
    return true;
  }
  async run(_model, real) {
    const { store, server, questions } = real;
    if (store.mealLoading) return;
    const screenBefore = snapshotScreenRows(store);
    const hasDuplicates = duplicateCookIdsOnScreen(store).size > 0;
    const oldCopy = server.mealForm(1);

    await withAllowedConsole(
      real,
      hasDuplicates
        ? [{ method: "warn", pattern: /is picked in two rows/ }]
        : [],
      () => {
        store.goToMeal(2);
        assertNoDuplicateCookInFlight(store);
        assertEveryNonDuplicateEditIsSent(real, screenBefore, "leaveMeal");
      },
    );
    questions.clear();

    // Drain any meal 1 saves from before leaving so meal 1 can start its
    // device read (and later load cleanly) with no pending bills saves.
    while (server.saves.length > 0) {
      await answerSaveChecked(real, server.saves.length - 1);
      assertNoDuplicateCookInFlight(store);
    }

    if (this.holdDeviceRead) {
      // Visit 1 starts a slow device-copy read of meal 1, then leaves to
      // meal 2, then returns to meal 1 on a fresh visit so
      // ResolveDeviceCopyCommand can later resolve visit 1's stale copy.
      idbKeyval.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            real.pendingDeviceReads.push({ resolve, copy: oldCopy });
          }),
      );
      store.goToMeal(1);
      idbKeyval.get.mockResolvedValueOnce(undefined);
      store.goToMeal(2);
    }

    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return `switchMealAndBack(holdDeviceRead=${this.holdDeviceRead})`;
  }
}

class ResolveDeviceCopyCommand {
  check() {
    return true;
  }
  async run(_model, real) {
    if (real.pendingDeviceReads.length === 0) return;
    const { resolve, copy } = real.pendingDeviceReads.shift();
    resolve(copy);
    await vi.advanceTimersByTimeAsync(0);
    assertNoUnexpectedConsole(real);
  }
  toString() {
    return "resolveDeviceCopy()";
  }
}

async function drainAllWaits(real) {
  const { store, server } = real;
  while (real.pendingDeviceReads.length > 0) {
    const { resolve, copy } = real.pendingDeviceReads.shift();
    resolve(copy);
    await vi.advanceTimersByTimeAsync(0);
  }
  for (let step = 0; step < 12; step += 1) {
    const hasTimers = Object.keys(store.billsSaveTimers).length > 0;
    const hasInFlight =
      store.billsSavesOnTheirWay.length > 0 || server.saves.length > 0;
    if (!hasTimers && !hasInFlight) break;
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    assertNoDuplicateCookInFlight(store);
    while (server.saves.length > 0) {
      await answerSaveChecked(real, 0);
      assertNoDuplicateCookInFlight(store);
    }
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(Object.keys(store.billsSaveTimers)).toEqual([]);
  expect(store.billsSavesOnTheirWay).toEqual([]);
  expect(server.saves).toEqual([]);
  assertNoUnexpectedConsole(real);
}

const typeCostArb = fc
  .tuple(fc.integer({ min: 0, max: 5 }), fc.constantFrom(...AMOUNTS))
  .map(([rowIndex, amount]) => new TypeCostCommand(rowIndex, amount));
const pickCookArb = fc
  .tuple(fc.integer({ min: 0, max: 5 }), fc.constantFrom(...COOK_IDS))
  .map(([rowIndex, cookId]) => new PickCookCommand(rowIndex, cookId));
const clearCookArb = fc
  .integer({ min: 0, max: 5 })
  .map((rowIndex) => new ClearCookCommand(rowIndex));
const waitTwoSecondsArb = fc.constant(new WaitTwoSecondsCommand());

const switchMealAndBackArb = fc
  .constantFrom(false, false, false, true)
  .map((holdDeviceRead) => new SwitchMealAndBackCommand(holdDeviceRead));

// Core editing actions appear more often than rare page-level events (leaving
// the meal, Refresh/Logout, closing mid-save) so multi-row edit states such as
// two different cooks each picked in two rows occur frequently.
const commandArbs = [
  typeCostArb,
  typeCostArb,
  pickCookArb,
  pickCookArb,
  pickCookArb,
  pickCookArb,
  pickCookArb,
  clearCookArb,
  clearCookArb,
  clearCookArb,
  fc
    .integer({ min: 0, max: 5 })
    .map((rowIndex) => new SwitchNoCostCommand(rowIndex)),
  fc
    .tuple(fc.integer({ min: 0, max: 5 }), fc.boolean())
    .map(([rowIndex, yes]) => new AnswerQuestionCommand(rowIndex, yes)),
  fc
    .tuple(fc.integer({ min: 0, max: 5 }), fc.boolean())
    .map(([rowIndex, viaBlur]) => new SaveRowNowCommand(rowIndex, viaBlur)),
  fc
    .integer({ min: 0, max: 5 })
    .map((rowIndex) => new FocusCostBoxCommand(rowIndex)),
  fc.constantFrom(400, 1100, 1500).map((ms) => new WaitPartialCommand(ms)),
  waitTwoSecondsArb,
  waitTwoSecondsArb,
  fc
    .integer({ min: 0, max: 5 })
    .map((index) => new AnswerSaveOutOfOrderCommand(index)),
  fc
    .tuple(
      fc.constantFrom(...COOK_IDS),
      fc.constantFrom("set", "remove"),
      fc.constantFrom(...AMOUNTS),
      fc.boolean(),
    )
    .map(
      ([cookId, op, amount, noCost]) =>
        new OtherPersonChangeCommand(cookId, op, amount, noCost),
    ),
  fc
    .tuple(
      fc.constantFrom(
        "stale",
        "500_once",
        "500_twice",
        "lost_once",
        "lost_twice",
      ),
      fc.integer({ min: 0, max: 5 }),
    )
    .map(([mode, index]) => new FailSaveCommand(mode, index)),
  fc.constant(new HideTabCommand()),
  fc
    .tuple(fc.integer({ min: 0, max: 10000 }), fc.boolean())
    .map(
      ([orderSeed, dropOriginal]) =>
        new CloseWithSaveInFlightCommand(orderSeed, dropOriginal),
    ),
  fc.constant(new FinishBillsSavesCommand()),
  switchMealAndBackArb,
  switchMealAndBackArb,
  switchMealAndBackArb,
  fc.constant(new ResolveDeviceCopyCommand()),
];

function fcOptions(numRuns) {
  const opts = { numRuns };
  if (process.env.FC_SEED !== undefined && process.env.FC_SEED !== "") {
    opts.seed = Number.parseInt(process.env.FC_SEED, 10);
  }
  if (process.env.FC_PATH !== undefined && process.env.FC_PATH !== "") {
    opts.path = process.env.FC_PATH;
  }
  return opts;
}

describe("random sequences of cook-row edits (#342)", () => {
  beforeEach(() => {
    setPageSetting("comeals-pusher-key", "k");
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    [axios, axios.get, idbKeyval.get, idbKeyval.set].forEach((mock) =>
      mock.mockReset(),
    );
    vi.restoreAllMocks();
  });

  it("keeps screen and server aligned, keeps row ids on their cook, and never overlaps saves for one cook", async () => {
    let activeReal = null;
    const captureConsole =
      (method) =>
      (...args) => {
        if (!activeReal) return;
        const message = args
          .map((arg) => (typeof arg === "string" ? arg : String(arg)))
          .join(" ");
        const expected = activeReal.allowedConsole.some(
          (item) => item.method === method && item.pattern.test(message),
        );
        if (!expected) {
          activeReal.unexpectedConsole.push({ method, message });
        }
      };
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(captureConsole("error"));
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(captureConsole("warn"));
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: 5 }),
          fc.commands(commandArbs, { maxCommands: 30, size: "medium" }),
          async (initialCookCount, cmds) => {
            const real = setupWorld(initialCookCount);
            activeReal = real;
            try {
              const model = {};
              await fc.asyncModelRun(() => ({ model, real }), cmds);
              await drainAllWaits(real);
              assertScreenMatchesServer(real);
              vi.clearAllTimers();
            } finally {
              activeReal = null;
            }
          },
        ),
        // numRuns = 1802 is twice 901. At 901 runs, five faults put back into
        // the store were each caught in 5 of 5 seeds: skipping the wait restart
        // in dropFixedCookInTwoRows, skipping swapBasesForMovedCook, dropping a
        // remove save, keeping only one cook in billsCookInTwoRows, and
        // matching a server bill to a row showing another cook. Keeping only
        // one cook in billsCookInTwoRows was also caught in 10 of 10 runs on
        // seeds 91001 to 91010 at 1802.
        fcOptions(1802),
      );
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
    // Timeout is at least 4 times the slowest time measured for this file
    // inside `npm run test:coverage`. Before raising numRuns to 1802, this
    // file averaged 19.79s on a quiet Mac and took up to 61.14s on a busy
    // Mac, both inside `npm run test:coverage`. At 1802 runs inside
    // `npm run test:coverage` on a quiet Mac, three runs took 26.56s,
    // 27.20s, and 27.34s (mean 27.03s, which is 1.366 times 19.79s).
    // Scaling 61.14s by 1.366 gives 83.52s, and 4 * 83.52s is 334.08s,
    // rounded up to 335s.
  }, 335_000);
});
