import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("axios", () => import("../mocks/axios.js"));
vi.mock("js-cookie", () => import("../mocks/js_cookie.js"));
vi.mock("pusher-js", () => import("../mocks/pusher.js"));
vi.mock("idb-keyval", () => import("../mocks/idb_keyval.js"));
vi.mock("../../../app/frontend/src/helpers/bugsnag.js", () => ({
  notifyError: vi.fn(),
}));
import { stubRandomUUID } from "../mocks/uuid.js";
stubRandomUUID();
import axios from "axios";
import * as idbKeyval from "idb-keyval";
import {
  createDataStore,
  stage,
  stubAction,
} from "../helpers/create_data_store.js";
import { BOB, CAROL, billsServer, mealIdOf } from "../helpers/bills_server.js";
import { BILL_ROW_SAVE_WAIT_MS } from "../../../app/frontend/src/stores/data_store_bills";
import { expectConsole } from "../helpers/console_output.js";
import { setPageSetting } from "../helpers/page_settings_for_tests.js";

// The page does not build a meal's rows again from the server while it
// has a bills edit for that meal the server may not have yet: typed and
// not sent, or sent and not answered. It fetches the meal once nothing
// is pending for it (#136, design 3.9 of #135).

// The shared mocks keep what a test set for them, so each test starts
// from the defaults the mock files define.
afterEach(() => {
  [axios, axios.get, idbKeyval.get, idbKeyval.set].forEach((mock) =>
    mock.mockReset(),
  );
});

// The red test from issue #136, as the issue gives it, with one line
// moved: the check that Bob's row still shows "50" now comes before the
// save is sent. Once the save is answered, the page fetches the meal the
// push asked for, and this test's server still answers $0 then (it does
// not store saves). The tests below use a server that does.
function payload() {
  return {
    id: 1,
    date: "2023-06-15",
    description: "",
    closed: false,
    closed_at: null,
    reconciled: false,
    max: null,
    next_id: 1,
    prev_id: 1,
    residents: [
      {
        id: 11,
        meal_id: 1,
        name: "Bob",
        short_name: "Bob",
        attending: false,
        attending_at: null,
        late: false,
        vegetarian: false,
        can_cook: true,
        active: true,
      },
    ],
    guests: [],
    bills: [{ resident_id: 11, amount: "0.0", no_cost: false }],
  };
}

