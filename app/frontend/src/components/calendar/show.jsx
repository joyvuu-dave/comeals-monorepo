import {
  Profiler,
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { observer } from "mobx-react-lite";
import { useNavigate, useParams } from "react-router";
import { useStore } from "../../helpers/store_context";
import { communityNow } from "../../helpers/helpers";
import { inLastMonthOrAfter } from "../../helpers/calendar_window";
import { mark, reportAfterPaint, profileRender } from "../../helpers/nav_trace";
import SideBar from "./side_bar";

import Cookie from "js-cookie";
import dayjs from "dayjs";

import Modal from "react-modal";
import GuestRoomReservationsNew from "../guest_room_reservations/new";
import CommonHouseReservationsNew from "../common_house_reservations/new";
import EventsNew from "../events/new";
import GuestRoomReservationsEdit from "../guest_room_reservations/edit";
import CommonHouseReservationsEdit from "../common_house_reservations/edit";
import EventsEdit from "../events/edit";
import RotationsShow from "../rotations/show";
import ProfileEdit from "../profile/edit";
import { isCommonHouse } from "../../helpers/session";
import ConfirmModal from "../app/confirm_modal";
import watchDialogFocus from "../../helpers/watch_dialog_focus";
import { usePageTitle } from "../../helpers/use_page_title";

import WebcalLinks from "./webcal_links";
import CalendarChip, { CalendarChipCell } from "./calendar_chip";
import { Calendar, DateLocalizer } from "react-big-calendar";
import { wallClockLocalizer } from "./wall_clock_localizer";

import Icon from "../icon";

// Chip text color: white on dark backgrounds, black on light ones.
// Picks whichever passes WCAG AA (4.5:1) for the given background —
// 0.179 is the relative luminance where white and black text tie, and
// every server-issued chip color passes with one or the other. Without
// this, every chip used white text, which fails on the lighter colors
// (event green, rotation blue and yellow, guest room orange).
function eventTextColor(hex) {
  // Some events carry no color; react-big-calendar then uses its own
  // dark blue background, where white text is fine.
  if (!hex) return "#fff";
  let h = hex.replace("#", "");
  if (h.length === 3) {
    h = h
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.179 ? "#000" : "#fff";
}

// Every Date the calendar gets is a wall-clock Date: its UTC fields are
// the community's wall clock (wall_clock_localizer.ts, #129). The
// events come that way from the store (drawEvents); the dates made
// here use dayjs.utc and communityNow().
const localizer = new DateLocalizer(wallClockLocalizer);

// The form each modal URL opens: /calendar/:type/:date/:modal/:view/:id.
// The sidebar links and the event urls the server sends both spell the
// reservation names with hyphens. A modal or view not listed here
// (a hand-typed URL) opens an empty dialog. Exported for
// tests/unit/screens.test.js, which lists every screen of the app.
export const MODAL_FORMS = {
  "guest-room-reservations": {
    new: GuestRoomReservationsNew,
    edit: GuestRoomReservationsEdit,
  },
  "common-house-reservations": {
    new: CommonHouseReservationsNew,
    edit: CommonHouseReservationsEdit,
  },
  events: { new: EventsNew, edit: EventsEdit },
  rotations: { show: RotationsShow },
  profile: { edit: ProfileEdit },
};

// The heading each modal shows, used for the page title and dialog
// fallback label. Matches the visible heading in each form.
const MODAL_TITLES = {
  "guest-room-reservations": {
    new: "New Guest Room Reservation",
    edit: "Edit Guest Room Reservation",
  },
  "common-house-reservations": {
    new: "New Common House Reservation",
    edit: "Edit Common House Reservation",
  },
  events: { new: "New Event", edit: "Edit Event" },
  rotations: { show: "Rotation" },
  profile: { edit: "Your Profile" },
};

// Module-level constants so react-big-calendar's prop identity stays stable
// across MainCalendar renders. An inline `views={["month"]}` literal would
// be a new array on every render and defeat MemoCalendar's shallow compare.
const VIEWS = ["month"];
const COMPONENTS = { event: CalendarChip, eventWrapper: CalendarChipCell };

// react-big-calendar's internal render is O(events) (~3.5ms/event). Wrapping
// it in React.memo lets us skip that work when MainCalendar re-renders for
// reasons unrelated to the calendar (notably: modal open/close, which pushes
// a new route and triggers two MainCalendar renders per transition). The
// parent passes referentially-stable `date` and `events` props so this memo
// actually bites.
const MemoCalendar = memo(Calendar);

// The calendar's "now", as a wall-clock Date. getNow-time reads only.
// Render-time "today" must come from store.communityToday instead —
// this function is not observable, so a render that reads it directly
// goes stale after midnight (#36).
function getCommunityNow() {
  return communityNow().toDate();
}

const styles = {
  main: {
    display: "flex",
    justifyContent: "space-between",
    flexWrap: "nowrap",
  },
  // "today" and the two arrows. They wrap when they do not fit on one
  // line, as on an iPhone with large text (#301).
  monthButtons: {
    display: "flex",
    justifyContent: "space-between",
    flexWrap: "wrap",
  },
  // The month's name and its buttons share a line when they fit, and
  // the buttons move to a second line when they do not (320 pixels).
  nav: {
    display: "flex",
    justifyContent: "space-between",
    flexWrap: "wrap",
  },
  chevron: {
    backgroundColor: "var(--gray-13)",
    border: "1px solid black",
    opacity: "0.75",
    width: "4rem",
    marginTop: "1rem",
    // Its own height, not the row's: a button's height comes from its
    // line (components.css), so in a flex row it would stretch.
    alignSelf: "flex-start",
  },
  month: {
    paddingTop: "1rem",
    fontSize: "2rem",
  },
};

// Rendered as a sibling of Calendar — NOT via react-big-calendar's
// `components.toolbar` slot. This lets us:
//   1. Derive the month/year label from the URL date directly, so it
//      updates in the same commit as the URL change (no wait for
//      Calendar's ~30-40ms re-render with empty events).
//   2. Wire prev/next/today buttons to navigate() directly, bypassing
//      Calendar's onNavigate roundtrip.
//   3. Keep MemoCalendar skippable on click — Calendar's `date` prop
//      comes from the calendarDate state, which is updated in a rAF one
//      frame later, so the first commit is toolbar-only.
//
// Wrapped in memo so unrelated MainCalendar re-renders (modal open/close)
// don't bounce the toolbar.
const MonthNavHeader = memo(function MonthNavHeader({
  dateStr,
  onPrev,
  onNext,
  onToday,
}) {
  return (
    <div style={styles.nav}>
      {/* The page's one top heading, in the size of an h2. */}
      <h1 style={styles.month}>{dayjs.utc(dateStr).format("MMMM YYYY")}</h1>
      <span style={styles.monthButtons}>
        <button className="mar-sm press" onClick={onToday}>
          today
        </button>
        <button
          className="press"
          style={styles.chevron}
          onClick={onPrev}
          aria-label="Goto Last Month"
        >
          <Icon name="chevron-left" />
        </button>{" "}
        {/* December 9999 is the last month the app has
            (helpers/calendar_window.ts): its next month, in the year
            10000, is not a date the server reads. */}
        <button
          className="press"
          style={styles.chevron}
          onClick={onNext}
          disabled={inLastMonthOrAfter(dateStr)}
          aria-label="Goto Next Month"
        >
          <Icon name="chevron-right" />
        </button>
      </span>
    </div>
  );
});

Modal.setAppElement("#root");

const MainCalendar = observer(() => {
  const store = useStore();
  const params = useParams();
  const navigate = useNavigate();

  // calendarDate is a DEFERRED copy of the URL date. The toolbar
  // renders from the URL date directly (urgent — same commit as the
  // URL change). Calendar renders from this state, updated one frame
  // later in a nested rAF. Net effect: first paint after click is
  // toolbar-only (MemoCalendar sees unchanged props and skips);
  // Calendar repaints with the new month on the next frame, and events
  // fill in a frame or two after that.
  const [calendarDate, setCalendarDate] = useState(params.date);

  // The handlers below are stable (empty useCallback deps) so
  // MemoCalendar's and MonthNavHeader's shallow compares can skip
  // renders — the class got the same stability from constructor
  // binding. They read the CURRENT route and store through these refs,
  // exactly as the class read this.props at call time.
  const storeRef = useRef(store);
  storeRef.current = store;
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // Render-time "today" boundary for formatEvent's past-event dimming,
  // assigned every render like the class's this._todayStart.
  const todayStartRef = useRef(null);

  // Instance caches for referentially-stable Calendar props.
  const eventsCacheRef = useRef({ version: null, events: null });
  const dateCacheRef = useRef({ str: null, date: null });

  // No dependency array: run after every render, splitting on a
  // first-run flag — the exact componentDidMount/componentDidUpdate
  // pair of the class.
  const mountedRef = useRef(false);
  const prevRouteRef = useRef({ type: params.type, date: params.date });
  useEffect(function () {
    if (!mountedRef.current) {
      mountedRef.current = true;
      // Leaving a meal: its channel must not stay live on the
      // calendar, and a late meal response must find no meal to
      // write to (issue #38).
      storeRef.current.teardownMealPage();
      storeRef.current.goToMonth(paramsRef.current.date);
      // Prime the hosts cache while the month is loading. The user is
      // about to open a Guest Room or Common House modal; warming the
      // cache now turns the *first* open into a cache hit too, not just
      // the second+ open. Fire-and-forget: ensureHosts dedupes in-flight
      // requests and swallows its own errors via handleAxiosError.
      storeRef.current.ensureHosts();
      return;
    }

    const prev = prevRouteRef.current;
    const current = {
      type: paramsRef.current.type,
      date: paramsRef.current.date,
    };
    prevRouteRef.current = current;
    if (prev.type !== current.type || prev.date !== current.date) {
      mark("componentDidUpdate");
      // Measure the "toolbar paint" — the fast feedback frame where
      // the new month/year label reaches the screen. reportAfterPaint
      // lands `painted` via 2x rAF, which now reflects the
      // toolbar-only first paint (MemoCalendar is skipped on this
      // commit because calendarDate and events are unchanged).
      reportAfterPaint("toolbar-" + current.date);
      // Defer every state change that would cause a Calendar re-render
      // to the SECOND frame after commit. Nested rAF is required:
      // a single rAF fires in the same frame as reportAfterPaint's
      // rAFs, which means the work we do in it lands before the first
      // paint. Going two frames deep lets the browser paint the
      // toolbar-only commit first, then we sync calendarDate
      // (Calendar re-renders with new date) and load data.
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          // Read the URL date at rAF time, not at effect time —
          // rapid clicks may have advanced the URL further since
          // this effect fired.
          var latestDate = paramsRef.current.date;
          storeRef.current.clearCalendarEvents();
          setCalendarDate(latestDate);
          storeRef.current.goToMonth(latestDate);
        });
      });
    }
  });

  // The discard gate (ADR 0006). Forms in the modal report unsaved
  // changes through setModalDirty; every way out of the modal — a
  // click outside it, Escape, the X — runs through handleCloseModal.
  // A clean form closes at once. A dirty one gets one question:
  // "Discard your changes?" Forms that just saved report themselves
  // clean first, so Create/Update/Delete close without asking.
  //
  // The flag is the store's calendarFormDirty, because the idle timer
  // reads it too: after five idle minutes it closes a clean form and
  // leaves a dirty one (back_to_today.tsx). Nothing here reads it while
  // drawing, so a keystroke in a form does not draw the calendar again.
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const overlayMouseDownRef = useRef(false);
  const modalTitleId = useId();

  const setModalDirty = useCallback(function (value) {
    storeRef.current.setCalendarFormDirty(value);
  }, []);

  // A form also reports whether it shows an error of its own
  // (use_form_messages.ts). The gate does not read this: a person who
  // closes the form has seen the error. The idle timer reads it and
  // leaves the form open, because the error goes with the form, and an
  // error stays until a person closes it (#137, back_to_today.tsx).
  const setModalErrorShown = useCallback(function (value) {
    storeRef.current.setCalendarFormErrorShown(value);
  }, []);

  // The form's own messages go with it (use_form_messages.ts). Any
  // other message stays (#137).
  const closeModal = useCallback(function () {
    storeRef.current.setCalendarFormDirty(false);
    setDiscardConfirmOpen(false);
    navigateRef.current(
      `/calendar/${paramsRef.current.type}/${paramsRef.current.date}`,
    );
  }, []);

  const handleCloseModal = useCallback(
    function () {
      if (storeRef.current.calendarFormDirty) {
        setDiscardConfirmOpen(true);
        return;
      }
      closeModal();
    },
    [closeModal],
  );

  const handleDiscardConfirm = useCallback(
    function () {
      closeModal();
    },
    [closeModal],
  );

  const handleDiscardCancel = useCallback(function () {
    setDiscardConfirmOpen(false);
  }, []);

  const handleClickLogout = useCallback(function () {
    // A save of a meal the person left can still be on its way. It is
    // answered first, for a few seconds at most: the reload would end
    // its request, and logout takes the token away (#150). If it was
    // not saved, its message is on screen, and the page stays so the
    // person can read it. The next tap goes on.
    storeRef.current.finishBillsSaves().then(function (mayReload) {
      if (!mayReload) return;
      storeRef.current.logout();
      // Hard reload, matching login. A client-side route change would
      // leave the store and the Pusher channels alive on the login
      // page; the next broadcast would fire an unauthenticated fetch
      // and raise the "signed out" banner. A reload resets everything.
      window.location.href = "/";
    });
  }, []);

  const handleClickProfile = useCallback(function () {
    navigateRef.current(
      `/calendar/${paramsRef.current.type}/${paramsRef.current.date}/profile/edit`,
    );
  }, []);

  const formatEvent = useCallback(function (event) {
    var eventStyles = { style: {} };

    if (
      event.start < todayStartRef.current &&
      typeof event.url !== "undefined"
    ) {
      // Washed-out look for past events. saturate() keeps the
      // brightness of both text and background, so the contrast ratio
      // stays what the base colors give. The old `opacity: 0.6`
      // blended text and background toward white, which pushed every
      // past chip below the WCAG AA ratio Lighthouse checks.
      eventStyles.style["filter"] = "saturate(35%)";
    }

    // An entry with no address (a birthday) opens nothing, so it must
    // not show the pointer that says it takes a click.
    if (typeof event.url === "undefined") {
      eventStyles.className = "calendar-chip-static";
    }

    eventStyles.style["backgroundColor"] = event.color;
    eventStyles.style["color"] = eventTextColor(event.color);
    return eventStyles;
  }, []);

  // Safety net for any Calendar-initiated navigation (e.g. keyboard).
  // Primary nav is driven by handlePrev/handleNext/handleToday from
  // the external toolbar. No clearCalendarEvents here — we want the
  // first commit after a click to leave Calendar untouched so memo
  // skips it; events clear is deferred to the nested rAF in the
  // route-change effect.
  const handleNavigate = useCallback(function (event) {
    var newDate = dayjs.utc(event).format("YYYY-MM-DD");
    if (newDate !== paramsRef.current.date) {
      navigateRef.current(`/calendar/${paramsRef.current.type}/${newDate}`);
    }
  }, []);

  const handlePrev = useCallback(function () {
    mark("click");
    var newDate = dayjs
      .utc(paramsRef.current.date)
      .subtract(1, "month")
      .format("YYYY-MM-DD");
    navigateRef.current(`/calendar/${paramsRef.current.type}/${newDate}`);
  }, []);

  const handleNext = useCallback(function () {
    mark("click");
    var newDate = dayjs
      .utc(paramsRef.current.date)
      .add(1, "month")
      .format("YYYY-MM-DD");
    navigateRef.current(`/calendar/${paramsRef.current.type}/${newDate}`);
  }, []);

  const handleToday = useCallback(function () {
    mark("click");
    var newDate = communityNow().format("YYYY-MM-DD");
    if (newDate !== paramsRef.current.date) {
      navigateRef.current(`/calendar/${paramsRef.current.type}/${newDate}`);
    }
  }, []);

  const handleSelectEvent = useCallback(function (event) {
    if (event.url) {
      navigateRef.current(event.url);
      return false;
    }
  }, []);

  // Return a referentially-stable events array so MemoCalendar can
  // skip re-rendering when the store hasn't actually changed. We cache
  // a single slice() keyed on the version the store bumps whenever the
  // underlying array mutates. The :type segment of the URL is always
  // "all" (every link in the app writes it) and does not filter.
  function filterEvents() {
    var v = store.calendarEventsVersion;
    var cache = eventsCacheRef.current;
    if (cache.version !== v) {
      cache.version = v;
      // calendarEvents contains frozen (plain JS) objects —
      // slice() copies the array without deep-cloning items.
      cache.events = store.calendarEvents.slice();
    }
    return cache.events;
  }

  // Same idea as filterEvents: cache the Date instance keyed on the
  // date string so MemoCalendar's shallow prop compare doesn't see a
  // fresh `new Date(...)` on every MainCalendar render. Sourced from
  // calendarDate (deferred), NOT the URL date — so clicking prev/next
  // doesn't invalidate Calendar's memo on the first commit.
  function getCalendarDate() {
    var cache = dateCacheRef.current;
    if (cache.str !== calendarDate) {
      cache.str = calendarDate;
      cache.date = dayjs.utc(calendarDate).toDate();
    }
    return cache.date;
  }

  const monthTitle = dayjs.utc(params.date).format("MMMM YYYY");
  const calendarTitle = `${monthTitle} - Calendar`;

  function renderModal() {
    if (typeof params.modal === "undefined") {
      return null;
    }
    const forms = MODAL_FORMS[params.modal];
    const Form = forms && forms[params.view];
    if (!Form) {
      return null;
    }
    return (
      <Form
        id={params.id}
        eventId={params.id}
        titleId={modalTitleId}
        monthTitle={monthTitle}
        handleCloseModal={handleCloseModal}
        setDirty={setModalDirty}
        setErrorShown={setModalErrorShown}
      />
    );
  }

  const modalTitle =
    params.modal && MODAL_TITLES[params.modal]
      ? MODAL_TITLES[params.modal][params.view]
      : null;
  usePageTitle(
    modalTitle ? `${modalTitle} - ${calendarTitle}` : calendarTitle,
    1,
  );
  const modalAria = modalTitle ? { labelledby: modalTitleId } : undefined;
  const modalLabel = modalTitle ? undefined : "Dialog";

  // The observable "today" (community timezone, "YYYY-MM-DD").
  // Reading it here subscribes this render to the store's midnight
  // rollover, so an idle tab repaints when the day changes. Also
  // the "today" boundary for formatEvent's past-event dimming.
  var communityToday = store.communityToday;
  todayStartRef.current = dayjs.utc(communityToday).toDate();
  return (
    <div className="offwhite">
      <header className="header flex space-between">
        <h5 className="pad-xs">
          {dayjs.utc(communityToday).format("ddd MMM Do")}
        </h5>
        {store.isOnline ? (
          <span className="online">ONLINE</span>
        ) : (
          <span className="offline">OFFLINE</span>
        )}
        <span>
          {/* Only a resident has a profile (ADR 0014). The Common House
              screen is not one, and the server refuses it a profile. */}
          {!isCommonHouse() && (
            <button
              onClick={handleClickProfile}
              className="button-link text-secondary mar-r-sm"
            >
              profile
            </button>
          )}
          <button
            onClick={handleClickLogout}
            className="button-link text-secondary"
          >
            {`logout ${Cookie.get("username")}`}
          </button>
        </span>
      </header>
      <div style={styles.main} className="responsive-calendar">
        <SideBar />
        {/* No height here: the calendar's fixed height lives on
            .calendar in styles.css. When this wrapper carried it, the
            month-nav header pushed the calendar ~70px past the
            wrapper's bottom, so the offwhite background (and the
            sidebar's column) ended before the calendar grid did. */}
        <div style={{ marginRight: 15 }}>
          <MonthNavHeader
            dateStr={params.date}
            onPrev={handlePrev}
            onNext={handleNext}
            onToday={handleToday}
          />
          <Profiler id="Calendar" onRender={profileRender}>
            {/* communityToday is not a react-big-calendar prop.
                Calendar ignores it; it exists to break the memo's
                shallow compare once at midnight, so getNow and
                eventPropGetter re-run with the new day. Without
                it the header would show the new date while the
                grid still highlighted yesterday. */}
            <div className="calendar-scroll">
              <MemoCalendar
                communityToday={communityToday}
                localizer={localizer}
                date={getCalendarDate()}
                defaultView="month"
                eventPropGetter={formatEvent}
                events={filterEvents()}
                className="calendar"
                onNavigate={handleNavigate}
                onSelectEvent={handleSelectEvent}
                views={VIEWS}
                components={COMPONENTS}
                getNow={getCommunityNow}
                toolbar={false}
                showAllEvents
              />
            </div>
          </Profiler>
          <WebcalLinks />
        </div>
      </div>
      <Modal
        isOpen={typeof params.modal !== "undefined"}
        contentLabel={modalLabel}
        aria={modalAria}
        onRequestClose={handleCloseModal}
        contentRef={watchDialogFocus}
        // react-modal's own overlay-click detection breaks after a day
        // is picked: react-day-picker stops the click's propagation
        // (its handleDayClick calls e.stopPropagation()), so the click
        // never bubbles to the overlay — and the overlay's click
        // handler is the only place react-modal resets its internal
        // shouldClose flag. The flag stays false, and the next click
        // outside the form does nothing and shows nothing. So the
        // built-in path is off, and the overlay tracks press and
        // release itself: a dialog closes only when both mousedown and
        // mouseup happen on the overlay (WCAG 2.5.2). Using mouseup
        // instead of click also stops a press on the overlay released
        // inside the form from closing it (the browser sets click's
        // target to the common ancestor, which is the overlay).
        // Escape still arrives through onRequestClose.
        shouldCloseOnOverlayClick={false}
        overlayElement={(props, contentElement) => (
          <div
            {...props}
            onMouseDown={(e) => {
              props.onMouseDown(e);
              overlayMouseDownRef.current =
                e.button === 0 && e.target === e.currentTarget;
            }}
            onMouseUp={(e) => {
              const startedOnOverlay = overlayMouseDownRef.current;
              overlayMouseDownRef.current = false;
              if (
                e.button === 0 &&
                startedOnOverlay &&
                e.target === e.currentTarget
              ) {
                handleCloseModal();
              }
            }}
          >
            {contentElement}
          </div>
        )}
        style={{
          content: {
            backgroundColor: "var(--powder-blue)",
          },
        }}
      >
        {renderModal()}
      </Modal>
      <ConfirmModal
        isOpen={discardConfirmOpen}
        message="Discard your changes?"
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        armMs={400}
        onCancel={handleDiscardCancel}
        onConfirm={handleDiscardConfirm}
      />
    </div>
  );
});

export default MainCalendar;
