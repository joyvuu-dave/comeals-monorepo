// The meal page: loading a meal's rows (from IndexedDB, then the
// server), the retry backoff for a failed first load, the menu
// description plumbing, open/close, and the page teardown. One of the
// DataStore's subsystem files — see data_store.js, which composes them.
import {
  detach,
  isAlive,
  IMSTArray,
  IMSTMap,
  Instance,
  SnapshotIn,
} from "mobx-state-tree";
import { newId } from "../helpers/new_id";
import { set as kvSet, del as kvDel } from "idb-keyval";
import { readDeviceCopy } from "../helpers/device_copy";

import { api } from "../helpers/api";
import { mealDayLabel, toCommunityDayjs } from "../helpers/helpers";
import { evictMealCache } from "../helpers/meal_cache";
import { toDisplayAmountString } from "../helpers/money";
import handleAxiosError from "../helpers/handle_axios_error";
import toastStore, { ToastType } from "./toast_store";
import { notifyError } from "../helpers/bugsnag";
import createVersionGuard from "../helpers/version_guard";
import { MealForm } from "../types/api";
import Bill from "./bill";
import Guest from "./guest";
import Meal from "./meal";
import Resident from "./resident";

type MealNode = Instance<typeof Meal>;

// Where the meal data handed to loadData came from: the server's answer,
// or the copy of an earlier answer saved on the device (IndexedDB).
type MealFormSource = "server" | "device";

// What this file reads and writes on the DataStore it is composed into
// (data_store.js, still JavaScript): its own volatile fields, the meal on
// screen and its rows, the loading flags, two actions from other
// subsystems, and the actions it defines and calls on itself.
export interface MealPageStore extends ReturnType<typeof mealPageVolatile> {
  // A reference: read as the node, written with the node's id.
  get meal(): MealNode | null;
  set meal(value: MealNode | number | null);
  meals: IMSTArray<typeof Meal>;
  residents: IMSTMap<typeof Resident>;
  guests: IMSTMap<typeof Guest>;
  bills: IMSTMap<typeof Bill>;
  mealLoading: boolean;
  mealLoadFailed: boolean;
  mealLoadNotFound: boolean;
  closedPending: boolean;
  cancelledPending: boolean;
  // data_store_bills.ts: bumped on every bill edit.
  billsEdits: ReturnType<typeof createVersionGuard>;
  // data_store_signup_requests.ts: bumped on every answer to a request
  // from the sign-up list.
  signupAnswers: ReturnType<typeof createVersionGuard>;
  mealLoadedFromServer(mealId: number): void;
  ownPush(data: unknown): boolean;
  saveBillsBeforeLeaving(): void;
  dropFixedCookInTwoRows(): void;
  billsSaveActiveFor(mealId: number): boolean;
  billsPendingFor(mealId: number): boolean;
  signupRequestWaiting(mealId: number): boolean;
  ensureResidentsChannel(): void;
  settleClosed(mealId: number, succeeded?: boolean): void;
  settleCancelled(mealId: number, succeeded?: boolean): void;
  loadDataAsync(options?: { afterRefetchRetry?: boolean }): void;
  loadMealAgain(): void;
  holdMealAnswer(
    mealId: number,
    editsAtFetch: number,
    signupsAtFetch: number,
  ): boolean;
  afterBillsIdle(): void;
  handleMealLoadError(
    error: unknown,
    mealId: number,
    afterRefetchRetry?: boolean,
  ): void;
  handleMealProcessingError(error: unknown, mealId: number): void;
  scheduleMealRetry(mealId: number): void;
  onMealRetryTimer(mealId: number): void;
  onMealRefetchRetryTimer(mealId: number): void;
  cancelMealRetry(): void;
  loadData(data: MealForm, source: MealFormSource): void;
  setFocusedCookRowReader(reader: (() => string | null) | null): void;
  watchMealChannel(mealId: number): void;
  clearResidents(): void;
  clearBills(): void;
  clearGuests(): void;
  addMeal(snapshot: SnapshotIn<typeof Meal>): void;
  switchMeals(id: number): void;
}

// The HTTP status a failed request answered with, if it answered at all.
// Read by shape: the object the client rejects with is what carries it.
function statusIn(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | null)?.response?.status;
}

// Backoff for retrying a failed FIRST load of a meal: 2s, 4s, 8s,
// 16s, then every 30s — forever. A shared screen must heal without a
// human tap, and at 30s the retries cost the server nothing.
const MEAL_RETRY_BASE_MS = 2000;
const MEAL_RETRY_CAP_MS = 30000;

// The wait before the one more try of a fetch that failed while the
// meal's rows were on screen (#174): a fetch after a push, after a
// Cancel, or after a reconnect. Long enough for a short server problem
// to pass. If the try fails too, the next push or reconnect fetches
// again; a lost connection comes back through those handlers.
export const MEAL_REFETCH_RETRY_MS = 5000;

