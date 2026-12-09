import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { isAlive } from "mobx-state-tree";
import { useStore } from "../../helpers/store_context";
import Cow from "../../images/cow.png";
import Carrot from "../../images/carrot.png";
import GuestDropdown from "./guest_dropdown";

const styles = {
  main: {
    margin: "1em 0 1em 0",
    gridArea: "a5",
  },
  icon: {
    maxHeight: "1rem",
  },
  // Locked name cells keep a dimmed look without opacity: half-opacity
  // text blended below the WCAG AA contrast ratio (the Lighthouse
  // failure on reconciled meals). Plain cells dim by using an
  // AA-passing gray; attending (green) cells dim by draining the
  // color, which keeps their dark text at AA because the gray keeps
  // the green's brightness.
  disabledPlain: {
    cursor: "not-allowed",
    color: "var(--gray-11)",
    pointerEvents: "none",
  },
  disabledAttending: {
    cursor: "not-allowed",
    filter: "grayscale(100%)",
    pointerEvents: "none",
  },
  monospace: {
    fontFamily: "Menlo, Consolas, 'DejaVu Sans Mono', monospace",
  },
};

// Who the sign-up list shows: every active resident, and a retired one
// only when signed up for this meal or when they have a guest on it.
// The meal form also lists a retired cook who did not eat, because of
// their bill (#91). They must not show here as someone to sign up.
// A guest shows only in its host's row, so a retired host's row must
// show while they have a guest here, or nobody could see or remove that
// guest (#134). A host can add a guest without signing up. That row is
// not there so the host can be signed up, and they cannot be (see
// cannotJoin below).
// A retired resident who was signed up, or had a guest, when the meal
// was loaded stays on the list until the next load, even after a tap
// takes them off or removes their last guest. Nobody can sign up a
// retired resident who is not on the list, or add a guest for them, so
// without this a wrong tap could not be undone.
function onSignUpList(resident) {
  return (
    resident.active ||
    resident.attending ||
    resident.attendingAtLoad ||
    resident.guestsCount > 0 ||
    resident.guestsCountAtLoad > 0
  );
}

// Alt text that combines with the count in the badge so a screen reader
// reads a phrase ("1 vegetarian guest", "2 vegetarian guests",
// "1 guest who eats meat", "2 guests who eat meat"). The leading space
// separates the digit from the words in the cell's accessible name
// without adding horizontal layout space inside the badge.
function guestBadgeAlt(count, vegetarian) {
  if (vegetarian) {
    return count === 1 ? " vegetarian guest" : " vegetarian guests";
  }
  return count === 1 ? " guest who eats meat" : " guests who eat meat";
}

