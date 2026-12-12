import React, { Suspense, useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { matchPath, useLocation, useNavigate, useParams } from "react-router";
import { useStore } from "../../helpers/store_context";
import { mealDayLabel } from "../../helpers/helpers";
import { usePageTitle } from "../../helpers/use_page_title";
import watchDialogFocus from "../../helpers/watch_dialog_focus";
import { lazyRetry } from "../../helpers/lazy_retry";
import { MEAL_HISTORY_PATH } from "../../routes";
import dayjs from "dayjs";
import Modal from "react-modal";

import Icon from "../icon";
import CancelButton from "./cancel_button";

const styles = {
  main: {
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    flexDirection: "column",
    gridArea: "a1",
    border: "0.5px solid",
  },
  arrow: {
    height: "5rem",
    width: "4rem",
    display: "flex",
    flexFlow: "column",
    justifyContent: "center",
    alignItems: "center",
  },
};

Modal.setAppElement("#root");

const DateBox = observer(() => {
  const store = useStore();
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams();

  // The History page's code is its own file (a chunk). After a deploy
  // the old chunk is gone, so the page reloads once to get the new
  // build, the same as the Calendar and the meal page (index.jsx). The
  // reload ends every bills save on its way, so each one is sent again
  // with keepalive first (#150). Made once per DateBox, because it
  // needs the store.
  const [MealHistoryShow] = useState(function () {
    return React.lazy(
      lazyRetry(
        function () {
          return import("../history/show");
        },
        function () {
          store.sendBillsAgainBeforeClose();
        },
      ),
    );
  });

  // No dependency array: run after every render, splitting on a
  // first-run flag — the exact componentDidMount/componentDidUpdate
  // pair of the class.
  const mountedRef = useRef(false);
  useEffect(function () {
    if (!mountedRef.current) {
      mountedRef.current = true;
      // Leaving the calendar: its channels must not stay live on the
      // meal page (issue #38).
      store.teardownCalendarPage();
      store.goToMeal(location.pathname.split("/")[2]);
      return;
    }

    // A URL that stops matching the loaded meal (back/forward
    // navigation) loads the right one.
    var mealId = location.pathname.split("/")[2];
    if (store.meal) {
      if (Number.parseInt(mealId, 10) !== store.meal.id) {
        store.goToMeal(mealId);
      }
    }
  });

  // The history box is open at the meal page's address with /history at
  // the end (MEAL_EDIT_PATH in routes.js ends in an optional history
  // part). Closing it goes back to the address without that part. Both
  // ignore case, as React Router does.
  const historyOpen = matchPath(MEAL_HISTORY_PATH, location.pathname) !== null;

  function handleCloseModal() {
    navigate(location.pathname.replace(/\/history\/*$/i, ""));
  }

  // True when there is no meal to go to on that side. At the first and
  // the last meal the server sends the meal's own id for the missing
  // side (MealFormSerializer), never null (#113). A half-loaded meal
  // has null, and pushing /meals/null/edit is a stuck loading page
  // that survives refresh (issue #38).
  function noNeighbor(neighborId) {
    return neighborId === null || neighborId === store.meal.id;
  }

  function prevDisabled() {
    return store.mealLoading || !store.meal || noNeighbor(store.meal.prevId);
  }

  function nextDisabled() {
    return store.mealLoading || !store.meal || noNeighbor(store.meal.nextId);
  }

  function handlePrevClick() {
    if (prevDisabled()) {
      return;
    }

    navigate(`/meals/${store.meal.prevId}/edit`);
  }

  function handleNextClick() {
    if (nextDisabled()) {
      return;
    }

    navigate(`/meals/${store.meal.nextId}/edit`);
  }

  function displayDate() {
    if (store.meal === null) {
      return "loading...";
    }

    if (store.meal.date === null) {
      return "loading...";
    }

    // Observable "today" from the store, not communityNow() — a
    // direct clock read is not observable, so the label would keep
    // saying "Today" after midnight on an idle tab (#36).
    //
    // Both days are "YYYY-MM-DD", read in UTC, where every day is 24
    // hours long and starts at midnight. Read in the device's zone, a
    // day whose midnight the device's clock skips starts at 01:00, so
    // the next day was 23 hours later and counted as 0 days (#129).
    var today = dayjs.utc(store.communityToday);
    var meal = dayjs.utc(store.meal.date);
    var days = meal.diff(today, "day");

    if (days === 0) return "Today";
    if (days === -1) return "Yesterday";
    if (days === 1) return "Tomorrow";
    return meal.from(today);
  }

  function displayTopDate() {
    if (store.meal === null) {
      return "";
    }

    if (store.meal.date === null) {
      return "";
    }

    return mealDayLabel(store.meal.date);
  }

  const topDate = displayTopDate();
  const dinnerTitle = topDate === "" ? "Dinner" : `Dinner ${topDate}`;
  usePageTitle(historyOpen ? `Meal History - ${dinnerTitle}` : dinnerTitle, 1);

  // The word for the meal's state. A cancelled dinner says so even
  // after it is settled: that is why nobody was charged for it.
  // tabIndex={-1} lets script move focus here when Open / Close Meal
  // turns disabled or Cancel is removed while focused
  // (docs/challenges/0032-everyone-can-use-it.md, History, 2026-12-11).
  function statusHeading() {
    const meal = store.meal;
    if (meal && meal.cancelled) {
      return (
        <h1 className="text-black" tabIndex={-1} data-meal-status="true">
          CANCELLED
        </h1>
      );
    }
    if (meal && meal.reconciled) {
      return (
        <h1 className="text-black" tabIndex={-1} data-meal-status="true">
          RECONCILED
        </h1>
      );
    }
    if (meal && meal.closed) {
      return (
        <h1 className="text-primary" tabIndex={-1} data-meal-status="true">
          CLOSED
        </h1>
      );
    }
    return (
      <h1 className="text-green" tabIndex={-1} data-meal-status="true">
        OPEN
      </h1>
    );
  }

  return (
    // The anchor lets the Cancel button's question float under the box
    // without moving anything.
    <div
      style={styles.main}
      className="button-border-radius background-yellow confirm-bar-anchor"
    >
      <div className="flex nowrap middle space-between">
        <div
          className="arrow"
          style={styles.arrow}
          onClick={handlePrevClick}
          onMouseDown={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handlePrevClick();
            }
          }}
          disabled={prevDisabled()}
          aria-disabled={prevDisabled()}
          role="button"
          aria-label="Previous meal"
          tabIndex={0}
        >
          <Icon name="chevron-left" size="3x" />
        </div>
        {/* While the meal loads there is no date yet; an empty h2
            fails the empty-heading accessibility rule, so render a
            same-size plain box instead. */}
        {displayTopDate() === "" ? (
          <div className="meal-date" />
        ) : (
          <h2 className="meal-date">{displayTopDate()}</h2>
        )}
        <div
          className="arrow"
          style={styles.arrow}
          onClick={handleNextClick}
          onMouseDown={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleNextClick();
            }
          }}
          disabled={nextDisabled()}
          aria-disabled={nextDisabled()}
          role="button"
          aria-label="Next meal"
          tabIndex={0}
        >
          <Icon name="chevron-right" size="3x" />
        </div>
      </div>
      <h3 className="text-black">{displayDate()}</h3>
      {statusHeading()}
      <CancelButton />
      <div>
        {historyOpen && (
          <Modal
            isOpen={true}
            contentLabel="Meal History"
            onRequestClose={handleCloseModal}
            contentRef={watchDialogFocus}
            style={{
              content: {
                backgroundColor: "var(--powder-blue)",
              },
            }}
          >
            <Suspense fallback={<h3>Loading...</h3>}>
              <MealHistoryShow id={params.id} />
            </Suspense>
          </Modal>
        )}
      </div>
    </div>
  );
});

export default DateBox;
