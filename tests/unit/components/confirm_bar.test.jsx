import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useRef, useState } from "react";
import { render, screen, fireEvent, createEvent } from "@testing-library/react";
import ConfirmBar from "../../../app/frontend/src/components/confirm_bar.jsx";

// The popup contract (see the comment in confirm_bar.jsx): the only
// answers are Yes and No, No is focused so Enter is a No, Escape and a
// click anywhere else are a No, and a Yes inside armMs bounces off.
describe("ConfirmBar", () => {
  let onYes;
  let onDismiss;

  beforeEach(() => {
    onYes = vi.fn();
    onDismiss = vi.fn();
  });

  function renderBar(props = {}) {
    return render(
      <ConfirmBar
        question="Erase this?"
        ariaLabel="Erase this?"
        onYes={onYes}
        onDismiss={onDismiss}
        {...props}
      />,
    );
  }

  it("shows the question in an alertdialog", () => {
    renderBar();
    const dialog = screen.getByRole("alertdialog", { name: "Erase this?" });
    expect(dialog).toHaveTextContent("Erase this?");
  });

  it("focuses No, so Enter is a No", () => {
    renderBar();
    expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
  });

  it("Yes calls onYes", () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(onYes).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("No calls onDismiss and never onYes", () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onYes).not.toHaveBeenCalled();
  });

  it("Escape is a No", () => {
    renderBar();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("a click outside the bar is a No", () => {
    renderBar();
    fireEvent.mouseDown(document.body);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("a click inside the bar is not a No and keeps focus where it was", () => {
    renderBar();
    const question = screen.getByText("Erase this?");
    const downEvent = createEvent.mouseDown(question);
    fireEvent(question, downEvent);
    expect(downEvent.defaultPrevented).toBe(true);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  describe("armMs", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("a Yes inside armMs does nothing — the second tap of a double-tap cannot confirm", () => {
      renderBar({ armMs: 400 });
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(onYes).not.toHaveBeenCalled();
    });

    it("a Yes after armMs goes through", () => {
      renderBar({ armMs: 400 });
      vi.advanceTimersByTime(401);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(onYes).toHaveBeenCalledTimes(1);
    });
  });

  it("any other key is not a No", () => {
    renderBar();
    fireEvent.keyDown(document, { key: "a" });
    expect(onDismiss).not.toHaveBeenCalled();
  });

  describe("returning focus after No or Escape", () => {
    // Waits until a MessageChannel message that was posted before this
    // call has arrived: the bar posts one when it opens.
    function nextMessage() {
      return new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          resolve();
        };
        channel.port2.postMessage(null);
      });
    }

    function renderWithOpener() {
      const opener = document.createElement("button");
      opener.textContent = "Opener";
      const other = document.createElement("button");
      other.textContent = "Other";
      document.body.appendChild(opener);
      document.body.appendChild(other);
      const ref = { current: opener };
      const utils = renderBar({ returnFocusTo: ref });
      return {
        opener,
        other,
        cleanup() {
          utils.unmount();
          opener.remove();
          other.remove();
        },
      };
    }

    it("returns focus to the opener after No when focus is inside the bar", () => {
      const { opener, cleanup } = renderWithOpener();
      try {
        expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
        fireEvent.click(screen.getByRole("button", { name: "No" }));
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(opener).toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("returns focus to the opener after clicking No even if mousedown blurred No to body", () => {
      const { opener, cleanup } = renderWithOpener();
      try {
        const noBtn = screen.getByRole("button", { name: "No" });
        noBtn.blur();
        expect(document.activeElement).toBe(document.body);
        fireEvent.click(noBtn);
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(opener).toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("returns focus to the opener after Escape when focus is inside the bar", () => {
      const { opener, cleanup } = renderWithOpener();
      try {
        expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
        fireEvent.keyDown(document, { key: "Escape" });
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(opener).toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("returns focus to the opener after Escape when focus is on body", () => {
      const { opener, cleanup } = renderWithOpener();
      try {
        screen.getByRole("button", { name: "No" }).blur();
        expect(document.activeElement).toBe(document.body);
        fireEvent.keyDown(document, { key: "Escape" });
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(opener).toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("does not move focus back after Escape when focus already left the bar", () => {
      const { opener, other, cleanup } = renderWithOpener();
      try {
        other.focus();
        fireEvent.keyDown(document, { key: "Escape" });
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(other).toHaveFocus();
        expect(opener).not.toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("does not move focus back after a mousedown outside the bar", () => {
      const { opener, other, cleanup } = renderWithOpener();
      try {
        fireEvent.mouseDown(other);
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(opener).not.toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("puts focus back on No when the opener takes focus right after mount", async () => {
      const { opener, cleanup } = renderWithOpener();
      try {
        // On Linux WebKit, a <label> click runs the checkbox click handler
        // (mounting ConfirmBar and focusing No) and then calls input.focus()
        // before the click event finishes.
        opener.focus();
        expect(opener).toHaveFocus();

        await nextMessage();

        expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("leaves focus where it is when another control takes focus after mount", async () => {
      const { other, cleanup } = renderWithOpener();
      try {
        other.focus();
        expect(other).toHaveFocus();

        await nextMessage();

        expect(other).toHaveFocus();
      } finally {
        cleanup();
      }
    });

    // Every caller gives the same ref object at every render. A caller
    // that gave a new object each time must still not lose the focus a
    // person moved to Yes.
    it("leaves focus on Yes when the parent renders again with a new returnFocusTo object", async () => {
      const opener = document.createElement("button");
      opener.textContent = "Opener";
      document.body.appendChild(opener);
      const utils = renderBar({ returnFocusTo: { current: opener } });
      try {
        await nextMessage();
        const yes = screen.getByRole("button", { name: "Yes" });
        yes.focus();

        utils.rerender(
          <ConfirmBar
            question="Erase this?"
            ariaLabel="Erase this?"
            onYes={onYes}
            onDismiss={onDismiss}
            returnFocusTo={{ current: opener }}
          />,
        );
        expect(yes).toHaveFocus();

        await nextMessage();
        expect(yes).toHaveFocus();
      } finally {
        utils.unmount();
        opener.remove();
      }
    });
  });

  describe("returning focus after Yes", () => {
    function renderWithOpener(props = {}) {
      const opener = document.createElement("button");
      opener.textContent = "Opener";
      document.body.appendChild(opener);
      const utils = renderBar({ returnFocusTo: { current: opener }, ...props });
      return {
        opener,
        cleanup() {
          utils.unmount();
          opener.remove();
        },
      };
    }

    it("returns focus to the opener after Yes", () => {
      const { opener, cleanup } = renderWithOpener();
      try {
        fireEvent.click(screen.getByRole("button", { name: "Yes" }));
        expect(onYes).toHaveBeenCalledTimes(1);
        expect(opener).toHaveFocus();
      } finally {
        cleanup();
      }
    });

    it("leaves focus in the bar when Yes is pressed inside armMs", () => {
      vi.useFakeTimers();
      const { opener, cleanup } = renderWithOpener({ armMs: 400 });
      try {
        const noBtn = screen.getByRole("button", { name: "No" });
        const yesBtn = screen.getByRole("button", { name: "Yes" });
        expect(noBtn).toHaveFocus();

        fireEvent.click(yesBtn);
        expect(onYes).not.toHaveBeenCalled();
        expect(noBtn).toHaveFocus();
        expect(opener).not.toHaveFocus();

        vi.advanceTimersByTime(401);
        fireEvent.click(yesBtn);
        expect(onYes).toHaveBeenCalledTimes(1);
        expect(opener).toHaveFocus();
      } finally {
        cleanup();
        vi.useRealTimers();
      }
    });

    it("commits state updates from onYes to the DOM before focus arrives on the opener", () => {
      function Host() {
        const [asking, setAsking] = useState(true);
        const [waiting, setWaiting] = useState(false);
        const openerRef = useRef(null);
        return (
          <div>
            <button
              type="button"
              ref={openerRef}
              aria-disabled={waiting || undefined}
            >
              Action
            </button>
            {asking && (
              <ConfirmBar
                question="Do it?"
                ariaLabel="Do it?"
                onYes={() => {
                  setAsking(false);
                  setWaiting(true);
                }}
                onDismiss={() => setAsking(false)}
                returnFocusTo={openerRef}
              />
            )}
          </div>
        );
      }

      render(<Host />);
      const opener = screen.getByRole("button", { name: "Action" });
      const seen = [];
      opener.addEventListener("focusin", () => {
        seen.push({
          ariaDisabled: opener.getAttribute("aria-disabled"),
          barPresent: Boolean(document.querySelector('[role="alertdialog"]')),
        });
      });

      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(seen).toEqual([{ ariaDisabled: "true", barPresent: false }]);
    });
  });

  it("closes on Escape and on a mouse press outside when the parent passes a new barRef", () => {
    const opener = document.createElement("button");
    opener.textContent = "Opener";
    document.body.appendChild(opener);
    const openerRef = { current: opener };
    const firstBarRef = { current: null };
    const secondBarRef = { current: null };
    const utils = renderBar({
      barRef: firstBarRef,
      returnFocusTo: openerRef,
    });
    try {
      expect(firstBarRef.current).not.toBeNull();
      utils.rerender(
        <ConfirmBar
          question="Erase this?"
          ariaLabel="Erase this?"
          onYes={onYes}
          onDismiss={onDismiss}
          barRef={secondBarRef}
          returnFocusTo={openerRef}
        />,
      );
      expect(firstBarRef.current).toBeNull();
      expect(secondBarRef.current).not.toBeNull();

      fireEvent.keyDown(document, { key: "Escape" });
      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(opener).toHaveFocus();

      onDismiss.mockClear();
      fireEvent.mouseDown(screen.getByText("Erase this?"));
      expect(onDismiss).not.toHaveBeenCalled();

      fireEvent.mouseDown(document.body);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      utils.unmount();
      opener.remove();
    }
  });
});