// Exported for its own test: the dead-node case below cannot be
// staged through the table, whose rows unmount with their nodes.
export const AttendeeComponent = observer(({ resident }) => {
  const store = useStore();
  // A row only makes sense against a loaded meal — every column
  // below reads meal state. No meal, no row.
  const meal = store.meal;
  if (!meal) return null;
  if (!isAlive(resident)) return null;
  const guests = resident.guests;
  const vegGuestsCount = guests.filter(
    (guest) => guest.vegetarian === true,
  ).length;
  const meatGuestsCount = guests.filter(
    (guest) => guest.vegetarian === false,
  ).length;
  // A tap on this row's name or switches does nothing when the resident
  // cannot join, so they look locked. Resident#toggleAttending has the
  // same two rules. Nobody can join a closed meal with no seat open to a
  // tap: a seat a waiting guest add asks for is not open (Meal#openSeats).
  // A retired resident can join only when they were signed up when the
  // meal was loaded, so a wrong tap can be undone (#91). So a retired
  // host on the list only because of a guest cannot join (#134).
  const cannotJoin =
    (meal.closed && !resident.attending && meal.openSeats < 1) ||
    (!resident.active && !resident.attending && !resident.attendingAtLoad);
  // While this host's guest removal waits, a second tap would send a
  // second removal of the same guest, so the remove-guest button takes
  // no taps (Resident#removeGuest). Like + Guest, it keeps its look
  // then; aria-disabled tells a screen reader.
  const removalWaiting = store.guestRemovalWaiting(meal.id, resident.id);

  return (
    <tr>
      <td
        className={
          resident.attending
            ? "name-cell background-green pointer background-transition"
            : "name-cell pointer background-transition"
        }
        style={Object.assign(
          {},
          ((resident.attending && !resident.canRemove) ||
            meal.frozen ||
            cannotJoin) &&
            (resident.attending
              ? styles.disabledAttending
              : styles.disabledPlain),
        )}
      >
        {/* A real button, so Tab reaches it and Enter or Space signs
            the resident up. Its ::after covers the whole cell
            (styles.css, .name-cell), so a tap anywhere in the cell
            still works. aria-pressed tells a screen reader whether
            the resident is signed up. */}
        <button
          type="button"
          className="name-cell-button"
          aria-pressed={resident.attending}
          disabled={
            (resident.attending && !resident.canRemove) ||
            meal.frozen ||
            cannotJoin
          }
          onClick={() => resident.toggleAttending()}
        >
          {resident.name}
        </button>
      </td>
      <td>
        {vegGuestsCount > 0 && (
          <span className="badge badge-info mar-r-sm">
            {vegGuestsCount}
            <img
              src={Carrot}
              style={styles.icon}
              alt={guestBadgeAlt(vegGuestsCount, true)}
            />
          </span>
        )}
        {meatGuestsCount > 0 && (
          <span className="badge badge-info">
            {meatGuestsCount}
            <img
              src={Cow}
              style={styles.icon}
              alt={guestBadgeAlt(meatGuestsCount, false)}
            />
          </span>
        )}
      </td>
      <td>
        <span className="switch">
          <input
            id={`late_switch_${resident.id}`}
            type="checkbox"
            className="switch"
            checked={resident.late}
            onChange={() => resident.toggleLate()}
            disabled={meal.frozen || cannotJoin}
            aria-label={`Toggle Late for ${resident.name}`}
          />
          <label htmlFor={`late_switch_${resident.id}`} />
        </span>
      </td>
      <td>
        <span className="switch">
          <input
            id={`veg_switch_${resident.id}`}
            type="checkbox"
            className="switch"
            // Only what is saved: someone not signed up has nothing
            // saved, so the switch is off even when their profile says
            // vegetarian, the way Late is off. A tap signs them up as a
            // vegetarian (toggleVeg).
            checked={resident.attending && resident.vegetarian}
            onChange={() => resident.toggleVeg()}
            disabled={
              meal.frozen ||
              (meal.closed && resident.attending && !resident.canRemove) ||
              cannotJoin
            }
            aria-label={`Toggle Veg for ${resident.name}`}
          />
          <label htmlFor={`veg_switch_${resident.id}`} />
        </span>
      </td>
      <td>
        <GuestDropdown
          resident={resident}
          frozen={meal.frozen}
          canAdd={store.canAdd}
          addWaiting={store.guestAddWaiting(meal.id, resident.id)}
        />
        <button
          className="dropdown-remove"
          aria-label={`Remove Guest of ${resident.name}`}
          style={styles.monospace}
          onClick={() => resident.removeGuest()}
          disabled={meal.frozen || !resident.canRemoveGuest}
          aria-disabled={
            meal.frozen || !resident.canRemoveGuest || removalWaiting
          }
        />
      </td>
    </tr>
  );
});

// True when the table is wider than its box. Only then does the box
// scroll sideways (.attendees-scroll in styles.css). A box that scrolls
// is where a sticky heading sticks, so a box that always scrolled would
// keep the headings from staying at the top of the screen.
function useTooWide(boxRef, tableRef) {
  const [tooWide, setTooWide] = useState(false);
  useEffect(
    function () {
      const box = boxRef.current;
      const table = tableRef.current;
      const observer = new ResizeObserver(function () {
        setTooWide(table.offsetWidth > box.clientWidth);
      });
      observer.observe(box);
      observer.observe(table);
      return function () {
        observer.disconnect();
      };
    },
    [boxRef, tableRef],
  );
  return tooWide;
}

const AttendeesBox = observer(() => {
  const store = useStore();
  const boxRef = useRef(null);
  const tableRef = useRef(null);
  const tooWide = useTooWide(boxRef, tableRef);
  return (
    <div
      ref={boxRef}
      style={styles.main}
      className={tooWide ? "attendees-scroll" : undefined}
    >
      <table ref={tableRef} className="background-white">
        <thead>
          <tr>
            <th className="background-white sticky-header">
              Name{" "}
              <span className="text-small text-italic text-secondary text-nowrap">
                (click to add)
              </span>
            </th>
            <th className="background-white sticky-header">Guests</th>
            <th className="background-white sticky-header">Late</th>
            <th className="background-white sticky-header">Veg</th>
            {/* The column of guest add/remove controls. It shows no
                visible title; the hidden text gives screen readers one. */}
            <th className="sticky-header">
              <span className="visually-hidden">Add or remove guests</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {Array.from(store.residents.values())
            .filter(onSignUpList)
            .map((resident) => (
              <AttendeeComponent key={resident.id} resident={resident} />
            ))}
        </tbody>
      </table>
    </div>
  );
});

export default AttendeesBox;
