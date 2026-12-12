import fs from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { vitestWaitFor } from "./wait_for.js";
import watchDialogFocus from "../../../app/frontend/src/helpers/watch_dialog_focus";

function sourceFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(full));
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files.sort();
}

// react-modal's tabbable.js treats elements with 0x0 offset size as
// hidden, and jsdom leaves offsetWidth/offsetHeight at 0 by default.
function makeVisible(el) {
  Object.defineProperty(el, "offsetWidth", { value: 100, configurable: true });
  Object.defineProperty(el, "offsetHeight", { value: 30, configurable: true });
}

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
    watchDialogFocus(null);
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
  it("leaves a focus move alone when a blur handler changes the dialog's children", async () => {
    vi.useFakeTimers();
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
    vi.runOnlyPendingTimers();
    expect(button).toHaveFocus();
    expect(dialogFocusSpy).not.toHaveBeenCalled();

    // After focus arrives at button, removing button still refocuses
    // the dialog immediately in the MutationObserver microtask.
    button.remove();
    await Promise.resolve();
    expect(dialog).toHaveFocus();
  });

  // If a focusout names a relatedTarget but no focusin follows, the
  // leave timer must still clear movingFocus so removing the focused
  // control later returns focus to the dialog.
  it("clears movingFocus when the leave timer fires after a focusout with no focusin", async () => {
    vi.useFakeTimers();
    button.focus();
    button.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: field }),
    );
    vi.runOnlyPendingTimers();
    expect(button).toHaveFocus();

    button.remove();
    expect(document.body).toHaveFocus();
    await Promise.resolve();
    expect(dialog).toHaveFocus();
  });

  // react-modal calls it with null when the dialog closes.
  it("does nothing when the dialog closes", () => {
    expect(() => watchDialogFocus(null)).not.toThrow();
  });

  // #326: every <Modal> in app/frontend/src must pass contentRef={watchDialogFocus},
  // so a fifth dialog cannot be added without it.
  it("every <Modal> in app/frontend/src passes contentRef={watchDialogFocus}", () => {
    const srcRoot = path.resolve(
      import.meta.dirname,
      "../../../app/frontend/src",
    );
    const missing = [];
    let modalCount = 0;

    for (const file of sourceFiles(srcRoot)) {
      const code = fs.readFileSync(file, "utf8");
      if (!code.includes("react-modal")) continue;
      const ast = parse(code, {
        sourceType: "module",
        plugins: ["jsx", "typescript"],
      });
      let modalLocalName = null;
      traverse(ast, {
        ImportDeclaration(nodePath) {
          if (nodePath.node.source.value !== "react-modal") return;
          const def = nodePath.node.specifiers.find(
            (s) => s.type === "ImportDefaultSpecifier",
          );
          if (def) modalLocalName = def.local.name;
        },
      });
      if (!modalLocalName) continue;

      traverse(ast, {
        JSXOpeningElement(nodePath) {
          const name = nodePath.node.name;
          if (name.type !== "JSXIdentifier" || name.name !== modalLocalName) {
            return;
          }
          modalCount += 1;
          const contentRefAttr = nodePath.node.attributes.find(
            (attr) =>
              attr.type === "JSXAttribute" && attr.name.name === "contentRef",
          );
          const hasWatcher =
            contentRefAttr &&
            contentRefAttr.value &&
            contentRefAttr.value.type === "JSXExpressionContainer" &&
            contentRefAttr.value.expression.type === "Identifier" &&
            contentRefAttr.value.expression.name === "watchDialogFocus";
          if (!hasWatcher) {
            const rel = path.relative(srcRoot, file);
            missing.push(`${rel}:${nodePath.node.loc.start.line}`);
          }
        },
      });
    }

    expect(modalCount).toBeGreaterThanOrEqual(4);
    expect(missing).toEqual([]);
  });

  // #326: whole-page watching, stacked dialogs, and cleanup.
  it("puts focus on the dialog when a focused element outside the dialog is removed", async () => {
    const outside = document.createElement("button");
    outside.textContent = "Dismiss";
    document.body.append(outside);
    try {
      outside.focus();
      expect(outside).toHaveFocus();

      outside.remove();
      expect(document.body).toHaveFocus();

      await Promise.resolve();
      expect(dialog).toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  it("puts focus on the dialog when a focused element outside the dialog blurs to body", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      outside.focus();
      outside.blur();
      expect(document.body).toHaveFocus();

      await vitestWaitFor(() => expect(dialog).toHaveFocus());
    } finally {
      outside.remove();
    }
  });

  it("focuses the topmost dialog when two are open, and the lower one after the top one closes", async () => {
    const topDialog = document.createElement("div");
    topDialog.tabIndex = -1;
    const outside1 = document.createElement("button");
    const outside2 = document.createElement("button");
    document.body.append(topDialog, outside1, outside2);
    watchDialogFocus(topDialog);

    try {
      outside1.focus();
      outside1.remove();
      await Promise.resolve();
      expect(topDialog).toHaveFocus();
      expect(dialog).not.toHaveFocus();

      // Close the top dialog; focus loss now returns to the lower dialog.
      topDialog.remove();
      watchDialogFocus(null);

      outside2.focus();
      outside2.remove();
      await Promise.resolve();
      expect(dialog).toHaveFocus();
    } finally {
      topDialog.remove();
      outside1.remove();
      outside2.remove();
    }
  });

  it("disconnects the page observer and removes document listeners when all dialogs close", async () => {
    // Start with no open dialog.
    dialog.remove();
    watchDialogFocus(null);

    const observeSpy = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, "disconnect");
    const added = [];
    const removed = [];
    const addSpy = vi
      .spyOn(document, "addEventListener")
      .mockImplementation(function (type, fn, opts) {
        added.push([type, fn, opts]);
        return EventTarget.prototype.addEventListener.call(
          this,
          type,
          fn,
          opts,
        );
      });
    const removeSpy = vi
      .spyOn(document, "removeEventListener")
      .mockImplementation(function (type, fn, opts) {
        removed.push([type, fn, opts]);
        return EventTarget.prototype.removeEventListener.call(
          this,
          type,
          fn,
          opts,
        );
      });

    const first = document.createElement("div");
    first.tabIndex = -1;
    const second = document.createElement("div");
    second.tabIndex = -1;
    const outside = document.createElement("button");
    document.body.append(first, second, outside);

    try {
      watchDialogFocus(first);
      expect(observeSpy).toHaveBeenCalledTimes(1);
      expect(observeSpy).toHaveBeenCalledWith(document.body, {
        childList: true,
        subtree: true,
      });

      // Opening a second dialog reuses the same page-wide watcher.
      watchDialogFocus(second);
      expect(observeSpy).toHaveBeenCalledTimes(1);

      // Passing the same dialog twice does not duplicate anything.
      watchDialogFocus(second);
      expect(observeSpy).toHaveBeenCalledTimes(1);

      // Closing both dialogs in one step disconnects the observer and removes listeners.
      first.remove();
      second.remove();
      watchDialogFocus(null);

      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(removed).toEqual(added);

      // Calling null when nothing is open does nothing and throws nothing.
      expect(() => watchDialogFocus(null)).not.toThrow();

      // With no dialog open, removing a focused element leaves focus on body.
      outside.focus();
      outside.remove();
      await Promise.resolve();
      expect(document.body).toHaveFocus();
    } finally {
      first.remove();
      second.remove();
      outside.remove();
      observeSpy.mockRestore();
      disconnectSpy.mockRestore();
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it("stops watching in a microtask when watchDialogFocus(null) runs right before DOM removal", async () => {
    dialog.remove();
    watchDialogFocus(null);

    const disconnectSpy = vi.spyOn(MutationObserver.prototype, "disconnect");
    const d = document.createElement("div");
    d.tabIndex = -1;
    document.body.append(d);

    try {
      watchDialogFocus(d);
      // React detaches ref(null) right before removing the DOM node.
      watchDialogFocus(null);
      d.remove();
      await Promise.resolve();
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
    } finally {
      d.remove();
      disconnectSpy.mockRestore();
    }
  });

  it("leaves a focus move to a control outside the dialog alone when a blur handler changes the page", async () => {
    vi.useFakeTimers();
    const first = document.createElement("button");
    const second = document.createElement("button");
    const temp = document.createElement("span");
    document.body.append(first, second, temp);
    const dialogFocusSpy = vi.spyOn(dialog, "focus");

    try {
      first.focus();
      first.addEventListener("focusout", () => {
        temp.remove();
      });
      first.blur();
      first.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: second }),
      );
      await Promise.resolve();
      expect(dialogFocusSpy).not.toHaveBeenCalled();

      second.focus();
      vi.runOnlyPendingTimers();
      expect(second).toHaveFocus();
      expect(dialogFocusSpy).not.toHaveBeenCalled();
    } finally {
      first.remove();
      second.remove();
      temp.remove();
      dialogFocusSpy.mockRestore();
    }
  });

  // #327: keyboard-focus mark on the open dialog holding the focused control.
  it("does not mark a dialog on open or on a key that does not move focus, marks on key-driven focusin, and clears on pointer press", () => {
    vi.useFakeTimers();
    expect(dialog).not.toHaveAttribute("data-keyboard-focus");

    const topDialog = document.createElement("div");
    topDialog.tabIndex = -1;
    const topBtn = document.createElement("button");
    const topOther = document.createElement("button");
    topDialog.append(topBtn, topOther);
    document.body.append(topDialog);
    watchDialogFocus(topDialog);

    try {
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");
      topBtn.focus();
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");

      // Keys that do not move focus never set the mark, with any modifier.
      for (const init of [
        { key: "a" },
        { key: "Tab", ctrlKey: true },
        { key: "ArrowDown", metaKey: true },
        { key: "ArrowLeft", altKey: true },
        { key: "ArrowDown", shiftKey: true },
        { key: "Tab", altKey: true },
        { key: "Tab", shiftKey: true },
      ]) {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { ...init, bubbles: true }),
        );
      }
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");
      expect(dialog).not.toHaveAttribute("data-keyboard-focus");

      // After the timer has set the flag back to false, a later focus move
      // that no key caused does not set the mark either.
      vi.runOnlyPendingTimers();
      topOther.focus();
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");

      // A Ctrl/Meta shortcut followed by a focus move does not set the mark.
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          ctrlKey: true,
          bubbles: true,
        }),
      );
      topBtn.focus();
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");

      // A key press followed by focus moving to a control inside the top
      // dialog marks only the top dialog.
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
        }),
      );
      topOther.focus();
      expect(topDialog).toHaveAttribute("data-keyboard-focus", "true");
      expect(dialog).not.toHaveAttribute("data-keyboard-focus");

      // A pointerdown clears the mark across all open dialogs and sets the
      // keyboard flag back to false.
      dialog.setAttribute("data-keyboard-focus", "true");
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");
      expect(dialog).not.toHaveAttribute("data-keyboard-focus");
      topBtn.focus();
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");

      // Option+Tab or Alt+ArrowDown moving focus sets the mark, and
      // mousedown clears it.
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
        }),
      );
      topOther.focus();
      expect(topDialog).toHaveAttribute("data-keyboard-focus", "true");
      document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(topDialog).not.toHaveAttribute("data-keyboard-focus");

      // Moving focus to the dialog itself or outside all dialogs during
      // a key press marks no dialog. Moving focus to a control inside an
      // open dialog underneath (as when ConfirmModal closes by keyboard
      // while still connected in the DOM) marks that underlying dialog.
      const outsideBtn = document.createElement("button");
      document.body.append(outsideBtn);
      try {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        );
        topDialog.focus();
        expect(topDialog).not.toHaveAttribute("data-keyboard-focus");
        expect(dialog).not.toHaveAttribute("data-keyboard-focus");

        outsideBtn.focus();
        expect(topDialog).not.toHaveAttribute("data-keyboard-focus");
        expect(dialog).not.toHaveAttribute("data-keyboard-focus");

        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
        field.focus();
        expect(topDialog).not.toHaveAttribute("data-keyboard-focus");
        expect(dialog).toHaveAttribute("data-keyboard-focus", "true");
        document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        expect(dialog).not.toHaveAttribute("data-keyboard-focus");
      } finally {
        outsideBtn.remove();
      }

      // Space keyup (button activation) and Enter opening a child dialog
      // whose button took autoFocus before contentRef ran mark that dialog.
      document.dispatchEvent(
        new KeyboardEvent("keyup", { key: "a", bubbles: true }),
      );
      document.dispatchEvent(
        new KeyboardEvent("keyup", { key: " ", ctrlKey: true, bubbles: true }),
      );
      document.dispatchEvent(
        new KeyboardEvent("keyup", { key: " ", bubbles: true }),
      );
      const childDialog = document.createElement("div");
      childDialog.tabIndex = -1;
      const childCancel = document.createElement("button");
      childDialog.append(childCancel);
      document.body.append(childDialog);
      childCancel.focus();
      watchDialogFocus(childDialog);
      expect(childDialog).toHaveAttribute("data-keyboard-focus", "true");
      childDialog.remove();
      watchDialogFocus(null);
    } finally {
      topDialog.remove();
      watchDialogFocus(null);
    }
  });

  // #328: Tab and Option+Tab on the dialog itself go to its
  // first tabbable control and stop propagation so react-modal does not
  // advance to the second control.
  it("moves focus from the dialog itself to the first control on Tab and Option+Tab and stops the event", () => {
    makeVisible(dialog);
    makeVisible(field);
    makeVisible(button);

    const dialogKeyDownSpy = vi.fn();
    dialog.addEventListener("keydown", dialogKeyDownSpy);

    for (const altKey of [false, true]) {
      dialog.focus();
      expect(dialog).toHaveFocus();

      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        altKey,
        bubbles: true,
        cancelable: true,
      });
      dialog.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(dialogKeyDownSpy).not.toHaveBeenCalled();
      expect(field).toHaveFocus();
      expect(dialog).toHaveAttribute("data-keyboard-focus", "true");
    }
  });

  it("leaves Shift+Tab on the dialog itself to react-modal and marks when focus moves", () => {
    makeVisible(dialog);
    makeVisible(field);
    makeVisible(button);

    const dialogKeyDownSpy = vi.fn(() => {
      button.focus();
    });
    dialog.addEventListener("keydown", dialogKeyDownSpy);

    dialog.focus();
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    dialog.dispatchEvent(event);

    expect(dialogKeyDownSpy).toHaveBeenCalledTimes(1);
    expect(button).toHaveFocus();
    expect(dialog).toHaveAttribute("data-keyboard-focus", "true");
  });

  it("keeps focus on a dialog with no tabbable controls on Tab and throws nothing", () => {
    const empty = document.createElement("div");
    empty.tabIndex = -1;
    makeVisible(empty);
    document.body.append(empty);
    watchDialogFocus(empty);

    try {
      empty.focus();
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      });
      expect(() => empty.dispatchEvent(event)).not.toThrow();
      expect(event.defaultPrevented).toBe(true);
      expect(empty).toHaveFocus();
    } finally {
      empty.remove();
      watchDialogFocus(null);
    }
  });

  it("with two dialogs open, Tab on the top dialog acts only on the top dialog", () => {
    makeVisible(dialog);
    makeVisible(field);
    makeVisible(button);

    const topDialog = document.createElement("div");
    topDialog.tabIndex = -1;
    const topFirst = document.createElement("button");
    topFirst.textContent = "Cancel";
    topDialog.append(topFirst);
    makeVisible(topDialog);
    makeVisible(topFirst);
    document.body.append(topDialog);
    watchDialogFocus(topDialog);

    try {
      topDialog.focus();
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      });
      topDialog.dispatchEvent(event);

      expect(topFirst).toHaveFocus();
      expect(field).not.toHaveFocus();
      expect(topDialog).toHaveAttribute("data-keyboard-focus", "true");
      expect(dialog).not.toHaveAttribute("data-keyboard-focus");
    } finally {
      topDialog.remove();
      watchDialogFocus(null);
    }
  });

  it("ignores a key press and stops watching if the last dialog was already removed from the DOM", () => {
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, "disconnect");
    try {
      dialog.remove();
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      });
      expect(() => document.dispatchEvent(event)).not.toThrow();
      expect(event.defaultPrevented).toBe(false);
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
    } finally {
      disconnectSpy.mockRestore();
    }
  });
});
