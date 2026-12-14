import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { observer } from "mobx-react-lite";
import { useStore } from "../../helpers/store_context";
import {
  focusedCookRowId,
  useRemovedCookRowFocus,
  useRowConfirmFocus,
} from "../../helpers/cooks_focus";
import ConfirmBar, { CONFIRM_ARM_MS } from "../confirm_bar";
import {
  amountMeantBy,
  isZeroAmountString,
  sameAmount,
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

// Keys that open a native <select> or change its chosen option. Blocked while
// the menu is locked or inside the 400 ms confirm-close guard:
// - single characters (Space opens the menu; letters/digits change selection),
// - Enter, ArrowDown/Up/Left/Right, Home, End, PageUp, PageDown (no modifiers),
// - Alt+ArrowDown and Alt+ArrowUp (open the menu on Windows/Linux),
// - plain F4 with no modifier held (opens the menu on Windows/Linux).
// Tab, Shift+Tab, Escape, Command/Control shortcuts, Alt+F4, Alt+ArrowLeft,
// Alt+ArrowRight, Alt+Tab, and Shift+F4 stay allowed.
const BLOCKED_SELECT_KEYS = new Set([
  "Enter",
  "ArrowDown",
  "ArrowUp",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function isBlockedSelectKey(e) {
  if (e.metaKey || e.ctrlKey) return false;
  if (e.altKey) return e.key === "ArrowDown" || e.key === "ArrowUp";
  if (e.key === "F4") return !e.shiftKey;
  return e.key.length === 1 || BLOCKED_SELECT_KEYS.has(e.key);
}

// True when this row's cook, cost or No cost changed since an open question
// was opened, which would make the question's text wrong.
function rowChangedSince(bill, opened) {
  return (
    bill.resident_id !== opened.cookId ||
    !sameAmount(bill.amount, opened.amount) ||
    bill.no_cost !== opened.no_cost
  );
}

const BillEdit = observer(({ bill, rowElsRef }) => {
  const store = useStore();
  // Turning on "no cost" erases a typed cost, and on a shared screen
  // that click can come from anyone. So the switch asks first. Stores the
  // row values when opened so a reload that changes this row closes the
  // question by itself.
  const [noCostConfirm, setNoCostConfirm] = useState(null);
  // A pick in the cook menu that waits for a Yes: the menu's value and the
  // row values when opened, or null when no pick is waiting.
  const [pickToConfirm, setPickToConfirm] = useState(null);
  // The cost as typed so far, while the person is in the cost field.
  const [typing, setTyping] = useState(null);
  const confirmKeyRef = useRef(0);
  const cookSelectRef = useRef(null);
  const noCostRef = useRef(null);
  const noCostBarRef = useRef(null);
  const pickBarRef = useRef(null);

  const rowId = bill.id;
  const setRowEl = useCallback(
    (el) => {
      if (el) {
        rowElsRef.current.set(rowId, el);
      } else {
        rowElsRef.current.delete(rowId);
      }
    },
    [rowElsRef, rowId],
  );

  // Bills freeze at reconciliation, not at close — the server has
  // always allowed bill edits on a closed meal. Costs are often not
  // known until after the shopping, which is often after the close.
  // They also freeze while the dinner is cancelled (meal.frozen).
  // No meal loaded also freezes: rows must never be editable while
  // there is no meal to save them to. So does the wait before a reload
  // (finishBillsSaves): an edit then would wait 2 seconds before its
  // save, and the reload, or logout taking the token away, would lose
  // it.
  const frozen = !store.meal || store.meal.frozen || store.waitingToReload;

  // While the row's save is on its way (#150) or the meal is loading again
  // after a failed bills save (loadMealAgain), the row takes no edit. Its
  // controls are read-only and aria-disabled, not disabled, so they keep
  // their focus while waiting for the server. A row locked only for its own
  // save keeps its live look and shows a spinner after one second; while
  // the meal loads, CSS dims the No cost switch and uses a not-allowed cursor.
  const locked = bill.saving || store.mealLoading;

  // A question stays open across a reload that does not change this row.
  // When the row freezes, locks, or changes its cook, cost or No cost,
  // the question closes by itself for good so it cannot come back later
  // about a row that changed under it.
  const askingNoCost =
    noCostConfirm !== null &&
    !frozen &&
    !locked &&
    !rowChangedSince(bill, noCostConfirm);
  const noCostClosedByItself = noCostConfirm !== null && !askingNoCost;

  const pickedCookInAnotherRow =
    pickToConfirm !== null &&
    pickToConfirm.value !== "" &&
    Array.from(store.bills.values()).some(
      (other) =>
        other !== bill && other.resident_id === Number(pickToConfirm.value),
    );
  const askingToRemoveCook =
    pickToConfirm !== null &&
    !frozen &&
    !locked &&
    !rowChangedSince(bill, pickToConfirm) &&
    !pickedCookInAnotherRow &&
    pickRemovesBillOnlyAdminCanAddBack(bill);
  const pickClosedByItself = pickToConfirm !== null && !askingToRemoveCook;

  useEffect(() => {
    if (noCostClosedByItself) setNoCostConfirm(null);
  }, [noCostClosedByItself]);

  useEffect(() => {
    if (pickClosedByItself) setPickToConfirm(null);
  }, [pickClosedByItself]);

  useLayoutEffect(() => {
    if (bill.no_cost) setTyping(null);
  }, [bill.no_cost]);

  const noCostFocus = useRowConfirmFocus(noCostRef, noCostBarRef, {
    barOpen: askingNoCost,
    barClosedByItself: noCostClosedByItself,
    canFocusOpener: !frozen,
  });
  const cookSelectFocus = useRowConfirmFocus(cookSelectRef, pickBarRef, {
    barOpen: askingToRemoveCook,
    barClosedByItself: pickClosedByItself,
    canFocusOpener: !frozen,
  });

  // The cost as typed so far. "7." and ".7" are on the way to a cost,
  // and the field must keep them on screen while the bill holds what
  // they mean ("7", "0.7"). Comparing by value keeps "30" while a reload
  // formats the stored cost to "30.00" so continued typing of ".50" is
  // not rejected, while a live update to a different cost or to No cost
  // shows through.
  const meantByTyping = typing === null ? null : amountMeantBy(typing);
  const costShown =
    meantByTyping !== null && sameAmount(meantByTyping, bill.amount)
      ? typing
      : bill.amount;

  return (
    <div ref={setRowEl} className="confirm-bar-anchor">
      <div className="input-group">
        <select
          ref={cookSelectRef}
          value={bill.resident_id}
          onMouseDown={(e) => {
            if (locked || cookSelectFocus.isGuarded()) e.preventDefault();
          }}
          onKeyDown={(e) => {
            if (
              (locked || cookSelectFocus.isGuarded()) &&
              isBlockedSelectKey(e)
            ) {
              e.preventDefault();
            }
          }}
          onChange={(e) => {
            // The menu's value comes from the row, so a pick that is not
            // taken shows the row's cook again.
            if (locked || cookSelectFocus.isGuarded()) return;
            // Every pick closes the no-cost question. A keyboard can reach
            // this menu while that question is open, with no click to
            // close it, and the question names the row's cook: after a
            // pick it would name another cook, or no cook at all.
            setNoCostConfirm(null);
            // The menu keeps showing the row's cook until the Yes, because
            // its value comes from the row.
            if (pickRemovesBillOnlyAdminCanAddBack(bill)) {
              confirmKeyRef.current += 1;
              setPickToConfirm({
                value: e.target.value,
                cookId: bill.resident_id,
                amount: bill.amount,
                no_cost: bill.no_cost,
              });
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
              // Locked rows (saving or reloading) take no edits. Put the
              // shown cost back in the DOM if anything fired onChange anyway.
              if (locked) {
                e.target.value = costShown;
                return;
              }
              // Typing a cost closes the no-cost question, for the same
              // reason a pick in the menu does: the question names the
              // row's cost.
              setNoCostConfirm(null);
              // A key that no more typing could turn into a cost does
              // not take effect. Either way the store is unchanged, so React
              // skips the re-render — put the shown cost back in the DOM by hand.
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
            // The store refuses restartBillRowWait while the meal loads.
            onFocus={() => store.restartBillRowWait(bill)}
            // Leaving the cost box, or pressing Enter in it, saves the
            // row at once. Otherwise the row saves 2 seconds after its
            // last edit (data_store_bills.ts). Leaving always drops local
            // half-typed text and gives the amount its normal display form,
            // even while locked; the store refuses saveBillRowNow while
            // the meal loads, and a saving row has no wait and nothing unsent.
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
            // never be sent, and the next load of the meal would clear it
            // (#145).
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
              if (locked || noCostFocus.isGuarded()) return;
              // Turning no cost on erases a typed cost — that needs a
              // Yes first. Turning it off, or on with nothing typed,
              // destroys nothing and flips right away.
              if (!bill.no_cost && !isZeroAmountString(bill.amount)) {
                confirmKeyRef.current += 1;
                setPickToConfirm(null);
                setNoCostConfirm({
                  cookId: bill.resident_id,
                  amount: bill.amount,
                  no_cost: bill.no_cost,
                });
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
          barRef={noCostBarRef}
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
            noCostFocus.markGuarded();
            setNoCostConfirm(null);
            bill.toggleNoCost();
          }}
          onDismiss={() => setNoCostConfirm(null)}
          returnFocusTo={noCostRef}
        />
      )}
      {askingToRemoveCook && (
        <ConfirmBar
          key={confirmKeyRef.current}
          barRef={pickBarRef}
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
            const nextValue = pickToConfirm.value;
            setPickToConfirm(null);
            bill.setResident(nextValue);
          }}
          onDismiss={() => setPickToConfirm(null)}
          returnFocusTo={cookSelectRef}
        />
      )}
    </div>
  );
});

// When the page is hidden or closed, the rows that hold an unsent edit are
// sent at once: helpers/send_bills_on_page_close.ts, which index.jsx
// starts for every page (#150).
const CooksBox = observer(() => {
  const store = useStore();
  const headingRef = useRef(null);
  const rowElsRef = useRef(new Map());
  const bills = Array.from(store.bills.values());
  const mealId = store.meal?.id ?? null;

  useLayoutEffect(() => {
    const reader = () => focusedCookRowId(rowElsRef.current);
    store.setFocusedCookRowReader(reader);
    return () => {
      // Clear only when the store still holds this CooksBox's reader, so
      // unmounting an older CooksBox does not remove a newer one's reader.
      if (store.readFocusedCookRowId === reader) {
        store.setFocusedCookRowReader(null);
      }
    };
  }, [store]);

  useRemovedCookRowFocus(
    headingRef,
    rowElsRef,
    mealId,
    bills.map((bill) => ({
      id: bill.id,
      cook: bill.resident
        ? { id: bill.resident.id, name: bill.resident.plainName }
        : null,
    })),
  );

  return (
    <div
      className="offwhite button-border-radius"
      style={styles.main}
      data-meal-loading={store.mealLoading}
    >
      <div className="flex space-between title">
        <h2 ref={headingRef} tabIndex={-1} data-cooks-heading="true">
          Cooks
        </h2>
      </div>
      <div>
        {bills.map((bill) => (
          <BillEdit key={bill.id} bill={bill} rowElsRef={rowElsRef} />
        ))}
      </div>
    </div>
  );
});

export default CooksBox;