export function mealPageVolatile() {
  return {
    // Pending timer for the next automatic meal-load retry, or null.
    mealRetryTimer: null as ReturnType<typeof setTimeout> | null,
    // The wait used for the last scheduled retry, or null when the
    // backoff is at its starting point.
    mealRetryDelayMs: null as number | null,
    // Pending timer for the one more try of a fetch that failed while
    // the meal's rows were on screen, or null.
    mealRefetchRetryTimer: null as ReturnType<typeof setTimeout> | null,
    // The first load of the meal on screen got an answer the page could
    // not use. That is a bug, not a network state, so nothing retries;
    // LoadStatus says so and offers the way back (#110).
    mealLoadBroken: false,
    // Stale-response guard for meal fetches. Two fetches of the same
    // meal can be on the wire at once (a Pusher update during a
    // reconnect refetch), and the responses can land in either order;
    // only the newest fetch's response may reach the screen.
    mealFetches: createVersionGuard(),
    // Version guard for device-copy reads started by switchMeals.
    // Bumped in three places:
    // - switchMeals: a new visit started, so a read from an earlier visit is ignored.
    // - loadData when source is "server": the server's answer loaded, so an older read is ignored.
    // - teardownMealPage: the person left the meal page, so a late read or error does nothing.
    mealDeviceReads: createVersionGuard(),
    // The id of the meal on screen when it was to be fetched while a
    // bills edit for it was pending, or null. The fetch was put off, and
    // afterBillsIdle makes it once nothing is pending for the meal
    // (#136). Any fetch of the meal clears it.
    mealReloadWanted: null as number | null,
    // The meal id whose PATCH for open/close or cancel/restore has no answer
    // yet, or null. An unrelated refetch (such as a live update) must not
    // clear closedPending or cancelledPending before that PATCH is answered,
    // and switchMeals skips the device copy while that meal waits.
    closedRequestMealId: null as number | null,
    cancelledRequestMealId: null as number | null,
    // The meal id whose open/close or cancel/restore PATCH succeeded and
    // is waiting for its follow-up load to finish so the new state can be
    // spoken to a screen reader. null when no message is owed.
    announceClosedForMealId: null as number | null,
    announceCancelledForMealId: null as number | null,
    // Reader registered by CooksBox that returns the id of the cook row
    // containing document.activeElement, or null when no cook row has focus
    // (or no CooksBox is mounted). Used by loadData to keep a focused empty
    // row when at least one empty row is needed (#341).
    readFocusedCookRowId: null as (() => string | null) | null,
  };
}

