import findTabbableDescendants from "react-modal/lib/helpers/tabbable";

// While any react-modal dialog is open, this file keeps keyboard focus
// and the focus ring working across browsers:
//
// 1. Page-wide focus recovery (#148, #152, #326). react-modal listens
//    for Escape only on the dialog itself. When the focused element
//    anywhere on the page (inside the dialog, or a message or banner
//    outside #root) is removed or turned disabled, focus moves to
//    <body>. Put it on the topmost open dialog so Escape still closes
//    it.
// 2. Keyboard focus ring in dialogs (#327). In desktop Safari,
//    react-modal moves focus by script on Tab and Shift+Tab inside a
//    dialog (scopeTab.js), and WebKit leaves :focus-visible false on
//    buttons and checkboxes after a mouse click. Mark the open dialog
//    that holds the focused control with data-keyboard-focus only when
//    a key press actually moves focus to a control inside that dialog,
//    and clear that mark on any pointer press (components.css draws the
//    ring while the mark is present). A key press that leaves focus
//    where it was sets no mark.
// 3. Forward Tab from the dialog itself (#328). react-modal's scopeTab
//    returns without moving focus when forward Tab is pressed on the
//    dialog element itself. Move focus to the first tabbable control
//    (using react-modal's own tabbable.js list) and stop the event so
//    scopeTab does not run on the same press and move to the second
//    control.
//
// Every <Modal> passes this function as its contentRef:
//
//   <Modal contentRef={watchDialogFocus} ...>
const DATA_KEYBOARD_FOCUS = "data-keyboard-focus";

const FOCUS_MOVING_KEYS = new Set([
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Enter",
  " ",
  "Escape",
]);

const openDialogs: HTMLElement[] = [];
let observer: MutationObserver | null = null;
let movingFocus = false;
let leaveTimer: number | null = null;
let keyboardFocusPending = false;
let keyboardFocusTimer: number | null = null;

function clearKeyboardFocusPending(): void {
  keyboardFocusPending = false;
  if (keyboardFocusTimer !== null) {
    window.clearTimeout(keyboardFocusTimer);
    keyboardFocusTimer = null;
  }
}

// Keep the flag true until a 0 ms timer runs. That is after the browser
// has handled the key press and after React's effects for it have run, so
// a focus move made in a React effect (such as arrow keys inside the Day
// picker) still marks the dialog when focusin fires.
function armKeyboardFocus(): void {
  keyboardFocusPending = true;
  if (keyboardFocusTimer !== null) {
    window.clearTimeout(keyboardFocusTimer);
  }
  keyboardFocusTimer = window.setTimeout(() => {
    keyboardFocusTimer = null;
    keyboardFocusPending = false;
  }, 0);
}

function stopWatching(): void {
  observer!.disconnect();
  observer = null;
  if (leaveTimer !== null) {
    window.clearTimeout(leaveTimer);
    leaveTimer = null;
  }
  clearKeyboardFocusPending();
  movingFocus = false;
  document.removeEventListener("blur", onLeave, true);
  document.removeEventListener("focusout", onLeave, true);
  document.removeEventListener("focusin", onFocusIn, true);
  document.removeEventListener("keydown", onKeyDown, true);
  document.removeEventListener("keyup", onKeyUp, true);
  document.removeEventListener("pointerdown", onPointerDown, true);
  document.removeEventListener("mousedown", onPointerDown, true);
}

function pruneOpenDialogs(): void {
  for (let i = openDialogs.length - 1; i >= 0; i -= 1) {
    if (!openDialogs[i].isConnected) {
      openDialogs.splice(i, 1);
    }
  }
  if (openDialogs.length === 0 && observer !== null) {
    stopWatching();
  }
}

function topDialog(): HTMLElement | null {
  pruneOpenDialogs();
  return openDialogs.length > 0 ? openDialogs[openDialogs.length - 1] : null;
}

function refocusTopDialog(): void {
  if (document.activeElement !== document.body) return;
  const top = topDialog();
  if (top !== null) {
    top.focus({ preventScroll: true });
  }
}

