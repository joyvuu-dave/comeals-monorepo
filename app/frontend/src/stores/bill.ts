import { types, getRoot, cast, Instance } from "mobx-state-tree";

import Resident from "./resident";
import {
  isValidAmountString,
  isZeroAmountString,
  sameAmount,
  toDisplayAmountString,
} from "../helpers/money";

// What a bill reads from the DataStore at the root of its tree. The store
// itself is still JavaScript (data_store.js), so this is the typed slice
// of it a bill depends on, and nothing more.
interface BillRoot {
  meal: { closed: boolean; frozen: boolean } | null;
  mealLoading: boolean;
  saveBillRowSoon(row: { id: string }): void;
  billsRowSaving(rowId: string): boolean;
  billsRowSlowToSave(rowId: string): boolean;
  cookTakenByAnotherRow(row: { id: string }, cookId: number): boolean;
}

// A cook picked for the row: a Resident node, or the resident's id (the
// cook menu hands over its value, a string), or "" for the blank option.
type ResidentChoice = "" | string | number | Instance<typeof Resident>;

const Bill = types
  .model("Bill", {
    id: types.identifier,
    resident: types.maybeNull(types.reference(Resident)),
    // The wire value, a string ("12.34"): never a number, so nothing here
    // can add to it (ADR 0001). The helpers in ../helpers/money read it.
    amount: types.optional(types.string, ""),
    no_cost: types.optional(types.boolean, false),
  })
  // Volatile on purpose: per-session page state, not data. syncFromLoad
  // resets these on every meal load, whether the row is new or kept.
  .volatile(() => ({
    // The cook this row had when the meal was loaded, or null for a
    // blank row. The row's cook menu keeps offering this cook even after
    // someone picks another name in the row (unless another row picked
    // them), so a wrong pick can be undone for a cook no other row
    // offers: one who was retired after cooking (#91). The menu asks
    // before that pick (cooks_box.jsx). syncFromLoad sets it on every
    // meal load.
    loadedCookId: null as number | null,
    // The row's base: what the server has for this row's cook, as far
    // as this page knows. loadData sets it to the values the row loaded
    // with, and building a bills save moves it to the values the save
    // sends. A bills save is the difference between the rows and their
    // bases (helpers/bill_edits.ts), so a row nobody edited is never
    // sent and can never write over the ledger. A row that differs from
    // its base holds an edit the server may not have yet (`unsent`).
    baseCookId: null as number | null,
    baseAmount: "",
    baseNoCost: false,
    // The cook this row's own last save tried to remove, set only when that
    // remove save fails so the reload can restore that cook into this blank
    // row with the same id and focus (#341). Never used for a row that shows
    // a cook. Reset on every load.
    failedRemoveCookId: null as number | null,
    // The cost and No cost switch the blank cleared, by the cook the row
    // showed then. The next time that cook is picked in this row, while
    // the row shows no cost of its own, they come back. A cook no other
    // menu offers (retired after cooking, #91) is offered again in their
    // own row after the blank, so the person can undo it, and nobody may
    // know what the cost was. Replaced, never changed in place.
    clearedByBlank: {} as Record<number, { amount: string; no_cost: boolean }>,
  }))
  // Two views blocks: MobX-State-Tree types `self` inside a block without
  // the views that block defines, so a view another view reads goes first.
  .views((self) => ({
    get resident_id(): number | "" {
      return self.resident && self.resident.id ? self.resident.id : "";
    },
    // The DataStore at the root of the tree.
    get root(): BillRoot {
      return getRoot<BillRoot>(self);
    },
  }))
  .views((self) => ({
    // True while this row's save is on its way. The row takes no edit
    // then, so when the answer comes, the row still shows what the save
    // sent (#150).
    get saving(): boolean {
      return self.root.billsRowSaving(self.id);
    },
    // True when this row's save has been on its way for more than a
    // second. The row shows a spinner in its cost box.
    get slowToSave(): boolean {
      return self.root.billsRowSlowToSave(self.id);
    },
  }))
  .views((self) => ({
    get amountIsValid() {
      return isValidAmountString(self.amount);
    },
    // The row differs from its base: another cook, another amount, or
    // another no_cost. While a row is unsent, the page does not overwrite
    // the rows from the server, because that would drop the edit
    // (#136). A row with no cook now and none at its base is never
    // unsent: a save sends only rows with a cook, so a number typed there
    // is never sent.
    get unsent() {
      const cookId = self.resident_id === "" ? null : self.resident_id;
      if (cookId === null && self.baseCookId === null) return false;
      return (
        cookId !== self.baseCookId ||
        !sameAmount(self.amount, self.baseAmount) ||
        self.no_cost !== self.baseNoCost
      );
    },
    // The cook had the chance to enter a cost — the meal closed over a
    // deliberate Yes — and hasn't yet. Shows as the word "pending" in
    // the UI. Ends at reconciliation: a reconciled blank is settled
    // history, not pending anything. A cancelled dinner waits for no
    // cost either (ADR 0011 rule 11).
    get costPending() {
      const store = self.root;
      return (
        !!store.meal &&
        store.meal.closed &&
        !store.meal.frozen &&
        self.resident_id !== "" &&
        self.no_cost === false &&
        isZeroAmountString(self.amount)
      );
    },
  }))
  .actions((self) => ({
    // Make what the row shows its base. syncFromLoad calls this on each
    // row (the server has those values), and building a bills save calls
    // it on the saved row (the server will have them once that save is
    // stored).
    setBaseToShown() {
      self.baseCookId = self.resident_id === "" ? null : self.resident_id;
      self.baseAmount = self.amount;
      self.baseNoCost = self.no_cost;
    },
    // Set this row's base directly. Used when one row lets go of a cook
    // that another row already shows, so the row still showing that cook
    // takes the bill the page saw as its base (#342).
    setBase(cookId: number | null, amount: string, noCost: boolean) {
      self.baseCookId = cookId;
      self.baseAmount = amount;
      self.baseNoCost = noCost;
    },
    setFailedRemoveCookId(cookId: number) {
      self.failedRemoveCookId = cookId;
    },
    // Update this row from a meal load while keeping its id so React keeps
    // the row and its focus (#341). Resets per-load volatile state the same
    // way a newly created row does.
    syncFromLoad(
      resident: Instance<typeof Resident> | null,
      amount: string,
      noCost: boolean,
    ) {
      self.resident = resident;
      self.amount = amount;
      self.no_cost = noCost;
      self.clearedByBlank = {};
      self.failedRemoveCookId = null;
      self.loadedCookId = resident ? resident.id : null;
      self.baseCookId = self.loadedCookId;
      self.baseAmount = amount;
      self.baseNoCost = noCost;
    },
    // Every edit of a row is refused while the row's save is on its way.
    //
    // The blank clears the cost and the no-cost switch too: a row with no
    // cook has no cost, so the next cook picked in the row does not take
    // the last cook's cost. Picking another cook straight away keeps the
    // cost with the row. What the blank cleared is kept for its cook
    // (clearedByBlank), and comes back the next time that cook is picked
    // in the row, if the row shows no cost then. A cost typed for
    // another cook after the blank is the row's own, and stays.
    //
    // A cook that another row is still changing does not land
    // (cookTakenByAnotherRow): the row keeps the cook it had. The menus
    // do not offer that cook, so this is for a menu drawn before the
    // other row changed.
    setResident(val: ResidentChoice) {
      if (self.saving || self.root.mealLoading) return self.resident;
      if (val === "") {
        if (self.resident !== null) {
          self.clearedByBlank = {
            ...self.clearedByBlank,
            [self.resident.id]: { amount: self.amount, no_cost: self.no_cost },
          };
        }
        self.resident = null;
        self.amount = "";
        self.no_cost = false;
        self.root.saveBillRowSoon(self);
        return null;
      }
      const cookId = typeof val === "object" ? val.id : Number(val);
      if (self.root.cookTakenByAnotherRow(self, cookId)) return self.resident;
      // A reference takes the resident or the resident's id, and finds
      // the resident from the id.
      self.resident = cast(val);
      const cleared = self.clearedByBlank[cookId];
      if (cleared !== undefined) {
        self.clearedByBlank = Object.fromEntries(
          Object.entries(self.clearedByBlank).filter(
            ([id]) => Number(id) !== cookId,
          ),
        );
        if (isZeroAmountString(self.amount) && !self.no_cost) {
          self.amount = cleared.amount;
          self.no_cost = cleared.no_cost;
        }
      }
      self.root.saveBillRowSoon(self);
      return self.resident;
    },
    // A keystroke that breaks the whole-cents grammar does not land: the
    // amount keeps its previous value and nothing is saved.
    setAmount(val: string) {
      if (self.saving || self.root.mealLoading || !isValidAmountString(val)) {
        return self.amount;
      }
      self.amount = val;
      if (!isZeroAmountString(val)) {
        self.no_cost = false;
      }
      self.root.saveBillRowSoon(self);
      return val;
    },
    // Pad the display when the user leaves the field: "1" shows as
    // "1.00", and a typed zero shows as blank (zero means "not filled
    // in yet"). The number does not change, so the row is no more unsent
    // than it was, and nothing needs to be saved. Safe while the row
    // saves or the meal loads for the same reason.
    normalizeAmountDisplay() {
      if (isValidAmountString(self.amount)) {
        self.amount = toDisplayAmountString(self.amount);
      }
    },
    toggleNoCost() {
      if (self.saving || self.root.mealLoading) return self.no_cost;
      const val = !self.no_cost;
      self.no_cost = val;
      if (val) {
        self.amount = "";
      }
      self.root.saveBillRowSoon(self);
      return val;
    },
  }));

export default Bill;