describe("a live update of the meal while a cost is typed but not sent", () => {
  beforeEach(() => {
    setPageSetting("comeals-pusher-key", "k");
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());
  it("still sends the typed cost", async () => {
    const store = createDataStore({ mealProps: { closed: false } });
    store.loadData(payload(), "server");
    axios.get.mockResolvedValue({ status: 200, data: payload() });
    const bob = () =>
      Array.from(store.bills.values()).find(
        (b) => b.resident && b.resident.id === 11,
      );
    bob().setAmount("50"); // in the wait before its save
    store.loadDataAsync(); // what the meal channel's "update" handler calls
    await vi.advanceTimersByTimeAsync(0);
    expect(bob().amount).toBe("50");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    const patches = axios.mock.calls.filter(([c]) => c && c.method === "patch");
    expect(patches.length).toBe(1);
    // The issue checked the full list of cooks the page sent then. A
    // save now sends edits (#135).
    expect(patches[0][0].data.edits).toEqual([
      {
        op: "change",
        resident_id: 11,
        from: { amount: "", no_cost: false },
        to: { amount: "50", no_cost: false },
      },
    ]);
  });
});

describe("the meal is not loaded again while a bills edit for it is pending", () => {
  const RESIDENTS_CHANNEL = "community-test-community-id-residents";

  // The stand-in server: it applies a save the way the real one does,
  // and every save waits until the test answers it.
  let server;
  // The bills the stand-in server has, by meal id, then by cook id.
  let stored;

  beforeEach(() => {
    setPageSetting("comeals-pusher-key", "k");
    vi.useFakeTimers();
    server = billsServer(axios);
    server.install();
    stored = server.stored;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function answerSave(place) {
    return server.answerSave(place);
  }

  function failSave(error) {
    return server.failSave(error);
  }

  // The next fetch of a meal is read by the server now, and its answer
  // reaches the page when the test says so.
  function holdNextFetch() {
    let answer;
    axios.get.mockImplementationOnce((url) => {
      const data = server.mealForm(mealIdOf(url));
      return new Promise((resolve) => {
        answer = () => resolve({ status: 200, data });
      });
    });
    return async () => {
      answer();
      await vi.advanceTimersByTimeAsync(0);
    };
  }

  function mealFetches(mealId = 1) {
    return axios.get.mock.calls.filter(
      ([url]) => url === `/api/v1/meals/${mealId}/cooks`,
    ).length;
  }

  // The amount each bills save sent for Bob, oldest first.
  function amountsSentForBob() {
    return axios.mock.calls
      .map(([config]) =>
        config.data.edits.find((edit) => edit.resident_id === BOB),
      )
      .map((edit) => edit.to.amount);
  }

  // Pusher channels by name, so a test can run what a channel bound,
  // the same thing a real push does.
  let channels;

  // Meal 1 on screen, loaded from the server.
  function createStore() {
    const store = createDataStore({ mealProps: { closed: false } });
    channels = new Map();
    vi.spyOn(window.Comeals.pusher, "subscribe").mockImplementation((name) => {
      const channel = { name, bind: vi.fn() };
      channels.set(name, channel);
      return channel;
    });
    vi.spyOn(window.Comeals.pusher, "unsubscribe").mockImplementation(() => {});
    // A reconnect fetches the calendar month too. No calendar is on
    // screen in these tests.
    stubAction(store, "loadMonthAsync");
    store.loadData(server.mealForm(1), "server");
    return store;
  }

  function fire(channelName, event) {
    channels
      .get(channelName)
      .bind.mock.calls.filter(([bound]) => bound === event)
      .forEach(([, handler]) => handler());
  }

  function rowOf(store, residentId) {
    return Array.from(store.bills.values()).find(
      (bill) => bill.resident !== null && bill.resident.id === residentId,
    );
  }

  // Everything that fetches the meal on screen again, other than a save
  // that failed (#136).
  const TRIGGERS = [
    ["a push on the meal's channel", () => fire("meal-1", "update")],
    [
      "Pusher confirming the meal's channel (#112)",
      () => fire("meal-1", "pusher:subscription_succeeded"),
    ],
    ["the connection coming back", (store) => store.handleReconnect()],
    [
      "a push on the residents channel",
      () => fire(RESIDENTS_CHANNEL, "update"),
    ],
  ];

  it.each(TRIGGERS)(
    "%s does not load the meal while a cost waits to be saved or for its answer, and loads it once after the answer",
    async (_label, trigger) => {
      const store = createStore();

      rowOf(store, BOB).setAmount("50"); // in the wait before its save
      trigger(store);
      await vi.advanceTimersByTimeAsync(0);
      expect(mealFetches()).toBe(0);
      expect(rowOf(store, BOB).amount).toBe("50");

      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // the save is sent
      trigger(store);
      await vi.advanceTimersByTimeAsync(0);
      expect(mealFetches()).toBe(0);
      expect(amountsSentForBob()).toEqual(["50"]);

      await answerSave();
      expect(mealFetches()).toBe(1);
      // The rows were built again from the server's answer.
      expect(rowOf(store, BOB).amount).toBe("50.00");
    },
  );

  // Each row saves on its own (#150). Bob's save has no answer while
  // Carol's row waits to save: the meal waits for both.
  it("does not load the meal while one row's save has no answer and another row waits to save", async () => {
    stored[1][CAROL] = { amount: "0.0", no_cost: false };
    const store = createStore();
    rowOf(store, BOB).setAmount("5");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // the $5 save is sent
    rowOf(store, CAROL).setAmount("7"); // in the wait before its save

    fire("meal-1", "update");
    await answerSave(); // Bob's $5
    fire("meal-1", "update");
    await vi.advanceTimersByTimeAsync(0);
    expect(mealFetches()).toBe(0);
    expect(rowOf(store, CAROL).amount).toBe("7");

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // Carol's is sent
    expect(mealFetches()).toBe(0);
    await answerSave();
    expect(mealFetches()).toBe(1);
    expect(rowOf(store, BOB).amount).toBe("5.00");
    expect(rowOf(store, CAROL).amount).toBe("7.00");
  });

  // #136, the first comment. Bob's $5 save is refused, so the page
  // fetches the meal to show what the server has. It does that after
  // the cost Carol's row waits to save is sent, not before: a fetch
  // first would build the rows again, and Carol's cost would never be
  // sent.
  it("does not load the meal after a failed save until a cost another row waits to save is sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stored[1][CAROL] = { amount: "0.0", no_cost: false };
    const store = createStore();
    rowOf(store, BOB).setAmount("5");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // the $5 save is sent
    rowOf(store, CAROL).setAmount("7"); // in the wait before its save

    await failSave({
      response: {
        status: 400,
        data: { message: "Invalid cook assignment." },
      },
    });
    expect(mealFetches()).toBe(0);
    expect(rowOf(store, CAROL).amount).toBe("7");

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await answerSave(); // Carol's $7
    expect(mealFetches()).toBe(1);
    expect(rowOf(store, BOB).amount).toBe("");
    expect(rowOf(store, CAROL).amount).toBe("7.00");
  });

  describe("an answer to a fetch sent before a cost was typed", () => {
    it("does not wipe the cost or go to the device, and the meal is fetched again after the cost is saved", async () => {
      const store = createStore();
      const answerFetch = holdNextFetch();
      fire("meal-1", "update"); // the server reads Bob's $0
      rowOf(store, BOB).setAmount("50");

      await answerFetch();
      expect(rowOf(store, BOB).amount).toBe("50");
      expect(idbKeyval.set).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
      await answerSave();
      expect(mealFetches()).toBe(2);
      expect(rowOf(store, BOB).amount).toBe("50.00");
    });

    // Nothing is pending when the old answer arrives, but it was read
    // before the cost was saved, so it would show the old cost.
    it("is not used even when the cost was saved before it arrived; the meal is fetched again at once", async () => {
      const store = createStore();
      const answerFetch = holdNextFetch();
      fire("meal-1", "update"); // the server reads Bob's $0
      rowOf(store, BOB).setAmount("50");
      store.saveBillRowNow(rowOf(store, BOB)); // the cost box loses focus
      await answerSave();
      expect(mealFetches()).toBe(1);

      await answerFetch();
      expect(mealFetches()).toBe(2);
      expect(rowOf(store, BOB).amount).toBe("50.00");
    });

    it("is not used when the cost is typed while the answer is written to the device", async () => {
      const store = createStore();
      let finishWrite;
      idbKeyval.set.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishWrite = resolve;
          }),
      );
      fire("meal-1", "update");
      await vi.advanceTimersByTimeAsync(0); // the answer is being written
      expect(idbKeyval.set).toHaveBeenCalledTimes(1);

      rowOf(store, BOB).setAmount("50");
      finishWrite();
      await vi.advanceTimersByTimeAsync(0);
      expect(rowOf(store, BOB).amount).toBe("50");

      await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
      await answerSave();
      expect(mealFetches()).toBe(2);
      expect(rowOf(store, BOB).amount).toBe("50.00");
    });
  });

  // #135, the second comment. Bob's $5 save has no answer. The person
  // picks Carol as a second cook and types $50, and that row's save has
  // no answer either. They go to meal 2 and come back. Before #136's
  // fix, coming back built meal 1's rows from a server that did not
  // have Carol yet, and the next save, which listed every cook the page
  // showed, deleted her $50. A save now names only the cooks it
  // changes, and the rows load only after both saves are answered, so
  // the $6 save is built on the $5 the server has.
  it("shows a meal the person comes back to as loading until its saves are answered, then loads it with every cook those saves sent", async () => {
    const store = createStore();
    rowOf(store, BOB).setAmount("5");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // the $5 save is sent
    const blankRow = Array.from(store.bills.values()).find(
      (bill) => bill.resident === null,
    );
    blankRow.setResident(store.residents.get(String(CAROL)));
    rowOf(store, CAROL).setAmount("50");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // Carol's is sent

    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mealLoading).toBe(false);
    idbKeyval.get.mockClear();

    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mealLoading).toBe(true);
    expect(store.bills.size).toBe(0);
    expect(idbKeyval.get).not.toHaveBeenCalled(); // no copy from the device
    expect(mealFetches(1)).toBe(0);

    await answerSave(1); // Carol's $50, first
    expect(mealFetches(1)).toBe(0);
    await answerSave(); // Bob's $5
    expect(mealFetches(1)).toBe(1);
    expect(store.mealLoading).toBe(false);
    expect(rowOf(store, BOB).amount).toBe("5.00");
    expect(rowOf(store, CAROL).amount).toBe("50.00");

    rowOf(store, BOB).setAmount("6");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    await answerSave();
    expect(stored[1]).toEqual({
      [BOB]: { amount: "6", no_cost: false },
      [CAROL]: { amount: "50", no_cost: false },
    });
  });

  // Meal 1's save and meal 2's save are both on their way. The person
  // goes back to meal 2. It loads once its own save is answered, and
  // does not wait for meal 1's.
  it("does not load a meal the person comes back to while its save has no answer, and does not wait for another meal's", async () => {
    stored[2] = { [BOB]: { amount: "7.0", no_cost: false } };
    const store = createStore();
    rowOf(store, BOB).setAmount("5");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // meal 1's save is sent
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0); // meal 2's rows load
    rowOf(store, BOB).setAmount("8");
    store.goToMeal(1); // meal 2's save is sent on leaving
    await vi.advanceTimersByTimeAsync(0);
    expect(server.saves).toHaveLength(2);

    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mealLoading).toBe(true);
    expect(store.bills.size).toBe(0);
    expect(mealFetches(2)).toBe(1); // only the first visit

    await answerSave(1); // meal 2's $8
    expect(mealFetches(2)).toBe(2);
    expect(rowOf(store, BOB).amount).toBe("8.00");
    expect(server.saves).toHaveLength(1); // meal 1's still has no answer
  });

  // Meal 2's save has no answer. On meal 1, a push sends a fetch of
  // meal 1 that is slow, and a cost typed there is saved when the
  // person leaves. The person goes back to meal 2, which shows loading
  // until its save is answered. Then the old answer for meal 1 arrives.
  // It is dropped, and it must not stop meal 2 from loading after its
  // save is answered.
  it("loads the meal on screen once its save is answered, even when an old answer for a meal the person left arrives first", async () => {
    stored[2] = { [BOB]: { amount: "7.0", no_cost: false } };
    const store = createStore();
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0); // meal 2's rows load
    rowOf(store, BOB).setAmount("8");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // meal 2's save is sent

    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0); // meal 1's rows load
    const answerFetch = holdNextFetch();
    fire("meal-1", "update"); // a fetch of meal 1 is sent, and is slow
    rowOf(store, BOB).setAmount("5"); // in the wait before its save

    store.goToMeal(2); // meal 1's $5 is sent on leaving
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mealLoading).toBe(true);
    await answerFetch(); // the old answer for meal 1
    expect(store.bills.size).toBe(0);

    await answerSave(); // meal 2's $8
    await answerSave(); // meal 1's $5
    expect(mealFetches(2)).toBe(2);
    expect(store.mealLoading).toBe(false);
    expect(rowOf(store, BOB).amount).toBe("8.00");
    expect(stored[1][BOB].amount).toBe("5");
  });

  // Meal 2's save has no answer, and on meal 1 a cost's save has no
  // answer either. A push on meal 1 must not build meal 1's rows again
  // before that save is answered: the server may not have the cost yet,
  // and the new rows would not show it.
  it("does not load the meal while its own save has no answer, and loads it once that is answered, whatever another meal's save does", async () => {
    stored[2] = { [BOB]: { amount: "7.0", no_cost: false } };
    const store = createStore();
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0); // meal 2's rows load
    rowOf(store, BOB).setAmount("8");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // meal 2's save is sent
    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0); // meal 1's rows load
    expect(mealFetches(1)).toBe(1);
    rowOf(store, BOB).setAmount("50");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // meal 1's save is sent

    fire("meal-1", "update");
    await vi.advanceTimersByTimeAsync(0);
    expect(mealFetches(1)).toBe(1);
    expect(rowOf(store, BOB).amount).toBe("50");

    await answerSave(1); // meal 1's $50
    expect(stored[1][BOB].amount).toBe("50");
    expect(mealFetches(1)).toBe(2);
    expect(rowOf(store, BOB).amount).toBe("50.00");
    expect(server.saves).toHaveLength(1); // meal 2's still has no answer
  });

  // One cook picked in two rows: no save can be built, so the edits stay
  // on the rows with nothing to carry them. A fetch would build the
  // rows again and drop them.
  it("does not load the meal while rows show what no save can send, and loads it once they show what the server has", async () => {
    const store = createStore();
    rowOf(store, BOB).setAmount("50");
    const blankRow = Array.from(store.bills.values()).find(
      (bill) => bill.resident === null,
    );
    blankRow.setResident(store.residents.get(String(BOB)));
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // refused: no save
    expect(server.saves).toHaveLength(0);
    fire("meal-1", "update");
    await vi.advanceTimersByTimeAsync(0);
    expect(mealFetches()).toBe(0);
    expect(rowOf(store, BOB).amount).toBe("50");

    blankRow.setResident("");
    rowOf(store, BOB).setAmount("");
    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS); // nothing to send
    expect(server.saves).toHaveLength(0);
    expect(mealFetches()).toBe(1);
  });

  // An earlier visit's read of the copy on the device can finish after the
  // person came back to the same meal and typed. That old copy must be
  // ignored so it does not clear the typed cost or leave a 2-second wait to
  // fire on a removed row.
  it("ignores a late copy from the device asked for on an earlier visit so a typed cost is not lost and its wait does not throw", async () => {
    stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const staleCachedMeal1 = server.mealForm(1);

    let resolveSlowDeviceRead;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowDeviceRead = resolve;
        }),
    );

    const store = createDataStore({ mealProps: { id: 2, closed: false } });
    stubAction(store, "loadMonthAsync");
    store.switchMeals(1);
    store.switchMeals(2);
    await vi.advanceTimersByTimeAsync(0);

    stored[1][CAROL] = { amount: "20.0", no_cost: false };
    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.switchMeals(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(store, CAROL)).toBeDefined();

    rowOf(store, CAROL).setAmount("25");
    expect(Object.keys(store.billsSaveTimers)).toHaveLength(1);

    resolveSlowDeviceRead(staleCachedMeal1);
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(rowOf(store, CAROL)?.amount).toBe("25");
    await answerSave();
    expect(stored[1][CAROL].amount).toBe("25");
  });

  it("ignores a copy from the device that arrives after the server already answered this visit", async () => {
    stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const olderCopy = server.mealForm(1);
    stored[1] = { [BOB]: { amount: "99.0", no_cost: false } };

    let resolveDeviceRead;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeviceRead = resolve;
        }),
    );

    const store = createDataStore({ mealProps: { id: 2, closed: false } });
    stubAction(store, "loadMonthAsync");
    store.switchMeals(1);

    // Server answer arrives for this visit before the device read finishes.
    store.loadDataAsync();
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(store, BOB).amount).toBe("99.00");
    const fetchesBefore = mealFetches(1);
    holdNextFetch();

    // Now the older device copy finishes: it must not overwrite the server
    // data or start another fetch.
    resolveDeviceRead(olderCopy);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(store, BOB).amount).toBe("99.00");
    expect(mealFetches(1)).toBe(fetchesBefore);
  });

  it("ignores a failed read of the device copy from an earlier visit", async () => {
    let rejectSlowDeviceRead;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSlowDeviceRead = reject;
        }),
    );

    const store = createDataStore({ mealProps: { id: 2, closed: false } });
    stubAction(store, "loadMonthAsync");
    store.switchMeals(1);
    store.switchMeals(2);
    await vi.advanceTimersByTimeAsync(0);

    const fetchesBefore = mealFetches(2);
    rejectSlowDeviceRead(new Error("IndexedDB closed"));
    await vi.advanceTimersByTimeAsync(0);

    // No error logged and no extra fetch started for the current meal.
    expect(mealFetches(2)).toBe(fetchesBefore);
  });

  it("does nothing and throws nothing when a 2-second wait fires for a row that is gone", async () => {
    const store = createStore();
    const bobRow = rowOf(store, BOB);
    bobRow.setAmount("42");
    expect(Object.keys(store.billsSaveTimers)).toHaveLength(1);

    // Remove the row directly while its wait is still running, and mark a
    // reload as wanted so we also check that afterBillsIdle runs.
    stage(store, () => {
      store.bills.delete(bobRow.id);
      store.mealReloadWanted = 1;
    });

    await vi.advanceTimersByTimeAsync(BILL_ROW_SAVE_WAIT_MS);
    expect(Object.keys(store.billsSaveTimers)).toHaveLength(0);
    expect(server.saves).toHaveLength(0);
    expect(mealFetches(1)).toBe(1);
  });

  it("keeps the next meal's offline device copy when a sign-up request from the previous meal finishes during the read", async () => {
    expectConsole("error", /^Error: no response received from server\./);
    stored[2] = { [CAROL]: { amount: "22.0", no_cost: false } };
    const cachedMeal2 = server.mealForm(2);

    let resolveDeviceRead2;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeviceRead2 = resolve;
        }),
    );
    axios.get.mockRejectedValue({ request: {}, code: "ERR_NETWORK" });

    const store = createStore();
    let resolveMeal1Signup;
    const signupReq = new Promise((resolve) => {
      resolveMeal1Signup = resolve;
    });
    store.waitForSignupRequest(1, signupReq);

    store.goToMeal(2);
    resolveMeal1Signup();
    await vi.advanceTimersByTimeAsync(0);

    resolveDeviceRead2(cachedMeal2);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.mealLoading).toBe(false);
    expect(rowOf(store, CAROL)?.amount).toBe("22.00");
  });

  // Leaving meal 1 for meal 2 and coming back to meal 1 before meal 2's
  // server fetch answers must still ignore meal 1's earlier-visit device
  // copy. Without bumping mealDeviceReads in switchMeals, the old copy
  // overwrites the newer copy when no server load ran in between.
  it("ignores a late device copy after leaving meal 1 for meal 2 and returning before meal 2 answered", async () => {
    stored[1] = { [BOB]: { amount: "10.0", no_cost: false } };
    const staleMeal1Copy = server.mealForm(1);
    stored[1] = { [CAROL]: { amount: "30.0", no_cost: false } };
    const newerMeal1Copy = server.mealForm(1);

    let resolveVisit1Copy;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVisit1Copy = resolve;
        }),
    );

    // Hold all server fetches so neither meal 2 nor meal 1 answers from the
    // server while the person switches meals and returns.
    axios.get.mockImplementation(() => new Promise(() => {}));

    const store = createDataStore({ mealProps: { id: 2, closed: false } });
    stubAction(store, "loadMonthAsync");

    // Visit 1 of meal 1 starts a slow device-copy read.
    store.switchMeals(1);

    // Leave for meal 2 before meal 1's device read finishes.
    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.switchMeals(2);
    await vi.advanceTimersByTimeAsync(0);

    // Return to meal 1 before meal 2's server fetch answers; this visit's
    // device read finishes with newer data while meal 1's server fetch waits.
    idbKeyval.get.mockResolvedValueOnce(newerMeal1Copy);
    store.switchMeals(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(store, CAROL)?.amount).toBe("30.00");
    expect(mealFetches(1)).toBe(1);

    // Visit 1's stale device copy finally finishes: it must be ignored.
    resolveVisit1Copy(staleMeal1Copy);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(store, CAROL)?.amount).toBe("30.00");
    expect(rowOf(store, BOB)).toBeUndefined();
    expect(mealFetches(1)).toBe(1);
  });

  // A guest add sent before leaving dinner 1 can answer after returning. The
  // device copy must not be read while that request waits, so an old copy
  // cannot remove the guest or unlock the screen.
  it("does not load a stale device copy that wipes a guest whose add just answered for the same dinner", async () => {
    const store = createStore();
    const staleCopy = server.mealForm(1);
    expect(staleCopy.guests).toEqual([]);

    let resolveGuestAdd;
    axios.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGuestAdd = resolve;
        }),
    );
    store.residents.get(String(BOB)).addGuest({ vegetarian: false });

    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    let resolveDeviceRead = null;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeviceRead = resolve;
        }),
    );
    axios.get.mockImplementation(() => new Promise(() => {}));

    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0);

    resolveGuestAdd({
      status: 200,
      data: {
        id: 555,
        meal_id: 1,
        resident_id: BOB,
        vegetarian: false,
        created_at: "2023-06-15T21:00:00.000Z",
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.guests.has("555")).toBe(true);

    if (resolveDeviceRead) {
      resolveDeviceRead(staleCopy);
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(store.guests.has("555")).toBe(true);
    expect(store.mealLoading).toBe(true);
    expect(resolveDeviceRead).toBeNull();
  });

  // A sign-up answering as the network drops must not leave the old
  // pre-signup device copy on screen with no retry banner.
  it("does not show a stale device copy with no retry banner when a sign-up answers for the same dinner as the network drops", async () => {
    expectConsole("error", /^Error: no response received from server\./);
    const store = createStore();
    const staleCopy = server.mealForm(1);

    let resolveSignup;
    axios.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSignup = resolve;
        }),
    );
    store.residents.get(String(BOB)).toggleAttending();

    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    let resolveDeviceRead = null;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeviceRead = resolve;
        }),
    );
    axios.get.mockRejectedValue({ request: {}, code: "ERR_NETWORK" });

    store.goToMeal(1);
    resolveSignup({
      status: 200,
      data: { created_at: "2023-06-15T12:00:00Z", attendance_version: 1 },
    });
    await vi.advanceTimersByTimeAsync(0);

    if (resolveDeviceRead) {
      resolveDeviceRead(staleCopy);
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(store.mealLoading).toBe(true);
    expect(store.mealLoadFailed).toBe(true);
    expect(store.residents.size).toBe(0);
    expect(resolveDeviceRead).toBeNull();
  });

  // A close request still on its way when returning to dinner 1 must skip
  // the device copy so an old open copy cannot overwrite it or hide failure.
  it("does not load a stale device copy while an open or close request for the same dinner is on its way", async () => {
    const store = createStore();
    const staleOpenCopy = server.mealForm(1);
    expect(staleOpenCopy.closed).toBe(false);

    let resolveClose;
    axios.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveClose = resolve;
        }),
    );
    store.toggleClosed();

    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    let resolveDeviceRead = null;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeviceRead = resolve;
        }),
    );
    axios.get.mockImplementation(() => new Promise(() => {}));

    store.goToMeal(1);
    resolveClose({ status: 200, data: { message: "Closed" } });
    await vi.advanceTimersByTimeAsync(0);

    if (resolveDeviceRead) {
      resolveDeviceRead(staleOpenCopy);
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(store.mealLoading).toBe(true);
    expect(resolveDeviceRead).toBeNull();
  });

  // A cancel request still on its way when returning to dinner 1 must skip
  // the device copy so an old uncancelled copy cannot unlock controls.
  it("does not load a stale device copy while a cancel or restore request for the same dinner is on its way", async () => {
    const store = createStore();
    const staleUncancelledCopy = server.mealForm(1);
    expect(staleUncancelledCopy.cancelled).toBe(false);

    let resolveCancel;
    axios.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCancel = resolve;
        }),
    );
    store.setCancelled(1, true);

    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    let resolveDeviceRead = null;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeviceRead = resolve;
        }),
    );
    axios.get.mockImplementation(() => new Promise(() => {}));

    store.goToMeal(1);
    resolveCancel({ status: 200, data: { message: "Cancelled" } });
    await vi.advanceTimersByTimeAsync(0);

    if (resolveDeviceRead) {
      resolveDeviceRead(staleUncancelledCopy);
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(store.mealLoading).toBe(true);
    expect(resolveDeviceRead).toBeNull();
  });

  // A sign-up answer that arrived while the person was on dinner 2 leaves
  // dinner 1 in signupReloadsWanted. Coming back must skip the old device
  // copy both with a slow server and when offline.
  it("does not load a stale device copy when returning to a dinner whose sign-up answered while away", async () => {
    expectConsole("error", /^Error: no response received from server\./);
    const store = createStore();
    const staleCopy = server.mealForm(1);

    let resolveSignup;
    axios.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSignup = resolve;
        }),
    );
    store.residents.get(String(BOB)).toggleAttending();

    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    // The sign-up answers while on dinner 2, putting dinner 1 in signupReloadsWanted.
    resolveSignup({
      status: 200,
      data: { created_at: "2023-06-15T12:00:00Z", attendance_version: 1 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.signupReloadsWanted[1]).toBe(true);

    // 1. Returning with a slow server keeps mealLoading true and skips the stale copy.
    idbKeyval.get.mockResolvedValueOnce(staleCopy);
    axios.get.mockImplementationOnce(() => new Promise(() => {}));
    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mealLoading).toBe(true);
    expect(store.residents.size).toBe(0);

    // 2. Returning while offline shows the load-failed retry state instead of stale rows.
    idbKeyval.get.mockResolvedValueOnce(undefined);
    axios.get.mockResolvedValueOnce({ status: 200, data: server.mealForm(2) });
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    idbKeyval.get.mockResolvedValueOnce(staleCopy);
    axios.get.mockRejectedValueOnce({ request: {}, code: "ERR_NETWORK" });
    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mealLoading).toBe(true);
    expect(store.mealLoadFailed).toBe(true);
    expect(store.residents.size).toBe(0);
  });

  // An extras save on a meal node kept by unsaved menu text skips the old
  // device copy when returning to that dinner.
  it("does not load a stale device copy while an extras save on a kept dinner node is on its way", async () => {
    const store = createStore();
    const staleCopy = server.mealForm(1);

    axios.mockImplementationOnce(() => new Promise(() => {}));
    store.noteMenuTyping(store.meal);
    store.setDescriptionOn(store.meal, "New menu");

    axios.mockImplementationOnce(() => new Promise(() => {}));
    store.meal.setExtras(2);
    expect(store.meal.extrasPending).toBe(true);

    idbKeyval.get.mockResolvedValueOnce(undefined);
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    let resolveDeviceRead = null;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeviceRead = resolve;
        }),
    );
    axios.get.mockImplementation(() => new Promise(() => {}));

    store.goToMeal(1);
    await vi.advanceTimersByTimeAsync(0);

    if (resolveDeviceRead) {
      resolveDeviceRead(staleCopy);
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(store.mealLoading).toBe(true);
    expect(resolveDeviceRead).toBeNull();
  });

  // teardownMealPage bumps mealDeviceReads so a pending device-copy read that
  // rejects after leaving the meal page does nothing. Without that bump, the
  // error path logs an error, deletes the copy, and starts a server fetch.
  it("ignores a failed read of the device copy after leaving the meal page", async () => {
    let rejectDeviceRead;
    idbKeyval.get.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectDeviceRead = reject;
        }),
    );

    const store = createDataStore({ mealProps: { id: 2, closed: false } });
    stubAction(store, "loadMonthAsync");
    store.switchMeals(1);
    store.teardownMealPage();

    idbKeyval.del.mockClear();
    rejectDeviceRead(new Error("IndexedDB closed"));
    await vi.advanceTimersByTimeAsync(0);

    expect(idbKeyval.del).not.toHaveBeenCalled();
    expect(mealFetches(1)).toBe(0);
  });

  // A close request on its way for dinner 1 must not stop dinner 2 from
  // showing its device copy when offline. Without matching closedRequestMealId
  // to the target meal id, any open close request skips dinner 2's copy.
  it("shows dinner 2's device copy with no network while a close request for dinner 1 is on its way", async () => {
    expectConsole("error", /^Error: no response received from server\./);
    const store = createStore();
    stored[2] = { [CAROL]: { amount: "18.50", no_cost: false } };
    const meal2Copy = server.mealForm(2);

    // Start a close request for dinner 1 that does not answer yet.
    axios.mockImplementationOnce(() => new Promise(() => {}));
    store.toggleClosed();

    // Go to dinner 2 with no network; dinner 2's device copy must still show.
    idbKeyval.get.mockResolvedValueOnce(meal2Copy);
    axios.get.mockRejectedValueOnce({ request: {}, code: "ERR_NETWORK" });
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.meal.id).toBe(2);
    expect(store.mealLoading).toBe(false);
    expect(rowOf(store, CAROL)?.amount).toBe("18.50");
  });

  // A cancel request on its way for dinner 1 must not stop dinner 2 from
  // showing its device copy when offline. Without matching
  // cancelledRequestMealId to the target meal id, any open cancel request
  // skips dinner 2's copy.
  it("shows dinner 2's device copy with no network while a cancel request for dinner 1 is on its way", async () => {
    expectConsole("error", /^Error: no response received from server\./);
    const store = createStore();
    stored[2] = { [CAROL]: { amount: "22.00", no_cost: false } };
    const meal2Copy = server.mealForm(2);

    // Start a cancel request for dinner 1 that does not answer yet.
    axios.mockImplementationOnce(() => new Promise(() => {}));
    store.setCancelled(1, true);

    // Go to dinner 2 with no network; dinner 2's device copy must still show.
    idbKeyval.get.mockResolvedValueOnce(meal2Copy);
    axios.get.mockRejectedValueOnce({ request: {}, code: "ERR_NETWORK" });
    store.goToMeal(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.meal.id).toBe(2);
    expect(store.mealLoading).toBe(false);
    expect(rowOf(store, CAROL)?.amount).toBe("22.00");
  });
});
