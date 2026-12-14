// A stand-in for the server's side of the meal page, for store tests
// that follow a story through several bills saves: the meal form (GET
// /meals/:id/cooks) and the bills endpoint (PATCH /meals/:id/bills).
//
// It applies a save the way BillsPayload and MealsController#save_bills
// do (docs/adr/0009-bills-saves-send-edits.md): first it checks the
// payload shape (valid ops, matching from/to sides, whole-cents amounts
// from 0 to 9999.99, no_cost with no positive amount, no duplicate cook,
// and known resident ids) and refuses bad requests with 400. Then each
// edit is checked against the stored bill of its cook, one stale edit
// refuses the whole save with a 409 of type "stale", and a key it has
// kept answers as "replayed" (the same edits) or 422 (other edits).
//
// Three server checks are not done by this stand-in: a body that sends
// both `bills` and `edits`, the `Idempotency-Key` header format, and
// settled or cancelled dinners. RSpec request and service specs cover
// all three on the real Rails server (spec/services/bills_payload_spec.rb,
// spec/requests/api/v1/bills_idempotency_key_spec.rb, update_bills_spec.rb,
// and meal_cancel_spec.rb), not tests/integration/.
//
// Use it with the shared axios mock:
//
//   const server = billsServer(axios);
//   server.install();
//
// Every bills save waits until the test answers it (answerSave,
// failSave, loseAnswer), oldest first unless the test names another by
// its place in `saves`. Saves of different rows are on their way at the
// same time (#150), and the server may take them in any order. A meal
// fetch is answered at once, with what the server has when the fetch
// arrives.
import { vi } from "vitest";
import {
  isZeroAmountString,
  sameAmount,
} from "../../../app/frontend/src/helpers/money";

const WHOLE_CENTS_AMOUNT = /^\d{1,4}(\.\d{1,2})?$/;
const RESIDENT_ID = /^\d+$/;