// Listen to blur and focusout in the capture phase so movingFocus is
// set before a blur handler can change the page. While focus moves to
// relatedTarget, <body> briefly has focus, so the MutationObserver must
// wait instead of moving focus to the dialog. Clear movingFocus on
// focusin, and also when the timer runs so the flag cannot stay true
// if a focusout is never followed by focusin. Chrome and WebKit send
// focusout with no relatedTarget when a focused control is disabled;
// wait until the current event finishes for that move too.
function onLeave(event: FocusEvent): void {
  if (event.relatedTarget) {
    movingFocus = true;
  }
  if (leaveTimer !== null) {
    window.clearTimeout(leaveTimer);
  }
  leaveTimer = window.setTimeout(() => {
    leaveTimer = null;
    // Clear the flag here too so a focusout with no following focusin
    // cannot leave MutationObserver blocked later.
    movingFocus = false;
    refocusTopDialog();
  }, 0);
}

function onFocusIn(): void {
  movingFocus = false;
  if (!keyboardFocusPending) return;
  pruneOpenDialogs();
  const active = document.activeElement;
  for (let i = openDialogs.length - 1; i >= 0; i -= 1) {
    const dialog = openDialogs[i];
    if (dialog.contains(active)) {
      if (active !== dialog) {
        dialog.setAttribute(DATA_KEYBOARD_FOCUS, "true");
      }
      return;
    }
  }
}

function onPointerDown(): void {
  clearKeyboardFocusPending();
  pruneOpenDialogs();
  for (const dialog of openDialogs) {
    dialog.removeAttribute(DATA_KEYBOARD_FOCUS);
  }
}

// Pressing Space on a button activates click on keyup, so set the flag
// there too when Space opens a child dialog whose button uses autoFocus.
function onKeyUp(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey) return;
  if (event.key === " ") {
    armKeyboardFocus();
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey) return;
  if (!FOCUS_MOVING_KEYS.has(event.key)) return;
  const top = topDialog();
  if (top === null) return;

  armKeyboardFocus();

  if (
    event.key === "Tab" &&
    !event.shiftKey &&
    document.activeElement === top
  ) {
    event.preventDefault();
    event.stopPropagation();
    const first = findTabbableDescendants(top)[0];
    if (first) {
      first.focus();
    }
  }
}

function startWatching(): void {
  if (observer !== null) return;
  document.addEventListener("blur", onLeave, true);
  document.addEventListener("focusout", onLeave, true);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("keyup", onKeyUp, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("mousedown", onPointerDown, true);
  // WebKit sends no event when the focused element is removed, so watch
  // childList changes on the page while a dialog is open. Return on
  // line 1 when focus is not on <body> so normal page updates do almost
  // no work.
  observer = new MutationObserver(() => {
    if (document.activeElement !== document.body) return;
    if (!movingFocus) {
      refocusTopDialog();
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });
}

// react-modal calls this with the dialog element on open and with null
// on close, without naming which dialog closed. Track every connected
// dialog and stop watching once none are left. React detaches refs
// right before removing DOM nodes, so also remove closed dialogs from
// the list in a microtask when null arrives while a dialog is still
// connected.
export default function watchDialogFocus(dialog: HTMLElement | null): void {
  pruneOpenDialogs();
  if (!dialog) {
    if (openDialogs.length > 0) {
      Promise.resolve().then(pruneOpenDialogs);
    }
    return;
  }
  if (!openDialogs.includes(dialog)) {
    openDialogs.push(dialog);
  }
  startWatching();
  // When Enter or Space opens a child dialog whose button uses
  // autoFocus, React focuses the child button before attaching the
  // parent dialog's contentRef. Mark the dialog if a key press just
  // moved focus inside it.
  if (
    keyboardFocusPending &&
    document.activeElement !== dialog &&
    dialog.contains(document.activeElement)
  ) {
    dialog.setAttribute(DATA_KEYBOARD_FOCUS, "true");
  }
}
