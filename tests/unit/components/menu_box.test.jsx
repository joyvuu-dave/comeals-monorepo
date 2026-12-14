import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import MenuBox from "../../../app/frontend/src/components/meal/menu_box.jsx";
import { SAVE_DEBOUNCE_MS } from "../../../app/frontend/src/helpers/helpers.js";

function makeStore(overrides = {}, mealOverrides = {}) {
  return observable(
    {
      meal: {
        id: 42,
        description: "Pasta night",
        descriptionNotSaved: false,
        closed: false,
        reconciled: false,
        ...mealOverrides,
      },
      mealLoading: false,
      setDescriptionOn: vi.fn(),
      noteMenuTyping: vi.fn(),
      ...overrides,
    },
    { setDescriptionOn: false, noteMenuTyping: false },
  );
}

function renderBox(store) {
  return render(
    <StoreContext.Provider value={store}>
      <MenuBox />
    </StoreContext.Provider>,
  );
}

describe("MenuBox", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the meal description", () => {
    renderBox(makeStore());
    expect(screen.getByLabelText("Enter meal description")).toHaveDisplayValue(
      "Pasta night",
    );
  });

  it("delivers typed text after the save debounce, not before", () => {
    vi.useFakeTimers();
    const store = makeStore();
    renderBox(store);

    const textarea = screen.getByLabelText("Enter meal description");
    fireEvent.change(textarea, { target: { value: "Tacos" } });

    expect(store.noteMenuTyping).toHaveBeenCalledWith(store.meal);
    expect(store.setDescriptionOn).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50);
    });
    expect(store.setDescriptionOn).toHaveBeenCalledWith(store.meal, "Tacos");
  });

  it("delivers undelivered text when the textarea unmounts", () => {
    vi.useFakeTimers();
    const store = makeStore();
    const { unmount } = renderBox(store);

    fireEvent.change(screen.getByLabelText("Enter meal description"), {
      target: { value: "Tacos" },
    });
    unmount();

    expect(store.setDescriptionOn).toHaveBeenCalledWith(store.meal, "Tacos");

    // The timer the typing started must not fire after unmount and
    // deliver the same text a second time.
    act(() => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50);
    });
    expect(store.setDescriptionOn).toHaveBeenCalledTimes(1);
  });

  it("shows the not-saved warning when a save is failing", () => {
    const store = makeStore();
    renderBox(store);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    act(() => {
      runInAction(() => {
        store.meal.descriptionNotSaved = true;
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Not saved — will retry",
    );
  });

  it("freezes the textarea while the meal loads or is closed", () => {
    const loading = makeStore({ mealLoading: true });
    const { unmount } = renderBox(loading);
    expect(screen.getByLabelText("Enter meal description")).toBeDisabled();
    unmount();

    const closed = makeStore({}, { closed: true });
    renderBox(closed);
    expect(screen.getByLabelText("Enter meal description")).toBeDisabled();
  });

  it("disables the textarea on a settled dinner that was never closed (#352)", () => {
    const settledOpen = makeStore({}, { reconciled: true, closed: false });
    renderBox(settledOpen);
    expect(screen.getByLabelText("Enter meal description")).toBeDisabled();
  });

  // The store echoes a saved description back through the prop. When
  // it is the text already on screen, the textarea keeps it; when the
  // description was cleared to null, the textarea shows nothing.
  it("takes a changed description from the store, and null as empty", () => {
    const store = makeStore();
    renderBox(store);
    const textarea = screen.getByLabelText("Enter meal description");
    fireEvent.change(textarea, { target: { value: "Tacos" } });

    act(() => {
      runInAction(() => {
        store.meal.description = "Tacos";
      });
    });
    expect(textarea).toHaveDisplayValue("Tacos");

    act(() => {
      runInAction(() => {
        store.meal.description = null;
      });
    });
    expect(textarea).toHaveDisplayValue("");
  });
});
