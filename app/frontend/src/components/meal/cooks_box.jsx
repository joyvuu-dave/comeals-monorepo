import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { useStore } from "../../helpers/store_context";
import ConfirmBar, { CONFIRM_ARM_MS } from "../confirm_bar";
import {
  amountMeantBy,
  isZeroAmountString,
  toDisplayAmountString,
} from "../../helpers/money";

const styles = {
  main: {
    gridArea: "a4",
    border: "1px solid",
  },
  select: {
    marginLeft: "1px",
    opacity: "1",
  },
  // The cost field of a row with no cook takes no cost (#145), and it
  // is dimmed like the No cost switch next to it. On a touch screen the
  // not-allowed cursor does not show, so the dimming is what says the
  // field is off (#113).
  costWithoutCook: {
    marginLeft: "1px",
    opacity: "0.5",
  },
};

// A cook every row's menu offers: one who is active and can cook.
function offeredInEveryMenu(resident) {
  return resident.active === true && resident.can_cook === true;
}

// The cooks a row's menu offers: every active resident who can cook,
// the row's cook now, and the row's cook when the meal was loaded,
// except a cook picked in another row, and a cook another row is still
// changing. A cook has one bill, so a cook picked in two rows could not
// be saved (billEditsOf). And each row saves on its own, so two saves
// that name one cook could reach the server in either order
// (cookTakenByAnotherRow in data_store_bills.ts).
//
// A cook who was retired, or whose "can cook" was turned off, after
// cooking keeps their bill (#91), and only their own row offers them.
// Picking another name in their row, or the blank, sends a save that
// removes their bill, so that pick asks first. Their row offers them
// even after a Yes, so the person can pick them again, and that save
// adds the bill back. After the blank, the bill comes back with the
// cost it had (Bill#setResident). After a pick of another name, the
// cost went with the row to that cook, so it stays with the row. After
// the page loads the meal again, no menu offers them, and only an
// admin can make them a cook again.
function cookChoices(store, bill) {
  const pickedElsewhere = new Set(
    Array.from(store.bills.values())
      .filter((other) => other !== bill)
      .map((other) => other.resident_id),
  );
  return Array.from(store.residents.values()).filter(
    (resident) =>
      resident.id === bill.resident_id ||
      (!pickedElsewhere.has(resident.id) &&
        !store.cookTakenByAnotherRow(bill, resident.id) &&
        (resident.id === bill.loadedCookId || offeredInEveryMenu(resident))),
  );
}

// True when a pick in the row's menu removes a bill that only an admin
// can add back once the meal loads again: the row's cook is one no other
// menu offers, and the server has their bill for this row (the row's
// base). If the server does not have it yet, the pick only undoes a
// pick that was not saved, and removes nothing.
function pickRemovesBillOnlyAdminCanAddBack(bill) {
  const cook = bill.resident;
  return (
    cook !== null && cook.id === bill.baseCookId && !offeredInEveryMenu(cook)
  );
}

