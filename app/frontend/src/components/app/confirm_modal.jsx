import { useEffect, useId, useRef } from "react";
import Modal from "react-modal";
import watchDialogFocus from "../../helpers/watch_dialog_focus";

Modal.setAppElement("#root");

// The yes/no dialog for actions that deserve a pause before they
// happen. Follows the same popup contract as confirm_bar.jsx: the
// question does the talking, the safe answer (onCancel) takes focus so
// Enter is a no, and Escape or a click outside the dialog is also a
// no.
//
// armMs guards the confirm button: clicks bounce off until the dialog
// has been open that long, so the second tap of an accidental
// double-tap cannot confirm. Anyone who reads the question never
// notices the delay.
function ConfirmModal({
  isOpen,
  message,
  onCancel,
  onConfirm,
  cancelLabel,
  confirmLabel,
  armMs = 0,
}) {
  const openedAtRef = useRef(0);
  const messageId = useId();

  // Who had focus when the dialog opened. On close, focus returns there
  // so a keyboard user is back where they were (react-modal's own
  // focus return is coupled to shouldFocusAfterRender, which is off
  // below). If that element is gone, disabled, or document.body when
  // the dialog closes, focus goes to a dialog still open underneath so
  // Escape still reaches it (#148).
  const restoreFocusRef = useRef(null);

  useEffect(
    function () {
      if (isOpen) {
        // performance.now(), not Date.now(): arming measures elapsed
        // time, and the wall clock can jump (NTP, a frozen test
        // clock).
        openedAtRef.current = performance.now();
        restoreFocusRef.current = document.activeElement;
      } else if (restoreFocusRef.current) {
        const opener = restoreFocusRef.current;
        restoreFocusRef.current = null;
        opener.focus();
        // An opener that was removed, is disabled (such as a confirmed
        // Delete button), or is document.body cannot take focus back.
        // Put focus on the opener's dialog, or on the last other dialog
        // still open underneath, so Escape still reaches it (#148).
        // Skip this confirm dialog if it is still in the document while
        // closing. Outside a dialog, focus stays where the browser put
        // it.
        if (document.activeElement !== opener || opener === document.body) {
          const fallbackDialog =
            (opener.isConnected && opener.closest('[role="dialog"]')) ||
            [...document.querySelectorAll('[role="dialog"]')]
              .filter(
                (dialog) =>
                  dialog.getAttribute("aria-labelledby") !== messageId,
              )
              .at(-1);
          fallbackDialog?.focus();
        }
      }
    },
    [isOpen, messageId],
  );

  function handleConfirmClick() {
    if (performance.now() - openedAtRef.current < armMs) return;
    onConfirm();
  }

  return (
    <Modal
      isOpen={isOpen}
      onRequestClose={onCancel}
      contentRef={watchDialogFocus}
      // react-modal would focus the dialog itself; the autoFocus on
      // the cancel button places it on the safe answer instead, so
      // Enter is a no. The button mounts only when the dialog opens,
      // so autoFocus fires on every open.
      shouldFocusAfterRender={false}
      aria={{ labelledby: messageId }}
      data={{ confirm: "true" }}
      // Stop every keydown from reaching an enclosing Modal through React's
      // tree (such as an edit form's Delete question). react-modal stops
      // Escape but not Tab, so without this, Tab in a nested confirm dialog
      // runs the outer dialog's scopeTab too and moves focus behind the
      // confirm dialog (#335).
      contentElement={(props, children) => (
        <div
          {...props}
          onKeyDown={(e) => {
            props.onKeyDown(e);
            e.stopPropagation();
          }}
        >
          {children}
        </div>
      )}
      style={{
        overlay: { zIndex: 10001 },
        content: {
          top: "50%",
          left: "50%",
          right: "auto",
          bottom: "auto",
          marginRight: "-50%",
          transform: "translate(-50%, -50%)",
          // 24rem, but never wider than the screen minus a margin —
          // 24rem alone is 384px, wider than the smallest phones.
          // Cap height against the overlay (100%, not 100vh) so
          // react-modal's overflow: auto scrolls when a short window or
          // enlarged text makes the question taller than the visible
          // screen (#332). In iPhone Safari, 100vh is the toolbar-hidden
          // height, while the fixed inset: 0 overlay matches the visible
          // height.
          maxWidth: "min(24rem, calc(100vw - 2rem))",
          maxHeight: "calc(100% - 1rem)",
          padding: "1.5rem",
        },
      }}
    >
      <p
        id={messageId}
        style={{ marginTop: 0, marginBottom: "1.5rem", fontSize: "1rem" }}
      >
        {message}
      </p>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "0.75rem",
          justifyContent: "flex-end",
        }}
      >
        <button
          type="button"
          className="button-light"
          autoFocus
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className="button-warning"
          onClick={handleConfirmClick}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export default ConfirmModal;
