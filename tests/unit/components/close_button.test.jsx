import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import CloseButton from "../../../app/frontend/src/components/meal/close_button.jsx";

function makeStore(overrides = {}) {
  return observable(
    {
      mealLoading: false,
      closedPending: false,
      cooksMissingCost: [],
      meal: { closed: false, frozen: false },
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

  it("Yes on the confirm closes the meal", () => {
    const store = makeStore({ cooksMissingCost: ["Bob Johnson"] });
    renderButton(store);
    fireEvent.click(screen.getByRole("button", { name: "Open / Close Meal" }));

    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(store.toggleClosed).toHaveBeenCalledTimes(1);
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
});