const BillEdit = observer(({ bill }) => {
  const store = useStore();
  // Turning on "no cost" erases a typed cost, and on a shared screen
  // that click can come from anyone. So the switch asks first.
  const [confirmingNoCost, setConfirmingNoCost] = useState(false);
  // A pick in the cook menu that waits for a Yes: the menu's value, or
  // null when no pick is waiting.
  const [pickToConfirm, setPickToConfirm] = useState(null);
  // The cost as typed so far, while the person is in the cost field.
  const [typing, setTyping] = useState(null);
  const confirmKeyRef = useRef(0);
  const cookSelectRef = useRef(null);
  const noCostRef = useRef(null);
  // performance.now() when Yes was confirmed on this row's "Erase ...?"
  // question, so a fast second Space or double-tap within CONFIRM_ARM_MS
  // cannot turn No cost back off.
  const noCostConfirmedAtRef = useRef(-Infinity);

  // Bills freeze at reconciliation, not at close — the server has
  // always allowed bill edits on a closed meal. Costs are often not
  // known until after the shopping, which is often after the close.
  // They also freeze while the dinner is cancelled (meal.frozen).
  // No meal loaded also freezes: rows must never be editable while
  // there is no meal to save them to. So does a meal loading again
  // after a bills save for it failed: until it arrives, a row may show
  // what the server does not have, and an edit typed on it would be
  // built on that (loadMealAgain). So does the wait before a reload
  // (finishBillsSaves): an edit then would wait 2 seconds before its
  // save, and the reload, or logout taking the token away, would lose
  // it.
  const frozen =
    !store.meal ||
    store.meal.frozen ||
    store.mealLoading ||
    store.waitingToReload;

  // While the row's save is on its way, the row takes no edit (#150).
  // Its controls are read-only, not off: they keep their look and their
  // focus, so the lock shows nothing for the first second. After that,
  // a spinner shows in the cost box. The other rows stay free.
  const locked = bill.saving;

  // A question that was open when the row locked goes away for good: a
  // Yes could not change the row, and the question would come back when
  // the save is answered, about a row that may have changed under it.
  useEffect(() => {
    if (locked) {
      setConfirmingNoCost(false);
      setPickToConfirm(null);
    }
  }, [locked]);

  // A question goes away when the row freezes: a Yes would change a row
  // that may show what the server does not have. When the meal arrives,
  // the rows are made again, and a new row asks nothing.
  const askingNoCost =
    confirmingNoCost && !frozen && !locked && !isZeroAmountString(bill.amount);
  const askingToRemoveCook = pickToConfirm !== null && !frozen && !locked;

  // The cost as typed so far. "7." and ".7" are on the way to a cost,
  // and the field must keep them on screen while the bill holds what
  // they mean ("7", "0.7"). It is shown only while it still means what
  // the bill holds, so a save's answer or a live update shows through.
  const meantByTyping = typing === null ? null : amountMeantBy(typing);
  const costShown = meantByTyping === bill.amount ? typing : bill.amount;

  return (
    <div className="confirm-bar-anchor">
      <div className="input-group">
        <select
          ref={cookSelectRef}
          value={bill.resident_id}
          onChange={(e) => {
            // The menu's value comes from the row, so a pick that is not
            // taken shows the row's cook again.
            if (locked) return;
            // Every pick closes the no-cost question. A keyboard can reach
            // this menu while that question is open, with no click to
            // close it, and the question names the row's cook: after a
            // pick it would name another cook, or no cook at all.
            setConfirmingNoCost(false);
            // The menu keeps showing the row's cook until the Yes, because
            // its value comes from the row.
            if (pickRemovesBillOnlyAdminCanAddBack(bill)) {
              confirmKeyRef.current += 1;
              setPickToConfirm(e.target.value);
              return;
            }
            bill.setResident(e.target.value);
          }}
          style={styles.select}
          disabled={frozen}
          aria-disabled={locked || undefined}
          aria-label="Select meal cook"
        >
          {/* The shrug is for the eye. A screen reader reads the
              shrug's characters one by one, so it hears "No cook". */}
          <option value={""} key={-1} aria-label="No cook">
            ¯\_(ツ)_/¯
          </option>
          {cookChoices(store, bill).map((resident) => (
            <option value={resident.id} key={resident.id}>
              {resident.name}
            </option>
          ))}
        </select>
        <div className="input-group cost-box">
          <span className="input-addon">$</span>
          {/* Out of the flow, so the $ and the input keep their corners. */}
          {bill.slowToSave && (
            <span className="cost-spinner" aria-hidden="true" />
          )}
          {/* A text field, not type="number": WebKit gives a number
              field up and down arrows that VoiceOver reads as a second
              control with no name, and a number field reports "." and
              ".7" as empty, so typing ".75" saved $5.00 (#306).
              inputmode still brings up a keyboard with a decimal point
              on a phone. */}
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={costShown}
            onChange={(e) => {
              // Typing a cost closes the no-cost question, for the same
              // reason a pick in the menu does: the question names the
              // row's cost.
              setConfirmingNoCost(false);
              // A key that no more typing could turn into a cost does
              // not land. setAmount refuses too, while the row saves.
              // Either way the store is unchanged, so React skips the
              // re-render — put the shown cost back in the DOM by hand.
              const typed = e.target.value;
              const meant = amountMeantBy(typed);
              const landed = meant === null ? null : bill.setAmount(meant);
              if (landed !== null && landed === meant) {
                setTyping(typed);
              } else {
                setTyping(null);
                e.target.value = landed ?? costShown;
              }
            }}
            // Coming to the cost box starts the row's wait again, if it
            // has one. A person who picks a cook and then comes here to
            // type the cost can take about 2 seconds on a phone, and the
            // pick's save would lock the row under the first digits.
            onFocus={() => store.restartBillRowWait(bill)}
            // Leaving the cost box, or pressing Enter in it, saves the
            // row at once. Otherwise the row saves 2 seconds after its
            // last edit (data_store_bills.ts).
            onBlur={() => {
              setTyping(null);
              bill.normalizeAmountDisplay();
              store.saveBillRowNow(bill);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") store.saveBillRowNow(bill);
            }}
            style={bill.resident_id ? styles.select : styles.costWithoutCook}
            className={bill.costPending ? "cost-pending" : ""}
            // A save names cooks, so a cost in a row with no cook would
            // never be sent, and the next load of the meal would make
            // the row again without it (#145).
            disabled={frozen || !bill.resident_id}
            readOnly={locked}
            aria-busy={bill.slowToSave || undefined}
            placeholder={bill.costPending ? "pending" : undefined}
            aria-label={
              bill.resident
                ? `Set meal cost for ${bill.resident.plainName}`
                : "Set meal cost"
            }
          />
        </div>
        <span className="switch">
          No cost
          <input
            ref={noCostRef}
            id={`no_cost_switch-${bill.id}`}
            type="checkbox"
            className="switch"
            checked={bill.no_cost}
            onChange={() => {
              // The switch shows the row's no_cost, so a click that is not
              // taken shows it as it was.
              if (locked) return;
              if (
                performance.now() - noCostConfirmedAtRef.current <
                CONFIRM_ARM_MS
              ) {
                return;
              }
              // Turning no cost on erases a typed cost — that needs a
              // Yes first. Turning it off, or on with nothing typed,
              // destroys nothing and flips right away.
              if (!bill.no_cost && !isZeroAmountString(bill.amount)) {
                confirmKeyRef.current += 1;
                setPickToConfirm(null);
                setConfirmingNoCost(true);
                return;
              }
              bill.toggleNoCost();
            }}
            disabled={frozen || !bill.resident_id}
            aria-disabled={locked || undefined}
            // The cook's name, so a screen reader can tell the rows
            // apart. bill.id is an internal key, never for people.
            aria-label={
              bill.resident
                ? `No cost for ${bill.resident.plainName}`
                : "No cost"
            }
          />
          <label htmlFor={`no_cost_switch-${bill.id}`} />
        </span>
      </div>
      {askingNoCost && (
        <ConfirmBar
          key={confirmKeyRef.current}
          armMs={CONFIRM_ARM_MS}
          ariaLabel={`Erase ${bill.resident.plainName}'s $${toDisplayAmountString(bill.amount)}?`}
          question={
            <>
              Erase{" "}
              <strong>
                {bill.resident.plainName}&rsquo;s $
                {toDisplayAmountString(bill.amount)}
              </strong>
              ?
            </>
          }
          onYes={() => {
            noCostConfirmedAtRef.current = performance.now();
            setConfirmingNoCost(false);
            bill.toggleNoCost();
          }}
          onDismiss={() => setConfirmingNoCost(false)}
          returnFocusTo={noCostRef}
        />
      )}
      {askingToRemoveCook && (
        <ConfirmBar
          key={confirmKeyRef.current}
          armMs={CONFIRM_ARM_MS}
          // No goes on the left, under the menu that was just used.
          className="confirm-bar-left"
          ariaLabel={`Remove ${bill.resident.plainName} as a cook?`}
          question={
            <>
              Remove <strong>{bill.resident.plainName}</strong> as a cook?
              <span className="confirm-bar-note">
                After this page updates, only an admin can add{" "}
                {bill.resident.plainName} back.
              </span>
            </>
          }
          onYes={() => {
            setPickToConfirm(null);
            bill.setResident(pickToConfirm);
          }}
          onDismiss={() => setPickToConfirm(null)}
          returnFocusTo={cookSelectRef}
        />
      )}
    </div>
  );
});

