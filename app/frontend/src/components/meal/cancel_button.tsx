import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { useStore } from "../../helpers/store_context";
import { useMealButtonFocus } from "../../helpers/meal_status_focus";
import ConfirmBar from "../confirm_bar";

// What this uses in the DataStore.
interface CancelStore {
  // The meal on screen, or null when there is none. Its date is null
  // until its data arrives.
  readonly meal: {
    readonly id: number;
    readonly date: string | null;
    readonly reconciled: boolean;
    readonly cancelled: boolean;
  } | null;
  readonly mealLoading: boolean;
  // A Cancel or Restore is on its way.
  readonly cancelledPending: boolean;
  // A cost typed on the page is not on the server yet.
  billsPendingFor(mealId: number): boolean;
  setCancelled(mealId: number, cancelled: boolean): void;
}

// What an open question asks: Cancel or Restore, on which meal.
interface Asking {
  mealId: number;
  cancel: boolean;
}

// Cancel the dinner, or restore it (ADR 0011 rule 11). Anyone on the
// meal page can do either, each after a Yes. A settled dinner shows
// neither: it can't change any more. Neither does a meal whose data has
// not arrived yet (no date): the page does not know its state.
const CancelButton = observer(() => {
  // useStore is JavaScript, so TypeScript knows nothing of the store.
  const store = useStore() as CancelStore;
  // null when no question is open.
  const [asking, setAsking] = useState<Asking | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const meal = store.meal;
  const shown = !!meal && meal.date !== null && !meal.reconciled;
  const cancel = shown && !meal.cancelled;

  // A live update can cancel or restore the dinner, or settle it, while
  // the question is open, and the arrow keys can move the page to
  // another meal. The question is then about something that is done or
  // not on screen, so it goes away for good, and does not come back if
  // the page comes back.
  const stillAsking =
    shown &&
    asking !== null &&
    asking.mealId === meal.id &&
    asking.cancel === cancel;
  useEffect(
    function () {
      if (asking !== null && !stillAsking) setAsking(null);
    },
    [asking, stillAsking],
  );

  // Checking meal.date !== null changes nothing today, because Cancel is
  // not on the page while a meal loads. It is here so both meal buttons
  // follow the helper's rule (no meal id until the meal has loaded), and
  // so a click on Next meal still cannot move focus to the status heading
  // if this button is ever kept on the page while a meal loads.
  const isSelfCloseGuarded = useMealButtonFocus(buttonRef, barRef, {
    mealId: meal && meal.date !== null ? meal.id : null,
    unavailable: Boolean(meal && meal.reconciled),
    barOpen: stillAsking,
    barClosedByItself: asking !== null && !stillAsking,
  });

  if (!shown) {
    return null;
  }

  // A cost typed on this page is saved 2 seconds after typing stops. A
  // Cancel sent before that save would be taken, and the cost refused
  // after it. Waiting for the save lets the server see the cost first
  // and refuse the Cancel instead, with its sentence.
  //
  // Keep the button focusable with aria-disabled while any wait lasts
  // so keyboard focus stays on it instead of moving to body.
  const waiting =
    store.mealLoading ||
    store.cancelledPending ||
    (cancel && store.billsPendingFor(meal.id));

  const question = cancel ? "Cancel this dinner?" : "Restore this dinner?";

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="button-link text-secondary"
        onClick={() => {
          if (waiting || isSelfCloseGuarded()) return;
          setAsking({ mealId: meal.id, cancel });
        }}
        aria-disabled={waiting || undefined}
        aria-label={cancel ? "Cancel this dinner" : "Restore this dinner"}
      >
        {cancel ? "Cancel" : "Restore"}
      </button>
      {stillAsking && (
        <ConfirmBar
          barRef={barRef}
          ariaLabel={question}
          question={
            <>
              {question}
              <span className="confirm-bar-note">
                {cancel
                  ? "Sign-ups stay, and nobody is charged. It can be restored until it is settled."
                  : "Sign-ups, guests and costs can change again."}
              </span>
            </>
          }
          onYes={() => {
            setAsking(null);
            store.setCancelled(meal.id, cancel);
          }}
          onDismiss={() => setAsking(null)}
          returnFocusTo={buttonRef}
        />
      )}
    </>
  );
});

export default CancelButton;
