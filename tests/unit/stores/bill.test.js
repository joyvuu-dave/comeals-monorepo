import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock external modules before importing stores
vi.mock("axios", () => import("../mocks/axios.js"));

vi.mock("js-cookie", () => import("../mocks/js_cookie.js"));

vi.mock("pusher-js", () => import("../mocks/pusher.js"));

vi.mock("idb-keyval", () => import("../mocks/idb_keyval.js"));

import {
  createDataStore,
  stage,
  stubAction,
} from "../helpers/create_data_store.js";

// The real DataStore, with saveBillRowSoon stubbed: these tests assert
// WHEN the bill actions ask the store to save the row, not what the
// save pipeline does with it (bills_save.test.js and
// bills_row_saves.test.js cover that). The stub also keeps the wait
// before a row's save out of these tests.
let saveBillsSpy;
function createStore(opts = {}) {
  const store = createDataStore(opts);
  saveBillsSpy = stubAction(store, "saveBillRowSoon");
  window.Comeals.socketId = "test";
  return store;
}

describe("Bill model", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.Comeals = {
      socketId: "test",
      pusher: null,
      mealChannel: null,
      calendarChannel: null,
    };
  });

  // ── resident_id computed view ──

  describe("resident_id", () => {
    it("returns the resident id when a resident is assigned", () => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1", resident: 10, amount: "25.00" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.resident_id).toBe(10);
    });

    it("returns empty string when resident is null", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "25.00" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.resident_id).toBe("");
    });
  });

  // ── amountIsValid view ──

  describe("amountIsValid", () => {
    it("returns true for a valid positive number string", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "25.50" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(true);
    });

    it("returns true for empty string (Number('') === 0)", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(true);
    });

    it("returns true for zero", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "0" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(true);
    });

    it("returns false for negative number", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "-5" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(false);
    });

    it("returns false for NaN string", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "abc" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(false);
    });

    it("returns true for a decimal number", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "12.99" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(true);
    });
  });

  // ── amountIsValid grammar boundaries (issue #29: whole cents, 0–9999.99) ──

  describe("amountIsValid boundary cases", () => {
    it("rejects amounts over 9999.99 (they would overflow the DB column)", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "10000" }],
      });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(false);
    });

    it("accepts the largest whole-cent amount", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "9999.99" }],
      });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(true);
    });

    it("accepts very small positive decimals", () => {
      const store = createStore({ bills: [{ id: "bill-1", amount: "0.01" }] });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(true);
    });

    it("accepts a single decimal digit", () => {
      const store = createStore({ bills: [{ id: "bill-1", amount: "12.5" }] });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(true);
    });

    it("rejects sub-cent amounts", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "12.345" }],
      });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(false);
    });

    it("rejects scientific notation (the number input allows typing it)", () => {
      const store = createStore({ bills: [{ id: "bill-1", amount: "1e3" }] });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(false);
    });

    it("rejects whitespace-only strings", () => {
      const store = createStore({ bills: [{ id: "bill-1", amount: "   " }] });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(false);
    });

    it("rejects amounts with non-numeric suffixes", () => {
      const store = createStore({ bills: [{ id: "bill-1", amount: "25abc" }] });
      const bill = store.bills.get("bill-1");
      expect(bill.amountIsValid).toBe(false);
    });
  });

  // ── setResident action ──

  describe("setResident", () => {
    it("sets resident reference by id", () => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setResident(10);
      expect(bill.resident_id).toBe(10);
      expect(bill.resident.name).toBe("Alice");
    });

    it("clears resident when passed empty string", () => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1", resident: 10 }],
      });

      const bill = store.bills.get("bill-1");
      const result = bill.setResident("");
      expect(result).toBeNull();
      expect(bill.resident).toBeNull();
      expect(bill.resident_id).toBe("");
    });

    // A row with no cook has no cost, so the next cook picked in the
    // row does not take the last cook's cost.
    it.each([
      ["a typed cost", { amount: "12.50", no_cost: false }],
      ["no cost", { amount: "", no_cost: true }],
    ])("clears %s when the blank is picked", (_label, values) => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1", resident: 10, ...values }],
      });

      const bill = store.bills.get("bill-1");
      bill.setResident("");

      expect(bill.amount).toBe("");
      expect(bill.no_cost).toBe(false);
    });

    it("keeps the cost when another cook is picked", () => {
      const store = createStore({
        residents: [
          { id: 10, meal_id: 1, name: "Alice" },
          { id: 11, meal_id: 1, name: "Bob" },
        ],
        bills: [{ id: "bill-1", resident: 10, amount: "12.50" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setResident(11);

      expect(bill.amount).toBe("12.50");
    });

    it("returns null when clearing, returns resident ref when setting", () => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1" }],
      });

      const bill = store.bills.get("bill-1");

      const setResult = bill.setResident(10);
      expect(setResult).toBeTruthy();
      expect(setResult.id).toBe(10);

      const clearResult = bill.setResident("");
      expect(clearResult).toBeNull();
    });

    it("asks the store to save the row", () => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setResident(10);
      expect(saveBillsSpy).toHaveBeenCalledTimes(1);
    });
  });

  // ── setAmount action ──

  describe("setAmount", () => {
    it("sets amount to a string value", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "" }],
      });

      const bill = store.bills.get("bill-1");
      const result = bill.setAmount("42.50");
      expect(result).toBe("42.50");
      expect(bill.amount).toBe("42.50");
    });

    it("sets amount to empty string", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "25.00" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setAmount("");
      expect(bill.amount).toBe("");
    });

    it("asks the store to save the row", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setAmount("10.00");
      expect(saveBillsSpy).toHaveBeenCalledTimes(1);
    });

    // Issue #29: input that breaks the whole-cents grammar does not land —
    // the amount keeps its previous value and nothing is saved.
    it("refuses a third decimal digit", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "12.34" }],
      });

      const bill = store.bills.get("bill-1");
      const result = bill.setAmount("12.345");
      expect(result).toBe("12.34");
      expect(bill.amount).toBe("12.34");
      expect(saveBillsSpy).not.toHaveBeenCalled();
    });

    it("refuses an amount over 9999.99", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "9999" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setAmount("99990");
      expect(bill.amount).toBe("9999");
      expect(saveBillsSpy).not.toHaveBeenCalled();
    });

    it("refuses scientific notation and non-numeric input", () => {
      const store = createStore({
        bills: [{ id: "bill-1", amount: "5" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setAmount("1e3");
      bill.setAmount("abc");
      bill.setAmount("-5");
      expect(bill.amount).toBe("5");
      expect(saveBillsSpy).not.toHaveBeenCalled();
    });
  });

  // ── base and unsent (#135, #136) ──
  //
  // A row's base is what the server has for the row's cook, as far as
  // this page knows. A bills save sends the difference between the rows
  // and their bases, so a row nobody edited is never sent (issue #29).
  // A row that differs from its base holds an edit the server may not
  // have yet, so the page must not build the rows again from a fetch
  // while it does.

  describe("unsent", () => {
    // A row whose base is what it shows, the way loadData makes it.
    function rowAtItsBase(bill) {
      const store = createStore({
        residents: [
          { id: 10, meal_id: 1, name: "Alice" },
          { id: 11, meal_id: 1, name: "Bob" },
        ],
        bills: [bill],
      });
      const row = store.bills.get(bill.id);
      row.setBaseToShown();
      return row;
    }

    it("is false for a row that shows its base", () => {
      const row = rowAtItsBase({ id: "b1", resident: 10, amount: "25.00" });

      expect(row.unsent).toBe(false);
    });

    it("is true once the amount changes", () => {
      const row = rowAtItsBase({ id: "b1", resident: 10, amount: "25.00" });

      row.setAmount("26");

      expect(row.unsent).toBe(true);
    });

    it("is true once no_cost changes", () => {
      const row = rowAtItsBase({ id: "b1", resident: 10, amount: "" });

      row.toggleNoCost();

      expect(row.unsent).toBe(true);
    });

    it("is true once another cook is picked", () => {
      const row = rowAtItsBase({ id: "b1", resident: 10, amount: "25.00" });

      row.setResident(11);

      expect(row.unsent).toBe(true);
    });

    it("is true once the cook is taken off the row", () => {
      const row = rowAtItsBase({ id: "b1", resident: 10, amount: "25.00" });

      row.setResident("");

      expect(row.unsent).toBe(true);
    });

    it("is true once a cook is picked in a blank row", () => {
      const row = rowAtItsBase({ id: "b1", amount: "" });

      row.setResident(10);

      expect(row.unsent).toBe(true);
    });

    // "25" and "25.00" are the same cost, and the field pads "1" to
    // "1.00" on blur. Neither is an edit the server does not have.
    it("is false when the amount is the same number written another way", () => {
      const row = rowAtItsBase({ id: "b1", resident: 10, amount: "25.00" });
      row.setAmount("25");
      expect(row.unsent).toBe(false);

      const padded = rowAtItsBase({ id: "b2", resident: 10, amount: "1" });
      padded.normalizeAmountDisplay();
      expect(padded.amount).toBe("1.00");
      expect(padded.unsent).toBe(false);
    });

    // A save sends only rows with a cook, so a number typed in a blank
    // row is never sent and is not an edit the server is missing.
    it("is false for a blank row with a number typed in it", () => {
      const row = rowAtItsBase({ id: "b1", amount: "" });

      row.setAmount("5");

      expect(row.unsent).toBe(false);
    });

    it("is false again once the base moves to what the row shows", () => {
      const row = rowAtItsBase({ id: "b1", resident: 10, amount: "25.00" });
      row.setAmount("26");
      row.setResident(11);
      row.toggleNoCost();

      row.setBaseToShown();

      expect(row.unsent).toBe(false);
    });
  });

  // ── toggleNoCost action ──

  describe("toggleNoCost", () => {
    it("toggles no_cost from false to true", () => {
      const store = createStore({
        bills: [{ id: "bill-1", no_cost: false }],
      });

      const bill = store.bills.get("bill-1");
      const result = bill.toggleNoCost();
      expect(result).toBe(true);
      expect(bill.no_cost).toBe(true);
    });

    it("toggles no_cost from true to false", () => {
      const store = createStore({
        bills: [{ id: "bill-1", no_cost: true }],
      });

      const bill = store.bills.get("bill-1");
      const result = bill.toggleNoCost();
      expect(result).toBe(false);
      expect(bill.no_cost).toBe(false);
    });

    it("asks the store to save the row", () => {
      const store = createStore({
        bills: [{ id: "bill-1", no_cost: false }],
      });

      const bill = store.bills.get("bill-1");
      bill.toggleNoCost();
      expect(saveBillsSpy).toHaveBeenCalledTimes(1);
    });
  });

  // ── BUG-7: no_cost / amount contradictory state ──

  describe("no_cost auto-clear", () => {
    it("clears no_cost when a positive amount is entered (Regression test for BUG-7)", () => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1", resident: 10, no_cost: true, amount: "" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.no_cost).toBe(true);

      bill.setAmount("25.00");
      expect(bill.no_cost).toBe(false);
    });

    it("preserves no_cost when amount is cleared to empty", () => {
      const store = createStore({
        bills: [{ id: "bill-1", no_cost: true, amount: "" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setAmount("");
      expect(bill.no_cost).toBe(true);
    });

    it("preserves no_cost when amount is set to zero", () => {
      const store = createStore({
        bills: [{ id: "bill-1", no_cost: true, amount: "" }],
      });

      const bill = store.bills.get("bill-1");
      bill.setAmount("0");
      expect(bill.no_cost).toBe(true);
    });

    it("clears amount when no_cost is toggled on", () => {
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [
          { id: "bill-1", resident: 10, no_cost: false, amount: "25.00" },
        ],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.amount).toBe("25.00");

      bill.toggleNoCost();
      expect(bill.no_cost).toBe(true);
      expect(bill.amount).toBe("");
    });

    it("does not clear amount when no_cost is toggled off", () => {
      // No bill has both since a one-time data fix, but a page that
      // loaded the meal before it ran can still hold a row with No cost
      // ticked and an amount.
      const store = createStore({
        residents: [{ id: 10, meal_id: 1, name: "Alice" }],
        bills: [{ id: "bill-1", resident: 10, no_cost: true, amount: "25.00" }],
      });

      const bill = store.bills.get("bill-1");
      expect(bill.no_cost).toBe(true);

      // Toggle off: no_cost true -> false, should not touch amount. The
      // cooks box skips the confirm question for this direction because
      // it destroys nothing.
      bill.toggleNoCost();
      expect(bill.no_cost).toBe(false);
      expect(bill.amount).toBe("25.00");
    });
  });

  // ── normalizeAmountDisplay ──

  describe("normalizeAmountDisplay", () => {
    it("pads a valid amount to two decimals without marking it for a save", () => {
      const store = createStore({ bills: [{ id: "b1", amount: "1" }] });
      const bill = store.bills.get("b1");

      bill.normalizeAmountDisplay();

      expect(bill.amount).toBe("1.00");
      expect(saveBillsSpy).not.toHaveBeenCalled();
    });

    it("leaves an amount it cannot read as it was", () => {
      const store = createStore({ bills: [{ id: "b1", amount: "abc" }] });
      const bill = store.bills.get("b1");

      bill.normalizeAmountDisplay();

      expect(bill.amount).toBe("abc");
    });

    it("refuses edits while the meal loads", () => {
      const store = createStore({
        residents: [
          { id: 10, meal_id: 1, name: "Alice" },
          { id: 11, meal_id: 1, name: "Bob" },
        ],
        bills: [{ id: "b1", resident: 10, amount: "5", no_cost: false }],
      });
      const bill = store.bills.get("b1");

      stage(store, () => {
        store.mealLoading = true;
      });
      expect(store.mealLoading).toBe(true);

      bill.setResident(11);
      bill.setAmount("99");
      bill.toggleNoCost();

      expect(bill.resident_id).toBe(10);
      expect(bill.amount).toBe("5");
      expect(bill.no_cost).toBe(false);
      expect(saveBillsSpy).not.toHaveBeenCalled();
    });

    it("formats 5 to 5.00 and 0 to empty while the row saves or the meal loads without starting a save", () => {
      const savingStore = createStore({
        residents: [
          { id: 10, meal_id: 1, name: "Alice" },
          { id: 11, meal_id: 1, name: "Bob" },
        ],
        bills: [
          { id: "b1", resident: 10, amount: "5", no_cost: false },
          { id: "b2", resident: 11, amount: "0", no_cost: false },
        ],
      });
      stubAction(savingStore, "billsRowSaving", () => true);
      const b1 = savingStore.bills.get("b1");
      const b2 = savingStore.bills.get("b2");
      b1.setBaseToShown();
      b2.setBaseToShown();

      b1.normalizeAmountDisplay();
      b2.normalizeAmountDisplay();

      expect(b1.amount).toBe("5.00");
      expect(b2.amount).toBe("");
      expect(b1.unsent).toBe(false);
      expect(b2.unsent).toBe(false);
      expect(saveBillsSpy).not.toHaveBeenCalled();

      const loadingStore = createStore({
        residents: [
          { id: 10, meal_id: 1, name: "Alice" },
          { id: 11, meal_id: 1, name: "Bob" },
        ],
        bills: [
          { id: "b1", resident: 10, amount: "5", no_cost: false },
          { id: "b2", resident: 11, amount: "0", no_cost: false },
        ],
      });
      const lb1 = loadingStore.bills.get("b1");
      const lb2 = loadingStore.bills.get("b2");
      lb1.setBaseToShown();
      lb2.setBaseToShown();
      stage(loadingStore, () => {
        loadingStore.mealLoading = true;
      });

      lb1.normalizeAmountDisplay();
      lb2.normalizeAmountDisplay();

      expect(lb1.amount).toBe("5.00");
      expect(lb2.amount).toBe("");
      expect(lb1.unsent).toBe(false);
      expect(lb2.unsent).toBe(false);
      expect(saveBillsSpy).not.toHaveBeenCalled();
    });
  });
});
