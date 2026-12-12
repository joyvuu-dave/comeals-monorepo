import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
vi.mock("axios", () => import("../mocks/axios.js"));
vi.mock("idb-keyval", () => import("../mocks/idb_keyval.js"));
import axios from "axios";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import CancelButton from "../../../app/frontend/src/components/meal/cancel_button.tsx";
import ToastContainer from "../../../app/frontend/src/components/app/toast_container.jsx";
import toastStore from "../../../app/frontend/src/stores/toast_store.ts";
import { createDataStore, stage } from "../helpers/create_data_store.js";
import { vitestWaitFor } from "../helpers/wait_for.js";
import FakeResizeObserver from "../helpers/fake_resize_observer.js";

// Cancel and Restore on the meal page (ADR 0011 rule 11). The store's
// setCancelled is a spy: what it sends is tested in meal_page.test.js.
// The spy annotations stop MobX from wrapping them in actions, which
// would hide them from toHaveBeenCalled.
function makeStore(overrides = {}) {
  return observable(
    {
      mealLoading: false,
      cancelledPending: false,
      meal: { id: 42, date: "2026-01-15", reconciled: false, cancelled: false },
      billsPendingFor: vi.fn(() => false),
      setCancelled: vi.fn(),
      ...overrides,
    },
    { billsPendingFor: false, setCancelled: false },
  );
}

function renderButton(store) {
  return render(
    <StoreContext.Provider value={store}>
      <CancelButton />
    </StoreContext.Provider>,
  );
}

const cancelButton = () =>
  screen.getByRole("button", { name: "Cancel this dinner" });
const restoreButton = () =>
  screen.getByRole("button", { name: "Restore this dinner" });
const question = () => screen.queryByRole("alertdialog");

function change(fn) {
  act(() => {
    runInAction(fn);
  });
}

