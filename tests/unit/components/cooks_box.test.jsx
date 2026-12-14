import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, within, act } from "@testing-library/react";
import { observable, runInAction } from "mobx";

// The tests at the end use the real DataStore, which pulls these in
// (same set as the data_store tests).
vi.mock("axios", () => import("../mocks/axios.js"));
vi.mock("js-cookie", () => import("../mocks/js_cookie.js"));
vi.mock("pusher-js", () => import("../mocks/pusher.js"));
vi.mock("idb-keyval", () => import("../mocks/idb_keyval.js"));

import axios from "axios";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import CooksBox from "../../../app/frontend/src/components/meal/cooks_box.jsx";
import toastStore from "../../../app/frontend/src/stores/toast_store";
import { createDataStore, stubAction } from "../helpers/create_data_store.js";
import {
  BOB,
  CAROL,
  billsServer,
  residentRow,
} from "../helpers/bills_server.js";
import { BILL_ROW_SAVE_WAIT_MS } from "../../../app/frontend/src/stores/data_store_bills";
import { expectConsole } from "../helpers/console_output.js";
import { setPageSetting } from "../helpers/page_settings_for_tests.js";

// A stub of the one bill shape CooksBox reads. The real Bill is a
// mobx-state-tree node; the component only touches these fields. The
// `false` annotations stop MobX from wrapping the spies in actions,
// which would hide them from toHaveBeenCalled.
function makeBill(overrides = {}) {
  return observable(
    {
      id: "1",
      resident: {
        id: 42,
        name: "Alice R.",
        plainName: "Alice",
        active: true,
        can_cook: true,
      },
      resident_id: 42,
      // A row made here, not by a load, so it had no cook at load time,
      // and the server has no bill for it.
      loadedCookId: null,
      baseCookId: null,
      amount: "",
      no_cost: false,
      costPending: false,
      saving: false,
      slowToSave: false,
      setResident: vi.fn(),
      setAmount: vi.fn((value) => value),
      normalizeAmountDisplay: vi.fn(),
      toggleNoCost: vi.fn(),
      ...overrides,
    },
    {
      setResident: false,
      setAmount: false,
      normalizeAmountDisplay: false,
      toggleNoCost: false,
    },
  );
}

function makeStore(bills, overrides = {}) {
  return observable(
    {
      meal: { frozen: false },
      mealLoading: false,
      waitingToReload: false,
      bills: new Map(bills.map((bill) => [bill.id, bill])),
      residents: new Map([
        [42, { id: 42, name: "Alice R.", can_cook: true, active: true }],
        [43, { id: 43, name: "Bob", can_cook: false, active: true }],
        [46, { id: 46, name: "Eve S.", can_cook: true, active: true }],
      ]),
      saveBillRowNow: vi.fn(),
      restartBillRowWait: vi.fn(),
      setFocusedCookRowReader: vi.fn(),
      cookTakenByAnotherRow: () => false,
      ...overrides,
    },
    {
      saveBillRowNow: false,
      restartBillRowWait: false,
      setFocusedCookRowReader: false,
      cookTakenByAnotherRow: false,
    },
  );
}

function renderBox(store) {
  return render(
    <StoreContext.Provider value={store}>
      <CooksBox />
    </StoreContext.Provider>,
  );
}

