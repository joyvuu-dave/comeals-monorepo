import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { MemoryRouter, Routes, Route, useLocation } from "react-router";

// date_box.jsx calls Modal.setAppElement("#root") at import time.
vi.hoisted(() => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
});

// DateBox loads the history modal's content with React.lazy. Here a
// stand-in shows which meal it asked for; the real component has its own
// tests (history_show.test.jsx). Loading the real one here also broke the
// coverage gate at random (#128): a module loaded through a dynamic
// import reports a wrapper offset of 0, and vitest's v8 merge keeps the
// offset of whichever coverage file it reads last, so history/show.jsx's
// branches were mapped 209 characters off on about half the runs.
vi.mock("../../../app/frontend/src/components/history/show.jsx", () => ({
  default: ({ id }) => <p>History of meal {id}</p>,
}));

import dayjs from "dayjs";
import advancedFormat from "dayjs/plugin/advancedFormat";
import relativeTime from "dayjs/plugin/relativeTime";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import { MEAL_EDIT_PATH } from "../../../app/frontend/src/routes.js";
import DateBox from "../../../app/frontend/src/components/meal/date_box.jsx";
import { useDeviceZone } from "../helpers/device_zone.js";

// index.jsx registers these plugins at app startup. The "Do" ordinal in
// the top date needs one, and "in 2 days" the other.
dayjs.extend(advancedFormat);
dayjs.extend(relativeTime);

// The spy annotations stop MobX from wrapping them in actions, which
// would hide them from toHaveBeenCalled.
function makeStore(overrides = {}) {
  return observable(
    {
      mealLoading: false,
      communityToday: "2026-01-15",
      cancelledPending: false,
      meal: {
        id: 42,
        date: "2026-01-15",
        prevId: 41,
        nextId: 43,
        closed: false,
        reconciled: false,
        cancelled: false,
      },
      goToMeal: vi.fn(),
      teardownCalendarPage: vi.fn(),
      billsPendingFor: vi.fn(() => false),
      setCancelled: vi.fn(),
      ...overrides,
    },
    {
      goToMeal: false,
      teardownCalendarPage: false,
      billsPendingFor: false,
      setCancelled: false,
    },
  );
}

function LocationEcho() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}</span>;
}

