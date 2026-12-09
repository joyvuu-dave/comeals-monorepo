import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { observer } from "mobx-react-lite";
import { DayPicker, type Modifiers } from "react-day-picker";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { useStore } from "../../helpers/store_context";
import {
  earlier,
  firstDay,
  lastDay as windowLastDay,
} from "../../helpers/calendar_window";

// What a screen reader says for a day. React Day Picker's own label is
// "Wednesday, January 7th, 2026", and the button shows "7": "7th" is
// not "7", so a person who says "click 7" to voice control is not
// understood (WCAG 2.5.3, Label in Name). This label holds "7" as a
// word, and keeps the "Today" and "selected" of the default.
const LABELS = {
  labelDayButton(date: Date, modifiers: Modifiers): string {
    let label = dayjs(date).format("dddd, MMMM D, YYYY");
    if (modifiers.today) label = `Today, ${label}`;
    if (modifiers.selected) label = `${label}, selected`;
    return label;
  },
};

dayjs.extend(utc);

// A day input with a pop-up month to pick from. Every day it takes and
// gives is the community's day, "YYYY-MM-DD". Its "today" is the
// community's today, not the device's (#129).
//
// react-day-picker works in the device's zone, so each day goes to it as
// noon on that day there, and comes back as the day those same fields
// name. Noon, not midnight: a device whose clock skips midnight on a day
// (Havana on Mar 8, 2026) has no midnight that day, and no clock change
// skips noon. A day is all that goes through the device's zone, never a
// time.
//
// Not the picker's timeZone prop: the picker then makes its Dates with
// TZDate (@date-fns/tz), a subclass of Date, and under Playwright's
// frozen clock (page.clock) a subclass of Date comes out as a plain
// Date. Every browser test that freezes the clock would then run the
// picker in the device's zone, so none of them could test it.

// What this reads in the DataStore.
interface PickerStore {
  // The community's day, which the store moves at the community's
  // midnight.
  readonly communityToday: string;
}

interface DayPickerInputProps {
  id: string;
  // The chosen day, or null before one is chosen.
  value?: string | null;
  placeholder?: string;
  // A day in the month the picker opens on when no day is chosen.
  defaultMonth?: string;
  // The last day that can be chosen. The picker never offers a day
  // outside the calendar window (helpers/calendar_window.ts) either.
  lastDay?: string;
  inputDisabled?: boolean;
  onDayChange?: (day: string) => void;
}

function noonOn(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, 12);
}

function dayOf(date: Date): string {
  return dayjs(date).format("YYYY-MM-DD");
}

