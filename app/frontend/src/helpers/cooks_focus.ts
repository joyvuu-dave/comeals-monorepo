import { RefObject, useLayoutEffect, useRef } from "react";
import { CONFIRM_ARM_MS } from "../components/confirm_bar";
import toastStore from "../stores/toast_store";

export interface CookRowInfo {
  id: string;
  cook: { id: number; name: string } | null;
}

// Returns the id of the cook row whose element contains document.activeElement,
// or null when no cook row holds the focus. Shared by loadData (which keeps a
// focused empty row when at least one empty row is needed) and
// useRemovedCookRowFocus so both always agree.
export function focusedCookRowId(
  rowEls: ReadonlyMap<string, HTMLElement>,
): string | null {
  for (const [id, el] of rowEls) {
    if (el.contains(document.activeElement)) return id;
  }
  return null;
}

// Moves focus to the "Cooks" heading when a row is removed on a reload of the
// same meal while focus is inside that row or inside its open ConfirmBar.
// Announces "<cook name> is no longer a cook for this meal." through the polite
// status line only when the removed row held a cook and no row still shows
// that cook after the load
// (docs/challenges/0032-everyone-can-use-it.md, History, 2026-12-13).
//
// Reads document.activeElement during render, before React unmounts the removed
// row, the same way meal_status_focus.ts does.
export function useRemovedCookRowFocus(
  headingRef: RefObject<HTMLElement | null>,
  rowElsRef: RefObject<Map<string, HTMLElement>>,
  mealId: number | null,
  rows: CookRowInfo[],
): void {
  const prevRef = useRef<{ mealId: number | null; rows: CookRowInfo[] }>({
    mealId,
    rows,
  });

  const sameMeal = mealId !== null && prevRef.current.mealId === mealId;
  let removedFocusedRow: CookRowInfo | null = null;
  if (sameMeal) {
    const focusedId = focusedCookRowId(rowElsRef.current);
    if (focusedId !== null && !rows.some((row) => row.id === focusedId)) {
      for (const prevRow of prevRef.current.rows) {
        if (prevRow.id === focusedId) {
          removedFocusedRow = prevRow;
          break;
        }
      }
    }
  }

  useLayoutEffect(() => {
    prevRef.current = { mealId, rows };
    if (removedFocusedRow === null) return;
    headingRef.current!.focus();
    const removedCook = removedFocusedRow.cook;
    if (
      removedCook !== null &&
      !rows.some((row) => row.cook !== null && row.cook.id === removedCook.id)
    ) {
      toastStore.announce(
        `${removedCook.name} is no longer a cook for this meal.`,
      );
    }
  });
}

// Moves focus back to the opener control when a cook row's ConfirmBar closes by
// itself (because a reload changed that row's cook, cost or No cost, or the row
// locked) while focus is inside the bar, and ignores presses on that control
// for CONFIRM_ARM_MS
// (docs/challenges/0032-everyone-can-use-it.md, History, 2026-12-11).
//
// Also exposes markGuarded() so the No cost switch can share the same 400 ms
// guard after a deliberate Yes on "Erase ...?".
export function useRowConfirmFocus(
  openerRef: RefObject<HTMLElement | null>,
  barRef: RefObject<HTMLElement | null>,
  options: {
    barOpen: boolean;
    barClosedByItself: boolean;
    canFocusOpener: boolean;
  },
): { isGuarded: () => boolean; markGuarded: () => void } {
  const { barOpen, barClosedByItself, canFocusOpener } = options;
  const prevOpenRef = useRef(barOpen);
  const guardedAtRef = useRef(-Infinity);

  const shouldReturnFocus =
    prevOpenRef.current &&
    !barOpen &&
    barClosedByItself &&
    canFocusOpener &&
    barRef.current!.contains(document.activeElement);

  useLayoutEffect(() => {
    prevOpenRef.current = barOpen;
    if (shouldReturnFocus) {
      guardedAtRef.current = performance.now();
      openerRef.current!.focus();
    }
  });

  return {
    isGuarded: () => performance.now() - guardedAtRef.current < CONFIRM_ARM_MS,
    markGuarded: () => {
      guardedAtRef.current = performance.now();
    },
  };
}