// CSS selector for each focusable control in a BillEdit row, so
// CooksBox can restore focus after loadMealAgain() replaces every row.
const COOK_CONTROL_SELECTORS = {
  select: "select",
  text: 'input[type="text"]',
  checkbox: 'input[type="checkbox"]',
};

function cookControlKind(target) {
  if (target.tagName === "SELECT") return "select";
  if (target.tagName === "INPUT" && target.type === "checkbox") {
    return "checkbox";
  }
  if (target.tagName === "INPUT" && target.type === "text") return "text";
  return null;
}

// When the page is hidden or closed, the rows that wait to save are
// sent at once: helpers/send_bills_on_page_close.ts, which index.jsx
// starts for every page (#150).
const CooksBox = observer(() => {
  const store = useStore();
  const rowsRef = useRef(null);
  const focusedControlRef = useRef(null);
  const lastReloadCountRef = useRef(store.mealReloadCount);

  const rememberFocusedControl = (e) => {
    const kind = cookControlKind(e.target);
    if (!kind) return;
    const rows = Array.from(rowsRef.current.children);
    const rowIndex = rows.findIndex((row) => row.contains(e.target));
    const bill = Array.from(store.bills.values())[rowIndex];
    focusedControlRef.current = {
      mealId: store.meal.id,
      cookId: bill.loadedCookId ?? (bill.resident_id || null),
      rowIndex,
      kind,
    };
  };

  const clearFocusedControl = (e) => {
    if (store.mealLoading) return;
    if (!rowsRef.current.contains(e.relatedTarget)) {
      focusedControlRef.current = null;
    }
  };

  // While a failed-save reload runs, disabling the cook row has already
  // moved focus to body. Clear the remembered control if the person
  // moves focus to another control on purpose before the reload finishes.
  useEffect(() => {
    const onDocumentFocusIn = (e) => {
      if (focusedControlRef.current && !rowsRef.current.contains(e.target)) {
        focusedControlRef.current = null;
      }
    };
    document.addEventListener("focusin", onDocumentFocusIn, true);
    return () => {
      document.removeEventListener("focusin", onDocumentFocusIn, true);
    };
  }, []);

  useEffect(() => {
    if (store.mealLoading) return;
    if (store.mealReloadCount === lastReloadCountRef.current) return;
    lastReloadCountRef.current = store.mealReloadCount;
    const saved = focusedControlRef.current;
    focusedControlRef.current = null;
    if (
      !saved ||
      store.meal?.id !== saved.mealId ||
      document.activeElement !== document.body
    ) {
      return;
    }
    const bills = Array.from(store.bills.values());
    const targetIndex =
      saved.cookId === null
        ? bills[saved.rowIndex]?.loadedCookId === null
          ? saved.rowIndex
          : -1
        : bills.findIndex((bill) => bill.loadedCookId === saved.cookId);
    if (targetIndex < 0) return;
    const target = rowsRef.current.children[targetIndex]?.querySelector(
      COOK_CONTROL_SELECTORS[saved.kind],
    );
    if (target && !target.disabled) {
      target.focus();
    }
  }, [store.mealLoading, store.mealReloadCount, store.meal, store.bills]);

  return (
    <div className="offwhite button-border-radius" style={styles.main}>
      <div className="flex space-between title">
        <h2>Cooks</h2>
      </div>
      <div
        ref={rowsRef}
        onFocus={rememberFocusedControl}
        onBlur={clearFocusedControl}
      >
        {Array.from(store.bills.values()).map((bill) => (
          <BillEdit key={bill.id} bill={bill} />
        ))}
      </div>
    </div>
  );
});

export default CooksBox;
