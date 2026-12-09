import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { vitestWaitFor } from "./wait_for.js";
import watchDialogFocus from "../../../app/frontend/src/helpers/watch_dialog_focus";

// react-modal listens for Escape only on the dialog itself, so Escape
// closes a dialog only while focus is inside it. Focus moves to the
// page's <body> when the element that has it is removed, and in Chrome
// also when it is disabled (#148, #152). The watcher puts focus back
// on the dialog then.
describe("watchDialogFocus", () => {
  let dialog;
  let field;
  let button;

  beforeEach(() => {
    dialog = document.createElement("div");
    dialog.tabIndex = -1;
    field = document.createElement("input");
    button = document.createElement("button");
    dialog.append(field, button);
    document.body.append(dialog);
    watchDialogFocus(dialog);
  });

  afterEach(() => {
    vi.useRealTimers();
    dialog.remove();
  });

  // Chrome takes focus off a control that turns disabled, and the event
  // it sends is the same as for a blur.
  it("puts focus back on the dialog when a control loses it to the page", async () => {
    field.focus();

    field.blur();
    expect(document.body).toHaveFocus();

    await vitestWaitFor(() => expect(dialog).toHaveFocus());
  });

  // WebKit, like jsdom, sends no event when the element that has focus
  // is removed.
  it("puts focus back on the dialog when the control that had it is removed", async () => {
    button.focus();

    button.remove();
    expect(document.body).toHaveFocus();

    await vitestWaitFor(() => expect(dialog).toHaveFocus());
  });

  // While focusout runs, <body> has focus even when focus is moving to
  // another element, so the check waits until the move is done.
  it("leaves focus on the control it moved to", () => {
    vi.useFakeTimers();
    field.focus();

    button.focus();
    vi.runAllTimers();

    expect(button).toHaveFocus();
  });

  // A blur handler that adds or removes elements inside the dialog runs
  // while activeElement is briefly <body> before the browser finishes
  // moving focus to relatedTarget. MutationObserver must not hijack that
  // move, and after focus arrives, removing the focused control must
  // still return focus to the dialog right away.
  it("does not hijack a focus move when a blur handler mutates dialog children", async () => {
    const popup = document.createElement("div");
    dialog.append(popup);
    const dialogFocusSpy = vi.spyOn(dialog, "focus");
    field.focus();

    field.addEventListener("focusout", () => {
      popup.remove();
    });
    field.blur();
    field.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: button }),
    );
    await Promise.resolve();
    expect(dialogFocusSpy).not.toHaveBeenCalled();

    button.focus();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(button).toHaveFocus();
    expect(dialogFocusSpy).not.toHaveBeenCalled();

    // After focus arrives at button, removing button still refocuses
    // the dialog immediately in the MutationObserver microtask.
    button.remove();
    await Promise.resolve();
    expect(dialog).toHaveFocus();
  });

  // When focus moves from the dialog to an element outside it, no
  // focusin event reaches the dialog. The timer must still clear the
  // moving-focus flag, or the MutationObserver stays turned off forever.
  it("clears the moving-focus flag in the timer when focus leaves the dialog", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      field.focus();
      field.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }),
      );
      outside.focus();
      await new Promise((resolve) => setTimeout(resolve, 0));

      outside.remove();
      expect(document.body).toHaveFocus();

      const marker = document.createElement("span");
      dialog.append(marker);
      marker.remove();
      await Promise.resolve();

      expect(dialog).toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  // react-modal calls it with null when the dialog closes.
  it("does nothing when the dialog closes", () => {
    expect(() => watchDialogFocus(null)).not.toThrow();
  });
});