function amountToCents(raw) {
  if (raw === "") return 0;
  const [whole, frac = ""] = raw.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

export const BOB = 11;
export const CAROL = 12;

export function residentRow(id, name, mealId, overrides = {}) {
  return {
    id,
    meal_id: mealId,
    name,
    short_name: name,
    attending: false,
    attending_at: null,
    late: false,
    vegetarian: false,
    can_cook: true,
    active: true,
    ...overrides,
  };
}

export function mealIdOf(url) {
  return Number(url.match(/meals\/(\d+)\//)[1]);
}

export function billsServer(axios) {
  // The bills the server has, by meal id, then by cook id:
  // { amount, no_cost }. Meal 1 starts with Bob at $0.
  const stored = {
    1: { [BOB]: { amount: "0.0", no_cost: false } },
    2: {},
    3: {},
  };
  // The residents list of every meal form. A stored bill whose cook is
  // not here is one the page cannot show (#91).
  const residents = [
    [BOB, "Bob"],
    [CAROL, "Carol"],
  ];
  // The key of each save the server wrote, by meal id: key -> edits.
  const keys = {};
  // Bills saves sent and not answered yet, oldest first.
  const saves = [];

  function rows(mealId) {
    return Object.entries(stored[mealId]).map(([residentId, bill]) => ({
      resident_id: Number(residentId),
      ...bill,
    }));
  }

  function mealForm(mealId) {
    return {
      id: mealId,
      date: `2023-06-${14 + mealId}`,
      description: "",
      closed: false,
      closed_at: null,
      reconciled: false,
      cancelled: false,
      max: null,
      next_id: mealId,
      prev_id: mealId,
      residents: residents.map(([id, name]) => residentRow(id, name, mealId)),
      guests: [],
      bills: rows(mealId),
    };
  }

  // A side of an edit is the stored bill: both missing, or the same
  // amount as a number and the same no_cost. A side sent as null is a
  // side left out, matching BillsPayload.
  function matches(side, bill) {
    if (side === undefined || side === null) return bill === undefined;
    return (
      bill !== undefined &&
      sameAmount(side.amount, bill.amount) &&
      side.no_cost === bill.no_cost
    );
  }

  function checkSide(raw) {
    if (raw === undefined || raw === null) return null;
    if (
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      !("amount" in raw) ||
      !("no_cost" in raw)
    ) {
      return "'from' and 'to' each need amount and no_cost.";
    }
    if (
      typeof raw.amount !== "string" ||
      (raw.amount !== "" && !WHOLE_CENTS_AMOUNT.test(raw.amount))
    ) {
      return `Invalid amount: ${raw.amount}. Amounts are text with whole cents, 0 to 9999.99, like "25.50".`;
    }
    if (typeof raw.no_cost !== "boolean") {
      return "No cost must be true or false";
    }
    return null;
  }

  function parseResidentId(raw) {
    if (Number.isInteger(raw) && raw >= 0) return raw;
    if (typeof raw === "string" && RESIDENT_ID.test(raw)) {
      return Number.parseInt(raw, 10);
    }
    return null;
  }

  // Matches BillsPayload#check in app/services/bills_payload.rb.
  function validateEdits(rawEdits) {
    if (
      !Array.isArray(rawEdits) ||
      !rawEdits.every(
        (item) =>
          item !== null && typeof item === "object" && !Array.isArray(item),
      )
    ) {
      return "edits must be a list of changes.";
    }
    const seen = new Set();
    const knownIds = new Set(residents.map(([id]) => id));
    for (const edit of rawEdits) {
      const op = edit.op;
      if (op !== "add" && op !== "change" && op !== "remove") {
        return "Each edit's op must be add, change or remove.";
      }
      const hasFrom = edit.from !== undefined && edit.from !== null;
      const hasTo = edit.to !== undefined && edit.to !== null;
      if (op === "add" && (hasFrom || !hasTo)) {
        return "An add has 'to' and no 'from'.";
      }
      if (op === "change" && (!hasFrom || !hasTo)) {
        return "A change has 'from' and 'to'.";
      }
      if (op === "remove" && (!hasFrom || hasTo)) {
        return "A remove has 'from' and no 'to'.";
      }
      const fromErr = checkSide(edit.from);
      if (fromErr !== null) return fromErr;
      const toErr = checkSide(edit.to);
      if (toErr !== null) return toErr;
      if (hasTo && edit.to.no_cost && !isZeroAmountString(edit.to.amount)) {
        return "A bill marked No cost can't have an amount. Clear the amount, or turn No cost off.";
      }
    }
    for (const edit of rawEdits) {
      const id = parseResidentId(edit.resident_id);
      if (id !== null) {
        if (seen.has(id)) {
          return `Duplicate cook in edits: resident #${id}.`;
        }
        seen.add(id);
      }
    }
    for (const edit of rawEdits) {
      const id = parseResidentId(edit.resident_id);
      if (id === null || !knownIds.has(id)) {
        return "Resident not found.";
      }
    }
    return null;
  }

  function fingerprintEdits(rawEdits) {
    return JSON.stringify(
      rawEdits.map((edit) => [
        edit.op,
        parseResidentId(edit.resident_id),
        edit.from ? [amountToCents(edit.from.amount), edit.from.no_cost] : null,
        edit.to ? [amountToCents(edit.to.amount), edit.to.no_cost] : null,
      ]),
    );
  }

  // The answer the real server gives this save, writing the bills when
  // it would.
  function apply(config) {
    const payloadError = validateEdits(config.data?.edits);
    if (payloadError !== null) {
      return { status: 400, data: { message: payloadError } };
    }
    const mealId = mealIdOf(config.url);
    const key = config.headers["Idempotency-Key"];
    const edits = fingerprintEdits(config.data.edits);
    keys[mealId] ??= new Map();
    if (keys[mealId].has(key)) {
      return keys[mealId].get(key) === edits
        ? {
            status: 200,
            data: {
              message:
                "This save was already made, so nothing more was written.",
              type: "replayed",
              bills: rows(mealId),
            },
          }
        : {
            status: 422,
            data: {
              message:
                "This Idempotency-Key was already used for a different save. Nothing was saved. Send a new key with each save.",
            },
          };
    }
    const bills = stored[mealId];
    const stale = config.data.edits.filter(
      (edit) =>
        !matches(edit.to, bills[edit.resident_id]) &&
        !matches(edit.from, bills[edit.resident_id]),
    );
    if (stale.length > 0) {
      return {
        status: 409,
        data: {
          message:
            "Nothing was saved, because this meal changed after you loaded it: " +
            stale.map((edit) => `cook #${edit.resident_id}`).join(" and ") +
            ". Check the cooks and costs, then enter your change again.",
          type: "stale",
          bills: rows(mealId),
        },
      };
    }
    config.data.edits.forEach((edit) => {
      if (edit.to === undefined || edit.to === null) {
        delete bills[edit.resident_id];
      } else {
        bills[edit.resident_id] = {
          amount: edit.to.amount === "" ? "0.0" : edit.to.amount,
          no_cost: edit.to.no_cost,
        };
      }
    });
    keys[mealId].set(key, edits);
    return {
      status: 200,
      data: { message: "Form submitted.", bills: rows(mealId) },
    };
  }

  return {
    stored,
    residents,
    saves,
    mealForm,
    install() {
      axios.mockImplementation(
        (config) =>
          new Promise((resolve, reject) => {
            saves.push({ config, resolve, reject });
          }),
      );
      axios.get.mockImplementation((url) =>
        Promise.resolve({ status: 200, data: mealForm(mealIdOf(url)) }),
      );
    },
    // The server answers the oldest save that has no answer, or the one
    // at this place in `saves`. Returns the answer.
    async answerSave(place = 0) {
      const [{ config, resolve, reject }] = saves.splice(place, 1);
      const answer = apply(config);
      if (answer.status === 200) resolve(answer);
      else reject({ response: answer });
      await vi.advanceTimersByTimeAsync(0);
      return answer;
    },
    // The oldest save, or the one at this place in `saves`, fails with
    // this error, and the server writes nothing.
    async failSave(error, place = 0) {
      saves.splice(place, 1)[0].reject(error);
      await vi.advanceTimersByTimeAsync(0);
    },
    // The server writes the oldest save, or the one at this place in
    // `saves`, but its answer is lost on the way (a dropped connection,
    // or the page stops waiting). Returns the server's answer so callers
    // can check it was not refused as a bad request.
    async loseAnswer(place = 0) {
      const [{ config, reject }] = saves.splice(place, 1);
      const answer = apply(config);
      reject({ request: {}, code: "ECONNABORTED" });
      await vi.advanceTimersByTimeAsync(0);
      return answer;
    },
  };
}

// The edits each bills save sent, oldest first.
export function editsSent(axios) {
  return axios.mock.calls.map(([config]) => config.data.edits);
}