function DayPickerInputWrapper({
  id,
  value = null,
  placeholder = "",
  defaultMonth,
  lastDay,
  inputDisabled,
  onDayChange,
}: DayPickerInputProps) {
  const store: PickerStore = useStore();
  const [isOpen, setIsOpen] = useState(false);
  const [openedByKeyboard, setOpenedByKeyboard] = useState(false);
  const [monthChangeCount, setMonthChangeCount] = useState(0);
  const [spacerSize, setSpacerSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hasSpacerRef = useRef(false);
  const removeTimerRef = useRef<number | undefined>(undefined);

  function clearSpacer() {
    hasSpacerRef.current = false;
    window.clearTimeout(removeTimerRef.current);
    setSpacerSize(null);
  }

  // When the popup closes, its scroll spacer leaves the document, or
  // the popup changes height (for example from a 5-row month to a 4-row
  // month), WebKit keeps the old layout overflow on wrapperRef until
  // wrapperRef lays out again. If a scrolling dialog was scrolled past
  // its new end, scrollHeight and scrollTop stay too large until the
  // next focus change moves the form under the pointer. Changing
  // wrapperRef's padding and reading offsetHeight forces a layout pass
  // before the browser paints.
  useLayoutEffect(
    function () {
      const wrapper = wrapperRef.current!;
      const prev = wrapper.style.paddingBottom;
      wrapper.style.paddingBottom = "1px";
      void wrapper.offsetHeight;
      wrapper.style.paddingBottom = prev;
    },
    [isOpen, spacerSize, monthChangeCount],
  );

  function focusPicker() {
    const popup = popupRef.current!;
    const target =
      popup.querySelector<HTMLButtonElement>(
        '[role="grid"] button[tabindex="0"]',
      ) ?? popup.querySelector<HTMLButtonElement>(".rdp-button_previous")!;
    target.focus();
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // Close an outside press in two steps. On mousedown outside wrapperRef,
  // unmount the picker at once so it disappears as the button goes down
  // and leaves no controls for Tab or pointer hits, and put an invisible
  // spacer of the same width and height in wrapperRef so an overscrolled
  // dialog does not shift vertically or sideways under the pointer before
  // mouseup. Remove the spacer on click, or 0 ms after mouseup when no
  // click fires (such as a drag off the control). Keep the release
  // listeners attached while the picker is open or the spacer is present, so
  // a same-tick tap or a later click after a lost release always removes
  // the spacer.
  const listeningOutside = isOpen || spacerSize !== null;
  useEffect(
    function () {
      if (!listeningOutside) return;

      function handleMouseDownOutside(event: MouseEvent) {
        if (
          popupRef.current &&
          !wrapperRef.current!.contains(event.target as Node)
        ) {
          const rect = popupRef.current.getBoundingClientRect();
          hasSpacerRef.current = true;
          setSpacerSize({ width: rect.width, height: rect.height });
          setIsOpen(false);
        }
      }

      function handleClickOutside() {
        if (hasSpacerRef.current) {
          clearSpacer();
        }
      }

      function handleMouseUpOutside() {
        if (hasSpacerRef.current) {
          window.clearTimeout(removeTimerRef.current);
          removeTimerRef.current = window.setTimeout(clearSpacer, 0);
        }
      }

      document.addEventListener("mousedown", handleMouseDownOutside, true);
      document.addEventListener("click", handleClickOutside);
      window.addEventListener("mouseup", handleMouseUpOutside);
      return function () {
        window.clearTimeout(removeTimerRef.current);
        document.removeEventListener("mousedown", handleMouseDownOutside, true);
        document.removeEventListener("click", handleClickOutside);
        window.removeEventListener("mouseup", handleMouseUpOutside);
      };
    },
    [listeningOutside],
  );

  // When opened by keyboard on a month where every day is disabled,
  // DayPicker's autoFocus leaves focus on the input. Move focus to the
  // month button so the user can move to an enabled month.
  //
  // In both cases, scroll the focused button into view with a call of
  // our own. Element.focus() scrolls too, but WebKit on Linux sometimes
  // does not do that scroll when a press outside the picker came just
  // before. The focused day then stays below the dialog's bottom edge,
  // or in the space that is kept free for the form's buttons.
  useEffect(
    function () {
      if (!isOpen || !openedByKeyboard) return;
      if (!popupRef.current!.contains(document.activeElement)) {
        focusPicker();
        return;
      }
      document.activeElement!.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
    },
    [isOpen, openedByKeyboard],
  );

  // Changing months removes the old month's day buttons from the DOM.
  // If one of those buttons had focus and DayPicker did not focus a new
  // one (for example, every day in the new month is disabled), put
  // focus back on the field instead of leaving it on body.
  useEffect(
    function () {
      if (!isOpen || monthChangeCount === 0) return;
      if (!wrapperRef.current!.contains(document.activeElement)) {
        inputRef.current!.focus();
      }
    },
    [isOpen, monthChangeCount],
  );

  // A disabled input gets no click events, so the disabled attribute
  // on the input is the whole guard. Opening the picker removes a
  // spacer in the same update, so a parent that stops click propagation
  // cannot leave a spacer beside the open picker.
  function handleInputClick() {
    clearSpacer();
    setOpenedByKeyboard(false);
    setIsOpen(true);
  }

  // Enter, Space and ArrowDown open the picker from the keyboard and
  // prevent Enter from submitting the form. If the picker is already
  // open (for example after Shift+Tab back to the field), move focus
  // back to the active day button, or to Previous Month if every day in
  // the month is disabled.
  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (
      event.key !== "Enter" &&
      event.key !== " " &&
      event.key !== "ArrowDown"
    ) {
      return;
    }
    event.preventDefault();
    if (!isOpen) {
      clearSpacer();
      setOpenedByKeyboard(true);
      setIsOpen(true);
      return;
    }
    focusPicker();
  }

  // Escape closes only the picker and puts focus back on the field so
  // it does not reach an enclosing dialog. Enter or Space on the
  // already-chosen day closes the picker, keeps that day, and returns
  // focus to the field. Option+Tab in Safari keeps its native handling
  // while moving inside the picker so react-modal's scopeTab does not
  // replace it with a script focus that hides the focus ring after a
  // mouse click; leaving the picker still propagates to react-modal.
  function handleWrapperKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!isOpen) return;
    if (event.key === "Tab" && event.altKey) {
      const leavingBackward =
        event.shiftKey && event.target === inputRef.current;
      const lastPopupStop =
        popupRef.current!.querySelector<HTMLButtonElement>(
          '[role="grid"] button[tabindex="0"]',
        ) ??
        popupRef.current!.querySelector<HTMLButtonElement>(".rdp-button_next");
      const leavingForward = !event.shiftKey && event.target === lastPopupStop;
      if (!leavingBackward && !leavingForward) {
        event.stopPropagation();
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setIsOpen(false);
      inputRef.current!.focus();
      return;
    }
    if (
      (event.key === "Enter" || event.key === " ") &&
      (event.target as Element).closest('[aria-selected="true"] button')
    ) {
      event.preventDefault();
      setIsOpen(false);
      inputRef.current!.focus();
    }
  }

  // Tabbing out of the picker closes it. The popup stops mousedown from
  // moving focus inside it, so clicks and taps on month arrows,
  // headings, or disabled days keep focus inside wrapperRef instead of
  // blurring to an enclosing dialog. Outside presses replace the popup
  // with a scroll spacer on mousedown, and blur never removes that
  // spacer.
  function handleWrapperBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget as Node | null;
    if (next && !wrapperRef.current!.contains(next)) {
      setIsOpen(false);
    }
  }

  // Clicking the selected day again hands over undefined (the day was
  // deselected). The form keeps its day; the picker stays open.
  function handleDaySelect(date: Date | undefined) {
    if (!date) return;
    setIsOpen(false);
    onDayChange?.(dayOf(date));
    inputRef.current!.focus();
  }

  // With no day chosen the input is empty; the placeholder attribute
  // shows the hint without looking like a chosen day.
  const shown = value === null ? "" : dayjs.utc(value).format("MM/DD/YYYY");

  // Open on the chosen day's month when a day is chosen, so autoFocus
  // focuses that day. Otherwise open on defaultMonth, or today's month.
  const openOn = value ?? defaultMonth ?? store.communityToday;

  // Every form passes a last day by the time its picker can open. Either
  // way, no day outside the calendar window can be chosen: the server
  // refuses those (CalendarWindow), so the picker does not offer them.
  const today = store.communityToday;
  const last =
    lastDay === undefined
      ? windowLastDay(today)
      : earlier(lastDay, windowLastDay(today));
  const outside = [
    { before: noonOn(firstDay(today)) },
    { after: noonOn(last) },
  ];

  return (
    <div
      ref={wrapperRef}
      style={{ display: "inline-block", position: "relative" }}
      onKeyDown={handleWrapperKeyDown}
      onBlur={handleWrapperBlur}
    >
      <input
        ref={inputRef}
        id={id}
        type="text"
        readOnly
        disabled={inputDisabled}
        value={shown}
        onClick={handleInputClick}
        onKeyDown={handleInputKeyDown}
        placeholder={placeholder}
      />
      {isOpen && (
        <div
          ref={popupRef}
          onMouseDown={(event) => event.preventDefault()}
          style={{
            position: "absolute",
            left: 0,
            zIndex: 1,
            background: "var(--white)",
            boxShadow: "0 2px 5px rgba(0,0,0,0.15)",
          }}
        >
          <DayPicker
            autoFocus={openedByKeyboard}
            mode="single"
            today={noonOn(store.communityToday)}
            selected={value === null ? undefined : noonOn(value)}
            onSelect={handleDaySelect}
            onMonthChange={() => setMonthChangeCount((count) => count + 1)}
            defaultMonth={noonOn(openOn)}
            disabled={outside}
            labels={LABELS}
          />
        </div>
      )}
      {spacerSize !== null && (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            left: 0,
            width: spacerSize.width,
            height: spacerSize.height,
            visibility: "hidden",
            pointerEvents: "none",
          }}
        />
      )}
    </div>
  );
}

export default observer(DayPickerInputWrapper);