describe("CancelButton", () => {
  it("asks before it cancels, and a No sends nothing", () => {
    const store = makeStore();
    renderButton(store);
    expect(cancelButton()).toHaveTextContent(/^Cancel$/);

    fireEvent.click(cancelButton());
    expect(question()).toHaveAccessibleName("Cancel this dinner?");
    expect(question()).toHaveTextContent(
      "Sign-ups stay, and nobody is charged. It can be restored until it is settled.",
    );
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    expect(question()).not.toBeInTheDocument();
    expect(store.setCancelled).not.toHaveBeenCalled();
    expect(cancelButton()).toHaveFocus();

    fireEvent.click(cancelButton());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(question()).not.toBeInTheDocument();
    expect(cancelButton()).toHaveFocus();

    fireEvent.click(cancelButton());
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(question()).not.toBeInTheDocument();
    expect(store.setCancelled).toHaveBeenCalledExactlyOnceWith(42, true);
    expect(cancelButton()).toHaveFocus();
  });

  it("keeps focus on the button through a Cancel save until it becomes Restore", () => {
    const store = makeStore({
      setCancelled: vi.fn(() => {
        runInAction(() => {
          store.cancelledPending = true;
        });
      }),
    });
    renderButton(store);
    const button = cancelButton();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));

    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();

    fireEvent.click(button);
    expect(question()).not.toBeInTheDocument();
    expect(store.setCancelled).toHaveBeenCalledTimes(1);

    change(() => {
      store.cancelledPending = false;
      store.meal.cancelled = true;
    });
    expect(restoreButton()).toBe(button);
    expect(restoreButton()).not.toHaveAttribute("aria-disabled");
    expect(restoreButton()).toHaveFocus();
  });

  it("offers Restore on a cancelled dinner, and asks before it restores", () => {
    const store = makeStore({
      meal: { id: 42, date: "2026-01-15", reconciled: false, cancelled: true },
    });
    renderButton(store);
    expect(restoreButton()).toHaveTextContent(/^Restore$/);

    fireEvent.click(restoreButton());
    expect(question()).toHaveAccessibleName("Restore this dinner?");
    expect(question()).toHaveTextContent(
      "Sign-ups, guests and costs can change again.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(store.setCancelled).toHaveBeenCalledExactlyOnceWith(42, false);
    expect(restoreButton()).toHaveFocus();
  });

  it("shows nothing on a settled dinner, cancelled or not, or before a meal's data arrives", () => {
    for (const meal of [
      { id: 42, date: "2026-01-15", reconciled: true, cancelled: false },
      { id: 42, date: "2026-01-15", reconciled: true, cancelled: true },
      { id: 42, date: null, reconciled: false, cancelled: false },
      null,
    ]) {
      const { container, unmount } = renderButton(makeStore({ meal }));
      expect(container, JSON.stringify(meal)).toBeEmptyDOMElement();
      unmount();
    }
  });

  it("takes no tap while the meal loads or a Cancel or Restore is on its way", () => {
    for (const flags of [{ mealLoading: true }, { cancelledPending: true }]) {
      const store = makeStore(flags);
      const { unmount } = renderButton(store);
      const button = cancelButton();
      expect(button, JSON.stringify(flags)).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      expect(button, JSON.stringify(flags)).not.toBeDisabled();
      button.focus();
      expect(button, JSON.stringify(flags)).toHaveFocus();
      fireEvent.click(button);
      expect(question(), JSON.stringify(flags)).not.toBeInTheDocument();
      expect(store.setCancelled, JSON.stringify(flags)).not.toHaveBeenCalled();
      unmount();
    }
  });

  // A cost typed on the page waits 2 seconds before its save. The
  // Cancel waits for that save, so the server sees the cost first.
  // Restore has nothing to wait for: a cancelled dinner's costs can't be
  // typed.
  it("waits for a cost save on this meal before it can cancel", () => {
    const store = makeStore({ billsPendingFor: vi.fn((id) => id === 42) });
    const { unmount } = renderButton(store);
    const button = cancelButton();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(question()).not.toBeInTheDocument();
    expect(store.setCancelled).not.toHaveBeenCalled();
    unmount();

    store.meal.cancelled = true;
    renderButton(store);
    expect(restoreButton()).toBeEnabled();
    expect(restoreButton()).not.toHaveAttribute("aria-disabled");
  });

  // The Yes sends what the question asked, so the question must go once
  // it is about something already done or not on screen. Coming back
  // must not bring it back: nobody asked it about the new state.
  it("closes the question for good when a live update cancels the dinner first", () => {
    const store = makeStore();
    renderButton(store);
    fireEvent.click(cancelButton());
    expect(question()).toBeInTheDocument();

    change(() => {
      store.meal.cancelled = true;
    });
    expect(question()).not.toBeInTheDocument();
    expect(restoreButton()).toBeInTheDocument();

    change(() => {
      store.meal.cancelled = false;
    });
    expect(question()).not.toBeInTheDocument();
  });

  it("closes the question for good when the dinner is settled under it", () => {
    const store = makeStore();
    const { container } = renderButton(store);
    fireEvent.click(cancelButton());

    change(() => {
      store.meal.reconciled = true;
    });
    expect(container).toBeEmptyDOMElement();

    change(() => {
      store.meal.reconciled = false;
    });
    expect(question()).not.toBeInTheDocument();
  });

  it("closes the question for good when the page moves to another meal", () => {
    const store = makeStore();
    renderButton(store);
    fireEvent.click(cancelButton());
    const first = store.meal;

    change(() => {
      store.meal = {
        id: 43,
        date: "2026-01-16",
        reconciled: false,
        cancelled: false,
      };
    });
    expect(question()).not.toBeInTheDocument();

    change(() => {
      store.meal = first;
    });
    expect(question()).not.toBeInTheDocument();
    expect(store.setCancelled).not.toHaveBeenCalled();
  });

  describe("with real DataStore: wait through reload and status words", () => {
    const mealJson = (cancelled) => ({
      id: 1,
      date: "2026-01-15",
      description: "",
      closed: false,
      closed_at: null,
      reconciled: false,
      cancelled,
      max: null,
      next_id: 1,
      prev_id: 1,
      residents: [],
      guests: [],
      bills: [],
    });

    beforeEach(() => {
      vi.clearAllMocks();
      axios.mockReset();
      axios.get.mockReset();
      axios.mockImplementation(() => Promise.resolve({ status: 200 }));
      toastStore.clearAll();
      FakeResizeObserver.made = [];
      vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    });

    afterEach(() => {
      toastStore.clearAll();
      vi.unstubAllGlobals();
    });

    it("waits through the follow-up load, announces Dinner cancelled. and Dinner restored., and says nothing on failure or live update", async () => {
      const store = createDataStore({ mealProps: { cancelled: false } });
      stage(store, () => {
        store.loadData(mealJson(false), "server");
      });
      render(
        <StoreContext.Provider value={store}>
          <CancelButton />
          <ToastContainer />
        </StoreContext.Provider>,
      );

      let resolveReload;
      axios.get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          }),
      );

      const button = cancelButton();
      const atFocusIn = [];
      button.addEventListener("focusin", () => {
        atFocusIn.push(button.getAttribute("aria-disabled"));
      });
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(atFocusIn).toEqual(["true"]);

      await vitestWaitFor(() => expect(resolveReload).toBeDefined());
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveTextContent(/^Cancel$/);
      expect(button).toHaveFocus();
      expect(screen.getByRole("status")).toHaveTextContent("");

      // Clicking during the follow-up load opens no confirm bar and sends nothing.
      fireEvent.click(button);
      expect(question()).not.toBeInTheDocument();
      expect(axios).toHaveBeenCalledTimes(1);

      resolveReload({ status: 200, data: mealJson(true) });
      await vitestWaitFor(() =>
        expect(button).not.toHaveAttribute("aria-disabled"),
      );
      expect(restoreButton()).toBe(button);
      expect(button).toHaveFocus();
      expect(screen.getByRole("status")).toHaveTextContent("Dinner cancelled.");

      // Restore announces "Dinner restored.".
      axios.get.mockImplementationOnce(() =>
        Promise.resolve({ status: 200, data: mealJson(false) }),
      );
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      await vitestWaitFor(() =>
        expect(screen.getByRole("status")).toHaveTextContent(
          "Dinner restored.",
        ),
      );
      expect(cancelButton()).toBe(button);
      expect(button).toHaveFocus();

      // Failed Cancel announces nothing in the polite status line.
      toastStore.clearAll();
      axios.mockRejectedValueOnce({
        response: {
          status: 422,
          data: { message: "A cook spent money on this dinner." },
        },
      });
      axios.get.mockImplementationOnce(() =>
        Promise.resolve({ status: 200, data: mealJson(false) }),
      );
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      await vitestWaitFor(() =>
        expect(button).not.toHaveAttribute("aria-disabled"),
      );
      expect(screen.getByRole("status")).toHaveTextContent("");

      // Live update cancelling the dinner announces nothing.
      toastStore.clearAll();
      axios.get.mockImplementationOnce(() =>
        Promise.resolve({ status: 200, data: mealJson(true) }),
      );
      store.loadDataAsync();
      await vitestWaitFor(() => expect(store.meal.cancelled).toBe(true));
      expect(screen.getByRole("status")).toHaveTextContent("");
    });
  });

  describe("moving focus to the status heading when the meal is reconciled", () => {
    function renderWithStatus(store) {
      return render(
        <StoreContext.Provider value={store}>
          <h1 tabIndex={-1} data-meal-status="true">
            OPEN
          </h1>
          <CancelButton />
          <button type="button">Other</button>
        </StoreContext.Provider>,
      );
    }

    it("moves focus to the status heading when the focused button is removed on reconciliation", () => {
      const store = makeStore();
      renderWithStatus(store);
      const button = cancelButton();
      const status = screen.getByRole("heading", { level: 1 });

      button.focus();
      expect(button).toHaveFocus();

      change(() => {
        store.meal.reconciled = true;
      });

      expect(
        screen.queryByRole("button", { name: "Cancel this dinner" }),
      ).not.toBeInTheDocument();
      expect(status).toHaveFocus();
    });

    it("moves focus to the status heading when an open confirm bar has focus and the meal is reconciled", () => {
      const store = makeStore();
      renderWithStatus(store);
      const status = screen.getByRole("heading", { level: 1 });

      fireEvent.click(cancelButton());
      expect(screen.getByRole("button", { name: "No" })).toHaveFocus();

      change(() => {
        store.meal.reconciled = true;
      });

      expect(question()).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Cancel this dinner" }),
      ).not.toBeInTheDocument();
      expect(status).toHaveFocus();
    });

    it("moves focus to the status heading when Yes reconciles the meal immediately", () => {
      const store = makeStore({
        setCancelled: vi.fn(() => {
          runInAction(() => {
            store.meal.reconciled = true;
          });
        }),
      });
      renderWithStatus(store);
      const status = screen.getByRole("heading", { level: 1 });

      fireEvent.click(cancelButton());
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));

      expect(
        screen.queryByRole("button", { name: "Cancel this dinner" }),
      ).not.toBeInTheDocument();
      expect(status).toHaveFocus();
    });

    it("leaves focus alone when focus is on another control or on body after blur", () => {
      const store = makeStore();
      renderWithStatus(store);
      const other = screen.getByRole("button", { name: "Other" });
      const status = screen.getByRole("heading", { level: 1 });

      cancelButton().focus();
      other.focus();
      change(() => {
        store.meal.reconciled = true;
      });
      expect(other).toHaveFocus();

      change(() => {
        store.meal.reconciled = false;
      });
      const btn = cancelButton();
      btn.focus();
      btn.blur();
      change(() => {
        store.meal.reconciled = true;
      });
      expect(status).not.toHaveFocus();
    });

    it("does not throw when reconciled with no status heading rendered", () => {
      const store = makeStore();
      renderButton(store);
      cancelButton().focus();
      expect(() => {
        change(() => {
          store.meal.reconciled = true;
        });
      }).not.toThrow();
    });

    it("does not move focus to the status heading on a new meal after Cancel unmounted while switching meals", () => {
      const store = makeStore();
      renderWithStatus(store);
      const status = screen.getByRole("heading", { level: 1 });

      // Focus Cancel on meal 1, then switch to meal 2 (date: null unmounts
      // Cancel with no blur event on Cancel, as when Next meal
      // calls preventDefault on mousedown).
      cancelButton().focus();
      expect(cancelButton()).toHaveFocus();

      change(() => {
        store.meal = {
          id: 2,
          date: null,
          reconciled: false,
          cancelled: false,
        };
      });
      expect(document.activeElement).toBe(document.body);

      // Meal 2 finishes loading as open; user never touched Cancel on meal 2.
      change(() => {
        store.meal.date = "2026-01-16";
      });
      expect(cancelButton()).toBeInTheDocument();
      expect(document.activeElement).toBe(document.body);

      // Another person reconciles meal 2: focus must stay on body.
      change(() => {
        store.meal.reconciled = true;
      });
      expect(status).not.toHaveFocus();
      expect(document.activeElement).toBe(document.body);
    });

    it("returns focus to Cancel or Restore when its confirm bar closes by itself while focus is inside", () => {
      let now = 10_000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        const store = makeStore();
        renderWithStatus(store);
        const other = screen.getByRole("button", { name: "Other" });

        // 1. Another person cancels the dinner while "Cancel this dinner?" is open.
        fireEvent.click(cancelButton());
        expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
        change(() => {
          store.meal.cancelled = true;
        });
        expect(question()).not.toBeInTheDocument();
        expect(restoreButton()).toHaveFocus();

        // 2. Another person restores the dinner while "Restore this dinner?" is open.
        // Move the clock past the 400 ms in which the button takes no press
        // after its bar closed by itself, then open the bar again.
        now += 400;
        fireEvent.click(restoreButton());
        expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
        change(() => {
          store.meal.cancelled = false;
        });
        expect(question()).not.toBeInTheDocument();
        expect(cancelButton()).toHaveFocus();

        // 3. Focus moved elsewhere before the bar closes by itself -> stays elsewhere.
        now += 400;
        fireEvent.click(cancelButton());
        other.focus();
        change(() => {
          store.meal.cancelled = true;
        });
        expect(question()).not.toBeInTheDocument();
        expect(other).toHaveFocus();
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("ignores a press for 400 ms after its confirm bar closes by itself and works at 400 ms", () => {
      let now = 10_000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        // 1. Another person cancels the dinner while focus is on Yes -> blocked at 399 ms, works at 400 ms.
        const store = makeStore();
        const { unmount } = renderWithStatus(store);

        fireEvent.click(cancelButton());
        const yes = screen.getByRole("button", { name: "Yes" });
        yes.focus();
        expect(yes).toHaveFocus();

        change(() => {
          store.meal.cancelled = true;
        });
        expect(question()).not.toBeInTheDocument();
        expect(restoreButton()).toHaveFocus();
        expect(restoreButton()).not.toHaveAttribute("aria-disabled");

        now += 399;
        fireEvent.click(restoreButton());
        expect(question()).not.toBeInTheDocument();
        expect(store.setCancelled).not.toHaveBeenCalled();

        now += 1;
        fireEvent.click(restoreButton());
        expect(question()).toHaveAccessibleName("Restore this dinner?");

        // 2. Another person restores the dinner while focus is on Yes -> blocked at 399 ms, works at 400 ms.
        screen.getByRole("button", { name: "Yes" }).focus();
        change(() => {
          store.meal.cancelled = false;
        });
        expect(question()).not.toBeInTheDocument();
        expect(cancelButton()).toHaveFocus();
        expect(cancelButton()).not.toHaveAttribute("aria-disabled");

        now += 399;
        fireEvent.click(cancelButton());
        expect(question()).not.toBeInTheDocument();
        expect(store.setCancelled).not.toHaveBeenCalled();

        now += 1;
        fireEvent.click(cancelButton());
        expect(question()).toHaveAccessibleName("Cancel this dinner?");
        unmount();

        // 3. After No, Escape, or a click outside, a press right away still works.
        const store2 = makeStore();
        renderWithStatus(store2);

        fireEvent.click(cancelButton());
        fireEvent.click(screen.getByRole("button", { name: "No" }));
        expect(question()).not.toBeInTheDocument();
        now += 10;
        fireEvent.click(cancelButton());
        expect(question()).toBeInTheDocument();

        fireEvent.keyDown(document, { key: "Escape" });
        expect(question()).not.toBeInTheDocument();
        now += 10;
        fireEvent.click(cancelButton());
        expect(question()).toBeInTheDocument();

        fireEvent.mouseDown(document.body);
        expect(question()).not.toBeInTheDocument();
        now += 10;
        fireEvent.click(cancelButton());
        expect(question()).toBeInTheDocument();
      } finally {
        nowSpy.mockRestore();
      }
    });
  });
});
