import { describe, it, expect, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  createEvent,
  act,
} from "@testing-library/react";
import { observable } from "mobx";
import { StoreContext } from "../../../app/frontend/src/helpers/store_context.jsx";
import DayPickerInput from "../../../app/frontend/src/components/common/day_picker_input.tsx";
import { useDeviceZone } from "../helpers/device_zone.js";
import { pickerButton } from "../helpers/day_picker.js";

// The picker marks the community's today, which it reads in the store.
function renderPicker(props, communityToday = "2026-01-15") {
  return render(
    <StoreContext.Provider value={observable({ communityToday })}>
      <DayPickerInput id="day" {...props} />
    </StoreContext.Provider>,
  );
}

// The accessible names of the buttons a role query finds, in the
// same way getAllByRole("button", { name }) works them out: only for
// buttons a person can reach (not hidden).
function buttonNames() {
  const names = [];
  screen.queryAllByRole("button", {
    name: (name) => {
      names.push(name);
      return false;
    },
  });
  return names;
}

describe("DayPickerInput", () => {
  it("shows the value as MM/DD/YYYY", () => {
    renderPicker({ value: "2026-01-15" });
    expect(screen.getByDisplayValue("01/15/2026")).toBeInTheDocument();
  });

  // A placeholder is only a hint: in the value it would look like a
  // chosen day, and a screen reader would read it as the value.
  it("shows the placeholder as a hint, not as the value, when there is no value", () => {
    renderPicker({ placeholder: "Pick a day" });
    const input = screen.getByPlaceholderText("Pick a day");
    expect(input).toHaveDisplayValue("");
    expect(input).toHaveAttribute("placeholder", "Pick a day");
  });

  it("is empty with no value and no placeholder", () => {
    renderPicker({});
    const input = screen.getByRole("textbox");
    expect(input).toHaveDisplayValue("");
    expect(input).toHaveAttribute("placeholder", "");
  });

  it("opens the picker on click and reports the chosen day", () => {
    const onDayChange = vi.fn();
    renderPicker({ value: "2026-01-15", onDayChange });

    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    fireEvent.click(screen.getByDisplayValue("01/15/2026"));
    expect(screen.getByRole("grid")).toBeInTheDocument();

    fireEvent.click(pickerButton(/January 20/));
    expect(onDayChange.mock.calls).toEqual([["2026-01-20"]]);

    // Choosing a day closes the picker.
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("hides the grid on outside mousedown, keeps a hidden scroll spacer through blur, and removes it on click", () => {
    render(
      <StoreContext.Provider
        value={observable({ communityToday: "2026-01-15" })}
      >
        <DayPickerInput id="day" value="2026-01-15" />
        <button type="button">Outside</button>
      </StoreContext.Provider>,
    );
    const input = screen.getByDisplayValue("01/15/2026");
    const wrapper = input.parentElement;
    const outside = screen.getByRole("button", { name: "Outside" });
    fireEvent.click(input);
    const grid = screen.getByRole("grid");
    expect(grid).toBeInTheDocument();
    const popup = grid.closest(".rdp-root").parentElement;
    vi.spyOn(popup, "getBoundingClientRect").mockReturnValue({
      width: 320,
      height: 360,
    });

    // Outside mousedown unmounts the picker right away, while an
    // invisible spacer of the popup's width and height stays in wrapper
    // so an overscrolled dialog does not shift before mouseup. The blur
    // that mousedown causes must not remove the spacer.
    fireEvent.mouseDown(outside, { button: 0 });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(wrapper.children).toHaveLength(2);
    expect(wrapper.children[1]).toHaveAttribute("aria-hidden", "true");
    expect(wrapper.children[1]).toHaveStyle({
      position: "absolute",
      width: "320px",
      height: "360px",
      visibility: "hidden",
      pointerEvents: "none",
    });

    fireEvent.blur(input, { relatedTarget: outside });
    expect(wrapper.children).toHaveLength(2);

    fireEvent.mouseUp(outside, { button: 0 });
    fireEvent.click(outside);
    expect(wrapper.children).toHaveLength(1);
  });

  it("removes the hidden scroll spacer after an outside mouseup even when no click fires", () => {
    vi.useFakeTimers();
    try {
      renderPicker({ value: "2026-01-15" });
      const input = screen.getByDisplayValue("01/15/2026");
      const wrapper = input.parentElement;
      fireEvent.click(input);
      expect(screen.getByRole("grid")).toBeInTheDocument();

      fireEvent.mouseDown(document.body, { button: 0 });
      expect(screen.queryByRole("grid")).not.toBeInTheDocument();
      expect(wrapper.children).toHaveLength(2);

      fireEvent.mouseUp(window, { button: 0 });
      expect(wrapper.children).toHaveLength(2);

      act(() => {
        vi.runAllTimers();
      });
      expect(wrapper.children).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets its spacer tracking after an outside click so a later inside mouseup does not clear a new spacer", () => {
    vi.useFakeTimers();
    try {
      render(
        <StoreContext.Provider
          value={observable({ communityToday: "2026-01-15" })}
        >
          <DayPickerInput id="day" value="2026-01-15" />
          <button type="button">Outside</button>
        </StoreContext.Provider>,
      );
      const input = screen.getByDisplayValue("01/15/2026");
      const wrapper = input.parentElement;
      const outside = screen.getByRole("button", { name: "Outside" });

      // Complete one outside click so clearSpacer() runs and resets
      // hasSpacerRef.current to false.
      fireEvent.click(input);
      fireEvent.mouseDown(outside, { button: 0 });
      fireEvent.mouseUp(outside, { button: 0 });
      fireEvent.click(outside);
      expect(wrapper.children).toHaveLength(1);

      // Reopen, fire an inside mouseup (must NOT schedule clearSpacer),
      // then start a new outside mousedown in the same tick.
      fireEvent.click(input);
      const grid = screen.getByRole("grid");
      fireEvent.mouseUp(grid, { button: 0 });
      fireEvent.mouseDown(outside, { button: 0 });
      expect(wrapper.children).toHaveLength(2);

      act(() => {
        vi.runAllTimers();
      });
      expect(wrapper.children).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides immediately and still closes on later blur after mousedown and contextmenu with no release", () => {
    render(
      <StoreContext.Provider
        value={observable({ communityToday: "2026-01-15" })}
      >
        <DayPickerInput id="day" value="2026-01-15" />
        <button type="button">Outside</button>
      </StoreContext.Provider>,
    );
    const input = screen.getByDisplayValue("01/15/2026");
    const outside = screen.getByRole("button", { name: "Outside" });

    for (const press of [
      { button: 0, ctrlKey: true },
      { button: 2, ctrlKey: false },
    ]) {
      fireEvent.click(input);
      expect(screen.getByRole("grid")).toBeInTheDocument();

      fireEvent.mouseDown(outside, press);
      fireEvent.contextMenu(outside, press);
      expect(screen.queryByRole("grid")).not.toBeInTheDocument();

      // Reopening with keyboard and blurring out must still close it.
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByRole("grid")).toBeInTheDocument();
      fireEvent.blur(input, { relatedTarget: outside });
      expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    }
  });

  it("hides immediately and still closes on later blur after mousedown, dragstart, and dragend with no release", () => {
    render(
      <StoreContext.Provider
        value={observable({ communityToday: "2026-01-15" })}
      >
        <DayPickerInput id="day" value="2026-01-15" />
        <button type="button">Outside</button>
      </StoreContext.Provider>,
    );
    const input = screen.getByDisplayValue("01/15/2026");
    const outside = screen.getByRole("button", { name: "Outside" });
    fireEvent.click(input);
    expect(screen.getByRole("grid")).toBeInTheDocument();

    fireEvent.mouseDown(outside, { button: 0 });
    fireEvent.dragStart(outside);
    fireEvent.dragEnd(outside);
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();

    input.focus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("grid")).toBeInTheDocument();
    fireEvent.blur(input, { relatedTarget: outside });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("keeps a reopened picker and a later press spacer intact when reopened before the 0 ms mouseup timer runs", () => {
    vi.useFakeTimers();
    try {
      render(
        <StoreContext.Provider
          value={observable({ communityToday: "2026-01-15" })}
        >
          <DayPickerInput id="day" value="2026-01-15" />
          <button type="button">Outside</button>
        </StoreContext.Provider>,
      );
      const input = screen.getByDisplayValue("01/15/2026");
      const wrapper = input.parentElement;
      const outside = screen.getByRole("button", { name: "Outside" });

      fireEvent.click(input);
      fireEvent.mouseDown(outside, { button: 0 });
      fireEvent.mouseUp(outside, { button: 0 });

      // Before the 0 ms timer fires, press Escape and reopen with Enter.
      input.focus();
      fireEvent.keyDown(input, { key: "Escape" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByRole("grid")).toBeInTheDocument();

      // Start a second outside press before the first timer fires. The
      // old timer must have been cancelled so it does not remove the new
      // press's spacer before mouseup.
      fireEvent.mouseDown(outside, { button: 0 });
      expect(wrapper.children).toHaveLength(2);

      act(() => {
        vi.runAllTimers();
      });
      expect(wrapper.children).toHaveLength(2);

      // Reopen again and verify the timer does not close it either.
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByRole("grid")).toBeInTheDocument();
      act(() => {
        vi.runAllTimers();
      });
      expect(screen.getByRole("grid")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still closes on later blur after an outside mousedown that calls preventDefault and Escape before release", () => {
    render(
      <StoreContext.Provider
        value={observable({ communityToday: "2026-01-15" })}
      >
        <DayPickerInput id="day" value="2026-01-15" />
        <button type="button" onMouseDown={(event) => event.preventDefault()}>
          Outside
        </button>
      </StoreContext.Provider>,
    );
    const input = screen.getByDisplayValue("01/15/2026");
    const outside = screen.getByRole("button", { name: "Outside" });
    input.focus();
    fireEvent.click(input);
    expect(screen.getByRole("grid")).toBeInTheDocument();

    fireEvent.mouseDown(outside, { button: 0 });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape" });

    // Reopen before any release happens, then blur out.
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("grid")).toBeInTheDocument();
    fireEvent.blur(input, { relatedTarget: outside });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("removes a leftover spacer when clicking the field even if a parent stops click propagation", () => {
    const { container } = render(
      <StoreContext.Provider
        value={observable({ communityToday: "2026-01-15" })}
      >
        <DayPickerInput id="day" value="2026-01-15" />
        <button type="button">Outside</button>
      </StoreContext.Provider>,
    );
    const input = screen.getByDisplayValue("01/15/2026");
    const wrapper = input.parentElement;
    const outside = screen.getByRole("button", { name: "Outside" });

    // Open the picker, then start an outside press that is never released
    // so the spacer stays in the wrapper.
    fireEvent.click(input);
    expect(screen.getByRole("grid")).toBeInTheDocument();
    fireEvent.mouseDown(outside, { button: 0 });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(wrapper.children).toHaveLength(2);

    // Stop click propagation above the field before document sees it.
    // Opening the picker by click must remove the spacer in the same
    // update so only the input and the popup remain.
    const stopClick = (event) => event.stopPropagation();
    container.addEventListener("click", stopClick);
    try {
      fireEvent.click(input);
    } finally {
      container.removeEventListener("click", stopClick);
    }

    expect(screen.getByRole("grid")).toBeInTheDocument();
    expect(wrapper.children).toHaveLength(2);
    expect(
      [...wrapper.children].filter(
        (child) => child.getAttribute("aria-hidden") === "true",
      ),
    ).toHaveLength(0);
  });

  it("does not open while disabled", () => {
    renderPicker({ value: "2026-01-15", inputDisabled: true });
    fireEvent.click(screen.getByDisplayValue("01/15/2026"));
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("stays open on a click inside the picker", () => {
    renderPicker({ value: "2026-01-15" });
    fireEvent.click(screen.getByDisplayValue("01/15/2026"));

    const grid = screen.getByRole("grid");
    fireEvent.mouseDown(grid, { button: 0 });
    fireEvent.mouseUp(grid, { button: 0 });
    fireEvent.click(grid);
    expect(screen.getByRole("grid")).toBeInTheDocument();
  });

  it("clicking the chosen day again keeps the date and the picker open", () => {
    const onDayChange = vi.fn();
    renderPicker({ value: "2026-01-15", onDayChange });
    fireEvent.click(screen.getByDisplayValue("01/15/2026"));

    fireEvent.click(pickerButton(/January 15/));
    expect(onDayChange).not.toHaveBeenCalled();
    expect(screen.getByRole("grid")).toBeInTheDocument();
  });

  // Today is the community's, from the store: not the device's, and
  // not UTC's.
  it("marks the community's today", () => {
    renderPicker({ value: "2026-01-15" }, "2026-01-17");
    fireEvent.click(screen.getByDisplayValue("01/15/2026"));

    expect(pickerButton(/^Today, Saturday, January 17,/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Today/ })).toHaveLength(1);
  });

  // A new form has no day yet, and opens on the calendar's month.
  it("opens on the month of defaultMonth when there is no value", () => {
    renderPicker({ defaultMonth: "2026-03-20" });
    fireEvent.click(screen.getByRole("textbox"));

    expect(screen.getByRole("grid", { name: "March 2026" })).toBeVisible();
  });

  it("opens on today's month with no value and no defaultMonth", () => {
    renderPicker({}, "2026-05-02");
    fireEvent.click(screen.getByRole("textbox"));

    expect(screen.getByRole("grid", { name: "May 2026" })).toBeVisible();
  });

  it("offers no day after lastDay", () => {
    renderPicker({ value: "2026-01-15", lastDay: "2026-01-20" });
    fireEvent.click(screen.getByDisplayValue("01/15/2026"));

    expect(pickerButton(/January 20,/)).toBeEnabled();
    expect(pickerButton(/January 21,/)).toBeDisabled();
  });

  // The calendar window (helpers/calendar_window.ts): no day more than
  // 10 years before or after the community's today, whatever lastDay a
  // form passes.
  it("offers no day more than 10 years from today", () => {
    renderPicker({ value: "2036-01-15", lastDay: "2036-07-15" }, "2026-01-15");
    fireEvent.click(screen.getByDisplayValue("01/15/2036"));

    expect(pickerButton(/January 15, 2036/)).toBeEnabled();
    expect(pickerButton(/January 16, 2036/)).toBeDisabled();
  });

  it("offers no day more than 10 years before today", () => {
    renderPicker({ value: "2016-01-15" }, "2026-01-15");
    fireEvent.click(screen.getByDisplayValue("01/15/2016"));

    expect(pickerButton(/January 14, 2016/)).toBeDisabled();
    expect(pickerButton(/January 15, 2016/)).toBeEnabled();
  });

  it("offers no day after December 31, 9999", () => {
    renderPicker({ value: "9999-12-30", lastDay: "10000-06-30" }, "9999-12-20");
    fireEvent.click(screen.getByDisplayValue("12/30/9999"));

    expect(pickerButton(/December 31, 9999/)).toBeEnabled();
  });

  // The device's zone cannot move a day (#129). Havana's clocks skip
  // from midnight to 01:00 on Sunday, Mar 8, 2026, so in Havana that day
  // has no midnight. Tokyo is far ahead of UTC, and Honolulu far behind.
  describe.each(["America/Havana", "Asia/Tokyo", "Pacific/Honolulu"])(
    "on a device in %s",
    (zone) => {
      useDeviceZone(zone);

      it("shows each day of March 2026 once, and gives the day chosen", () => {
        const onDayChange = vi.fn();
        renderPicker({ value: "2026-03-08", onDayChange }, "2026-03-08");
        fireEvent.click(screen.getByDisplayValue("03/08/2026"));

        // The name of every button, worked out once. A role query for
        // each day would work out every button's name 31 times, which
        // was half of this test's time (#247).
        const names = buttonNames();
        for (let day = 1; day <= 31; day++) {
          const name = new RegExp(`March ${day}, 2026`);
          expect(names.filter((n) => name.test(n))).toHaveLength(1);
        }
        expect(
          names.filter((n) => n === "Today, Sunday, March 8, 2026, selected"),
        ).toHaveLength(1);

        fireEvent.click(pickerButton(/March 9,/));
        expect(onDayChange.mock.calls).toEqual([["2026-03-09"]]);
      });
    },
  );

  describe("keyboard use", () => {
    it.each(["Enter", " ", "ArrowDown"])(
      "%s on the field opens the picker and focuses the chosen day",
      (key) => {
        renderPicker({ value: "2026-01-20" }, "2026-01-15");
        const input = screen.getByRole("textbox");
        input.focus();

        fireEvent.keyDown(input, { key });

        expect(screen.getByRole("grid")).toBeInTheDocument();
        expect(pickerButton(/January 20, 2026, selected/)).toHaveFocus();
      },
    );

    it("focuses today when opened with no chosen day", () => {
      renderPicker({}, "2026-01-15");
      const input = screen.getByRole("textbox");
      input.focus();

      fireEvent.keyDown(input, { key: "Enter" });

      expect(pickerButton(/^Today, Thursday, January 15, 2026/)).toHaveFocus();
    });

    it("opens on the chosen day's month even when defaultMonth is another month", () => {
      renderPicker(
        { value: "2026-02-10", defaultMonth: "2026-01-15" },
        "2026-01-15",
      );
      const input = screen.getByRole("textbox");
      input.focus();

      fireEvent.keyDown(input, { key: "ArrowDown" });

      expect(pickerButton(/February 10, 2026, selected/)).toHaveFocus();
    });

    it("Enter on the field does not submit the form", () => {
      const onSubmit = vi.fn((e) => e.preventDefault());
      render(
        <StoreContext.Provider
          value={observable({ communityToday: "2026-01-15" })}
        >
          <form onSubmit={onSubmit}>
            <DayPickerInput id="day" value="2026-01-15" />
            <button type="submit">Save</button>
          </form>
        </StoreContext.Provider>,
      );
      const input = screen.getByRole("textbox");
      input.focus();

      const event = createEvent.keyDown(input, { key: "Enter" });
      fireEvent(input, event);

      expect(event.defaultPrevented).toBe(true);
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("opening with a mouse click leaves focus on the field with no day focused", () => {
      renderPicker({ value: "2026-01-20" }, "2026-01-15");
      const input = screen.getByRole("textbox");
      input.focus();

      fireEvent.click(input);

      expect(screen.getByRole("grid")).toBeInTheDocument();
      expect(input).toHaveFocus();
      expect(pickerButton(/January 20, 2026, selected/)).not.toHaveFocus();

      // Changing months while opened by mouse leaves focus on the field
      // with no day focused.
      fireEvent.click(
        screen.getByRole("button", { name: "Go to the Next Month" }),
      );
      expect(input).toHaveFocus();
      expect(pickerButton(/February 1, 2026/)).not.toHaveFocus();
    });

    it("Escape closes only the picker, prevents default, stops propagation, and returns focus to the field", () => {
      const parentKeyDown = vi.fn();
      render(
        <StoreContext.Provider
          value={observable({ communityToday: "2026-01-15" })}
        >
          <div onKeyDown={parentKeyDown}>
            <DayPickerInput id="day" value="2026-01-20" />
          </div>
        </StoreContext.Provider>,
      );
      const input = screen.getByRole("textbox");
      input.focus();
      fireEvent.keyDown(input, { key: "ArrowDown" });
      const chosenDay = pickerButton(/January 20, 2026, selected/);
      expect(chosenDay).toHaveFocus();
      parentKeyDown.mockClear();

      const escapeEvent = createEvent.keyDown(chosenDay, { key: "Escape" });
      fireEvent(chosenDay, escapeEvent);

      expect(escapeEvent.defaultPrevented).toBe(true);
      expect(screen.queryByRole("grid")).not.toBeInTheDocument();
      expect(input).toHaveFocus();
      expect(parentKeyDown).not.toHaveBeenCalled();

      // When the picker is closed, Escape still reaches the parent.
      fireEvent.keyDown(input, { key: "Escape" });
      expect(parentKeyDown).toHaveBeenCalledTimes(1);
    });

    it.each(["Enter", " "])(
      "%s on the already-chosen day closes the picker, keeps the day, and returns focus to the field",
      (key) => {
        const onDayChange = vi.fn();
        renderPicker({ value: "2026-01-20", onDayChange }, "2026-01-15");
        const input = screen.getByRole("textbox");
        input.focus();
        fireEvent.keyDown(input, { key: "ArrowDown" });
        const chosenDay = pickerButton(/January 20, 2026, selected/);
        expect(chosenDay).toHaveFocus();

        const keyEvent = createEvent.keyDown(chosenDay, { key });
        fireEvent(chosenDay, keyEvent);

        expect(keyEvent.defaultPrevented).toBe(true);
        expect(onDayChange).not.toHaveBeenCalled();
        expect(screen.queryByRole("grid")).not.toBeInTheDocument();
        expect(input).toHaveFocus();
      },
    );

    it("returns focus to the field after picking a day", () => {
      const onDayChange = vi.fn();
      renderPicker({ value: "2026-01-15", onDayChange });
      const input = screen.getByRole("textbox");
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });

      fireEvent.click(pickerButton(/January 22,/));

      expect(onDayChange).toHaveBeenCalledWith("2026-01-22");
      expect(screen.queryByRole("grid")).not.toBeInTheDocument();
      expect(input).toHaveFocus();
    });

    it("popup has no tabIndex=-1, prevents mousedown focus changes inside it, and closes on external blur", () => {
      render(
        <StoreContext.Provider
          value={observable({ communityToday: "2026-01-15" })}
        >
          <div role="dialog" tabIndex={-1}>
            <DayPickerInput id="day" value="2026-01-15" />
            <button type="button">Outside</button>
          </div>
        </StoreContext.Provider>,
      );
      const input = screen.getByRole("textbox");
      const outside = screen.getByRole("button", { name: "Outside" });
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });
      const day = pickerButton(/January 15,/);
      const grid = screen.getByRole("grid");
      const popup = grid.closest(".rdp-root").parentElement;

      // The popup container has no tabIndex=-1 (which breaks react-modal's
      // Safari Tab handling) and prevents mousedown inside it from moving
      // focus out of the field or dialog.
      expect(popup).not.toHaveAttribute("tabindex");
      const downOnHeading = createEvent.mouseDown(
        screen.getByText("January 2026"),
      );
      fireEvent(screen.getByText("January 2026"), downOnHeading);
      expect(downOnHeading.defaultPrevented).toBe(true);

      // Moving focus to the input keeps the picker open.
      fireEvent.blur(day, { relatedTarget: input });
      expect(screen.getByRole("grid")).toBeInTheDocument();

      // Moving focus to an element outside the wrapper closes the picker.
      fireEvent.blur(day, { relatedTarget: outside });
      expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    });

    it("stops Option+Tab propagation while moving inside the picker and propagates when leaving it", () => {
      const parentKeyDown = vi.fn();
      render(
        <StoreContext.Provider
          value={observable({ communityToday: "2026-01-15" })}
        >
          <div onKeyDown={parentKeyDown}>
            <DayPickerInput id="day" value="2026-01-15" />
          </div>
        </StoreContext.Provider>,
      );
      const input = screen.getByRole("textbox");
      input.focus();
      fireEvent.click(input);
      const activeDay = pickerButton(/January 15,/);
      parentKeyDown.mockClear();

      // Forward Option+Tab from the input moves inside the picker.
      fireEvent.keyDown(input, { key: "Tab", altKey: true });
      expect(parentKeyDown).not.toHaveBeenCalled();

      // Backward Option+Shift+Tab from the input leaves the picker.
      fireEvent.keyDown(input, { key: "Tab", altKey: true, shiftKey: true });
      expect(parentKeyDown).toHaveBeenCalledTimes(1);

      // Forward Option+Tab from the active day leaves the picker.
      fireEvent.keyDown(activeDay, { key: "Tab", altKey: true });
      expect(parentKeyDown).toHaveBeenCalledTimes(2);

      // Plain Tab still propagates to an enclosing modal's tab trap.
      fireEvent.keyDown(input, { key: "Tab", altKey: false });
      expect(parentKeyDown).toHaveBeenCalledTimes(3);
    });

    it("propagates Option+Tab from Next Month when every day in the month is disabled", () => {
      const parentKeyDown = vi.fn();
      render(
        <StoreContext.Provider
          value={observable({ communityToday: "2026-01-15" })}
        >
          <div onKeyDown={parentKeyDown}>
            <DayPickerInput
              id="day"
              defaultMonth="2026-08-01"
              lastDay="2026-07-15"
            />
          </div>
        </StoreContext.Provider>,
      );
      const input = screen.getByRole("textbox");
      input.focus();
      fireEvent.click(input);
      parentKeyDown.mockClear();

      const nextBtn = screen.getByRole("button", {
        name: "Go to the Next Month",
      });
      fireEvent.keyDown(nextBtn, { key: "Tab", altKey: true });
      expect(parentKeyDown).toHaveBeenCalledTimes(1);
    });

    it("changing months by mouse while a day is focused keeps focus off body even on an all-disabled month", () => {
      renderPicker({ defaultMonth: "2016-01-15" }, "2026-01-15");
      const input = screen.getByRole("textbox");
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(pickerButton(/January 15, 2016/)).toHaveFocus();

      // Previous Month moves to December 2015, where every day is disabled
      // and January 15's button is removed from the DOM.
      fireEvent.click(
        screen.getByRole("button", { name: "Go to the Previous Month" }),
      );
      expect(document.activeElement).not.toBe(document.body);
      expect(input).toHaveFocus();

      // Returning to January 2016 keeps focus off body as well.
      fireEvent.click(
        screen.getByRole("button", { name: "Go to the Next Month" }),
      );
      expect(document.activeElement).not.toBe(document.body);
      expect(pickerButton(/January 15, 2016/)).toHaveFocus();
    });

    it("moves focus into the picker when ArrowDown is pressed while already open", () => {
      renderPicker({ value: "2026-01-20" }, "2026-01-15");
      const input = screen.getByRole("textbox");
      input.focus();
      fireEvent.keyDown(input, { key: "Enter" });
      input.focus();
      expect(input).toHaveFocus();

      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(pickerButton(/January 20, 2026, selected/)).toHaveFocus();
    });

    it.each(["ArrowDown", "Enter", " "])(
      "moves focus to the month button without throwing when %s is pressed on an all-disabled month",
      (key) => {
        renderPicker(
          { defaultMonth: "2026-08-01", lastDay: "2026-07-15" },
          "2026-01-15",
        );
        const input = screen.getByRole("textbox");
        input.focus();

        // Opening by keyboard on an all-disabled month moves focus to
        // Previous Month so the keyboard user can reach an enabled month.
        fireEvent.keyDown(input, { key: "ArrowDown" });
        const prevBtn = screen.getByRole("button", {
          name: "Go to the Previous Month",
        });
        expect(prevBtn).toHaveFocus();

        // Returning to the field while the picker is still open and
        // pressing ArrowDown, Enter or Space must not throw and focuses
        // the month button again.
        input.focus();
        fireEvent.keyDown(input, { key });
        expect(prevBtn).toHaveFocus();
      },
    );

    it("scrolls the focused button into view on keyboard open, and does not scroll on click open", () => {
      const scrollSpy = vi.spyOn(Element.prototype, "scrollIntoView");
      try {
        renderPicker({ value: "2026-01-20" }, "2026-01-15");
        const input = screen.getByRole("textbox");

        // Opening with a mouse click focuses no day and does not scroll.
        fireEvent.click(input);
        expect(scrollSpy).not.toHaveBeenCalled();

        // Close with Escape and reopen with Enter: the focused day calls
        // scrollIntoView with nearest alignment.
        fireEvent.keyDown(input, { key: "Escape" });
        fireEvent.keyDown(input, { key: "Enter" });
        const day20 = pickerButton(/January 20, 2026, selected/);
        expect(day20).toHaveFocus();
        expect(scrollSpy).toHaveBeenCalledWith({
          block: "nearest",
          inline: "nearest",
        });
        expect(scrollSpy.mock.contexts).toContain(day20);

        // Returning to the field while open and pressing ArrowDown calls
        // focusPicker(), which focuses and scrolls the day button into view.
        scrollSpy.mockClear();
        input.focus();
        fireEvent.keyDown(input, { key: "ArrowDown" });
        expect(day20).toHaveFocus();
        expect(scrollSpy).toHaveBeenCalledWith({
          block: "nearest",
          inline: "nearest",
        });
        expect(scrollSpy.mock.contexts).toContain(day20);
      } finally {
        scrollSpy.mockRestore();
      }
    });
  });
});
