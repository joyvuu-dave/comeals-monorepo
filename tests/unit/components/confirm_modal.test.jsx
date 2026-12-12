import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// confirm_modal.jsx calls Modal.setAppElement("#root") at import time,
// so the element must exist before the import runs.
vi.hoisted(() => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
});

import ConfirmModal from "../../../app/frontend/src/components/app/confirm_modal.jsx";

function renderModal(props = {}) {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  render(
    <ConfirmModal
      isOpen={true}
      message="Really delete?"
      cancelLabel="Cancel"
      confirmLabel="Delete"
      onCancel={onCancel}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { onCancel, onConfirm };
}

describe("ConfirmModal", () => {
  it("renders nothing while closed", () => {
    renderModal({ isOpen: false });
    expect(screen.queryByText("Really delete?")).not.toBeInTheDocument();
  });

  it("shows the message with the labels it was given and names the dialog with the question", () => {
    renderModal({ cancelLabel: "Keep editing", confirmLabel: "Discard" });
    expect(
      screen.getByRole("dialog", { name: "Really delete?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Keep editing" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();
  });

  it("the cancel button calls onCancel, the confirm button onConfirm", () => {
    const { onCancel, onConfirm } = renderModal();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  // The popup contract (see confirm_bar.jsx): the safe answer takes
  // focus, so Enter is a no.
  it("focuses the cancel button when it opens", () => {
    renderModal();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  // A keyboard user must land back where they were. react-modal's own
  // focus return is off (coupled to shouldFocusAfterRender), so the
  // dialog restores it itself.
  it("returns focus to whoever had it when the dialog closes", () => {
    const props = {
      message: "Really delete?",
      cancelLabel: "Cancel",
      confirmLabel: "Delete",
      onCancel: vi.fn(),
      onConfirm: vi.fn(),
    };
    const { rerender } = render(
      <div>
        <input data-testid="field" />
        <ConfirmModal isOpen={false} {...props} />
      </div>,
    );
    screen.getByTestId("field").focus();

    rerender(
      <div>
        <input data-testid="field" />
        <ConfirmModal isOpen={true} {...props} />
      </div>,
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

    rerender(
      <div>
        <input data-testid="field" />
        <ConfirmModal isOpen={false} {...props} />
      </div>,
    );
    expect(screen.getByTestId("field")).toHaveFocus();
  });

  // #148. A calendar form's Delete asks here first. A Delete that was
  // just confirmed is disabled while its request is out, so it cannot
  // take focus back. Focus goes to the form's dialog instead, where
  // Escape still closes the form. Before, it went to the page's <body>.
  describe("when whoever had focus cannot take it back", () => {
    const props = {
      message: "Really delete?",
      cancelLabel: "Cancel",
      confirmLabel: "Delete",
      onCancel: vi.fn(),
      onConfirm: vi.fn(),
    };

    // The opener turns disabled in the same change that closes the
    // dialog, as a confirmed Delete does.
    function Page({ inDialog, open, disabled }) {
      const opener = (
        <button data-testid="opener" disabled={disabled}>
          Delete
        </button>
      );
      return (
        <div>
          {inDialog ? (
            <div role="dialog" tabIndex={-1} data-testid="form">
              {opener}
            </div>
          ) : (
            opener
          )}
          <ConfirmModal isOpen={open} {...props} />
        </div>
      );
    }

    function confirmThenDisable(inDialog) {
      const { rerender } = render(
        <Page inDialog={inDialog} open={false} disabled={false} />,
      );
      screen.getByTestId("opener").focus();
      rerender(<Page inDialog={inDialog} open={true} disabled={false} />);
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
      rerender(<Page inDialog={inDialog} open={false} disabled={true} />);
    }

    it("focus goes to the dialog it is in", () => {
      confirmThenDisable(true);
      expect(screen.getByTestId("form")).toHaveFocus();
    });

    it("outside a dialog, focus stays on the page", () => {
      confirmThenDisable(false);
      expect(document.body).toHaveFocus();
    });

    it("focus goes to an underlying dialog when the opener was removed while open", () => {
      function RemovablePage({ inDialog, open, showOpener }) {
        const opener = showOpener ? (
          <button data-testid="opener">Day 15</button>
        ) : null;
        return (
          <div>
            {inDialog ? (
              <div role="dialog" tabIndex={-1} data-testid="form">
                {opener}
              </div>
            ) : (
              opener
            )}
            <ConfirmModal isOpen={open} {...props} />
          </div>
        );
      }

      const { rerender } = render(
        <RemovablePage inDialog={true} open={false} showOpener={true} />,
      );
      screen.getByTestId("opener").focus();
      rerender(<RemovablePage inDialog={true} open={true} showOpener={true} />);
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

      // The opener is removed while the question is open (as when a Day
      // picker closes underneath the discard question), then the question
      // closes.
      rerender(
        <RemovablePage inDialog={true} open={true} showOpener={false} />,
      );
      rerender(
        <RemovablePage inDialog={true} open={false} showOpener={false} />,
      );
      expect(screen.getByTestId("form")).toHaveFocus();
    });

    it("does not throw when the opener was removed and no dialog is underneath", () => {
      function RemovableNoDialog({ open, showOpener }) {
        return (
          <div>
            {showOpener ? <button data-testid="opener">Day 15</button> : null}
            <ConfirmModal isOpen={open} {...props} />
          </div>
        );
      }

      const { rerender } = render(
        <RemovableNoDialog open={false} showOpener={true} />,
      );
      screen.getByTestId("opener").focus();
      rerender(<RemovableNoDialog open={true} showOpener={true} />);
      rerender(<RemovableNoDialog open={true} showOpener={false} />);
      rerender(<RemovableNoDialog open={false} showOpener={false} />);
      expect(document.body).toHaveFocus();
    });

    it("focus goes to an underlying dialog when body had focus on open and at close", () => {
      const { rerender } = render(
        <div>
          <div role="dialog" tabIndex={-1} data-testid="form" />
          <ConfirmModal isOpen={false} {...props} />
        </div>,
      );
      document.body.focus();
      expect(document.body).toHaveFocus();

      rerender(
        <div>
          <div role="dialog" tabIndex={-1} data-testid="form" />
          <ConfirmModal isOpen={true} {...props} />
        </div>,
      );
      const cancelBtn = screen.getByRole("button", { name: "Cancel" });
      expect(cancelBtn).toHaveFocus();

      // Blur Cancel before closing so document.activeElement is already
      // document.body when the close effect runs (as in WebKit after
      // clicking the question text).
      cancelBtn.blur();
      expect(document.body).toHaveFocus();

      rerender(
        <div>
          <div role="dialog" tabIndex={-1} data-testid="form" />
          <ConfirmModal isOpen={false} {...props} />
        </div>,
      );
      expect(screen.getByTestId("form")).toHaveFocus();
    });

    it("focus goes to the remaining dialog when the opener's own dialog subtree was removed", () => {
      function NestedDialogsPage({ open, showInner }) {
        return (
          <div>
            <div role="dialog" tabIndex={-1} data-testid="outer-dialog" />
            {showInner && (
              <div role="dialog" tabIndex={-1} data-testid="inner-dialog">
                <button data-testid="opener">Inner button</button>
              </div>
            )}
            <ConfirmModal isOpen={open} {...props} />
          </div>
        );
      }

      const { rerender } = render(
        <NestedDialogsPage open={false} showInner={true} />,
      );
      screen.getByTestId("opener").focus();
      rerender(<NestedDialogsPage open={true} showInner={true} />);
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

      // Remove the entire inner dialog subtree while ConfirmModal is open,
      // then close ConfirmModal. opener.closest('[role="dialog"]') still
      // finds the detached inner dialog, so ConfirmModal must check
      // opener.isConnected and focus the remaining outer dialog instead.
      rerender(<NestedDialogsPage open={true} showInner={false} />);
      rerender(<NestedDialogsPage open={false} showInner={false} />);
      expect(screen.getByTestId("outer-dialog")).toHaveFocus();
    });

    it("focus goes to the topmost underlying dialog when two dialogs are underneath", () => {
      function TwoDialogsPage({ open, showOpener }) {
        return (
          <div>
            <div role="dialog" tabIndex={-1} data-testid="bottom-dialog" />
            <div role="dialog" tabIndex={-1} data-testid="top-dialog">
              {showOpener ? <button data-testid="opener">Open</button> : null}
            </div>
            <ConfirmModal isOpen={open} {...props} />
          </div>
        );
      }

      const { rerender } = render(
        <TwoDialogsPage open={false} showOpener={true} />,
      );
      screen.getByTestId("opener").focus();
      rerender(<TwoDialogsPage open={true} showOpener={true} />);
      rerender(<TwoDialogsPage open={true} showOpener={false} />);
      rerender(<TwoDialogsPage open={false} showOpener={false} />);
      expect(screen.getByTestId("top-dialog")).toHaveFocus();
    });

    it("skips its own dialog when looking for an underlying dialog", () => {
      const { rerender } = render(
        <div>
          <div role="dialog" tabIndex={-1} data-testid="form" />
          <ConfirmModal isOpen={false} {...props} />
        </div>,
      );
      document.body.focus();
      rerender(
        <div>
          <div role="dialog" tabIndex={-1} data-testid="form" />
          <ConfirmModal isOpen={true} {...props} />
        </div>,
      );
      const ownLabelledBy = screen
        .getByRole("dialog", { name: "Really delete?" })
        .getAttribute("aria-labelledby");
      // Place a dialog carrying the confirm modal's own aria-labelledby
      // after the underlying dialog, as when the confirm modal is still
      // in the document while closing.
      const closingOwn = document.createElement("div");
      closingOwn.setAttribute("role", "dialog");
      closingOwn.setAttribute("aria-labelledby", ownLabelledBy);
      closingOwn.tabIndex = -1;
      document.body.appendChild(closingOwn);

      try {
        rerender(
          <div>
            <div role="dialog" tabIndex={-1} data-testid="form" />
            <ConfirmModal isOpen={false} {...props} />
          </div>,
        );
        expect(screen.getByTestId("form")).toHaveFocus();
      } finally {
        closingOwn.remove();
      }
    });
  });

  it("Escape is a no", () => {
    const { onCancel, onConfirm } = renderModal();
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Escape",
      keyCode: 27,
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  describe("armMs", () => {
    // The dialog reads the time with performance.now(). On the real
    // clock this test passed only if the machine got from the open to
    // the click in less than 400 ms, and under load it did not (#247).
    // So the clock stands still here, and moves 399 ms by hand.
    it("a confirm inside armMs does nothing — the second tap of a double-tap cannot confirm", () => {
      let now = 10_000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        const { onConfirm } = renderModal({ armMs: 400 });
        const confirm = screen.getByRole("button", { name: "Delete" });
        now += 399;
        fireEvent.click(confirm);
        expect(onConfirm).not.toHaveBeenCalled();
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("a confirm after armMs goes through", () => {
      const { onConfirm } = renderModal({ armMs: 400 });
      const nowSpy = vi
        .spyOn(performance, "now")
        .mockReturnValue(performance.now() + 1000);
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      nowSpy.mockRestore();
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it("cancel is never delayed", () => {
      const { onCancel } = renderModal({ armMs: 400 });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(onCancel).toHaveBeenCalledTimes(1);
    });
  });

  // Edit forms render ConfirmModal inside the outer form's Modal in
  // React's tree. React bubbles synthetic keydown events out of portals,
  // so ConfirmModal must stop every keydown from reaching an enclosing
  // dialog's handler (#335).
  it("stops keydown events from bubbling to an enclosing component", () => {
    const parentKeyDown = vi.fn();
    render(
      <div onKeyDown={parentKeyDown}>
        <ConfirmModal
          isOpen={true}
          message="Really delete?"
          cancelLabel="Cancel"
          confirmLabel="Delete"
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </div>,
    );

    const cancel = screen.getByRole("button", { name: "Cancel" });
    fireEvent.keyDown(cancel, { key: "Tab", code: "Tab", keyCode: 9 });
    fireEvent.keyDown(cancel, {
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      shiftKey: true,
    });
    fireEvent.keyDown(cancel, { key: "a", code: "KeyA", keyCode: 65 });
    fireEvent.keyDown(cancel, { key: "Escape", code: "Escape", keyCode: 27 });

    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it("closes without throwing when there is no opener to restore focus to", () => {
    const activeSpy = vi
      .spyOn(document, "activeElement", "get")
      .mockReturnValue(null);
    const { rerender } = render(
      <ConfirmModal
        isOpen={true}
        message="Really delete?"
        cancelLabel="Cancel"
        confirmLabel="Delete"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    activeSpy.mockRestore();

    expect(() => {
      rerender(
        <ConfirmModal
          isOpen={false}
          message="Really delete?"
          cancelLabel="Cancel"
          confirmLabel="Delete"
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />,
      );
    }).not.toThrow();
  });
});
