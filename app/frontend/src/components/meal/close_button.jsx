import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { useStore } from "../../helpers/store_context";
import { useMealButtonFocus } from "../../helpers/meal_status_focus";
import ConfirmBar from "../confirm_bar";

const CloseButton = observer(() => {
  const store = useStore();
  const [confirming, setConfirming] = useState(false);
  const buttonRef = useRef(null);
  const barRef = useRef(null);
  const meal = store.meal;

  const buttonClass = () => {
    if (store.mealLoading) {
      return "button-dark button-loader";
    }
    return meal && meal.closed ? "button-danger" : "button-success";
  };

  // Closing with a cook's cost still blank is allowed — costs are
  // often not known until after the shopping — but it needs a Yes:
  // the cook asserts "I know it's blank, I'll enter it later" instead
  // of parking a fake $1 to get past a gate.
  const missing = store.cooksMissingCost;
  const frozen = Boolean(meal && meal.frozen);
  const needsConfirm = Boolean(
    meal && !meal.closed && !frozen && missing.length > 0,
  );
  const showingBar = confirming && needsConfirm;

  // Set confirming back to false when the meal closes, freezes, or no longer
  // has blank costs, so an old question cannot come back if the meal is
  // later unfrozen.
  useEffect(() => {
    if (confirming && !needsConfirm) {
      setConfirming(false);
    }
  }, [confirming, needsConfirm]);

  // Pass null while store.meal is an unloaded placeholder (date === null),
  // so switching to a frozen meal never looks like a loaded meal freezing
  // while this button has focus.
  const isSelfCloseGuarded = useMealButtonFocus(buttonRef, barRef, {
    mealId: meal && meal.date !== null ? meal.id : null,
    unavailable: frozen,
    barOpen: showingBar,
    barClosedByItself: confirming && !needsConfirm,
  });

  const questionText =
    missing.length === 1
      ? `${missing[0]} hasn't entered a cost yet. Close the meal anyway?`
      : "Some cooks haven't entered a cost yet. Close the meal anyway?";

  const waiting = store.closedPending;

  return (
    <>
      <button
        ref={buttonRef}
        onClick={() => {
          if (waiting || isSelfCloseGuarded()) return;
          if (needsConfirm) {
            setConfirming(true);
            return;
          }
          store.toggleClosed();
        }}
        className={buttonClass()}
        // Keep the button focusable while a close save waits so keyboard
        // focus stays on it instead of moving to body. Only frozen meals
        // use disabled.
        disabled={frozen}
        aria-disabled={waiting || undefined}
      >
        Open / Close Meal
      </button>
      {showingBar && (
        <ConfirmBar
          barRef={barRef}
          ariaLabel={questionText}
          question={
            <>
              {missing.length === 1 ? (
                <>
                  <strong>{missing[0]}</strong> hasn&rsquo;t entered a cost yet.
                  Close the meal anyway?
                </>
              ) : (
                <>
                  Some cooks haven&rsquo;t entered a cost yet. Close the meal
                  anyway?
                </>
              )}
              <span className="confirm-bar-note">
                Costs can still be entered after the meal is closed.
              </span>
            </>
          }
          onYes={() => {
            setConfirming(false);
            store.toggleClosed();
          }}
          onDismiss={() => setConfirming(false)}
          returnFocusTo={buttonRef}
        />
      )}
    </>
  );
});

export default CloseButton;
