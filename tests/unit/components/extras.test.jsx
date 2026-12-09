import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { observable } from "mobx";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import Extras from "../../../app/frontend/src/components/meal/extras.jsx";

// The `setExtras: false` annotation stops MobX from wrapping the spy
// in an action, which would hide it from toHaveBeenCalled.
function makeStore(mealOverrides = {}) {
  const meal = observable(
    {
      closed: true,
      frozen: false,
      extras: null,
      extrasLocked: false,
      setExtras: vi.fn(),
      ...mealOverrides,
    },
    { setExtras: false },
  );
  return observable({ meal });
}

function renderExtras(store) {
  return render(
    <StoreContext.Provider value={store}>
      <Extras />
    </StoreContext.Provider>,
  );
}

describe("Extras", () => {
  it("shows radio buttons 0 through 8 on a closed meal", () => {
    renderExtras(makeStore());
    for (let val = 0; val <= 8; val++) {
      expect(screen.getByLabelText(`Set Extras to ${val}`)).toBeInTheDocument();
    }
  });

  it("checks the box matching the meal's extras", () => {
    renderExtras(makeStore({ extras: 3 }));
    expect(screen.getByLabelText("Set Extras to 3")).toBeChecked();
    expect(screen.getByLabelText("Set Extras to 2")).not.toBeChecked();
  });

  it("clicking a box calls setExtras with its value", () => {
    const store = makeStore();
    renderExtras(store);
    fireEvent.click(screen.getByLabelText("Set Extras to 5"));
    expect(store.meal.setExtras).toHaveBeenCalledWith("5");
  });

  // Meal#frozen: the meal is settled or cancelled.
  it("disables the boxes once the meal is frozen", () => {
    renderExtras(makeStore({ frozen: true }));
    expect(screen.getByLabelText("Set Extras to 1")).toBeDisabled();
  });

  // Meal#extrasLocked: an Extras save, or a request from the sign-up
  // list, is waiting (S4). Keep the inputs focusable with aria-disabled
  // instead of HTML disabled so keyboard focus does not drop to body
  // while a save runs, and ignore clicks until the lock clears.
  it("marks the boxes aria-disabled and ignores clicks while Extras are locked", () => {
    const store = makeStore({ extrasLocked: true });
    renderExtras(store);
    const box = screen.getByLabelText("Set Extras to 1");
    expect(box).not.toBeDisabled();
    expect(box).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(box);
    expect(store.meal.setExtras).not.toHaveBeenCalled();
  });

  it("leaves the boxes usable while nothing waits", () => {
    renderExtras(makeStore());
    const box = screen.getByLabelText("Set Extras to 1");
    expect(box).toBeEnabled();
    expect(box).not.toHaveAttribute("aria-disabled");
  });

  it("renders unchecked boxes safely before a meal has loaded", () => {
    renderExtras(observable({ meal: null }));
    const box = screen.getByLabelText("Set Extras to 1");
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    expect(() => fireEvent.click(box)).not.toThrow();
  });
});
