import { useCallback, useEffect, useRef } from "react";
import { flushSync } from "react-dom";

// How long a confirm bar that is given armMs={CONFIRM_ARM_MS} waits before
// Yes takes a press (a bar with no armMs does not wait), how long a cook
// row's No cost switch ignores another press after Yes on "Erase ...?",
// and how long Open / Close Meal or Cancel / Restore ignores a press after
// its confirm bar closes by itself and moves focus to the button
// (docs/challenges/0032-everyone-can-use-it.md, History, 2026-12-11).
export const CONFIRM_ARM_MS = 400;

// A yes/no bar for actions that deserve a pause before they happen.
// The popup contract on this shared screen: the question does the
// talking, and the only answers are Yes and No. No is the filled
// button at the far right — under the control that was just tapped, so
// a stray second tap lands on No — and it takes focus, so Enter is a
// No. Escape and a click anywhere else are also a No. Only a
// deliberate click on the red Yes proceeds. For a control on the left
// of its row, className "confirm-bar-left" puts a wide No on the left
// instead, under that control (styles.css).
//
// armMs guards a destructive Yes: clicks bounce off until the bar has
// been on screen that long, so the second tap of an accidental
// double-tap cannot confirm. Anyone who reads the question never
// notices the delay.
const ConfirmBar = ({
  question,
  ariaLabel,
  onYes,
  onDismiss,
  returnFocusTo,
  barRef: externalBarRef,
  armMs = 0,
  className = "",
}) => {
  // performance.now(), not Date.now(): arming measures elapsed
  // time, and the wall clock can jump (NTP, a frozen test clock).
  const openedAtRef = useRef(performance.now());
  const ownBarRef = useRef(null);
  const barRef = externalBarRef || ownBarRef;
  const noButtonRef = useRef(null);

  useEffect(() => {
    noButtonRef.current.focus();
  }, []);

  // In WebKit on Linux, a click on a <label> sends a click to its
  // checkbox first. That click opens this bar, and No gets the focus.
  // Then, before the click event ends, the browser moves the focus to
  // the checkbox. So check again in the next task, and move the focus
  // back to No if the control that opened the bar has it. A
  // MessageChannel message arrives after the click event, and a test
  // that pauses the clock does not delay it.
  //
  // This effect is apart from the one above on purpose: if a caller
  // gave a new returnFocusTo object at a later render, this one would
  // run again, and the one above must not.
  useEffect(() => {
    if (!returnFocusTo?.current) return undefined;
    let active = true;
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      if (active && document.activeElement === returnFocusTo.current) {
        noButtonRef.current?.focus();
      }
    };
    channel.port2.postMessage(null);
    return () => {
      active = false;
      channel.port1.onmessage = null;
      channel.port1.close();
      channel.port2.close();
    };
  }, [returnFocusTo]);

  // Return focus to the control that opened the bar when No is clicked
  // or activated. Do not check document.activeElement here: WebKit
  // blurs the No button to body on mousedown before click fires.
  const dismissNo = useCallback(() => {
    onDismiss();
    if (returnFocusTo?.current) {
      returnFocusTo.current.focus();
    }
  }, [onDismiss, returnFocusTo]);

  // Return focus on Escape while focus is inside the bar or on body
  // (nowhere), so pressing Escape after focus moved to another control
  // leaves it on that control.
  const dismissEscape = useCallback(() => {
    const active = document.activeElement;
    const shouldReturnFocus =
      barRef.current.contains(active) || active === document.body;
    onDismiss();
    if (shouldReturnFocus && returnFocusTo?.current) {
      returnFocusTo.current.focus();
    }
  }, [onDismiss, returnFocusTo, barRef]);

  useEffect(() => {
    const onMouseDown = (e) => {
      if (barRef.current && !barRef.current.contains(e.target)) {
        onDismiss();
      }
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        dismissEscape();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onDismiss, dismissEscape, barRef]);

  return (
    <div
      className={`confirm-bar ${className}`.trim()}
      ref={barRef}
      role="alertdialog"
      aria-label={ariaLabel}
      // Keep focus where it was when a click inside the bar does not
      // close it (the question text, or Yes during armMs).
      onMouseDown={(e) => e.preventDefault()}
    >
      <span className="confirm-bar-question">{question}</span>
      <span className="confirm-bar-buttons">
        <button
          type="button"
          className="button button-danger"
          onClick={() => {
            if (performance.now() - openedAtRef.current < armMs) return;
            // Write the state and store changes from onYes to the DOM
            // before focusing the opener, so aria-disabled="true" and
            // updated control values are already on the element when
            // focusin fires for a screen reader.
            flushSync(() => {
              onYes();
            });
            if (returnFocusTo?.current) {
              returnFocusTo.current.focus();
            }
          }}
        >
          Yes
        </button>
        <button
          type="button"
          className="button confirm-bar-no"
          ref={noButtonRef}
          onClick={dismissNo}
        >
          No
        </button>
      </span>
    </div>
  );
};

export default ConfirmBar;
