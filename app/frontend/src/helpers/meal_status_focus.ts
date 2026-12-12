import { RefObject, useLayoutEffect, useRef } from "react";
import { CONFIRM_ARM_MS } from "../components/confirm_bar";

const MEAL_STATUS_SELECTOR = "[data-meal-status]";

function focusMealStatusHeading(): void {
  const heading = document.querySelector<HTMLElement>(MEAL_STATUS_SELECTOR);
  if (heading) {
    heading.focus();
  }
}

function isFocusedInBar(bar: HTMLElement | null): boolean {
  return Boolean(bar && bar.contains(document.activeElement));
}

// Where the focus goes when a meal button's state changes on the meal
// that is on the screen:
//
// 1. When the button turns disabled or is removed while focus is on the
//    button or inside its open ConfirmBar, move focus to the meal status
//    heading (CANCELLED, RECONCILED, CLOSED, or OPEN)
//    (docs/challenges/0032-everyone-can-use-it.md, History, 2026-12-11).
// 2. When the button's ConfirmBar closes by itself (because another
//    person changed the meal) while focus is inside the bar and the
//    button can still take focus, move focus to the button and remember
//    that time so the button ignores a press that was meant for the closed
//    bar for CONFIRM_ARM_MS (docs/challenges/0032-everyone-can-use-it.md,
//    History, 2026-12-11).
//
// Read document.activeElement during render, before React updates the
// DOM to disable or remove the button or unmount the bar. That needs no
// document listeners and no remembered focus state, so nothing is
// remembered from the meal that was shown before.
export function useMealButtonFocus(
  buttonRef: RefObject<HTMLButtonElement | null>,
  barRef: RefObject<HTMLElement | null>,
  options: {
    mealId: number | null;
    unavailable: boolean;
    barOpen: boolean;
    barClosedByItself: boolean;
  },
): () => boolean {
  const { mealId, unavailable, barOpen, barClosedByItself } = options;
  const prevRef = useRef({ mealId, unavailable, barOpen });
  const selfClosedAtRef = useRef(-Infinity);

  const sameMeal = mealId !== null && prevRef.current.mealId === mealId;
  const becameUnavailable =
    sameMeal && !prevRef.current.unavailable && unavailable;
  const barSelfClosed =
    sameMeal && prevRef.current.barOpen && !barOpen && barClosedByItself;

  let nextFocus: "status" | "button" | null = null;
  if (
    becameUnavailable &&
    (buttonRef.current === document.activeElement ||
      isFocusedInBar(barRef.current))
  ) {
    nextFocus = "status";
  } else if (barSelfClosed && !unavailable && isFocusedInBar(barRef.current)) {
    nextFocus = "button";
  }

  useLayoutEffect(() => {
    prevRef.current = { mealId, unavailable, barOpen };
    if (!sameMeal) {
      selfClosedAtRef.current = -Infinity;
    }
    if (nextFocus === "status") {
      focusMealStatusHeading();
    } else if (nextFocus === "button") {
      selfClosedAtRef.current = performance.now();
      buttonRef.current!.focus();
    }
  });

  return () => performance.now() - selfClosedAtRef.current < CONFIRM_ARM_MS;
}