export function mealPageActions(self: MealPageStore) {
  function clearSettledPending() {
    if (self.closedRequestMealId === null) {
      self.closedPending = false;
    }
    if (self.cancelledRequestMealId === null) {
      self.cancelledPending = false;
    }
  }

  function clearPendingAnnouncements() {
    self.announceClosedForMealId = null;
    self.announceCancelledForMealId = null;
  }

  return {
    setFocusedCookRowReader(reader: (() => string | null) | null) {
      self.readFocusedCookRowId = reader;
    },
    // The description save pipeline lives on the meal node (issue #35),
    // so unsaved text stays protected even after the user navigates to
    // another meal. The menu box binds these two actions to the node it
    // rendered: a debounced flush that fires after a meal switch must
    // land on the meal the text was typed on — landing on store.meal
    // replaced the NEW meal's menu, and the page showed no message.
    setDescriptionOn(node: MealNode | null, val: string) {
      if (!node || !isAlive(node)) return;
      node.setDescription(val);
    },
    // Called on every keystroke, before any flush: a dirty node
    // survives the switchMeals prune, so its text still has a live
    // node to land on.
    noteMenuTyping(node: MealNode | null) {
      if (!node || !isAlive(node)) return;
      node.markDescriptionEditing();
    },
    // Resend unsaved menu text (issue #35). handleReconnect calls
    // this: most description save failures are network blips, so the
    // retry usually clears the "not saved" marker without the user
    // doing anything.
    retryDirtyDescriptions() {
      self.meals.forEach(function (meal) {
        if (meal.descriptionDirty) {
          meal.submitDescription();
        }
      });
    },
    // Runs when the open/close save settles — success or failure. The
    // refetch lets loadData write the server's truth, including the
    // server's closed_at (the client clock is never used). There is no
    // rollback on purpose: the meal node is edited in place by refetches,
    // so a blind flip could invert fresh data. closedPending stays true
    // until the follow-up load ends or fails so the button does not take
    // a second press while the page still reloads. The copy of the meal
    // on the device goes, as after a Cancel (settleCancelled).
    settleClosed(mealId: number, succeeded = false) {
      self.closedRequestMealId = null;
      evictMealCache(mealId);
      if (!self.meal) {
        self.closedPending = false;
        return;
      }
      if (succeeded && self.meal.id === mealId) {
        self.announceClosedForMealId = mealId;
      }
      self.loadDataAsync();
    },
    // Closing no longer requires costs to be filled in. Forcing a
    // number before the shopping happened bred fake $1 costs; the close
    // button asks about blank costs (cooksMissingCost) and the cook
    // closes with a deliberate Yes instead. Bills stay editable until
    // reconciliation.
    toggleClosed() {
      if (self.closedPending) {
        return;
      }

      const meal = self.meal;
      if (!meal) return;
      const mealId = meal.id;
      const val = !meal.closed;
      meal.closed = val;
      self.closedPending = true;
      self.closedRequestMealId = mealId;
      self.announceClosedForMealId = null;

      api.meals
        .updateClosed(mealId, {
          closed: val,
          socketId: window.Comeals.socketId,
        })
        .then(
          function () {
            self.settleClosed(mealId, true);
          },
          function (error: unknown) {
            handleAxiosError(error);
            self.settleClosed(mealId, false);
          },
        );
    },
    // Runs when a Cancel or Restore settles, either way. Nothing on the
    // page changed at the tap, so the refetch is what shows the answer.
    // cancelledPending stays true until that refetch ends or fails so
    // the button cannot open a second confirm bar while it still shows
    // the old word. The person may have gone to another meal by now,
    // and then the refetch is of that meal. So the copy of the meal the
    // change was about is deleted from the device here: the push for
    // the change skips this screen, and the next visit to the meal must
    // not show it as it was before (#174).
    settleCancelled(mealId: number, succeeded = false) {
      self.cancelledRequestMealId = null;
      evictMealCache(mealId);
      if (!self.meal) {
        self.cancelledPending = false;
        return;
      }
      if (succeeded && self.meal.id === mealId) {
        self.announceCancelledForMealId = mealId;
      }
      self.loadDataAsync();
    },
    // Cancel the dinner, or restore it (ADR 0011 rule 11). The page
    // changes nothing until the server answers: a dinner a cook spent
    // money on is refused, and showing CANCELLED for a moment before
    // that would be wrong. `cancelled` is what the person said Yes to,
    // not the opposite of what the page shows now, so a live update
    // that lands between the question and the Yes can't turn a Cancel
    // into a Restore. The server takes a value it already has as a
    // change that does nothing.
    setCancelled(mealId: number, cancelled: boolean) {
      if (self.cancelledPending) return;
      const meal = self.meal;
      if (!meal || meal.id !== mealId) return;
      self.cancelledPending = true;
      self.cancelledRequestMealId = mealId;
      self.announceCancelledForMealId = null;
      // Read now: by the time the answer comes, the person may be on
      // another meal, and then a refusal names this one (#174).
      const mealDay = mealDayLabel(meal.date);

      api.meals
        .updateCancelled(mealId, {
          cancelled,
          socketId: window.Comeals.socketId,
        })
        .then(
          function () {
            self.settleCancelled(mealId, true);
          },
          function (error: unknown) {
            if (self.meal?.id === mealId) {
              handleAxiosError(error);
            } else {
              handleAxiosError(error, {
                show: (message: string, type: ToastType) =>
                  toastStore.show(`${mealDay}: ${message}`, type),
              });
            }
            self.settleCancelled(mealId, false);
          },
        );
    },
    // `afterRefetchRetry` is true for the one more try of a fetch that
    // failed while the meal's rows were on screen: if it fails too, it
    // is not tried again (handleMealLoadError).
    loadDataAsync(options: { afterRefetchRetry?: boolean } = {}) {
      // Leaving the meal page nulls the meal (issue #38). A settle
      // callback that lands after that has nothing to refetch.
      if (!self.meal) return;
      const mealIdAtFetch = self.meal.id;
      // A bills edit for this meal may not be on the server yet. The
      // answer would overwrite the cook rows without it, and the edit
      // would never be sent (#136). So the fetch waits until nothing is
      // pending for the meal (afterBillsIdle).
      if (self.billsPendingFor(mealIdAtFetch)) {
        self.mealReloadWanted = mealIdAtFetch;
        if (!self.billsSaveActiveFor(mealIdAtFetch)) {
          clearSettledPending();
        }
        return;
      }
      self.mealReloadWanted = null;
      const fetchToken = self.mealFetches.bump();
      const editsAtFetch = self.billsEdits.current();
      const signupsAtFetch = self.signupAnswers.current();
      api.meals
        .getCooks(mealIdAtFetch)
        .then(
          function (response) {
            // A newer fetch is out: this answer is older than what
            // that one will bring, so neither cache nor screen gets it.
            if (!self.mealFetches.isCurrent(fetchToken)) return;
            if (
              self.holdMealAnswer(mealIdAtFetch, editsAtFetch, signupsAtFetch)
            ) {
              return;
            }
            return kvSet(response.data.id.toString(), response.data)
              .catch(function (error: unknown) {
                // The copy on disk only makes the next visit faster. A
                // failed write must not keep the answer off the screen
                // (#111).
                console.error(
                  "IndexedDB failed; going on without the copy on disk:",
                  error,
                );
              })
              .then(function () {
                if (!self.mealFetches.isCurrent(fetchToken)) return;
                // A cost can be typed, or a request from the sign-up
                // list answered, while the answer is written.
                if (
                  self.holdMealAnswer(
                    mealIdAtFetch,
                    editsAtFetch,
                    signupsAtFetch,
                  )
                ) {
                  return;
                }
                // Skip stale responses from a previous meal
                if (self.meal && self.meal.id === response.data.id) {
                  self.loadData(response.data, "server");
                }
              });
          },
          // Second then-handler on purpose: it fires only when the
          // FETCH rejected. The retry treatment is for network
          // failures — a bug while processing a good response must
          // not loop retries forever. The state change comes first:
          // the console logging must not be able to break it.
          function (error: unknown) {
            if (!self.mealFetches.isCurrent(fetchToken)) return;
            self.handleMealLoadError(
              error,
              mealIdAtFetch,
              options.afterRefetchRetry === true,
            );
            handleAxiosError(error, { silent: true });
          },
        )
        .catch(function (error: unknown) {
          self.handleMealProcessingError(error, mealIdAtFetch);
        });
    },
    // A bills save for the meal on screen failed, or its answer did not
    // hold what it sent (data_store_bills.ts). The rows may show what
    // the server does not have, and their bases say it does, so the meal
    // loads again the way it loads the first time: mealLoading locks the
    // cook rows and disables the other controls until it arrives, and a
    // fetch that fails is retried (handleMealLoadError, LoadStatus). The
    // fetch waits until nothing is pending for the meal (loadDataAsync).
    loadMealAgain() {
      self.mealLoading = true;
      self.loadDataAsync();
    },
    // An answer to a fetch of this meal arrived. It must not overwrite the
    // cook rows if a bill was edited after the fetch was sent, or if a
    // bills edit for the meal is pending: the server may have read the
    // meal before it stored that edit, and the reloaded rows would show
    // the old cost (#136). The same goes for a request from the sign-up list
    // answered after the fetch was sent: new rows would not show that
    // sign-up or guest, and the push for it skips this screen
    // (data_store_signup_requests.ts). Then this returns true. The answer
    // is not used, not even for the copy on the device, and the meal is
    // fetched again once nothing is pending for it (at once, if nothing
    // is).
    holdMealAnswer(
      mealId: number,
      editsAtFetch: number,
      signupsAtFetch: number,
    ): boolean {
      if (
        self.billsEdits.isCurrent(editsAtFetch) &&
        !self.billsPendingFor(mealId) &&
        self.signupAnswers.isCurrent(signupsAtFetch)
      ) {
        return false;
      }
      // The person has left this meal, so the answer is only dropped.
      // The meal is fetched again when they come back to it. It must
      // not take mealReloadWanted from the meal on screen, which may be
      // waiting for its own fetch.
      if (self.meal?.id !== mealId) return true;
      self.mealReloadWanted = mealId;
      self.afterBillsIdle();
      return true;
    },
    // A bills save was answered, or a bills edit turned out to have
    // nothing to send. If a fetch of the meal on screen was put off while
    // a bills edit for it was pending, and nothing is pending for it
    // now, fetch it.
    afterBillsIdle() {
      const meal = self.meal;
      if (!meal || self.mealReloadWanted !== meal.id) return;
      if (self.billsPendingFor(meal.id)) {
        if (!self.billsSaveActiveFor(meal.id)) {
          clearSettledPending();
        }
        return;
      }
      self.loadDataAsync();
    },
    // A meal fetch failed. The FIRST load of the meal on screen is
    // tried again and again (scheduleMealRetry), and the page says so.
    // With mealLoading false the meal's rows are on screen, so the page
    // shows no notice and the fetch is tried one more time after a wait
    // (#174); the next push or reconnect fetches again after that. A 404
    // means the meal does not exist — no retry can fix that.
    handleMealLoadError(
      error: unknown,
      mealId: number,
      afterRefetchRetry = false,
    ) {
      clearSettledPending();
      if (!self.meal || self.meal.id !== mealId) return;
      const status = statusIn(error);
      if (!self.mealLoading) {
        if (status === 404 || afterRefetchRetry) {
          clearPendingAnnouncements();
          return;
        }
        if (self.mealRefetchRetryTimer !== null) return;
        self.mealRefetchRetryTimer = setTimeout(function () {
          self.onMealRefetchRetryTimer(mealId);
        }, MEAL_REFETCH_RETRY_MS);
        return;
      }
      if (status === 404) {
        clearPendingAnnouncements();
        self.cancelMealRetry();
        self.mealLoadNotFound = true;
        return;
      }
      self.mealLoadFailed = true;
      self.scheduleMealRetry(mealId);
    },
    // Processing an answer threw. It is a bug, so it goes to Bugsnag,
    // and it must not loop retries. If the meal on screen was still on
    // its first load, the page would say "loading..." forever, so it
    // says what happened instead.
    handleMealProcessingError(error: unknown, mealId: number) {
      clearSettledPending();
      clearPendingAnnouncements();
      console.error("Could not use the meal from the server:", error);
      notifyError(error);
      if (!self.meal || self.meal.id !== mealId) return;
      if (!self.mealLoading) return;
      self.cancelMealRetry();
      self.mealLoadBroken = true;
    },
    scheduleMealRetry(mealId: number) {
      if (self.mealRetryTimer !== null) {
        clearTimeout(self.mealRetryTimer);
      }
      self.mealRetryDelayMs =
        self.mealRetryDelayMs === null
          ? MEAL_RETRY_BASE_MS
          : Math.min(self.mealRetryDelayMs * 2, MEAL_RETRY_CAP_MS);
      self.mealRetryTimer = setTimeout(function () {
        self.onMealRetryTimer(mealId);
      }, self.mealRetryDelayMs);
    },
    onMealRetryTimer(mealId: number) {
      self.mealRetryTimer = null;
      // The screen may have moved on while the timer waited.
      if (!self.meal || self.meal.id !== mealId) return;
      if (!self.mealLoading) return;
      self.loadDataAsync();
    },
    onMealRefetchRetryTimer(mealId: number) {
      self.mealRefetchRetryTimer = null;
      // The screen may have moved on while the timer waited.
      if (!self.meal || self.meal.id !== mealId) return;
      self.loadDataAsync({ afterRefetchRetry: true });
    },
    // The "Retry now" button. Resets the backoff: a person is watching
    // now, so if this try also fails the next automatic one should
    // come quickly again.
    retryMealLoadNow() {
      if (!self.meal || !self.mealLoading) return;
      if (self.mealRetryTimer !== null) {
        clearTimeout(self.mealRetryTimer);
        self.mealRetryTimer = null;
      }
      self.mealRetryDelayMs = null;
      self.loadDataAsync();
    },
    // Cancels any pending retry and forgets the failure. Runs when the
    // meal on screen changes (switch, teardown) and when a load lands.
    cancelMealRetry() {
      if (self.mealRetryTimer !== null) {
        clearTimeout(self.mealRetryTimer);
        self.mealRetryTimer = null;
      }
      if (self.mealRefetchRetryTimer !== null) {
        clearTimeout(self.mealRefetchRetryTimer);
        self.mealRefetchRetryTimer = null;
      }
      self.mealRetryDelayMs = null;
      self.mealLoadFailed = false;
      self.mealLoadNotFound = false;
      self.mealLoadBroken = false;
    },
    loadData(data: MealForm, source: MealFormSource) {
      const meal = self.meal;
      if (!meal) {
        self.clearBills();
        self.clearResidents();
        self.clearGuests();
        return;
      }

      // Snapshot existing bill rows for this meal before clearing
      // self.residents, while resident references still resolve (#341).
      // switchMeals and teardownMealPage clear self.bills on every meal
      // change, so any rows already here belong to this meal.
      const existingRows = Array.from(self.bills.values()).map((row) => ({
        row,
        id: row.id,
        currentCookId: row.resident_id === "" ? null : row.resident_id,
        baseCookId: row.baseCookId,
        failedRemoveCookId: row.failedRemoveCookId,
      }));
      self.clearResidents();
      self.clearGuests();

      // The meal's day in the community, "YYYY-MM-DD".
      meal.date = toCommunityDayjs(data.date).format("YYYY-MM-DD");
      // While the menu has unsaved typing, a reload must not overwrite it
      // (issue #35): your text wins on your own screen until it saves.
      // After it saves, last-write-wins as usual.
      if (!meal.descriptionDirty) {
        meal.description = data.description;
      }
      meal.closed = data.closed;
      meal.closed_at = data.closed_at ? new Date(data.closed_at) : null;
      meal.reconciled = data.reconciled;
      meal.cancelled = data.cancelled;
      meal.nextId = data.next_id;
      meal.prevId = data.prev_id;

      if (data.max === null) {
        meal.extras = null;
      } else {
        const residentsCount = data.residents.filter(
          (resident) => resident.attending,
        ).length;

        const guestsCount = data.guests.length;
        meal.extras = data.max - (residentsCount + guestsCount);
      }

      // Copies, not the wire rows: the payload may be the IndexedDB
      // copy, which must stay as the server sent it.
      const residents = [...data.residents].sort((a, b) => {
        if (a.name < b.name) return -1;
        if (a.name > b.name) return 1;
        return 0;
      });

      // Assign Residents
      residents.forEach((resident) => {
        self.residents.put({
          ...resident,
          attending_at:
            resident.attending_at === null
              ? null
              : new Date(resident.attending_at),
        });
      });

      // Assign Guests
      data.guests.forEach((guest) => {
        self.guests.put({ ...guest, created_at: new Date(guest.created_at) });
      });

      // Each resident's sign-up and guest count as loaded, which the
      // sign-up list reads (attendees_box.jsx). After the guests, so the
      // count includes them.
      self.residents.forEach((resident) => {
        resident.rememberAtLoad();
      });

      // A guest shows only in its host's row, so a guest whose host is
      // not in the residents list is counted above but shown in no row,
      // and nobody can remove it from the page (#134). The server lists
      // the host of every guest (MealFormSerializer), so in the server's
      // answer this is a bug, and it is reported. In the copy saved on
      // the device it is not reported, for the same reason as the bills
      // below: a copy saved before the server listed every host can
      // still be on the device, and the server's answer comes right
      // after it.
      const hiddenHostIds = [
        ...new Set(
          data.guests
            .map((guest) => guest.resident_id)
            .filter((hostId) => !self.residents.has(String(hostId))),
        ),
      ];
      if (hiddenHostIds.length > 0) {
        console.warn(
          "These hosts have a guest but are not in the residents list, so the page does not show their guests:",
          hiddenHostIds,
        );
        if (source === "server") {
          notifyError(
            new Error(
              `Meal ${meal.id} has guests whose hosts are not in its residents list: ${hiddenHostIds.join(", ")}`,
            ),
          );
        }
      }

      // A bill's row points at its cook's resident row, so a bill whose
      // cook is not in the residents list cannot be shown (#91). The page
      // shows the other bills, and saves them as usual: a save names only
      // the cooks it changes, and no row names this cook, so no save can
      // touch their bill (ADR 0009). The server lists every cook who has
      // a bill (MealFormSerializer), so in the server's answer this is a
      // bug, and it is reported. In the copy saved on the device it is
      // not reported: a copy saved before the server listed every cook
      // can still be on the device, and the server's answer is fetched
      // right after it.
      const cookListed = (bill: { resident_id: number }) =>
        self.residents.has(String(bill.resident_id));
      const shownBills = data.bills.filter(cookListed);
      const hiddenCookIds = data.bills
        .filter((bill) => !cookListed(bill))
        .map((bill) => bill.resident_id);
      if (hiddenCookIds.length > 0) {
        console.warn(
          "These cooks have a bill but are not in the residents list, so the page does not show their bills:",
          hiddenCookIds,
        );
        if (source === "server") {
          notifyError(
            new Error(
              `Meal ${meal.id} has bills whose cooks are not in its residents list: ${hiddenCookIds.join(", ")}`,
            ),
          );
        }
      }

      // Assign Bills. The wire's resident_id becomes the `resident`
      // reference. Zero displays as blank ("not filled in yet"); any other
      // amount keeps its exact wire value, zero-padded to two decimals by
      // string edits. Never reformat money through a float — a rounded
      // display value must not exist at all, so it can never reach the
      // ledger. Three rows are always shown, so blanks fill the rest.
      //
      // On a reload of the same meal, each kept row keeps its id so React
      // keeps the row, its focus and any open question (#341):
      // 1. Match each server bill to an unmatched existing row that shows
      //    that cook (preferring the row whose base cook matches if two
      //    rows show the same cook). A row that shows a cook never takes
      //    another cook's bill.
      // 2. Match any remaining server bill only to an unmatched existing
      //    blank row whose own last failed save tried to remove that cook
      //    (`failedRemoveCookId`), so a failed remove restores that cook in
      //    place with the same id and focus.
      // 3. Keep up to `extra` unmatched existing empty rows. When at least one
      //    empty row is needed (`extra >= 1`), keep the unmatched empty row
      //    that has the focus first, then keep other unmatched empty rows in
      //    screen order until `extra` rows are kept. An unmatched row that
      //    showed a cook is always removed, never given to an empty row or
      //    another cook.
      // 4. Keep all kept rows in their existing screen order so React
      //    never moves a kept row in the DOM. A cook picked in a later
      //    blank row stays in its place, so a blank row may sit before it
      //    until the next visit. Insert new cooks right before the first
      //    kept blank row (or at the end if none) and append new blank
      //    rows at the end.
      const matched = new Map<string, MealForm["bills"][number]>();
      const unmatchedBills: MealForm["bills"][number][] = [];
      for (const bill of shownBills) {
        const match =
          existingRows.find(
            (entry) =>
              !matched.has(entry.id) &&
              entry.currentCookId === bill.resident_id &&
              entry.baseCookId === bill.resident_id,
          ) ??
          existingRows.find(
            (entry) =>
              !matched.has(entry.id) &&
              entry.currentCookId === bill.resident_id,
          );
        if (match) {
          matched.set(match.id, bill);
        } else {
          unmatchedBills.push(bill);
        }
      }

      const newBills: MealForm["bills"][number][] = [];
      for (const bill of unmatchedBills) {
        const match = existingRows.find(
          (entry) =>
            !matched.has(entry.id) &&
            entry.currentCookId === null &&
            entry.failedRemoveCookId === bill.resident_id,
        );
        if (match) {
          matched.set(match.id, bill);
        } else {
          newBills.push(bill);
        }
      }

      const extra = Math.max(3 - shownBills.length, 0);
      const unmatchedBlanks = existingRows.filter(
        (entry) => !matched.has(entry.id) && entry.currentCookId === null,
      );
      const keptBlankIds = new Set<string>();
      const focusedRowId = self.readFocusedCookRowId?.() ?? null;
      const focusedBlank =
        extra > 0
          ? unmatchedBlanks.find((entry) => entry.id === focusedRowId)
          : undefined;
      if (focusedBlank) {
        keptBlankIds.add(focusedBlank.id);
      }
      for (const entry of unmatchedBlanks) {
        if (keptBlankIds.size >= extra) break;
        keptBlankIds.add(entry.id);
      }

      const keptRows: typeof existingRows = [];
      for (const entry of existingRows) {
        const bill = matched.get(entry.id);
        if (bill) {
          entry.row.syncFromLoad(
            self.residents.get(String(bill.resident_id))!,
            toDisplayAmountString(bill.amount),
            bill.no_cost,
          );
          keptRows.push(entry);
        } else if (keptBlankIds.has(entry.id)) {
          entry.row.syncFromLoad(null, "", false);
          keptRows.push(entry);
        } else {
          self.bills.delete(entry.id);
        }
      }

      if (newBills.length > 0) {
        const firstBlankIndex = keptRows.findIndex((entry) =>
          keptBlankIds.has(entry.id),
        );
        const rowsAfterNewCooks =
          firstBlankIndex === -1 ? [] : keptRows.slice(firstBlankIndex);
        rowsAfterNewCooks.forEach((entry) => detach(entry.row));
        for (const bill of newBills) {
          const row = self.bills.put({ id: String(newId()) });
          row.syncFromLoad(
            self.residents.get(String(bill.resident_id))!,
            toDisplayAmountString(bill.amount),
            bill.no_cost,
          );
        }
        rowsAfterNewCooks.forEach((entry) => self.bills.put(entry.row));
      }

      const newBlanks = extra - keptBlankIds.size;
      for (let i = 0; i < newBlanks; i += 1) {
        const row = self.bills.put({ id: String(newId()) });
        row.syncFromLoad(null, "", false);
      }

      self.dropFixedCookInTwoRows();

      // Change loading state. A landed load also ends any retry state:
      // the failure is over and the backoff starts fresh next time.
      self.mealLoading = false;
      self.cancelMealRetry();

      // The server's answer shows the meal's head count, so a load the
      // sign-up list asked for has landed. The copy on the device may be
      // older than what the server has. Also end any wait from a settled
      // open/close or cancel/restore save and announce its new state.
      if (source === "server") {
        self.mealDeviceReads.bump();
        self.mealLoadedFromServer(meal.id);
        const announceClosed = self.announceClosedForMealId === meal.id;
        const announceCancelled = self.announceCancelledForMealId === meal.id;
        clearSettledPending();
        clearPendingAnnouncements();
        if (announceCancelled && meal.cancelled) {
          toastStore.announce("Dinner cancelled.");
        } else if (!meal.cancelled && !meal.reconciled) {
          if (announceClosed) {
            toastStore.announce(meal.closed ? "Meal closed." : "Meal open.");
          } else if (announceCancelled) {
            toastStore.announce("Dinner restored.");
          }
        }
      }

      self.watchMealChannel(meal.id);

      // A change to a resident (a new name, retired, can no longer cook)
      // changes the sign-up list and the cook menus. The server sends
      // those changes on the residents channel, not the meal's.
      self.ensureResidentsChannel();
    },
    // Keep this page subscribed to the meal on screen. A refetch of the
    // same meal keeps the channel it has: closing it and opening it
    // again would miss any push sent in between, and every new
    // subscription fetches once more when Pusher confirms it, so it
    // would never stop.
    watchMealChannel(mealId: number) {
      const name = `meal-${mealId}`;
      const open = window.Comeals.mealChannel;
      if (open !== null && open.name === name) return;
      if (open !== null) {
        window.Comeals.pusher.unsubscribe(open.name);
      }
      const channel = window.Comeals.pusher.subscribe(name);
      window.Comeals.mealChannel = channel;
      // The meal changed on the server: fetch it again, unless the push
      // is for this page's own request, whose answer shows the change
      // (ownPush, data_store_signup_requests.ts, #237).
      channel.bind("update", function (data: unknown) {
        if (self.ownPush(data)) return;
        self.loadDataAsync();
      });
      // Pusher confirmed the subscription. A push sent before this
      // reached no one, and the meal on screen may have been read before
      // it, so it is fetched once more (#112).
      channel.bind("pusher:subscription_succeeded", function () {
        self.loadDataAsync();
      });
    },
    clearResidents() {
      self.residents.clear();
    },
    // The rows leave with the meal on screen. A message that a cook is
    // picked in two of them is about rows that are gone
    // (data_store_bills.ts, #137).
    clearBills() {
      self.bills.clear();
      self.dropFixedCookInTwoRows();
    },
    clearGuests() {
      self.guests.clear();
    },
    appendGuest(obj: SnapshotIn<typeof Guest>) {
      self.guests.put(obj);
    },
    removeGuest(id: number | string) {
      self.guests.delete(id.toString());
    },
    addMeal(obj: SnapshotIn<typeof Meal>) {
      self.meals.push(obj);
    },
    switchMeals(id: number) {
      // A bill edit not sent yet belongs to the meal we are leaving: a
      // row in its wait before its save, or a row whose save was refused
      // before it could be sent. Build and send its save now, while the
      // meal id and the bill rows it was typed on are still current
      // (#107). The person goes on to the next meal at once; the save's
      // answer is handled when it comes.
      self.saveBillsBeforeLeaving();

      if (typeof self.meals.find((item) => item.id === id) === "undefined") {
        self.addMeal({ id });
      }

      self.meal = id;

      // Prune the nodes left by earlier meals (issue #38): nothing
      // renders them, and they hold stale snapshots. Point self.meal at
      // the new node FIRST — a reference to a destroyed node throws.
      // A node with unsaved menu text stays alive: issue #35 keeps the
      // text on the node until a save lands, and the retry loop reads
      // these nodes.
      self.meals
        .filter((m) => m.id !== id && !m.descriptionDirty)
        .forEach((m) => self.meals.remove(m));

      // The rows belong to the meal we are leaving, so they leave with
      // it (same rule as teardownMealPage). They used to stay on screen
      // until the new meal's data arrived, still editable — and a bill
      // edit made in that window was sent to the NEW meal id, built from
      // the OLD meal's rows. Back then a save listed every cook and the
      // server deleted the cooks the list left out, so one keystroke
      // during a slow load could rewrite the new meal's bills. A save
      // built from another meal's rows is wrong whatever it sends: it
      // could add the old meal's cooks to the new meal.
      // saveBillsBeforeLeaving above already built a save of any edit
      // not sent yet, so clearing here cannot lose one.
      self.clearBills();
      self.clearResidents();
      self.clearGuests();

      // A retry belongs to the meal it was scheduled for; the new
      // meal starts with a clean slate and a fresh backoff.
      self.cancelMealRetry();
      clearSettledPending();
      clearPendingAnnouncements();

      const deviceReadToken = self.mealDeviceReads.bump();

      // Skip the copy on the device when this meal waits for an answer or
      // needs a server load:
      // - a bills save for this meal is on its way (#135, #136),
      // - a sign-up or guest request is on its way or needs a server load,
      // - an open/close or cancel/restore save for this meal is on its way,
      // - an Extras save is on its way on a meal node kept alive by unsaved
      //   menu text.
      // Leaving a meal without unsaved menu text drops its node, so coming
      // back makes a new node with extrasPending false and does not skip the
      // copy for an Extras save (#358).
      // Fetch from the server instead, keeping the page loading until the
      // server answers (or showing the retry banner if offline).
      if (
        self.billsPendingFor(id) ||
        self.signupRequestWaiting(id) ||
        self.closedRequestMealId === id ||
        self.cancelledRequestMealId === id ||
        self.meal!.extrasPending
      ) {
        self.loadDataAsync();
        return;
      }

      // A read that does not answer in time counts as no copy
      // (readDeviceCopy, #132). mealDeviceReads ignores any copy from an
      // earlier visit, after leaving the meal page, or after a server load.
      // An answer for another meal does not block this meal's offline copy.
      // Three open cases are not stopped here: an Extras save whose meal node
      // was dropped (#358); clicks on the Close button or Extras boxes while
      // mealLoading is true (#359); and a menu save or retry that finishes
      // during the read and clears descriptionDirty (#360).
      readDeviceCopy<MealForm>(id.toString())
        .then(function (value) {
          // Skip a copy from an earlier visit, after leaving the meal, or
          // after this visit already loaded the server's answer.
          if (!self.mealDeviceReads.isCurrent(deviceReadToken)) return;

          // idb-keyval resolves undefined for a missing key (localforage
          // used to resolve null).
          if (value === null || typeof value === "undefined") {
            self.loadDataAsync();
          } else {
            self.loadData(value, "device");
            self.loadDataAsync();
          }
        })
        .catch(function (error: unknown) {
          if (!self.mealDeviceReads.isCurrent(deviceReadToken)) return;
          console.error(
            "Failed to load cached meal data, fetching from server:",
            error,
          );
          kvDel(id.toString()).catch(function () {});
          self.loadDataAsync();
        });
    },
    goToMeal(mealId: number | string) {
      self.mealLoading = true;
      self.switchMeals(Number.parseInt(String(mealId), 10));
    },
    // The calendar page calls this on mount (issue #38). Without it the
    // last meal's channel stayed live forever: every edit to that meal
    // triggered a full background store rebuild from the calendar.
    teardownMealPage() {
      // A bill edit not sent yet belongs to the meal we are leaving.
      // Build its save while the meal and its bill rows are still
      // current — the same step switchMeals takes first.
      self.saveBillsBeforeLeaving();

      if (window.Comeals.mealChannel !== null) {
        window.Comeals.pusher.unsubscribe(window.Comeals.mealChannel.name);
        window.Comeals.mealChannel = null;
      }

      // Null the reference FIRST, then destroy the nodes — a reference
      // to a destroyed node throws. With meal null, a late meal response
      // fails the same-meal guards and is dropped. Nodes with unsaved
      // menu text stay alive, same as the pruning in switchMeals.
      self.meal = null;
      self.meals
        .filter((m) => !m.descriptionDirty)
        .forEach((m) => self.meals.remove(m));

      // The rows belong to the meal, so they leave with it. Rows left
      // behind crashed the meal page on its next mount: the first render
      // showed them before goToMeal ran, and a row read
      // store.meal.reconciled on the null meal (production, 2026-07-22).
      // saveBillsBeforeLeaving above already built a save of any edit
      // not sent yet, so clearing here cannot lose one.
      self.clearBills();
      self.clearResidents();
      self.clearGuests();

      // No meal page, no retry: the timer must not fire on the
      // calendar.
      self.mealDeviceReads.bump();
      self.cancelMealRetry();
      clearSettledPending();
      clearPendingAnnouncements();
    },
  };
}