describe("CooksBox", () => {
  function makeEditStore(bills, overrides = {}) {
    return makeStore(bills, overrides);
  }

  it("offers only residents who can cook", () => {
    renderBox(makeEditStore([makeBill()]));
    const select = screen.getByRole("combobox", { name: "Select meal cook" });
    const names = within(select)
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(names).toContain("Alice R.");
    expect(names).not.toContain("Bob");
  });

  // The names a row's cook menu offers.
  function offered(select) {
    return within(select)
      .getAllByRole("option")
      .map((option) => option.textContent);
  }

  // A cook retired after cooking keeps their bill (#91). Their own row
  // shows them; no other row offers them, so nobody can pick them again.
  it("offers a retired cook only in the row of their own bill", () => {
    const carol = { id: 44, name: "Carol R.", plainName: "Carol" };
    const store = makeEditStore(
      [
        makeBill({ id: "1", resident: carol, resident_id: 44 }),
        makeBill({ id: "2", resident: null, resident_id: "" }),
      ],
      {
        residents: new Map([
          [42, { id: 42, name: "Alice R.", can_cook: true, active: true }],
          [44, { id: 44, name: "Carol R.", can_cook: true, active: false }],
        ]),
      },
    );
    renderBox(store);

    const [carolsRow, blankRow] = screen.getAllByRole("combobox", {
      name: "Select meal cook",
    });
    expect(carolsRow).toHaveValue("44");
    expect(carolsRow).toHaveDisplayValue("Carol R.");
    expect(offered(carolsRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R.", "Carol R."]);
    expect(offered(blankRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R."]);
  });

  // The same rule for a cook whose "can cook" was turned off after the
  // bill was made: the row still shows who cooked.
  it("shows a cook who can no longer cook in the row of their own bill", () => {
    const bob = { id: 43, name: "Bob", plainName: "Bob" };
    renderBox(
      makeEditStore([
        makeBill({ id: "1", resident: bob, resident_id: 43 }),
        makeBill({ id: "2", resident: null, resident_id: "" }),
      ]),
    );

    const [bobsRow, blankRow] = screen.getAllByRole("combobox", {
      name: "Select meal cook",
    });
    expect(bobsRow).toHaveDisplayValue("Bob");
    expect(offered(blankRow)).not.toContain("Bob");
  });

  // What a screen reader hears (tests/voiceover/meal.spec.js reads
  // the same row with VoiceOver).
  it("names the no-cost switch after the row's cook", () => {
    renderBox(makeEditStore([makeBill()]));
    expect(
      screen.getByRole("checkbox", { name: "No cost for Alice" }),
    ).toBeInTheDocument();
  });

  it("calls the no-cost switch of a row with no cook just No cost", () => {
    renderBox(makeEditStore([makeBill({ resident: null, resident_id: "" })]));
    expect(screen.getByRole("checkbox", { name: "No cost" })).toBeDisabled();
  });

  it("names the cost field after the row's cook, and leaves a blank row as Set meal cost", () => {
    renderBox(
      makeEditStore([
        makeBill({ id: "1" }),
        makeBill({ id: "2", resident: null, resident_id: "" }),
      ]),
    );
    expect(
      screen.getByRole("textbox", { name: "Set meal cost for Alice" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("textbox", { name: "Set meal cost" }),
    ).toBeDisabled();
  });

  it("reads the empty choice as No cook, not the shrug's characters", () => {
    renderBox(makeEditStore([makeBill({ resident: null, resident_id: "" })]));
    expect(screen.getByRole("option", { name: "No cook" })).toHaveTextContent(
      "¯\\_(ツ)_/¯",
    );
  });

  // Meal#frozen: the meal is settled or cancelled.
  it("freezes every control when the meal is frozen", () => {
    renderBox(makeEditStore([makeBill()], { meal: { frozen: true } }));
    expect(
      screen.getByRole("combobox", { name: "Select meal cook" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("textbox", { name: "Set meal cost for Alice" }),
    ).toBeDisabled();
    expect(screen.getByRole("checkbox")).toBeDisabled();
  });

  it("freezes every control while no meal is loaded", () => {
    renderBox(makeEditStore([makeBill()], { meal: null }));
    expect(
      screen.getByRole("combobox", { name: "Select meal cook" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("textbox", { name: "Set meal cost for Alice" }),
    ).toBeDisabled();
    expect(screen.getByRole("checkbox")).toBeDisabled();
  });

  // After a bills save for the meal failed, the meal loads again, and
  // until it arrives the rows may show what the server does not have.
  // Nothing may be typed on top of that (decision 7 of #135), while
  // controls stay focusable (read-only / aria-disabled) so focus stays
  // on the row's control across the reload (#341).
  it("locks every control while the meal loads again without dropping focus", () => {
    const bill = makeBill({ amount: "12.00" });
    renderBox(makeEditStore([bill], { mealLoading: true }));
    const menu = screen.getByRole("combobox", { name: "Select meal cook" });
    const cost = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });
    const noCost = screen.getByRole("checkbox");

    expect(menu).toHaveAttribute("aria-disabled", "true");
    expect(menu).toBeEnabled();
    expect(cost).toHaveAttribute("readonly");
    expect(cost).toBeEnabled();
    expect(noCost).toHaveAttribute("aria-disabled", "true");
    expect(noCost).toBeEnabled();

    fireEvent.change(menu, { target: { value: "46" } });
    fireEvent.change(cost, { target: { value: "99" } });
    fireEvent.click(noCost);
    expect(bill.setResident).not.toHaveBeenCalled();
    expect(bill.setAmount).not.toHaveBeenCalled();
    expect(bill.toggleNoCost).not.toHaveBeenCalled();
    expect(cost).toHaveValue("12.00");
  });

  // Logout, Refresh and the error page's Refresh wait for the bills
  // saves before they reload (#150). An edit then would wait 2 seconds
  // before its save, and the reload, or logout taking the token away,
  // would lose it.
  it("starts the row's wait again when the person comes to its cost box", () => {
    const bill = makeBill();
    const store = makeEditStore([bill]);
    renderBox(store);

    fireEvent.focus(
      screen.getByRole("textbox", { name: "Set meal cost for Alice" }),
    );

    expect(store.restartBillRowWait).toHaveBeenCalledTimes(1);
    expect(store.restartBillRowWait).toHaveBeenCalledWith(bill);
  });

  it("freezes every control while the page waits to reload", () => {
    renderBox(makeEditStore([makeBill()], { waitingToReload: true }));
    expect(
      screen.getByRole("combobox", { name: "Select meal cook" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("textbox", { name: "Set meal cost for Alice" }),
    ).toBeDisabled();
    expect(screen.getByRole("checkbox")).toBeDisabled();
  });

  // #145. A save names cooks, so a cost typed in a row with no cook was
  // never sent, and the next load of the meal made the row again
  // without it. Nothing said so. The cost field is off until the row
  // has a cook, like the No cost switch.
  it("turns off the cost field of a row with no cook", () => {
    renderBox(
      makeEditStore([
        makeBill({ id: "1" }),
        makeBill({ id: "2", resident: null, resident_id: "" }),
      ]),
    );
    const cooksCost = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });
    const blankCost = screen.getByRole("textbox", { name: "Set meal cost" });
    expect(cooksCost).toBeEnabled();
    expect(blankCost).toBeDisabled();
  });

  it("turning on no-cost over a typed cost asks first instead of erasing", () => {
    const bill = makeBill({ amount: "12.00" });
    renderBox(makeEditStore([bill]));

    fireEvent.click(screen.getByRole("checkbox"));

    expect(bill.toggleNoCost).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", {
      name: "Erase Alice's $12.00?",
    });
    expect(confirm).toHaveTextContent("Erase Alice’s $12.00?");
  });

  it("No and Escape on the no-cost confirm return focus to the No cost switch", () => {
    const bill = makeBill({ amount: "12.00" });
    renderBox(makeEditStore([bill]));
    const noCost = screen.getByRole("checkbox", { name: "No cost for Alice" });

    fireEvent.click(noCost);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    expect(noCost).toHaveFocus();

    fireEvent.click(noCost);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(noCost).toHaveFocus();
  });

  it("No keeps the typed cost", () => {
    const bill = makeBill({ amount: "12.00" });
    renderBox(makeEditStore([bill]));

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "No" }));

    expect(bill.toggleNoCost).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("turning on no-cost with nothing typed flips right away", () => {
    const bill = makeBill({ amount: "" });
    renderBox(makeEditStore([bill]));

    fireEvent.click(screen.getByRole("checkbox"));

    expect(bill.toggleNoCost).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("turning no-cost off flips right away — it destroys nothing", () => {
    const bill = makeBill({ no_cost: true, amount: "" });
    renderBox(makeEditStore([bill]));

    fireEvent.click(screen.getByRole("checkbox"));

    expect(bill.toggleNoCost).toHaveBeenCalledTimes(1);
  });

  it("choosing a cook sends it to the bill", () => {
    const bill = makeBill();
    const store = makeEditStore([bill]);
    renderBox(store);
    const select = screen.getByRole("combobox", { name: "Select meal cook" });

    fireEvent.change(select, { target: { value: "42" } });
    expect(bill.setResident).toHaveBeenCalledWith("42");
  });

  // setAmount keeps the whole-cents grammar: it answers with the value
  // that landed in the store. When that differs from what was typed,
  // the store does not change, React does not re-render, and the input
  // must be put back by hand.
  it("typing a cost sends it to the bill; a refused keystroke is undone", () => {
    const bill = makeBill({
      setAmount: vi.fn((value) => {
        if (value === "12.345") return "12.34";
        // As the real Bill does, change the row in an action: MobX's
        // strict mode warns about a change outside one.
        runInAction(() => {
          bill.amount = value;
        });
        return value;
      }),
    });
    const store = makeEditStore([bill]);
    renderBox(store);
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });

    fireEvent.change(input, { target: { value: "12.34" } });
    expect(bill.setAmount).toHaveBeenCalledWith("12.34");
    expect(input).toHaveValue("12.34");

    fireEvent.change(input, { target: { value: "12.345" } });
    expect(input).toHaveValue("12.34");

    fireEvent.blur(input);
    expect(bill.normalizeAmountDisplay).toHaveBeenCalledTimes(1);
    expect(store.saveBillRowNow).toHaveBeenCalledWith(bill);
  });

  // A bill whose setAmount stores what it is given, like the real one
  // when the row is not saving.
  function billThatStores(overrides = {}) {
    const bill = makeBill(overrides);
    bill.setAmount = vi.fn((value) => {
      runInAction(() => {
        bill.amount = value;
      });
      return value;
    });
    return bill;
  }

  // #306. A number field gave VoiceOver a second control with no name,
  // WebKit's up and down arrows. A text field has none, and inputmode
  // still brings up the keyboard with a decimal point on a phone.
  it("is a text field with a decimal keyboard", () => {
    renderBox(makeEditStore([makeBill()]));
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("inputmode", "decimal");
  });

  // A number field reports "." and ".7" as empty, so typing ".75" one
  // key at a time saved $5.00 (#306). The field now shows each key as
  // typed, and the bill holds the amount it means.
  it("keeps a cost that is half typed, and stores what it means", () => {
    const bill = billThatStores();
    renderBox(makeEditStore([bill]));
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });

    for (const [typed, meant] of [
      [".", ""],
      [".7", "0.7"],
      [".75", "0.75"],
    ]) {
      fireEvent.change(input, { target: { value: typed } });
      expect(input).toHaveValue(typed);
      expect(bill.amount).toBe(meant);
    }
  });

  it("keeps a dot typed after the dollars", () => {
    const bill = billThatStores();
    renderBox(makeEditStore([bill]));
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });

    fireEvent.change(input, { target: { value: "7" } });
    fireEvent.change(input, { target: { value: "7." } });
    expect(input).toHaveValue("7.");
    expect(bill.amount).toBe("7");
    fireEvent.change(input, { target: { value: "7.5" } });
    expect(input).toHaveValue("7.5");
    expect(bill.amount).toBe("7.5");
  });

  it("refuses a key that no more typing could make a cost", () => {
    const bill = billThatStores({ amount: "7" });
    renderBox(makeEditStore([bill]));
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });

    for (const typed of ["7a", "-7", "7.5.", "$7", "7,5", "12345"]) {
      fireEvent.change(input, { target: { value: typed } });
      expect(input).toHaveValue("7");
    }
    expect(bill.setAmount).not.toHaveBeenCalled();
  });

  // The store can change under the field: a save that answers, or a
  // live update from another screen. The half-typed text is shown only
  // while it still means what the store holds.
  it("shows the store's amount once it no longer matches the typing", () => {
    const bill = billThatStores();
    renderBox(makeEditStore([bill]));
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });

    fireEvent.change(input, { target: { value: "7." } });
    act(() => {
      runInAction(() => {
        bill.amount = "9.00";
      });
    });
    expect(input).toHaveValue("9.00");
  });

  // Leaving the field ends the typing, so normalizeAmountDisplay's
  // "7.00" is what shows.
  it("shows the store's amount after leaving the field", () => {
    const bill = billThatStores();
    bill.normalizeAmountDisplay = vi.fn(() => {
      runInAction(() => {
        bill.amount = "7.00";
      });
    });
    renderBox(makeEditStore([bill]));
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });

    fireEvent.change(input, { target: { value: "7." } });
    fireEvent.blur(input);
    expect(input).toHaveValue("7.00");
  });

  // setAmount refuses while the row saves. The half-typed text must not
  // stay on screen as if it had been taken.
  it("drops the typing when the bill refuses it", () => {
    const bill = makeBill({ amount: "5", setAmount: vi.fn(() => "5") });
    renderBox(makeEditStore([bill]));
    const input = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });

    fireEvent.change(input, { target: { value: "5.2" } });
    expect(input).toHaveValue("5");
  });

  it("marks a pending cost", () => {
    renderBox(makeEditStore([makeBill({ costPending: true })]));
    const pending = screen.getByRole("textbox", {
      name: "Set meal cost for Alice",
    });
    expect(pending).toHaveClass("cost-pending");
    expect(pending).toHaveAttribute("placeholder", "pending");
  });

  it("Yes erases the typed cost and returns focus to the No cost switch", () => {
    const bill = makeBill({ amount: "12.00" });
    renderBox(makeEditStore([bill]));
    const noCost = screen.getByRole("checkbox", { name: "No cost for Alice" });
    fireEvent.click(noCost);

    // The Yes button is armed only after armMs; jump the clock.
    const nowSpy = vi
      .spyOn(performance, "now")
      .mockReturnValue(performance.now() + 1000);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    nowSpy.mockRestore();

    expect(bill.toggleNoCost).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(noCost).toHaveFocus();
  });

  // The meal starts to load again (a bills save for it failed) while the
  // question is open. The switch is locked until the meal arrives, so
  // the question goes away: a Yes would change a row that may show what
  // the server does not have.
  it("the no-cost question goes away while the meal loads again", () => {
    const bill = makeBill({ amount: "12.00" });
    const store = makeEditStore([bill]);
    renderBox(store);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    act(() => {
      runInAction(() => {
        store.mealLoading = true;
      });
    });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  // Each row names a different cook: a save names each cook once, so a
  // cook in two rows could not be saved (billEditsOf, "cookInTwoRows").
  it("does not offer a cook already picked in another row", () => {
    renderBox(
      makeEditStore([
        makeBill({ id: "1" }),
        makeBill({ id: "2", resident: null, resident_id: "" }),
      ]),
    );

    const [alicesRow, blankRow] = screen.getAllByRole("combobox", {
      name: "Select meal cook",
    });
    expect(offered(alicesRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R.", "Eve S."]);
    expect(offered(blankRow)).toEqual(["¯\\_(ツ)_/¯", "Eve S."]);
  });

  // A row keeps offering the cook it loaded with (#91), unless another
  // row picked that cook since.
  it("does not offer a row's loaded cook once another row picked them", () => {
    const eve = {
      id: 46,
      name: "Eve S.",
      plainName: "Eve",
      active: true,
      can_cook: true,
    };
    renderBox(
      makeEditStore([
        makeBill({ id: "1", loadedCookId: 46 }),
        makeBill({ id: "2", resident: eve, resident_id: 46 }),
      ]),
    );

    const [alicesRow, evesRow] = screen.getAllByRole("combobox", {
      name: "Select meal cook",
    });
    expect(offered(alicesRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R."]);
    expect(offered(evesRow)).toEqual(["¯\\_(ツ)_/¯", "Eve S."]);
  });

  // Carol cooked, and was retired after (#91). Only her own row offers
  // her. Picking another name there, or the blank, removes her bill,
  // and after the page loads the meal again no menu offers her. So the
  // pick asks first. The menu is on the left of the row, so this bar
  // puts No on the left, under the menu.
  describe("removing a cook no other menu offers", () => {
    function carol(overrides = {}) {
      return {
        id: 44,
        name: "Carol R.",
        plainName: "Carol",
        active: false,
        can_cook: true,
        ...overrides,
      };
    }

    // Carol's row as a load makes it: the server has her bill.
    function carolsBill(overrides = {}) {
      return makeBill({
        resident: carol(),
        resident_id: 44,
        loadedCookId: 44,
        baseCookId: 44,
        amount: "40.00",
        ...overrides,
      });
    }

    // The residents the menus read, Carol among them, as the server
    // lists her (#91).
    function storeWith(bills) {
      const residents = new Map(makeStore([]).residents);
      residents.set(44, carol());
      return makeEditStore(bills, { residents });
    }

    function carolsMenu() {
      return screen.getByRole("combobox", { name: "Select meal cook" });
    }

    it("asks before another name is picked in the retired cook's row", () => {
      const bill = carolsBill();
      renderBox(storeWith([bill]));

      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      expect(bill.setResident).not.toHaveBeenCalled();
      expect(carolsMenu()).toHaveValue("44");
      const question = screen.getByRole("alertdialog", {
        name: "Remove Carol as a cook?",
      });
      expect(question).toHaveTextContent(
        "Remove Carol as a cook?After this page updates, only an admin can add Carol back.",
      );
      expect(question).toHaveClass("confirm-bar-left");
      expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
    });

    it("asks before the blank is picked in the retired cook's row", () => {
      const bill = carolsBill();
      renderBox(storeWith([bill]));

      fireEvent.change(carolsMenu(), { target: { value: "" } });

      expect(bill.setResident).not.toHaveBeenCalled();
      expect(
        screen.getByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeInTheDocument();
    });

    it("No and Escape on the remove-cook confirm return focus to the cook menu", () => {
      const bill = carolsBill();
      renderBox(storeWith([bill]));

      fireEvent.change(carolsMenu(), { target: { value: "42" } });
      fireEvent.click(screen.getByRole("button", { name: "No" }));
      expect(carolsMenu()).toHaveFocus();

      fireEvent.change(carolsMenu(), { target: { value: "42" } });
      fireEvent.keyDown(document, { key: "Escape" });
      expect(carolsMenu()).toHaveFocus();
    });

    // "Can cook" turned off after cooking hides a cook from the other
    // menus too, and only an admin can turn it on again.
    it("asks for a cook who can no longer cook", () => {
      const bill = carolsBill({
        resident: carol({ active: true, can_cook: false }),
      });
      renderBox(storeWith([bill]));

      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      expect(bill.setResident).not.toHaveBeenCalled();
      expect(
        screen.getByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeInTheDocument();
    });

    it("No keeps the cook", () => {
      const bill = carolsBill();
      renderBox(storeWith([bill]));
      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      fireEvent.click(screen.getByRole("button", { name: "No" }));

      expect(bill.setResident).not.toHaveBeenCalled();
      expect(carolsMenu()).toHaveValue("44");
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    it("Yes picks the name and returns focus to the cook menu", () => {
      const bill = carolsBill();
      renderBox(storeWith([bill]));
      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      // The Yes button is armed only after armMs; jump the clock.
      const nowSpy = vi
        .spyOn(performance, "now")
        .mockReturnValue(performance.now() + 1000);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      nowSpy.mockRestore();

      expect(bill.setResident).toHaveBeenCalledTimes(1);
      expect(bill.setResident).toHaveBeenCalledWith("42");
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(carolsMenu()).toHaveFocus();
    });

    it("commits state changes and aria-disabled before focusin arrives after Yes on the switch and menu", () => {
      const bill = carolsBill();
      bill.toggleNoCost.mockImplementation(() => {
        runInAction(() => {
          bill.no_cost = true;
          bill.amount = "";
          bill.saving = true;
        });
      });
      bill.setResident.mockImplementation((val) => {
        runInAction(() => {
          bill.resident_id = Number(val);
          bill.saving = true;
        });
      });
      renderBox(storeWith([bill]));

      const toggle = screen.getByRole("checkbox", {
        name: "No cost for Carol",
      });
      const switchAtFocusIn = [];
      toggle.addEventListener("focusin", () => {
        switchAtFocusIn.push({
          checked: toggle.checked,
          ariaDisabled: toggle.getAttribute("aria-disabled"),
        });
      });
      fireEvent.click(toggle);
      const nowSpy = vi
        .spyOn(performance, "now")
        .mockReturnValue(performance.now() + 1000);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(switchAtFocusIn).toEqual([
        { checked: true, ariaDisabled: "true" },
      ]);

      act(() => {
        runInAction(() => {
          bill.saving = false;
        });
      });
      const menu = carolsMenu();
      const menuAtFocusIn = [];
      menu.addEventListener("focusin", () => {
        menuAtFocusIn.push({
          value: menu.value,
          ariaDisabled: menu.getAttribute("aria-disabled"),
        });
      });
      fireEvent.change(menu, { target: { value: "42" } });
      nowSpy.mockReturnValue(performance.now() + 2000);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      nowSpy.mockRestore();
      expect(menuAtFocusIn).toEqual([{ value: "42", ariaDisabled: "true" }]);
    });

    // Every menu offers an active cook who can cook, so a wrong pick is
    // undone by picking them again.
    it("does not ask for a cook every menu offers", () => {
      const bill = makeBill({ baseCookId: 42, loadedCookId: 42 });
      renderBox(storeWith([bill]));

      fireEvent.change(carolsMenu(), { target: { value: "46" } });

      expect(bill.setResident).toHaveBeenCalledWith("46");
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    // Carol was picked again in her row, and that pick has not been
    // saved: the server has Alice's bill for the row (the base), not
    // Carol's. Picking another name only undoes the unsaved pick.
    it("does not ask when the server has no bill for the retired cook", () => {
      const bill = carolsBill({ baseCookId: 42 });
      renderBox(storeWith([bill]));

      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      expect(bill.setResident).toHaveBeenCalledWith("42");
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    it("does not ask when a cook is picked in a blank row", () => {
      const bill = makeBill({ resident: null, resident_id: "" });
      renderBox(storeWith([bill]));

      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      expect(bill.setResident).toHaveBeenCalledWith("42");
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    it("goes away while the meal loads again", () => {
      const bill = carolsBill();
      const store = storeWith([bill]);
      renderBox(store);
      fireEvent.change(carolsMenu(), { target: { value: "42" } });
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();

      act(() => {
        runInAction(() => {
          store.mealLoading = true;
        });
      });

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(bill.setResident).not.toHaveBeenCalled();
    });

    // A keyboard can reach the menu while the no-cost question is open,
    // with no click outside the bar to close it. One row asks one
    // question at a time.
    it("closes the no-cost question when it asks", () => {
      renderBox(storeWith([carolsBill()]));
      fireEvent.click(screen.getByRole("checkbox"));
      expect(
        screen.getByRole("alertdialog", { name: "Erase Carol's $40.00?" }),
      ).toBeInTheDocument();

      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
      expect(
        screen.getByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeInTheDocument();
    });

    it("is closed by the no-cost question", () => {
      renderBox(storeWith([carolsBill()]));
      fireEvent.change(carolsMenu(), { target: { value: "42" } });

      fireEvent.click(screen.getByRole("checkbox"));

      expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
      expect(
        screen.getByRole("alertdialog", { name: "Erase Carol's $40.00?" }),
      ).toBeInTheDocument();
    });
  });

  // The real store, loaded with the server's answer, so a pick in a menu
  // goes through the real Bill and the real save. The clock is fake in
  // every test here: an edit starts a row's 2-second wait, and on a real
  // clock that wait would end during a later test and send a save there.
  describe("on the real store", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    // One resident row as /meals/:id/cooks sends it.
    function residentRow(id, name, overrides = {}) {
      return {
        id,
        meal_id: 1,
        name,
        short_name: name,
        attending: false,
        attending_at: null,
        late: false,
        vegetarian: false,
        can_cook: true,
        active: true,
        ...overrides,
      };
    }

    // Alice can cook. Carol (44) and Dan (45) were retired after they
    // cooked. The server lists them because they have a bill (#91).
    // `others` adds more residents to the list.
    function loadedStore(bills, others = []) {
      const store = createDataStore({ mealProps: { closed: false } });
      store.loadData(
        {
          id: 1,
          date: "2023-06-15",
          description: "",
          closed: false,
          closed_at: null,
          reconciled: false,
          max: null,
          next_id: 1,
          prev_id: 1,
          residents: [
            residentRow(42, "Alice R."),
            residentRow(44, "Carol R.", { active: false }),
            residentRow(45, "Dan R.", { active: false }),
            ...others,
          ],
          guests: [],
          bills,
        },
        "server",
      );
      return store;
    }

    // The bills saves the page sent.
    function billsPatches() {
      return axios.mock.calls.filter(
        ([config]) =>
          config.method === "patch" && config.url === "/api/v1/meals/1/bills",
      );
    }

    // Press Yes on the question that is open, once it is armed.
    function answerYes() {
      const nowSpy = vi
        .spyOn(performance, "now")
        .mockReturnValue(performance.now() + 1000);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      nowSpy.mockRestore();
    }

    const forty = { amount: "40.00", no_cost: false };

    // Picking another name in a retired cook's row would remove her bill,
    // so nothing is sent until the person says Yes.
    it("sends a pick in a retired cook's row only after Yes", async () => {
      vi.useFakeTimers();
      renderBox(
        loadedStore([{ resident_id: 44, amount: "40", no_cost: false }]),
      );
      const [carolsRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });

      fireEvent.change(carolsRow, { target: { value: "42" } });
      fireEvent.blur(carolsRow);
      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
      expect(billsPatches()).toHaveLength(0);
      expect(carolsRow).toHaveDisplayValue("Carol R.");

      answerYes();
      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);

      expect(carolsRow).toHaveDisplayValue("Alice R.");
      expect(billsPatches()).toHaveLength(1);
      expect(billsPatches()[0][0].data.edits).toEqual([
        { op: "add", resident_id: 42, to: forty },
        { op: "remove", resident_id: 44, from: forty },
      ]);
    });

    it("sends nothing after No, and the retired cook keeps her row", async () => {
      vi.useFakeTimers();
      renderBox(
        loadedStore([{ resident_id: 44, amount: "40", no_cost: false }]),
      );
      const [carolsRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });

      fireEvent.change(carolsRow, { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "No" }));
      fireEvent.blur(carolsRow);
      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);

      expect(billsPatches()).toHaveLength(0);
      expect(carolsRow).toHaveValue("44");
      expect(carolsRow).toHaveDisplayValue("Carol R.");
    });

    // After a Yes, her row still offers her until the meal loads again,
    // so a wrong Yes can be undone there. Picking her again is an add,
    // which removes nothing the server has, so it does not ask. Once
    // that add is saved, the server has her bill again, so another pick
    // asks again.
    it("lets a retired cook be picked again in their own row after a Yes removed her", async () => {
      vi.useFakeTimers();
      renderBox(
        loadedStore([{ resident_id: 44, amount: "40", no_cost: false }]),
      );
      const [carolsRow, blankRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });

      // The pick and the Yes. The person waits past the save delay, so
      // it is saved, and the server answers with the bills it kept.
      axios.mockResolvedValueOnce({
        status: 200,
        data: {
          message: "Form submitted.",
          bills: [{ resident_id: 42, amount: "40.0", no_cost: false }],
        },
      });
      fireEvent.change(carolsRow, { target: { value: "42" } });
      answerYes();
      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);

      expect(billsPatches()).toHaveLength(1);
      expect(billsPatches()[0][0].data.edits).toEqual([
        { op: "add", resident_id: 42, to: forty },
        { op: "remove", resident_id: 44, from: forty },
      ]);
      expect(offered(carolsRow)).toContain("Carol R.");
      expect(offered(blankRow)).not.toContain("Carol R.");

      axios.mockResolvedValueOnce({
        status: 200,
        data: {
          message: "Form submitted.",
          bills: [{ resident_id: 44, amount: "40.0", no_cost: false }],
        },
      });
      fireEvent.change(carolsRow, { target: { value: "44" } });
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS - 1);
      expect(billsPatches()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(billsPatches()).toHaveLength(2);
      expect(billsPatches()[1][0].data.edits).toEqual([
        { op: "remove", resident_id: 42, from: forty },
        { op: "add", resident_id: 44, to: forty },
      ]);
      await vi.advanceTimersByTimeAsync(0);

      fireEvent.change(carolsRow, { target: { value: "42" } });
      expect(
        screen.getByRole("alertdialog", { name: "Remove Carol R. as a cook?" }),
      ).toBeInTheDocument();
    });

    // A keyboard can reach the cook menu while the no-cost question is
    // open (Shift+Tab from No), and that sends no click to close the
    // question. The question names the row's cook, so a pick closes it.
    // Before, the blank made the question read the name of no cook, and
    // the page broke.
    it("closes the no-cost question when the blank is picked", () => {
      renderBox(
        loadedStore([{ resident_id: 42, amount: "12", no_cost: false }]),
      );
      const [alicesRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      const [alicesNoCost] = screen.getAllByRole("checkbox");
      fireEvent.click(alicesNoCost);
      expect(
        screen.getByRole("alertdialog", { name: "Erase Alice R.'s $12.00?" }),
      ).toBeInTheDocument();

      fireEvent.change(alicesRow, { target: { value: "" } });

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(alicesRow).toHaveValue("");
      expect(alicesNoCost).not.toBeChecked();
    });

    // The same holds for the cost. Before, the open question went on
    // asking about the new cost ("Erase Alice R.'s $8.00?"). And a
    // cleared cost hid it, so the next cost typed brought it back with
    // no click on No cost.
    it("closes the no-cost question when a cost is typed", () => {
      renderBox(
        loadedStore([{ resident_id: 42, amount: "12", no_cost: false }]),
      );
      const alicesCost = screen.getByRole("textbox", {
        name: "Set meal cost for Alice R.",
      });
      const [alicesNoCost] = screen.getAllByRole("checkbox");
      fireEvent.click(alicesNoCost);
      expect(
        screen.getByRole("alertdialog", { name: "Erase Alice R.'s $12.00?" }),
      ).toBeInTheDocument();

      fireEvent.change(alicesCost, { target: { value: "" } });
      fireEvent.change(alicesCost, { target: { value: "8" } });

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(alicesCost).toHaveValue("8");
      expect(alicesNoCost).not.toBeChecked();
    });

    // Before, the open question went on asking about the new cook, with
    // no new click: "Erase Eve S.'s $12.00?".
    it("closes the no-cost question when another cook is picked", () => {
      renderBox(
        loadedStore(
          [{ resident_id: 42, amount: "12", no_cost: false }],
          [residentRow(46, "Eve S.")],
        ),
      );
      const [alicesRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      const [alicesNoCost] = screen.getAllByRole("checkbox");
      fireEvent.click(alicesNoCost);
      expect(
        screen.getByRole("alertdialog", { name: "Erase Alice R.'s $12.00?" }),
      ).toBeInTheDocument();

      fireEvent.change(alicesRow, { target: { value: "46" } });

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(alicesRow).toHaveDisplayValue("Eve S.");
      expect(alicesNoCost).not.toBeChecked();
    });

    // #145, on the real rows: the cost field turns on when the row gets
    // a cook, and off again when the blank is picked.
    it("turns a row's cost field on with a cook and off with the blank", () => {
      renderBox(loadedStore([]));
      const [firstRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      const [firstCost] = screen.getAllByRole("textbox", {
        name: "Set meal cost",
      });
      expect(firstCost).toBeDisabled();

      fireEvent.change(firstRow, { target: { value: "42" } });
      expect(firstCost).toBeEnabled();

      fireEvent.change(firstRow, { target: { value: "" } });
      expect(firstCost).toBeDisabled();
    });

    // A cook picked in one row leaves the other rows' menus. When that
    // row picks someone else, the cook comes back to them once the row's
    // save is answered: until then the server may still have the cook's
    // bill, and another row's save that adds them could reach the
    // server first (#150).
    it("offers a cook in the other rows again once their row picks someone else and that is saved", async () => {
      vi.useFakeTimers();
      let answer;
      axios.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      renderBox(
        loadedStore([{ resident_id: 42, amount: "12", no_cost: false }]),
      );
      const [alicesRow, secondRow, thirdRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      expect(offered(secondRow)).toEqual(["¯\\_(ツ)_/¯"]);
      expect(offered(thirdRow)).toEqual(["¯\\_(ツ)_/¯"]);

      fireEvent.change(alicesRow, { target: { value: "" } });
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(offered(secondRow)).toEqual(["¯\\_(ツ)_/¯"]);

      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      expect(billsPatches()).toHaveLength(1);
      expect(offered(secondRow)).toEqual(["¯\\_(ツ)_/¯"]);

      answer({ status: 200, data: { message: "Form submitted.", bills: [] } });
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(offered(secondRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R."]);
      expect(offered(thirdRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R."]);
    });

    it("offers each of two retired cooks only in the row of their own bill", () => {
      renderBox(
        loadedStore([
          { resident_id: 44, amount: "40", no_cost: false },
          { resident_id: 45, amount: "25", no_cost: false },
        ]),
      );

      const [carolsRow, dansRow, blankRow] = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      expect(offered(carolsRow)).toEqual([
        "¯\\_(ツ)_/¯",
        "Alice R.",
        "Carol R.",
      ]);
      expect(offered(dansRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R.", "Dan R."]);
      expect(offered(blankRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R."]);
    });
  });

  // #150. Each row saves on its own. While a row's save is on its way,
  // its menu, cost box and No cost switch are read-only, and the other
  // rows are not. The lock shows nothing for one second. After that, a
  // small spinner shows in the row's cost box.
  describe("a row whose save is on its way", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    // Bob (11) and Carol (12) cook, with no cost yet. Every save waits
    // until the test answers it. With bobRetired, Bob was retired after
    // cooking (#91), so only his own row offers him.
    function twoCooks({ bobRetired = false } = {}) {
      const answers = [];
      axios.mockImplementation(
        () =>
          new Promise((resolve) => {
            answers.push(resolve);
          }),
      );
      const store = createDataStore({ mealProps: { closed: false } });
      store.loadData(
        {
          id: 1,
          date: "2023-06-15",
          description: "",
          closed: false,
          closed_at: null,
          reconciled: false,
          max: null,
          next_id: 1,
          prev_id: 1,
          residents: [11, 12, 13].map((id) => ({
            id,
            meal_id: 1,
            name: { 11: "Bob", 12: "Carol", 13: "Dan" }[id],
            short_name: "x",
            attending: false,
            attending_at: null,
            late: false,
            vegetarian: false,
            can_cook: true,
            active: !(bobRetired && id === 11),
          })),
          guests: [],
          bills: [
            { resident_id: 11, amount: "0.0", no_cost: false },
            { resident_id: 12, amount: "0.0", no_cost: false },
          ],
        },
        "server",
      );
      renderBox(store);
      const answerNext = async () => {
        answers.shift()({ status: 200, data: { message: "Form submitted." } });
        await act(() => vi.advanceTimersByTimeAsync(0));
      };
      return { store, answerNext };
    }

    function controls(index) {
      return {
        menu: screen.getAllByRole("combobox", { name: "Select meal cook" })[
          index
        ],
        cost: screen.getAllByRole("textbox", { name: /^Set meal cost/ })[index],
        noCost: screen.getAllByRole("checkbox")[index],
      };
    }

    function spinners() {
      return document.querySelectorAll(".cost-spinner");
    }

    it("makes that row read-only, and leaves the other rows alone", () => {
      twoCooks();
      const bob = controls(0);
      fireEvent.change(bob.cost, { target: { value: "5" } });
      fireEvent.blur(bob.cost);

      expect(axios).toHaveBeenCalledTimes(1);
      expect(bob.cost).toHaveAttribute("readonly");
      expect(bob.menu).toHaveAttribute("aria-disabled", "true");
      expect(bob.noCost).toHaveAttribute("aria-disabled", "true");
      // Read-only, not off: the controls keep their look and their
      // focus, so the lock shows nothing.
      expect(bob.cost).toBeEnabled();
      expect(bob.menu).toBeEnabled();
      expect(bob.noCost).toBeEnabled();

      const carol = controls(1);
      expect(carol.cost).not.toHaveAttribute("readonly");
      expect(carol.menu).not.toHaveAttribute("aria-disabled");
      expect(carol.noCost).not.toHaveAttribute("aria-disabled");
    });

    it("takes no pick and no switch while it is locked, and asks nothing", async () => {
      const { answerNext } = twoCooks();
      const bob = controls(0);
      fireEvent.change(bob.cost, { target: { value: "5" } });
      fireEvent.blur(bob.cost);

      fireEvent.change(bob.menu, { target: { value: "13" } });
      fireEvent.click(bob.noCost);

      expect(bob.menu).toHaveValue("11");
      expect(bob.noCost).not.toBeChecked();
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      // A tap on the switch over a typed cost asks "Erase...?" when the
      // row is free. A tap during the lock asks nothing later either.
      await answerNext();
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    // A pick in the row of a retired cook asks "Remove...?" when the row
    // is free. A pick during the lock asks nothing, then or after.
    it("does not ask about a pick made in a retired cook's row while it was locked", async () => {
      const { answerNext } = twoCooks({ bobRetired: true });
      const bob = controls(0);
      fireEvent.change(bob.cost, { target: { value: "5" } });
      fireEvent.blur(bob.cost);

      fireEvent.change(bob.menu, { target: { value: "13" } });
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

      await answerNext();
      expect(bob.menu).toHaveValue("11");
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      // The same pick on the free row asks.
      fireEvent.change(bob.menu, { target: { value: "13" } });
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    });

    it("frees the row once its save is answered", async () => {
      const { answerNext } = twoCooks();
      const bob = controls(0);
      fireEvent.change(bob.cost, { target: { value: "5" } });
      fireEvent.blur(bob.cost);

      await answerNext();

      expect(bob.cost).not.toHaveAttribute("readonly");
      expect(bob.menu).not.toHaveAttribute("aria-disabled");
      expect(bob.noCost).not.toHaveAttribute("aria-disabled");
    });

    it("shows a spinner in the cost box, with aria-busy, once the save has waited one second", async () => {
      const { answerNext } = twoCooks();
      const bob = controls(0);
      fireEvent.change(bob.cost, { target: { value: "5" } });
      fireEvent.blur(bob.cost);

      await act(() => vi.advanceTimersByTimeAsync(999));
      expect(spinners()).toHaveLength(0);
      expect(bob.cost).not.toHaveAttribute("aria-busy");

      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(spinners()).toHaveLength(1);
      expect(spinners()[0]).toHaveAttribute("aria-hidden", "true");
      expect(spinners()[0]).toHaveTextContent("");
      expect(bob.cost.parentElement).toContainElement(spinners()[0]);
      expect(bob.cost).toHaveAttribute("aria-busy", "true");
      expect(controls(1).cost).not.toHaveAttribute("aria-busy");

      await answerNext();
      expect(spinners()).toHaveLength(0);
      expect(bob.cost).not.toHaveAttribute("aria-busy");
    });

    it("closes a question that was open when the row locked, for good", async () => {
      const { answerNext } = twoCooks();
      const bob = controls(0);
      fireEvent.change(bob.cost, { target: { value: "5" } });
      fireEvent.click(bob.noCost);
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(2000)); // the row saves
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

      await answerNext();
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    it("closes a question about removing a retired cook for good too", async () => {
      const { answerNext } = twoCooks({ bobRetired: true });
      const bob = controls(0);
      fireEvent.change(bob.cost, { target: { value: "5" } });
      fireEvent.change(bob.menu, { target: { value: "13" } });
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(2000)); // the row saves
      await answerNext();

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(bob.menu).toHaveValue("11");
    });

    it("lets two rows save at the same time", () => {
      twoCooks();
      fireEvent.change(controls(0).cost, { target: { value: "5" } });
      fireEvent.blur(controls(0).cost);
      fireEvent.change(controls(1).cost, { target: { value: "7" } });
      fireEvent.blur(controls(1).cost);

      expect(axios).toHaveBeenCalledTimes(2);
      expect(controls(0).cost).toHaveAttribute("readonly");
      expect(controls(1).cost).toHaveAttribute("readonly");
    });
  });

  describe("when a row saves", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function loaded() {
      const store = createDataStore({ mealProps: { closed: false } });
      store.loadData(
        {
          id: 1,
          date: "2023-06-15",
          description: "",
          closed: false,
          closed_at: null,
          reconciled: false,
          max: null,
          next_id: 1,
          prev_id: 1,
          residents: [
            {
              id: 11,
              meal_id: 1,
              name: "Bob",
              short_name: "Bob",
              attending: false,
              attending_at: null,
              late: false,
              vegetarian: false,
              can_cook: true,
              active: true,
            },
          ],
          guests: [],
          bills: [],
        },
        "server",
      );
      renderBox(store);
      return store;
    }

    it("saves at once when Enter is pressed in the cost box", () => {
      loaded();
      fireEvent.change(
        screen.getAllByRole("combobox", { name: "Select meal cook" })[0],
        { target: { value: "11" } },
      );
      const cost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      fireEvent.change(cost, { target: { value: "5" } });

      fireEvent.keyDown(cost, { key: "Enter" });

      expect(axios).toHaveBeenCalledTimes(1);
      expect(axios.mock.calls[0][0].data.edits).toEqual([
        { op: "add", resident_id: 11, to: { amount: "5", no_cost: false } },
      ]);
    });

    // A pick starts the row's 2-second wait. On a phone the person then
    // closes the menu, taps the cost box and waits for the keyboard,
    // which can take about 2 seconds. Coming to the cost box starts the
    // wait again, so the pick's save does not lock the row under the
    // first digits typed: "25" must not become "5".
    it("takes the digits typed in the cost box soon after a pick", async () => {
      axios.mockImplementation(() => new Promise(() => {}));
      loaded();
      const menu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(menu, { target: { value: "11" } });
      await act(() => vi.advanceTimersByTimeAsync(1900));
      const cost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      fireEvent.focus(cost);
      await act(() => vi.advanceTimersByTimeAsync(200));

      fireEvent.change(cost, { target: { value: "2" } });
      fireEvent.change(cost, { target: { value: "25" } });

      expect(cost).toHaveValue("25");
      expect(axios).not.toHaveBeenCalled();
    });

    it("does not save on other keys", () => {
      loaded();
      fireEvent.change(
        screen.getAllByRole("combobox", { name: "Select meal cook" })[0],
        { target: { value: "11" } },
      );
      fireEvent.keyDown(
        screen.getByRole("textbox", { name: "Set meal cost for Bob" }),
        { key: "5" },
      );

      expect(axios).not.toHaveBeenCalled();
    });

    // A person who picks a cook and then goes to the cost box to type
    // the cost sends one save. A save on leaving the menu would lock the
    // cost box they are about to type in.
    it("waits 2 seconds after a pick, even when the person leaves the menu", async () => {
      loaded();
      const menu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(menu, { target: { value: "11" } });
      fireEvent.blur(menu);

      await act(() => vi.advanceTimersByTimeAsync(1999));
      expect(axios).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(axios).toHaveBeenCalledTimes(1);
    });

    it("waits 2 seconds after the No cost switch, even when the person leaves it", async () => {
      loaded();
      fireEvent.change(
        screen.getAllByRole("combobox", { name: "Select meal cook" })[0],
        { target: { value: "11" } },
      );
      const noCost = screen.getAllByRole("checkbox")[0];
      fireEvent.click(noCost);
      fireEvent.blur(noCost);

      await act(() => vi.advanceTimersByTimeAsync(1999));
      expect(axios).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(axios.mock.calls[0][0].data.edits).toEqual([
        { op: "add", resident_id: 11, to: { amount: "", no_cost: true } },
      ]);
    });
  });

  // Two saves on their way at once must not name one cook (#150): a
  // row's menu does not offer a cook that another row is still
  // changing.
  it("does not offer a cook another row is taking off until that row's save is answered", () => {
    const store = makeEditStore(
      [
        makeBill({ id: "1", resident: null, resident_id: "", baseCookId: 42 }),
        makeBill({ id: "2", resident: null, resident_id: "" }),
      ],
      {
        cookTakenByAnotherRow: (row, cookId) => row.id === "2" && cookId === 42,
      },
    );
    renderBox(store);

    const [firstRow, secondRow] = screen.getAllByRole("combobox", {
      name: "Select meal cook",
    });
    expect(offered(firstRow)).toEqual(["¯\\_(ツ)_/¯", "Alice R.", "Eve S."]);
    expect(offered(secondRow)).toEqual(["¯\\_(ツ)_/¯", "Eve S."]);
  });

  describe("keeping focus across reloads and handling removed rows and open questions (#341)", () => {
    const mealJson = (overrides = {}) => ({
      id: 1,
      date: "2026-01-15",
      description: "",
      closed: false,
      closed_at: null,
      reconciled: false,
      cancelled: false,
      max: null,
      next_id: 1,
      prev_id: 1,
      residents: [
        {
          id: 11,
          meal_id: 1,
          name: "Bob R.",
          short_name: "Bob",
          attending: true,
          attending_at: null,
          late: false,
          vegetarian: false,
          can_cook: true,
          active: true,
        },
        {
          id: 12,
          meal_id: 1,
          name: "Carol R.",
          short_name: "Carol",
          attending: true,
          attending_at: null,
          late: false,
          vegetarian: false,
          can_cook: false,
          active: false,
        },
        {
          id: 13,
          meal_id: 1,
          name: "Dan R.",
          short_name: "Dan",
          attending: true,
          attending_at: null,
          late: false,
          vegetarian: false,
          can_cook: true,
          active: true,
        },
      ],
      guests: [],
      bills: [
        { resident_id: 11, amount: "25.50", no_cost: false },
        { resident_id: 12, amount: "10.00", no_cost: false },
      ],
      ...overrides,
    });

    beforeEach(() => {
      vi.clearAllMocks();
      axios.mockReset();
      axios.get.mockReset();
      toastStore.clearAll();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function mountReal(overrides = {}) {
      const store = createDataStore({ mealProps: { closed: false } });
      store.loadData(mealJson(overrides), "server");
      render(
        <StoreContext.Provider value={store}>
          <CooksBox />
          <button type="button">Outside</button>
        </StoreContext.Provider>,
      );
      return store;
    }

    it("keeps focus on the same No cost switch element after a 422 save reloads the meal", async () => {
      mountReal();
      let resolveReload;
      axios.mockRejectedValueOnce({
        response: { status: 422, data: { message: "Save refused." } },
      });
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );

      const noCost = screen.getByRole("checkbox", { name: "No cost for Bob" });
      noCost.focus();
      fireEvent.click(noCost);
      await act(() => vi.advanceTimersByTimeAsync(450));
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(noCost).toHaveFocus();

      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      expect(resolveReload).toBeDefined();
      expect(noCost).toHaveAttribute("aria-disabled", "true");
      expect(noCost).toHaveFocus();

      await act(async () => {
        resolveReload({ status: 200, data: mealJson() });
      });

      const reloadedNoCost = screen.getByRole("checkbox", {
        name: "No cost for Bob",
      });
      expect(reloadedNoCost).toBe(noCost);
      expect(reloadedNoCost).not.toHaveAttribute("aria-disabled");
      expect(reloadedNoCost).toHaveFocus();
    });

    it("keeps focus on the same retired cook menu element after a 500 save reloads the meal", async () => {
      mountReal();
      let resolveReload;
      axios
        .mockRejectedValueOnce({ response: { status: 500 } })
        .mockRejectedValueOnce({ response: { status: 500 } });
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );

      const carolMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[1];
      carolMenu.focus();
      fireEvent.change(carolMenu, { target: { value: "" } });
      await act(() => vi.advanceTimersByTimeAsync(450));
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(carolMenu).toHaveFocus();

      expectConsole("error", /^Bad response from server/);
      expectConsole("error", /^Bad response from server/);
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      expect(carolMenu).toHaveFocus();

      await act(async () => {
        resolveReload({ status: 200, data: mealJson() });
      });

      const reloadedCarolMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[1];
      expect(reloadedCarolMenu).toBe(carolMenu);
      expect(reloadedCarolMenu).toHaveValue("12");
      expect(reloadedCarolMenu).toHaveFocus();
    });

    it("keeps focus on a cost input and blank row across reload, and leaves focus alone when moved away or frozen", async () => {
      const store = mountReal();

      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      bobCost.focus();
      expect(bobCost).toHaveFocus();

      let resolveReload;
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );
      act(() => {
        store.loadMealAgain();
      });
      await act(async () => {
        resolveReload({ status: 200, data: mealJson() });
      });
      expect(
        screen.getByRole("textbox", { name: "Set meal cost for Bob" }),
      ).toHaveFocus();

      const blankMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[2];
      blankMenu.focus();
      let resolveBlankReload;
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBlankReload = resolve;
          }),
      );
      act(() => {
        store.loadMealAgain();
      });
      await act(async () => {
        resolveBlankReload({ status: 200, data: mealJson() });
      });
      expect(
        screen.getAllByRole("combobox", { name: "Select meal cook" })[2],
      ).toHaveFocus();

      // Moving focus outside CooksBox before reload keeps focus outside.
      const outsideBtn = screen.getByRole("button", { name: "Outside" });
      outsideBtn.focus();
      let resolveOutsideReload;
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOutsideReload = resolve;
          }),
      );
      act(() => {
        store.loadMealAgain();
      });
      await act(async () => {
        resolveOutsideReload({ status: 200, data: mealJson() });
      });
      expect(outsideBtn).toHaveFocus();

      // Reconciled meal disables controls: reload throws nothing and nothing
      // else steals focus or announces a removal (jsdom leaves activeElement
      // on a newly disabled element rather than moving it to body as real
      // browsers do).
      const bobNoCost = screen.getByRole("checkbox", {
        name: "No cost for Bob",
      });
      bobNoCost.focus();
      let resolveFrozenReload;
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFrozenReload = resolve;
          }),
      );
      act(() => {
        store.loadMealAgain();
      });
      await act(async () => {
        resolveFrozenReload({
          status: 200,
          data: mealJson({ reconciled: true }),
        });
      });
      expect(bobNoCost).toBeDisabled();
      expect(document.activeElement).toBe(bobNoCost);
      expect(screen.getByRole("heading", { name: "Cooks" })).not.toHaveFocus();
      expect(toastStore.politeAnnouncement).toBeNull();
    });

    it("keeps focus on the same cook when the server sends rows in another order, and moves focus to Cooks heading with announcement when that cook is gone", async () => {
      mountReal();
      let resolveReload;
      axios.mockRejectedValueOnce({
        response: { status: 422, data: { message: "Save refused." } },
      });
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );

      // Focus Bob at row 0, then reload with Carol first and Bob second.
      const bobNoCost = screen.getByRole("checkbox", {
        name: "No cost for Bob",
      });
      bobNoCost.focus();
      fireEvent.click(bobNoCost);
      await act(() => vi.advanceTimersByTimeAsync(450));
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));

      await act(async () => {
        resolveReload({
          status: 200,
          data: mealJson({
            bills: [
              { resident_id: 12, amount: "10.00", no_cost: false },
              { resident_id: 11, amount: "25.50", no_cost: false },
            ],
          }),
        });
      });
      expect(
        screen.getByRole("checkbox", { name: "No cost for Bob" }),
      ).toHaveFocus();

      // Now reload without Carol while Carol's No cost switch is focused:
      // focus moves to the Cooks heading and announces Carol's removal.
      let resolveRemovedReload;
      axios.mockRejectedValueOnce({
        response: { status: 422, data: { message: "Save refused." } },
      });
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRemovedReload = resolve;
          }),
      );
      const carolNoCost = screen.getByRole("checkbox", {
        name: "No cost for Carol",
      });
      carolNoCost.focus();
      fireEvent.click(carolNoCost);
      await act(() => vi.advanceTimersByTimeAsync(450));
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));

      await act(async () => {
        resolveRemovedReload({
          status: 200,
          data: mealJson({
            bills: [{ resident_id: 11, amount: "25.50", no_cost: false }],
          }),
        });
      });
      expect(
        screen.getByRole("checkbox", { name: "No cost for Bob" }),
      ).not.toHaveFocus();
      expect(screen.getByRole("heading", { name: "Cooks" })).toHaveFocus();
      expect(toastStore.politeAnnouncement?.message).toBe(
        "Carol is no longer a cook for this meal.",
      );
    });

    it("keeps focus on a blank row's cook menu when another cook is added, and moves focus to Cooks heading without announcing when the last blank row is removed", async () => {
      const store = mountReal({
        bills: [{ resident_id: 11, amount: "25.50", no_cost: false }],
      });

      // 1. Focus blank row 1's cook menu while Bob's save fails and reloads
      //    with Carol added -> Carol gets row 1 (not focused) and the blank
      //    row keeps its id and focus at row 2.
      let resolveFilledReload;
      axios.mockRejectedValueOnce({
        response: { status: 422, data: { message: "Save refused." } },
      });
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFilledReload = resolve;
          }),
      );

      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      fireEvent.change(bobCost, { target: { value: "40" } });
      const blankMenu1 = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[1];
      blankMenu1.focus();
      fireEvent.blur(bobCost, { relatedTarget: blankMenu1 });
      await act(() => vi.advanceTimersByTimeAsync(0));

      await act(async () => {
        resolveFilledReload({
          status: 200,
          data: mealJson({
            bills: [
              { resident_id: 11, amount: "25.50", no_cost: false },
              { resident_id: 12, amount: "10.00", no_cost: false },
            ],
          }),
        });
      });

      const menusAfterFill = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      expect(menusAfterFill[1]).toHaveValue("12");
      expect(menusAfterFill[1]).not.toHaveFocus();
      expect(menusAfterFill[2]).toBe(blankMenu1);
      expect(menusAfterFill[2]).toHaveValue("");
      expect(menusAfterFill[2]).toHaveFocus();

      // 2. Focus that last blank row when a third cook (Dan) is added so 0
      //    blank rows remain -> focus moves to the Cooks heading and announces
      //    nothing because no cook was removed.
      toastStore.clearAll();
      act(() => {
        store.loadData(
          mealJson({
            bills: [
              { resident_id: 11, amount: "25.50", no_cost: false },
              { resident_id: 12, amount: "10.00", no_cost: false },
              { resident_id: 13, amount: "5.00", no_cost: false },
            ],
          }),
          "server",
        );
      });
      expect(screen.getByRole("heading", { name: "Cooks" })).toHaveFocus();
      expect(toastStore.politeAnnouncement).toBeNull();
    });

    it("keeps focus on the second empty row's cook menu when another person adds a cook, including with the window in the background", () => {
      const store = mountReal({
        bills: [{ resident_id: 11, amount: "25.50", no_cost: false }],
      });

      const menusBefore = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      expect(menusBefore).toHaveLength(3);
      const secondEmptyMenu = menusBefore[2];
      expect(secondEmptyMenu).toHaveValue("");
      secondEmptyMenu.focus();
      expect(document.activeElement).toBe(secondEmptyMenu);

      // Simulate the browser window going to the background: window gets blur,
      // while document.activeElement stays on the cook menu.
      window.dispatchEvent(new Event("blur"));
      expect(document.activeElement).toBe(secondEmptyMenu);

      toastStore.clearAll();
      act(() => {
        store.loadData(
          mealJson({
            bills: [
              { resident_id: 11, amount: "25.50", no_cost: false },
              { resident_id: 12, amount: "10.00", no_cost: false },
            ],
          }),
          "server",
        );
      });

      const menusAfter = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      expect(menusAfter).toHaveLength(3);
      expect(menusAfter[0]).toHaveValue("11");
      expect(menusAfter[1]).toHaveValue("12");
      expect(menusAfter[2]).toBe(secondEmptyMenu);
      expect(menusAfter[2]).toHaveValue("");
      expect(document.activeElement).toBe(secondEmptyMenu);
      expect(screen.getByRole("heading", { name: "Cooks" })).not.toHaveFocus();
      expect(toastStore.politeAnnouncement).toBeNull();
    });

    it("clears the focused-row reader when CooksBox unmounts", () => {
      const store = createDataStore({ mealProps: { closed: false } });
      store.loadData(
        mealJson({
          bills: [{ resident_id: 11, amount: "25.50", no_cost: false }],
        }),
        "server",
      );
      const view = renderBox(store);
      expect(typeof store.readFocusedCookRowId).toBe("function");

      view.unmount();
      expect(store.readFocusedCookRowId).toBeNull();
    });

    it("leaves a newer CooksBox's focused-row reader in the store when an earlier CooksBox unmounts", () => {
      const store = createDataStore({ mealProps: { closed: false } });
      store.loadData(
        mealJson({
          bills: [{ resident_id: 11, amount: "25.50", no_cost: false }],
        }),
        "server",
      );

      const first = renderBox(store);
      const firstReader = store.readFocusedCookRowId;
      const second = renderBox(store);
      const secondReader = store.readFocusedCookRowId;
      expect(typeof firstReader).toBe("function");
      expect(typeof secondReader).toBe("function");
      expect(secondReader).not.toBe(firstReader);

      first.unmount();
      expect(store.readFocusedCookRowId).toBe(secondReader);

      const secondMenusBefore = second.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      const secondEmptyMenu = secondMenusBefore[2];
      secondEmptyMenu.focus();
      expect(document.activeElement).toBe(secondEmptyMenu);

      act(() => {
        store.loadData(
          mealJson({
            bills: [
              { resident_id: 11, amount: "25.50", no_cost: false },
              { resident_id: 12, amount: "10.00", no_cost: false },
            ],
          }),
          "server",
        );
      });

      const secondMenusAfter = second.getAllByRole("combobox", {
        name: "Select meal cook",
      });
      expect(secondMenusAfter).toHaveLength(3);
      expect(secondMenusAfter[2]).toBe(secondEmptyMenu);
      expect(document.activeElement).toBe(secondEmptyMenu);
      expect(second.getByRole("heading", { name: "Cooks" })).not.toHaveFocus();
      second.unmount();
    });

    it("does not throw or move focus to Cooks heading when leaving the meal after a reload", () => {
      const store = mountReal();
      const bobNoCost = screen.getByRole("checkbox", {
        name: "No cost for Bob",
      });
      bobNoCost.focus();
      axios.get.mockImplementationOnce(() => new Promise(() => {}));

      act(() => {
        store.loadMealAgain();
      });

      expect(() => {
        act(() => {
          store.loadData(mealJson(), "server");
          store.teardownMealPage();
        });
      }).not.toThrow();
      expect(toastStore.politeAnnouncement).toBeNull();
    });

    it("leaves focus where the person moved it during reload", async () => {
      mountReal();
      const outsideBtn = screen.getByRole("button", { name: "Outside" });

      let resolveReload;
      axios.mockRejectedValueOnce({
        response: { status: 422, data: { message: "Save refused." } },
      });
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );

      const bobNoCost = screen.getByRole("checkbox", {
        name: "No cost for Bob",
      });
      bobNoCost.focus();
      fireEvent.click(bobNoCost);
      await act(() => vi.advanceTimersByTimeAsync(450));
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));

      outsideBtn.focus();
      outsideBtn.blur();
      expect(document.activeElement).toBe(document.body);

      await act(async () => {
        resolveReload({ status: 200, data: mealJson() });
      });
      expect(document.activeElement).toBe(document.body);
    });

    it("keeps a half-typed amount across a reload that pads it to two decimals", () => {
      const store = mountReal({
        bills: [{ resident_id: 11, amount: "0.0", no_cost: false }],
      });
      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      fireEvent.change(bobCost, { target: { value: "30" } });
      expect(bobCost).toHaveValue("30");

      act(() => {
        store.loadData(
          mealJson({
            bills: [{ resident_id: 11, amount: "30.0", no_cost: false }],
          }),
          "server",
        );
      });
      expect(bobCost).toHaveValue("30");
    });

    it("closes open questions when their row changes, returns focus with a 400 ms guard, and leaves focus alone when focus is outside the bar or the meal froze", () => {
      let now = 10_000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        const store = mountReal();

        // 1. No cost question stays open across an unrelated reload, then closes
        //    when Bob's cost changes, moving focus to Bob's switch with a 400 ms guard.
        const bobNoCost = screen.getByRole("checkbox", {
          name: "No cost for Bob",
        });
        fireEvent.click(bobNoCost);
        expect(
          screen.getByRole("alertdialog", { name: "Erase Bob's $25.50?" }),
        ).toBeInTheDocument();

        act(() => {
          store.loadData(
            mealJson({
              bills: [
                { resident_id: 11, amount: "25.50", no_cost: false },
                { resident_id: 12, amount: "15.00", no_cost: false },
              ],
            }),
            "server",
          );
        });
        expect(
          screen.getByRole("alertdialog", { name: "Erase Bob's $25.50?" }),
        ).toBeInTheDocument();

        act(() => {
          store.loadData(
            mealJson({
              bills: [
                { resident_id: 11, amount: "30.00", no_cost: false },
                { resident_id: 12, amount: "15.00", no_cost: false },
              ],
            }),
            "server",
          );
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(bobNoCost).toHaveFocus();

        // Within 400 ms, pressing the switch is ignored.
        now += 399;
        fireEvent.click(bobNoCost);
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

        // At 400 ms, pressing opens the new question.
        now += 1;
        fireEvent.click(bobNoCost);
        expect(
          screen.getByRole("alertdialog", { name: "Erase Bob's $30.00?" }),
        ).toBeInTheDocument();

        // Moving focus outside the bar before Bob's row changes closes the bar
        // without stealing focus back to the switch.
        const outsideBtn = screen.getByRole("button", { name: "Outside" });
        outsideBtn.focus();
        act(() => {
          store.loadData(
            mealJson({
              bills: [
                { resident_id: 11, amount: "0.0", no_cost: true },
                { resident_id: 12, amount: "15.00", no_cost: false },
              ],
            }),
            "server",
          );
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(outsideBtn).toHaveFocus();

        // 2. Retired cook question: closes when Carol's cost changes, returns
        //    focus to Carol's menu, and guards mousedown, keydown and change for 400 ms.
        const carolMenu = screen.getAllByRole("combobox", {
          name: "Select meal cook",
        })[1];
        fireEvent.change(carolMenu, { target: { value: "" } });
        expect(
          screen.getByRole("alertdialog", { name: "Remove Carol as a cook?" }),
        ).toBeInTheDocument();

        act(() => {
          store.loadData(
            mealJson({
              bills: [
                { resident_id: 11, amount: "0.0", no_cost: true },
                { resident_id: 12, amount: "20.00", no_cost: false },
              ],
            }),
            "server",
          );
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(carolMenu).toHaveFocus();

        now += 100;
        const mousedownNotBlocked = fireEvent.mouseDown(carolMenu);
        expect(mousedownNotBlocked).toBe(false);
        for (const key of [" ", "Enter", "ArrowDown", "ArrowUp"]) {
          expect(fireEvent.keyDown(carolMenu, { key })).toBe(false);
        }
        // Tab is never blocked by the press guard.
        expect(fireEvent.keyDown(carolMenu, { key: "Tab" })).toBe(true);
        fireEvent.change(carolMenu, { target: { value: "" } });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

        // After 400 ms, mousedown, keydown and change work again.
        now += 300;
        expect(fireEvent.mouseDown(carolMenu)).toBe(true);
        expect(fireEvent.keyDown(carolMenu, { key: " " })).toBe(true);
        fireEvent.change(carolMenu, { target: { value: "" } });
        expect(
          screen.getByRole("alertdialog", { name: "Remove Carol as a cook?" }),
        ).toBeInTheDocument();

        // Freezing the meal closes the bar without trying to focus the disabled menu.
        act(() => {
          store.loadData(
            mealJson({
              reconciled: true,
              bills: [
                { resident_id: 11, amount: "0.0", no_cost: true },
                { resident_id: 12, amount: "20.00", no_cost: false },
              ],
            }),
            "server",
          );
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(carolMenu).toBeDisabled();
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  describe("ignoring a fast second press on No cost after Yes", () => {
    it("ignores a press 399 ms after Yes, takes one at 400 ms, and still takes a press on another row inside 400 ms", () => {
      let now = 10_000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        const store = createDataStore({ mealProps: { closed: false } });
        store.loadData(
          {
            id: 1,
            date: "2026-01-15",
            description: "",
            closed: false,
            closed_at: null,
            reconciled: false,
            cancelled: false,
            max: null,
            next_id: 1,
            prev_id: 1,
            residents: [
              {
                id: 11,
                meal_id: 1,
                name: "Bob R.",
                short_name: "Bob",
                attending: true,
                attending_at: null,
                late: false,
                vegetarian: false,
                can_cook: true,
                active: true,
              },
              {
                id: 12,
                meal_id: 1,
                name: "Carol R.",
                short_name: "Carol",
                attending: true,
                attending_at: null,
                late: false,
                vegetarian: false,
                can_cook: true,
                active: true,
              },
            ],
            guests: [],
            bills: [
              { resident_id: 11, amount: "25.50", no_cost: false },
              { resident_id: 12, amount: null, no_cost: false },
            ],
          },
          "server",
        );

        render(
          <StoreContext.Provider value={store}>
            <CooksBox />
          </StoreContext.Provider>,
        );

        const bobNoCost = screen.getByRole("checkbox", {
          name: "No cost for Bob",
        });
        const carolNoCost = screen.getByRole("checkbox", {
          name: "No cost for Carol",
        });

        // Open the "Erase Bob's $25.50?" bar and confirm after 400 ms.
        fireEvent.click(bobNoCost);
        now += 400;
        fireEvent.click(screen.getByRole("button", { name: "Yes" }));
        expect(bobNoCost).toBeChecked();
        expect(bobNoCost).not.toHaveAttribute("aria-disabled");
        expect(bobNoCost).toHaveFocus();

        // Another row's No cost switch works right away within the 400 ms.
        now += 100;
        fireEvent.click(carolNoCost);
        expect(carolNoCost).toBeChecked();

        // 399 ms after Yes, a second press on Bob's switch changes nothing.
        now += 299;
        fireEvent.click(bobNoCost);
        expect(bobNoCost).toBeChecked();

        // At 400 ms after Yes, pressing Bob's switch turns No cost off.
        now += 1;
        fireEvent.click(bobNoCost);
        expect(bobNoCost).not.toBeChecked();
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  describe("wrong-cook protection, lock guards, announcements, and confirm bars", () => {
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
      axios.mockReset();
      axios.get.mockReset();
      vi.restoreAllMocks();
    });

    function mountWithServer() {
      const store = createDataStore({ mealProps: { id: 1, closed: false } });
      stubAction(store, "loadMonthAsync");
      store.loadData(server.mealForm(1), "server");
      render(
        <StoreContext.Provider value={store}>
          <CooksBox />
          <button type="button">Outside</button>
        </StoreContext.Provider>,
      );
      toastStore.clearAll();
      axios.mockClear();
      axios.get.mockClear();
      return store;
    }

    it("moves focus to Cooks heading and does not overwrite Bob's cost when a saved Bob-to-Carol row fails stale after Carol is replaced by Bob", async () => {
      server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
      mountWithServer();

      const menu0 = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(menu0, { target: { value: String(CAROL) } });
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      await act(() => server.answerSave());

      const carolCost = screen.getByRole("textbox", {
        name: "Set meal cost for Carol",
      });
      carolCost.focus();
      expect(carolCost).toHaveFocus();

      // Another person removes Carol and adds Bob at $50.00.
      delete server.stored[1][CAROL];
      server.stored[1][BOB] = { amount: "50.0", no_cost: false };

      fireEvent.change(carolCost, { target: { value: "20" } });
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      await act(() => server.answerSave());

      // Typing next must not reach Bob's cost box or overwrite Bob on the server.
      if (document.activeElement instanceof HTMLInputElement) {
        fireEvent.change(document.activeElement, { target: { value: "33" } });
      }
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      while (server.saves.length > 0) {
        await act(() => server.answerSave());
      }

      expect(server.stored[1][BOB].amount).toBe("50.0");
      expect(screen.getByRole("heading", { name: "Cooks" })).toHaveFocus();
      expect(toastStore.politeAnnouncement?.message).toBe(
        "Carol is no longer a cook for this meal.",
      );
    });

    it("moves focus to Cooks heading and does not overwrite Bob's cost when an unsaved Bob-to-Carol change fails stale", async () => {
      server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
      mountWithServer();

      // Another person updates Bob to $15.00.
      server.stored[1][BOB] = { amount: "15.0", no_cost: false };

      const menu0 = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(menu0, { target: { value: String(CAROL) } });
      const carolCost = screen.getByRole("textbox", {
        name: "Set meal cost for Carol",
      });
      carolCost.focus();
      fireEvent.change(carolCost, { target: { value: "20" } });
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      await act(() => server.answerSave());

      if (document.activeElement instanceof HTMLInputElement) {
        fireEvent.change(document.activeElement, { target: { value: "33" } });
      }
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      while (server.saves.length > 0) {
        await act(() => server.answerSave());
      }

      expect(server.stored[1][BOB].amount).toBe("15.0");
      expect(screen.getByRole("heading", { name: "Cooks" })).toHaveFocus();
      expect(toastStore.politeAnnouncement?.message).toBe(
        "Carol is no longer a cook for this meal.",
      );
      expect(
        screen.getByRole("textbox", { name: "Set meal cost for Bob" }),
      ).not.toHaveFocus();
    });

    async function enterMealLoadingWithCarolWaiting() {
      server.stored[1] = {
        [BOB]: { amount: "10.0", no_cost: false },
        [CAROL]: { amount: "20.0", no_cost: false },
      };
      const store = mountWithServer();
      server.stored[1][BOB] = { amount: "15.0", no_cost: false };

      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      const carolCost = screen.getByRole("textbox", {
        name: "Set meal cost for Carol",
      });

      fireEvent.change(bobCost, { target: { value: "5" } });
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      fireEvent.change(carolCost, { target: { value: "7" } });
      // Bob fails stale -> mealLoading becomes true while Carol waits.
      await act(() => server.answerSave());

      expect(store.mealLoading).toBe(true);
      return {
        store,
        bobCost,
        carolCost,
        bobRow: Array.from(store.bills.values()).find(
          (b) => b.resident_id === BOB,
        ),
        carolRow: Array.from(store.bills.values()).find(
          (b) => b.resident_id === CAROL,
        ),
      };
    }

    it("does not send a save when blurring a cost box while locked, and still formats the displayed cost", async () => {
      const { bobCost, bobRow, carolCost } =
        await enterMealLoadingWithCarolWaiting();
      const patchesBefore = axios.mock.calls.length;
      expect(bobRow.amount).toBe("5");

      fireEvent.blur(bobCost);
      fireEvent.blur(carolCost);

      expect(bobRow.amount).toBe("5.00");
      expect(axios.mock.calls.length).toBe(patchesBefore);
    });

    it("does not restart a waiting row's 2-second timer when focusing its cost box while locked", async () => {
      const { store, carolCost, carolRow } =
        await enterMealLoadingWithCarolWaiting();
      const timerBefore = store.billsSaveTimers[carolRow.id];
      expect(timerBefore).toBeDefined();

      fireEvent.focus(carolCost);

      expect(store.billsSaveTimers[carolRow.id]).toBe(timerBefore);
    });

    it("does not send a save when pressing Enter in a cost box while locked", async () => {
      const { carolCost } = await enterMealLoadingWithCarolWaiting();
      const patchesBefore = axios.mock.calls.length;

      fireEvent.keyDown(carolCost, { key: "Enter" });

      expect(axios.mock.calls.length).toBe(patchesBefore);
    });

    it("blocks opening or changing a locked cook menu with mouse or keys while still allowing Tab, Escape, and modifier shortcuts", async () => {
      await enterMealLoadingWithCarolWaiting();
      const bobMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      expect(bobMenu).toHaveAttribute("aria-disabled", "true");

      const mouseEvent = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      bobMenu.dispatchEvent(mouseEvent);
      expect(mouseEvent.defaultPrevented).toBe(true);

      for (const key of [
        " ",
        "Enter",
        "ArrowDown",
        "ArrowUp",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
        "PageUp",
        "PageDown",
        "b",
      ]) {
        const keyEvent = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        });
        bobMenu.dispatchEvent(keyEvent);
        expect(keyEvent.defaultPrevented, `key ${key} should be blocked`).toBe(
          true,
        );
      }

      for (const init of [
        { key: "Tab" },
        { key: "Tab", shiftKey: true },
        { key: "Escape" },
        { key: "r", metaKey: true },
        { key: "r", ctrlKey: true },
        { key: "Tab", altKey: true },
        { key: "F4", altKey: true },
        { key: "ArrowLeft", altKey: true },
        { key: "ArrowRight", altKey: true },
        { key: "F4", shiftKey: true },
      ]) {
        const keyEvent = new KeyboardEvent("keydown", {
          ...init,
          bubbles: true,
          cancelable: true,
        });
        bobMenu.dispatchEvent(keyEvent);
        expect(
          keyEvent.defaultPrevented,
          `key ${JSON.stringify(init)} should be allowed`,
        ).toBe(false);
      }
    });

    it("moves focus to Cooks heading and says nothing when a removed focused row held a cook still shown in another row", async () => {
      server.stored[1] = {
        [BOB]: { amount: "10.0", no_cost: false },
        [CAROL]: { amount: "20.0", no_cost: false },
      };
      const store = mountWithServer();

      // Put Bob in row 2 (duplicate) and focus row 2's cost box.
      const dupRow = Array.from(store.bills.values())[2];
      act(() => {
        dupRow.setResident(BOB);
      });
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      const bobInputs = screen.getAllByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      expect(bobInputs).toHaveLength(2);
      bobInputs[1].focus();
      expect(bobInputs[1]).toHaveFocus();

      // Carol's save fails -> loadMealAgain removes the duplicate Bob row while
      // Bob stays in row 0.
      server.stored[1][CAROL] = { amount: "30.0", no_cost: false };
      const carolCost = screen.getByRole("textbox", {
        name: "Set meal cost for Carol",
      });
      fireEvent.change(carolCost, { target: { value: "25" } });
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      await act(() => server.answerSave());

      expect(
        screen.getByRole("textbox", { name: "Set meal cost for Bob" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Cooks" })).toHaveFocus();
      expect(toastStore.politeAnnouncement).toBeNull();
    });

    it("closes a retired-cook question and guards the menu when a reload puts the picked cook in another row", () => {
      const baseMealForm = server.mealForm;
      server.mealForm = (mealId) => {
        const form = baseMealForm(mealId);
        form.residents = server.residents.map(([id, name]) =>
          residentRow(id, name, mealId, { active: id !== CAROL }),
        );
        return form;
      };
      server.stored[1] = { [CAROL]: { amount: "40.0", no_cost: false } };
      const store = mountWithServer();

      // User picks Bob in retired Carol's menu -> confirm bar opens and takes focus.
      const carolMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(carolMenu, { target: { value: String(BOB) } });
      const bar = screen.getByRole("alertdialog", {
        name: "Remove Carol as a cook?",
      });
      within(bar).getByRole("button", { name: "No" }).focus();

      // Another person adds Bob on the server and a live update arrives.
      server.stored[1][BOB] = { amount: "15.0", no_cost: false };
      act(() => {
        store.loadData(server.mealForm(1), "server");
      });

      // The confirm bar closed by itself, focus returned to Carol's menu, the
      // 400 ms press guard blocks an immediate pick, and Bob is only in one row.
      expect(
        screen.queryByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeNull();
      expect(carolMenu).toHaveFocus();
      fireEvent.change(carolMenu, { target: { value: "" } });
      expect(carolMenu).toHaveValue(String(CAROL));
      const bobCount = Array.from(store.bills.values()).filter(
        (b) => b.resident_id === BOB,
      ).length;
      expect(bobCount).toBe(1);
    });

    it("clears half-typed zero text when a reload turns No cost on for that row", () => {
      server.stored[1] = { [BOB]: { amount: "0.0", no_cost: false } };
      const store = mountWithServer();
      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });

      fireEvent.change(bobCost, { target: { value: "0" } });
      expect(bobCost).toHaveValue("0");

      // Another person turns No cost on.
      server.stored[1][BOB] = { amount: "0.0", no_cost: true };
      act(() => {
        store.loadData(server.mealForm(1), "server");
      });

      expect(
        screen.getByRole("checkbox", { name: "No cost for Bob" }),
      ).toBeChecked();
      expect(bobCost).toHaveValue("");

      // Turning No cost back off must not bring the stale "0" back.
      server.stored[1][BOB] = { amount: "0.0", no_cost: false };
      act(() => {
        store.loadData(server.mealForm(1), "server");
      });
      expect(bobCost).toHaveValue("");
    });

    it("keeps a typed decimal point on a No cost row so a person can type a cost under one dollar", () => {
      server.stored[1] = { [BOB]: { amount: "0.0", no_cost: true } };
      mountWithServer();
      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });

      fireEvent.change(bobCost, { target: { value: "0." } });
      expect(bobCost).toHaveValue("0.");

      fireEvent.change(bobCost, { target: { value: "0.50" } });
      expect(bobCost).toHaveValue("0.50");
      expect(
        screen.getByRole("checkbox", { name: "No cost for Bob" }),
      ).not.toBeChecked();
    });

    // Turning No cost off by typing ".5" must keep ".5" instead of replacing it
    // with "0.5". Without the `if (bill.no_cost)` check in useLayoutEffect,
    // clearing No cost drops the typed text and formats the number.
    it("keeps leading-dot text like .5 when typing turns No cost off on a No cost row", () => {
      server.stored[1] = { [BOB]: { amount: "0.0", no_cost: true } };
      mountWithServer();
      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });

      fireEvent.change(bobCost, { target: { value: "." } });
      expect(bobCost).toHaveValue(".");

      fireEvent.change(bobCost, { target: { value: ".5" } });
      expect(bobCost).toHaveValue(".5");
      expect(
        screen.getByRole("checkbox", { name: "No cost for Bob" }),
      ).not.toBeChecked();
    });

    // rowChangedSince checks cookId as well as amount and no_cost. Without
    // checking cookId, an open Erase question stays open when the row's cook
    // changes.
    it("closes an open Erase question when the row's cook changes", () => {
      const bill = makeBill({
        id: "1",
        resident_id: 42,
        resident: {
          id: 42,
          name: "Alice R.",
          plainName: "Alice R.",
          active: true,
          can_cook: true,
        },
        amount: "25.50",
        baseCookId: 42,
      });
      renderBox(makeStore([bill]));

      fireEvent.click(
        screen.getByRole("checkbox", { name: "No cost for Alice R." }),
      );
      expect(
        screen.getByRole("alertdialog", { name: "Erase Alice R.'s $25.50?" }),
      ).toBeInTheDocument();

      act(() => {
        runInAction(() => {
          bill.resident_id = 46;
          bill.resident = {
            id: 46,
            name: "Eve S.",
            plainName: "Eve S.",
            active: true,
            can_cook: true,
          };
        });
      });

      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    // rowChangedSince checks no_cost even when amount stays zero. Without that
    // check, an open question stays open after another person turns No cost on.
    it("closes a retired-cook question when a reload turns No cost on while amount stays zero", () => {
      const baseMealForm = server.mealForm;
      server.mealForm = (mealId) => {
        const form = baseMealForm(mealId);
        form.residents = server.residents.map(([id, name]) =>
          residentRow(id, name, mealId, { active: id !== CAROL }),
        );
        return form;
      };
      server.stored[1] = { [CAROL]: { amount: "0.0", no_cost: false } };
      const store = mountWithServer();

      const carolMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(carolMenu, { target: { value: "" } });
      expect(
        screen.getByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeInTheDocument();

      // Another person flips Carol's No cost on (amount is still zero).
      server.stored[1][CAROL] = { amount: "0.0", no_cost: true };
      act(() => {
        store.loadData(server.mealForm(1), "server");
      });

      expect(
        screen.queryByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeNull();
    });

    // askingToRemoveCook checks pickRemovesBillOnlyAdminCanAddBack. Without
    // that check, reactivating a retired cook leaves the old "only an admin"
    // question open.
    it("closes a retired-cook question when a reload reactivates that cook", () => {
      let carolActive = false;
      const baseMealForm = server.mealForm;
      server.mealForm = (mealId) => {
        const form = baseMealForm(mealId);
        form.residents = server.residents.map(([id, name]) =>
          residentRow(id, name, mealId, {
            active: id === CAROL ? carolActive : true,
          }),
        );
        return form;
      };
      server.stored[1] = { [CAROL]: { amount: "40.0", no_cost: false } };
      const store = mountWithServer();

      const carolMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(carolMenu, { target: { value: "" } });
      expect(
        screen.getByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeInTheDocument();

      // Admin reactivates Carol; cook, amount, and no_cost are unchanged.
      carolActive = true;
      act(() => {
        store.loadData(server.mealForm(1), "server");
      });

      expect(
        screen.queryByRole("alertdialog", { name: "Remove Carol as a cook?" }),
      ).toBeNull();
    });

    // Switching to another meal must not treat the previous meal's rows as
    // removed cooks from the same meal. Without checking the meal id, focus
    // moves to the Cooks heading and a message is announced on a meal switch.
    it("does not move focus to Cooks heading or announce when switching to another meal", async () => {
      server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
      server.stored[2] = { [CAROL]: { amount: "20.0", no_cost: false } };
      const store = mountWithServer();

      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      bobCost.focus();
      expect(bobCost).toHaveFocus();

      await act(async () => {
        store.goToMeal(2);
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(screen.getByRole("heading", { name: "Cooks" })).not.toHaveFocus();
      expect(toastStore.politeAnnouncement).toBeNull();
    });

    // Clicking Yes on a retired-cook question flushes while focus is still on
    // the Yes button. It must not start the 400 ms guard on the cook menu, or
    // the person cannot immediately undo the pick.
    it("does not arm the self-close guard when the person clicks Yes on a retired-cook question", () => {
      const baseMealForm = server.mealForm;
      server.mealForm = (mealId) => {
        const form = baseMealForm(mealId);
        form.residents = server.residents.map(([id, name]) =>
          residentRow(id, name, mealId, { active: id !== CAROL }),
        );
        return form;
      };
      server.stored[1] = { [CAROL]: { amount: "40.0", no_cost: false } };
      mountWithServer();

      const carolMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      fireEvent.change(carolMenu, { target: { value: "" } });
      const bar = screen.getByRole("alertdialog", {
        name: "Remove Carol as a cook?",
      });
      const yesButton = within(bar).getByRole("button", { name: "Yes" });
      yesButton.focus();
      const nowSpy = vi
        .spyOn(performance, "now")
        .mockReturnValue(performance.now() + 1000);
      fireEvent.click(yesButton);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(carolMenu).toHaveValue("");

      // Immediately undoing the pick (within 400 ms of clicking Yes) works
      // because clicking Yes did not arm the self-close press guard.
      fireEvent.change(carolMenu, { target: { value: String(CAROL) } });
      nowSpy.mockRestore();
      expect(carolMenu).toHaveValue(String(CAROL));
    });

    // When a meal freezes while focus is inside an open question,
    // useRowConfirmFocus must not focus the disabled control that opened it.
    it("does not focus the disabled No cost switch when the meal freezes while its question is open", () => {
      server.stored[1] = { [BOB]: { amount: "25.50", no_cost: false } };
      const store = mountWithServer();

      const bobNoCost = screen.getByRole("checkbox", {
        name: "No cost for Bob",
      });
      fireEvent.click(bobNoCost);
      const bar = screen.getByRole("alertdialog", {
        name: "Erase Bob's $25.50?",
      });
      within(bar).getByRole("button", { name: "No" }).focus();

      const focusSpy = vi.spyOn(bobNoCost, "focus");
      const cancelledForm = { ...server.mealForm(1), cancelled: true };
      act(() => {
        store.loadData(cancelledForm, "server");
      });

      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(bobNoCost).toBeDisabled();
      expect(focusSpy).not.toHaveBeenCalled();
    });

    it("formats half-typed decimal text to normal form when leaving a cost box while its save is on its way, with no reload", async () => {
      server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
      mountWithServer();
      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });

      bobCost.focus();
      fireEvent.change(bobCost, { target: { value: "5." } });
      expect(bobCost).toHaveValue("5.");

      // Wait 2 seconds without blurring so Bob's save starts and locks the row.
      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      expect(bobCost).toHaveAttribute("readonly");

      // Person clicks outside while the save is on its way.
      fireEvent.blur(bobCost);
      expect(bobCost).toHaveValue("5.00");

      // Save finishes with 200 OK and no reload: the box still shows "5.00".
      await act(() => server.answerSave());
      expect(bobCost).toHaveValue("5.00");
      expect(server.saves).toHaveLength(0);
    });

    it("formats half-typed zero text to empty when leaving a cost box while its save is on its way, with no reload", async () => {
      server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
      mountWithServer();
      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });

      bobCost.focus();
      fireEvent.change(bobCost, { target: { value: "0" } });
      expect(bobCost).toHaveValue("0");

      await act(() => vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS));
      fireEvent.blur(bobCost);
      expect(bobCost).toHaveValue("");

      // Save finishes with 200 OK and no reload: the box stays empty.
      await act(() => server.answerSave());
      expect(bobCost).toHaveValue("");
      expect(server.saves).toHaveLength(0);
    });

    it("formats half-typed decimal and zero text when leaving a cost box while the meal loads without sending a save", async () => {
      server.stored[1] = {
        [BOB]: { amount: "10.0", no_cost: false },
        [CAROL]: { amount: "10.0", no_cost: false },
      };
      const store = mountWithServer();
      const bobCost = screen.getByRole("textbox", {
        name: "Set meal cost for Bob",
      });
      const carolCost = screen.getByRole("textbox", {
        name: "Set meal cost for Carol",
      });

      fireEvent.change(bobCost, { target: { value: "5." } });
      fireEvent.change(carolCost, { target: { value: "0" } });

      // Meal starts reloading while both boxes hold half-typed text and timers.
      axios.get.mockImplementationOnce(() => new Promise(() => {}));
      act(() => {
        store.loadMealAgain();
      });
      expect(store.mealLoading).toBe(true);
      expect(server.saves).toHaveLength(0);

      // Leaving each box formats its text immediately without sending a save early.
      fireEvent.blur(bobCost);
      fireEvent.blur(carolCost);
      expect(bobCost).toHaveValue("5.00");
      expect(carolCost).toHaveValue("");
      expect(server.saves).toHaveLength(0);
    });

    it("blocks Alt+ArrowDown, Alt+ArrowUp, and plain F4 on a locked cook menu while allowing browser Alt and Shift shortcuts", () => {
      server.stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
      const store = mountWithServer();
      axios.get.mockImplementationOnce(() => new Promise(() => {}));
      act(() => {
        store.loadMealAgain();
      });

      const bobMenu = screen.getAllByRole("combobox", {
        name: "Select meal cook",
      })[0];
      expect(bobMenu).toHaveAttribute("aria-disabled", "true");

      for (const init of [
        { key: "ArrowDown", altKey: true },
        { key: "ArrowUp", altKey: true },
        { key: "F4" },
      ]) {
        const keyEvent = new KeyboardEvent("keydown", {
          ...init,
          bubbles: true,
          cancelable: true,
        });
        bobMenu.dispatchEvent(keyEvent);
        expect(
          keyEvent.defaultPrevented,
          `key ${JSON.stringify(init)} should be blocked`,
        ).toBe(true);
      }

      for (const init of [
        { key: "F4", altKey: true },
        { key: "ArrowLeft", altKey: true },
        { key: "ArrowRight", altKey: true },
        { key: "F4", shiftKey: true },
      ]) {
        const keyEvent = new KeyboardEvent("keydown", {
          ...init,
          bubbles: true,
          cancelable: true,
        });
        bobMenu.dispatchEvent(keyEvent);
        expect(
          keyEvent.defaultPrevented,
          `key ${JSON.stringify(init)} should be allowed`,
        ).toBe(false);
      }
    });
  });
});
