import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
vi.mock("axios", () => import("../mocks/axios.js"));
vi.mock("idb-keyval", () => import("../mocks/idb_keyval.js"));
import axios from "axios";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import CloseButton from "../../../app/frontend/src/components/meal/close_button.jsx";
import ToastContainer from "../../../app/frontend/src/components/app/toast_container.jsx";
import toastStore from "../../../app/frontend/src/stores/toast_store.ts";
import { createDataStore, stage } from "../helpers/create_data_store.js";
import { vitestWaitFor } from "../helpers/wait_for.js";
import FakeResizeObserver from "../helpers/fake_resize_observer.js";

function makeStore(overrides = {}) {
  return observable(
    {
      mealLoading: false,
      closedPending: false,
      cooksMissingCost: [],
      meal: { id: 42, date: "2026-01-15", closed: false, frozen: false },
      toggleClosed: vi.fn(),
      ...overrides,
    },
    { toggleClosed: false },
  );
}

function renderButton(store) {
  return render(
    <StoreContext.Provider value={store}>
      <CloseButton />
    </StoreContext.Provider>,
  );
}

describe("CloseButton", () => {
  it("is green while the meal is open, red once closed", () => {
    const store = makeStore();
    renderButton(store);
    const button = screen.getByRole("button", { name: "Open / Close Meal" });
    expect(button).toHaveClass("button-success");

    act(() => {
      runInAction(() => {
        store.meal.closed = true;
      });
    });
    expect(button).toHaveClass("button-danger");
  });

  it("closes right away when every cook has a cost", () => {
    const store = makeStore();
    renderButton(store);
    fireEvent.click(screen.getByRole("button", { name: "Open / Close Meal" }));
    expect(store.toggleClosed).toHaveBeenCalledTimes(1);
  });

  it("asks first when a cook's cost is blank", () => {
    const store = makeStore({ cooksMissingCost: ["Bob Johnson"] });
    renderButton(store);
    fireEvent.click(screen.getByRole("button", { name: "Open / Close Meal" }));

    expect(store.toggleClosed).not.toHaveBeenCalled();
    expect(
      screen.getByText(/hasn’t entered a cost yet\. Close the meal anyway\?/),
    ).toBeInTheDocument();
  });

  it("Yes on the confirm closes the meal and keeps focus on the button", () => {
    const store = makeStore({
      cooksMissingCost: ["Bob Johnson"],
      toggleClosed: vi.fn(() => {
        runInAction(() => {
          store.closedPending = true;
        });
      }),
    });
    renderButton(store);
    const button = screen.getByRole("button", { name: "Open / Close Meal" });
    fireEvent.click(button);

    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(store.toggleClosed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();

    act(() => {
      runInAction(() => {
        store.closedPending = false;
      });
    });
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(button).toHaveFocus();
  });

  it("marks the button aria-disabled, keeps focus, and ignores clicks while a close save waits", () => {
    const store = makeStore({
      closedPending: true,
      cooksMissingCost: ["Bob Johnson"],
    });
    renderButton(store);
    const button = screen.getByRole("button", { name: "Open / Close Meal" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();

    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(store.toggleClosed).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  // Meal#frozen: the meal is settled or cancelled.
  it("is disabled once the meal is frozen", () => {
    const store = makeStore({ meal: { closed: true, frozen: true } });
    renderButton(store);
    expect(
      screen.getByRole("button", { name: "Open / Close Meal" }),
    ).toBeDisabled();
  });

  it("names no one when more than one cook's cost is blank", () => {
    const store = makeStore({
      cooksMissingCost: ["Bob Johnson", "Jane Smith"],
    });
    renderButton(store);
    fireEvent.click(screen.getByRole("button", { name: "Open / Close Meal" }));

    expect(
      screen.getByText(/Some cooks haven’t entered a cost yet/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Bob Johnson")).not.toBeInTheDocument();
  });

  it("No on the confirm leaves the meal open and returns focus to the button", () => {
    const store = makeStore({ cooksMissingCost: ["Bob Johnson"] });
    renderButton(store);
    const button = screen.getByRole("button", { name: "Open / Close Meal" });
    fireEvent.click(button);

    fireEvent.click(screen.getByRole("button", { name: "No" }));
    expect(store.toggleClosed).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();

    fireEvent.click(button);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  describe("with real DataStore: wait through reload and status words", () => {
    const mealJson = (closed) => ({
      id: 1,
      date: "2026-01-15",
      description: "",
      closed,
      closed_at: closed ? "2026-01-15T18:00:00Z" : null,
      reconciled: false,
      cancelled: false,
      max: null,
      next_id: 1,
      prev_id: 1,
      residents: [
        {
          id: 10,
          meal_id: 1,
          name: "Bob Johnson",
          short_name: "Bob",
          attending: true,
          attending_at: null,
          late: false,
          vegetarian: false,
          can_cook: true,
          active: true,
        },
      ],
      guests: [],
      bills: [{ resident_id: 10, amount: "0.00", no_cost: false }],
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

    it("waits through the follow-up load, announces Meal closed., Meal open., and Meal closed. again, and says nothing on failure or live update", async () => {
      const store = createDataStore({ mealProps: { closed: false } });
      stage(store, () => {
        store.loadData(mealJson(false), "server");
      });
      render(
        <StoreContext.Provider value={store}>
          <CloseButton />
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

      const button = screen.getByRole("button", { name: "Open / Close Meal" });
      const atFocusIn = [];
      button.addEventListener("focusin", () => {
        atFocusIn.push(button.getAttribute("aria-disabled"));
      });
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      expect(atFocusIn).toEqual(["true"]);

      await vitestWaitFor(() => expect(resolveReload).toBeDefined());
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveFocus();
      expect(screen.getByRole("status")).toHaveTextContent("");

      // Pressing during the follow-up load does nothing.
      fireEvent.click(button);
      expect(axios).toHaveBeenCalledTimes(1);

      resolveReload({ status: 200, data: mealJson(true) });
      await vitestWaitFor(() =>
        expect(button).not.toHaveAttribute("aria-disabled"),
      );
      expect(button).toHaveFocus();
      expect(screen.getByRole("status")).toHaveTextContent("Meal closed.");
      const firstId = toastStore.politeAnnouncement?.id;

      // Reopen announces "Meal open.".
      axios.get.mockImplementationOnce(() =>
        Promise.resolve({ status: 200, data: mealJson(false) }),
      );
      fireEvent.click(button);
      await vitestWaitFor(() =>
        expect(screen.getByRole("status")).toHaveTextContent("Meal open."),
      );

      // Close again announces "Meal closed." a second time with a new id.
      axios.get.mockImplementationOnce(() =>
        Promise.resolve({ status: 200, data: mealJson(true) }),
      );
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
      await vitestWaitFor(() =>
        expect(screen.getByRole("status")).toHaveTextContent("Meal closed."),
      );
      expect(toastStore.politeAnnouncement?.id).not.toBe(firstId);

      // Failed save announces nothing in the polite status line.
      toastStore.clearAll();
      axios.mockRejectedValueOnce({
        response: { status: 500, data: { message: "Close failed." } },
      });
      axios.get.mockImplementationOnce(() =>
        Promise.resolve({ status: 200, data: mealJson(true) }),
      );
      fireEvent.click(button);
      await vitestWaitFor(() =>
        expect(button).not.toHaveAttribute("aria-disabled"),
      );
      expect(screen.getByRole("status")).toHaveTextContent("");

      // A live update changing closed announces nothing.
      toastStore.clearAll();
      axios.get.mockImplementationOnce(() =>
        Promise.resolve({ status: 200, data: mealJson(false) }),
      );
      store.loadDataAsync();
      await vitestWaitFor(() => expect(store.meal.closed).toBe(false));
      expect(screen.getByRole("status")).toHaveTextContent("");
    });
  });

  describe("moving focus to the status heading when the meal freezes", () => {
    function renderWithStatus(store) {
      return render(
        <StoreContext.Provider value={store}>
          <h1 tabIndex={-1} data-meal-status="true">
            OPEN
          </h1>
          <CloseButton />
          <button type="button">Other</button>
        </StoreContext.Provider>,
      );
    }

    it("moves focus to the status heading when the focused button becomes disabled", () => {
      const store = makeStore();
      renderWithStatus(store);
      const button = screen.getByRole("button", { name: "Open / Close Meal" });
      const status = screen.getByRole("heading", { level: 1 });

      button.focus();
      expect(button).toHaveFocus();

      act(() => {
        runInAction(() => {
          store.meal.frozen = true;
        });
      });

      expect(button).toBeDisabled();
      expect(status).toHaveFocus();
    });

    it("closes an open confirm bar so that it does not come back, and moves focus to the status heading when the meal freezes", () => {
      const store = makeStore({ cooksMissingCost: ["Bob Johnson"] });
      renderWithStatus(store);
      const button = screen.getByRole("button", { name: "Open / Close Meal" });
      const status = screen.getByRole("heading", { level: 1 });

      fireEvent.click(button);
      expect(screen.getByRole("button", { name: "No" })).toHaveFocus();

      act(() => {
        runInAction(() => {
          store.meal.frozen = true;
        });
      });

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(button).toBeDisabled();
      expect(status).toHaveFocus();

      // If the dinner is later restored (unfrozen), the old question does not come back.
      act(() => {
        runInAction(() => {
          store.meal.frozen = false;
        });
      });
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    it("moves focus to the status heading when Yes freezes the meal immediately", () => {
      const store = makeStore({
        cooksMissingCost: ["Bob Johnson"],
        toggleClosed: vi.fn(() => {
          runInAction(() => {
            store.meal.frozen = true;
          });
        }),
      });
      renderWithStatus(store);
      const button = screen.getByRole("button", { name: "Open / Close Meal" });
      const status = screen.getByRole("heading", { level: 1 });

      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));

      expect(button).toBeDisabled();
      expect(status).toHaveFocus();
    });

    it("leaves focus alone when focus is on another control, on body after blur, or after outside-click dismiss", () => {
      const store = makeStore({ cooksMissingCost: ["Bob Johnson"] });
      renderWithStatus(store);
      const button = screen.getByRole("button", { name: "Open / Close Meal" });
      const other = screen.getByRole("button", { name: "Other" });
      const status = screen.getByRole("heading", { level: 1 });

      // Focus moved to another button before freeze.
      button.focus();
      other.focus();
      act(() => {
        runInAction(() => {
          store.meal.frozen = true;
        });
      });
      expect(other).toHaveFocus();

      // Unfreeze, focus button, then blur to body before freeze.
      act(() => {
        runInAction(() => {
          store.meal.frozen = false;
        });
      });
      button.focus();
      button.blur();
      act(() => {
        runInAction(() => {
          store.meal.frozen = true;
        });
      });
      expect(status).not.toHaveFocus();

      // Unfreeze, open bar, dismiss by outside mousedown (focus goes to body), then freeze.
      act(() => {
        runInAction(() => {
          store.meal.frozen = false;
        });
      });
      fireEvent.click(button);
      expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
      fireEvent.mouseDown(document.body);
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      act(() => {
        runInAction(() => {
          store.meal.frozen = true;
        });
      });
      expect(status).not.toHaveFocus();
    });

    it("does not throw when the meal freezes and no status heading is rendered", () => {
      const store = makeStore();
      renderButton(store);
      const button = screen.getByRole("button", { name: "Open / Close Meal" });
      button.focus();
      expect(() => {
        act(() => {
          runInAction(() => {
            store.meal.frozen = true;
          });
        });
      }).not.toThrow();
    });

    it("returns focus to Open / Close Meal when its confirm bar closes by itself while focus is inside", () => {
      let now = 10_000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        const store = makeStore({ cooksMissingCost: ["Bob Johnson"] });
        renderWithStatus(store);
        const button = screen.getByRole("button", {
          name: "Open / Close Meal",
        });
        const other = screen.getByRole("button", { name: "Other" });

        // 1. Missing costs filled in while the bar is open -> focus returns to button.
        fireEvent.click(button);
        expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
        act(() => {
          runInAction(() => {
            store.cooksMissingCost = [];
          });
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(button).toHaveFocus();

        // 2. Meal closed by another person while the bar is open -> focus returns to button.
        // Move the clock past the 400 ms in which the button takes no press
        // after its bar closed by itself, then open the bar again.
        now += 400;
        act(() => {
          runInAction(() => {
            store.cooksMissingCost = ["Bob Johnson"];
          });
        });
        fireEvent.click(button);
        expect(screen.getByRole("button", { name: "No" })).toHaveFocus();
        act(() => {
          runInAction(() => {
            store.meal.closed = true;
          });
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(button).toHaveFocus();

        // 3. Focus moved elsewhere before the bar closes by itself -> stays elsewhere.
        now += 400;
        act(() => {
          runInAction(() => {
            store.meal.closed = false;
          });
        });
        fireEvent.click(button);
        other.focus();
        act(() => {
          runInAction(() => {
            store.cooksMissingCost = [];
          });
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(other).toHaveFocus();
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("ignores a press for 400 ms after its confirm bar closes by itself and works at 400 ms", () => {
      let now = 10_000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        // 1. Missing costs filled in while focus is on Yes -> blocked at 399 ms, works at 400 ms.
        const store = makeStore({ cooksMissingCost: ["Bob Johnson"] });
        const { unmount } = renderWithStatus(store);
        const button = screen.getByRole("button", {
          name: "Open / Close Meal",
        });

        fireEvent.click(button);
        const yes = screen.getByRole("button", { name: "Yes" });
        yes.focus();
        expect(yes).toHaveFocus();

        act(() => {
          runInAction(() => {
            store.cooksMissingCost = [];
          });
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(button).toHaveFocus();
        expect(button).not.toHaveAttribute("aria-disabled");

        now += 399;
        fireEvent.click(button);
        expect(store.toggleClosed).not.toHaveBeenCalled();

        now += 1;
        fireEvent.click(button);
        expect(store.toggleClosed).toHaveBeenCalledTimes(1);
        unmount();

        // 2. Meal closed by another person while focus is on Yes -> blocked at 399 ms, works at 400 ms.
        const store2 = makeStore({ cooksMissingCost: ["Bob Johnson"] });
        const { unmount: unmount2 } = renderWithStatus(store2);
        const button2 = screen.getByRole("button", {
          name: "Open / Close Meal",
        });

        fireEvent.click(button2);
        screen.getByRole("button", { name: "Yes" }).focus();
        act(() => {
          runInAction(() => {
            store2.meal.closed = true;
          });
        });
        expect(button2).toHaveFocus();
        expect(button2).not.toHaveAttribute("aria-disabled");

        now += 399;
        fireEvent.click(button2);
        expect(store2.toggleClosed).not.toHaveBeenCalled();

        now += 1;
        fireEvent.click(button2);
        expect(store2.toggleClosed).toHaveBeenCalledTimes(1);
        unmount2();

        // 3. After No, Escape, or a click outside, a press right away still works.
        const store3 = makeStore({ cooksMissingCost: ["Bob Johnson"] });
        renderWithStatus(store3);
        const button3 = screen.getByRole("button", {
          name: "Open / Close Meal",
        });

        fireEvent.click(button3);
        fireEvent.click(screen.getByRole("button", { name: "No" }));
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        now += 10;
        fireEvent.click(button3);
        expect(screen.getByRole("alertdialog")).toBeInTheDocument();

        fireEvent.keyDown(document, { key: "Escape" });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        now += 10;
        fireEvent.click(button3);
        expect(screen.getByRole("alertdialog")).toBeInTheDocument();

        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        now += 10;
        fireEvent.click(button3);
        expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("does not move focus to the status heading when switching to a frozen meal through an unloaded placeholder, and still moves it on a later freeze", () => {
      // 1. Focus on Open / Close Meal -> switch to unloaded placeholder Meal 43
      //    (date: null, frozen: false) -> Meal 43 loads as frozen. Focus must
      //    not move to the status heading.
      const store = makeStore();
      renderWithStatus(store);
      const button = screen.getByRole("button", { name: "Open / Close Meal" });
      const status = screen.getByRole("heading", { level: 1 });
      button.focus();
      expect(button).toHaveFocus();

      act(() => {
        runInAction(() => {
          store.meal = { id: 43, date: null, closed: false, frozen: false };
        });
      });
      expect(button).toHaveFocus();

      act(() => {
        runInAction(() => {
          store.meal.date = "2026-01-16";
          store.meal.closed = true;
          store.meal.frozen = true;
        });
      });
      expect(button).toBeDisabled();
      expect(status).not.toHaveFocus();

      // 2. Focus stays on the button through the placeholder to an OPEN Meal 44 -> later live
      //    update freezes Meal 44 -> focus moves to the status heading.
      act(() => {
        runInAction(() => {
          store.meal = {
            id: 42,
            date: "2026-01-15",
            closed: false,
            frozen: false,
          };
        });
      });
      button.focus();
      expect(button).toHaveFocus();

      act(() => {
        runInAction(() => {
          store.meal = { id: 44, date: null, closed: false, frozen: false };
        });
      });
      act(() => {
        runInAction(() => {
          store.meal.date = "2026-01-17";
        });
      });
      expect(button).toHaveFocus();

      act(() => {
        runInAction(() => {
          store.meal.frozen = true;
        });
      });
      expect(button).toBeDisabled();
      expect(status).toHaveFocus();
    });
  });
});