function renderBox(store, path = "/meals/42/edit/") {
  return render(
    <StoreContext.Provider value={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={MEAL_EDIT_PATH} element={<DateBox />} />
        </Routes>
        <LocationEcho />
      </MemoryRouter>
    </StoreContext.Provider>,
  );
}

describe("DateBox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("tears down the calendar and loads the meal from the URL on mount", () => {
    const store = makeStore();
    renderBox(store);
    expect(store.teardownCalendarPage).toHaveBeenCalledTimes(1);
    expect(store.goToMeal).toHaveBeenCalledWith("42");
  });

  it("shows the meal date, Today, and the OPEN state", () => {
    renderBox(makeStore());
    expect(screen.getByText("Thu, Jan 15th")).toBeInTheDocument();
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.getByText("OPEN")).toBeInTheDocument();
  });

  it("shows CLOSED and RECONCILED states", () => {
    const store = makeStore();
    store.meal.closed = true;
    const { unmount } = renderBox(store);
    expect(screen.getByText("CLOSED")).toBeInTheDocument();
    unmount();

    const reconciled = makeStore();
    reconciled.meal.closed = true;
    reconciled.meal.reconciled = true;
    renderBox(reconciled);
    expect(screen.getByText("RECONCILED")).toBeInTheDocument();
  });

  // ADR 0011 rule 11. A settled cancelled dinner still says CANCELLED:
  // that is why nobody was charged for it.
  it("shows CANCELLED over CLOSED, and over RECONCILED", () => {
    for (const reconciled of [false, true]) {
      const store = makeStore();
      store.meal.closed = true;
      store.meal.cancelled = true;
      store.meal.reconciled = reconciled;
      const { unmount } = renderBox(store);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
        /^CANCELLED$/,
      );
      unmount();
    }
  });

  it("shows the Cancel button under the state, and none while no meal is loaded", () => {
    const { unmount } = renderBox(makeStore());
    expect(
      screen.getByRole("button", { name: "Cancel this dinner" }),
    ).toHaveTextContent("Cancel");
    unmount();

    renderBox(makeStore({ meal: null }));
    expect(
      screen.queryByRole("button", { name: "Cancel this dinner" }),
    ).not.toBeInTheDocument();
  });

  it("the arrows navigate to the neighbor meals", () => {
    renderBox(makeStore());
    fireEvent.click(screen.getByRole("button", { name: "Next meal" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/meals/43/edit");
  });

  it("a null neighbor id never navigates", () => {
    const store = makeStore();
    store.meal.prevId = null;
    renderBox(store);
    const prev = screen.getByRole("button", { name: "Previous meal" });
    expect(prev).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(prev);
    expect(screen.getByTestId("location")).toHaveTextContent(
      /^\/meals\/42\/edit\/$/,
    );
  });

  // At the first and the last meal the server sends the meal's own id
  // for the missing neighbour, never null (MealFormSerializer, #113).
  // That arrow is disabled and a tap stays on the meal. The other arrow
  // still works.
  it.each([
    ["last", "Next meal", "Previous meal", { prevId: 41, nextId: 42 }],
    ["first", "Previous meal", "Next meal", { prevId: 42, nextId: 43 }],
  ])(
    "the %s meal's outward arrow is disabled when the neighbour id is the meal's own",
    (_end, arrowName, otherArrowName, ids) => {
      const store = makeStore();
      Object.assign(store.meal, ids);
      renderBox(store);

      expect(
        screen.getByRole("button", { name: otherArrowName }),
      ).toHaveAttribute("aria-disabled", "false");
      const arrow = screen.getByRole("button", { name: arrowName });
      expect(arrow).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(arrow);
      expect(screen.getByTestId("location")).toHaveTextContent(
        /^\/meals\/42\/edit\/$/,
      );
    },
  );

  it("opens the history modal for the meal on the history path", async () => {
    renderBox(makeStore(), "/meals/42/edit/history/");
    expect(
      screen.getByRole("dialog", { name: "Meal History" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("History of meal 42")).toBeInTheDocument();
  });

  it("the previous arrow navigates back, and a null next id never navigates", () => {
    const store = makeStore();
    store.meal.nextId = null;
    renderBox(store);

    fireEvent.click(screen.getByRole("button", { name: "Next meal" }));
    expect(screen.getByTestId("location")).toHaveTextContent(
      /^\/meals\/42\/edit\/$/,
    );

    fireEvent.click(screen.getByRole("button", { name: "Previous meal" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/meals/41/edit");
  });

  it("the arrows answer Enter and Space, and no other key", () => {
    renderBox(makeStore());
    const next = screen.getByRole("button", { name: "Next meal" });
    const prev = screen.getByRole("button", { name: "Previous meal" });

    fireEvent.keyDown(next, { key: "a" });
    fireEvent.keyDown(prev, { key: "a" });
    expect(screen.getByTestId("location")).toHaveTextContent(
      /^\/meals\/42\/edit\/$/,
    );

    fireEvent.keyDown(next, { key: "Enter" });
    expect(screen.getByTestId("location")).toHaveTextContent("/meals/43/edit");
    fireEvent.keyDown(prev, { key: " " });
    expect(screen.getByTestId("location")).toHaveTextContent("/meals/41/edit");
  });

  // A mousedown on an arrow must not move focus off whatever is being
  // edited, so the arrow swallows it.
  it("a mousedown on an arrow is swallowed", () => {
    renderBox(makeStore());
    const swallowed = !fireEvent.mouseDown(
      screen.getByRole("button", { name: "Next meal" }),
    );
    expect(swallowed).toBe(true);
    const swallowedPrev = !fireEvent.mouseDown(
      screen.getByRole("button", { name: "Previous meal" }),
    );
    expect(swallowedPrev).toBe(true);
  });

  it("says Yesterday and Tomorrow for the neighbor days", () => {
    const yesterday = makeStore();
    yesterday.meal.date = "2026-01-14";
    const { unmount } = renderBox(yesterday);
    expect(screen.getByText("Yesterday")).toBeInTheDocument();
    unmount();

    const tomorrow = makeStore();
    tomorrow.meal.date = "2026-01-16";
    renderBox(tomorrow);
    expect(screen.getByText("Tomorrow")).toBeInTheDocument();
  });

  // Havana's clocks skip from midnight to 01:00 on Sunday, Mar 8, 2026.
  // Read in the device's zone, that Sunday started at 01:00 and Monday
  // at midnight, 23 hours later, which counted as 0 days: Monday's meal
  // said "Today", and Tuesday's "Tomorrow" (#129).
  describe("on a device in Havana, on Sunday, Mar 8, 2026", () => {
    useDeviceZone("America/Havana");

    it.each([
      ["2026-03-07", "Sat, Mar 7th", "Yesterday"],
      ["2026-03-08", "Sun, Mar 8th", "Today"],
      ["2026-03-09", "Mon, Mar 9th", "Tomorrow"],
      ["2026-03-10", "Tue, Mar 10th", "in 2 days"],
    ])("shows the meal on %s as %s, %s", (day, label, words) => {
      const store = makeStore({ communityToday: "2026-03-08" });
      store.meal.date = day;
      renderBox(store);
      expect(screen.getByText(label)).toBeInTheDocument();
      expect(screen.getByText(words)).toBeInTheDocument();
    });
  });

  it("Escape closes the history modal back to the meal", () => {
    renderBox(makeStore(), "/meals/42/edit/history/");
    expect(document.title).toBe(
      "Meal History - Dinner Thu, Jan 15th - Comeals",
    );
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Escape",
      keyCode: 27,
    });
    expect(screen.getByTestId("location")).toHaveTextContent(
      /^\/meals\/42\/edit$/,
    );
    expect(document.title).toBe("Dinner Thu, Jan 15th - Comeals");
  });

  it("sets document.title to Dinner - Comeals before a meal date loads", () => {
    const store = makeStore();
    store.meal = null;
    renderBox(store);
    expect(document.title).toBe("Dinner - Comeals");
  });

  it("loads nothing while the store has no meal", () => {
    const store = makeStore();
    renderBox(store);
    expect(store.goToMeal).toHaveBeenCalledTimes(1);

    act(() => {
      runInAction(() => {
        store.meal = null;
      });
    });
    expect(screen.getByText("loading...")).toBeInTheDocument();
    expect(store.goToMeal).toHaveBeenCalledTimes(1);
  });

  it("gives every status heading tabindex=-1 so script can focus it without adding a Tab stop", () => {
    const cases = [
      [{ closed: false, reconciled: false, cancelled: false }, "OPEN"],
      [{ closed: true, reconciled: false, cancelled: false }, "CLOSED"],
      [{ closed: true, reconciled: true, cancelled: false }, "RECONCILED"],
      [{ closed: false, reconciled: false, cancelled: true }, "CANCELLED"],
    ];
    for (const [mealFlags, text] of cases) {
      const store = makeStore();
      Object.assign(store.meal, mealFlags);
      const { unmount } = renderBox(store);
      const heading = screen.getByRole("heading", { level: 1, name: text });
      expect(heading).toHaveAttribute("tabindex", "-1");
      heading.focus();
      expect(heading).toHaveFocus();
      unmount();
    }
  });
});
