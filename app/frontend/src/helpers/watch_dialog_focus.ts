// react-modal listens for Escape only on the dialog itself, so Escape
// closes a dialog only while focus is inside it. Focus moves to the
// page's <body> when the element that has it is removed, and in Chrome
// also when it is disabled. A form disables its buttons while its
// request is out, the ✕ of a message is removed when it is clicked, and
// the day picker is removed after a pick. After any of these, Escape
// did nothing (#148 for the calendar's forms, #152 for the password
// reset form). So when focus is on <body>, it goes back to the dialog
// itself, the element react-modal focuses when the dialog opens.
//
// A dialog uses it as its contentRef:
//
//   <Modal contentRef={watchDialogFocus} ...>
function refocusDialog(dialog: HTMLElement): void {
  if (document.activeElement === document.body) {
    dialog.focus({ preventScroll: true });
  }
}

// react-modal calls this with the dialog's element when the dialog
// opens, and with null when it closes. When the dialog closes, the
// element is removed, and the listeners and the observer are freed with
// it, so they need no cleanup.
export default function watchDialogFocus(dialog: HTMLElement | null): void {
  if (!dialog) return;
  const target = dialog;
  let movingFocus = false;

  // Listen to blur and focusout in the capture phase so movingFocus is
  // set before either a native blur listener or React's onBlur
  // (focusout) can add or remove elements inside the dialog. While a
  // focus move to relatedTarget is under way, <body> briefly has focus,
  // so the MutationObserver below must wait instead of moving focus to
  // the dialog. Clear movingFocus when focusin reaches the dialog, and
  // also in the timer in case focus moved outside the dialog so no
  // focusin arrives. Chrome also sends focusout (with no relatedTarget)
  // when the focused control is disabled or removed; wait one turn for
  // that move to finish too.
  function onLeave(event: FocusEvent): void {
    if (event.relatedTarget) {
      movingFocus = true;
    }
    setTimeout(() => {
      movingFocus = false;
      refocusDialog(target);
    }, 0);
  }
  target.addEventListener("blur", onLeave, true);
  target.addEventListener("focusout", onLeave, true);
  target.addEventListener(
    "focusin",
    function () {
      movingFocus = false;
    },
    true,
  );
  // WebKit sends no event when the element that has focus is removed,
  // so every removal inside the dialog is checked too. Skip while a
  // focus move to another element is under way.
  new MutationObserver(() => {
    if (!movingFocus) {
      refocusDialog(target);
    }
  }).observe(target, {
    childList: true,
    subtree: true,
  });
}
