import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("axios", () => import("../mocks/axios.js"));
import axios from "axios";
import { BOB, billsServer } from "./bills_server.js";

describe("billsServer stand-in", () => {
  let server;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    server = billsServer(axios);
    server.install();
  });

  afterEach(() => {
    vi.useRealTimers();
    axios.mockReset();
    axios.get.mockReset();
  });

  it("treats to: null on a remove edit as absent, matching BillsPayload", async () => {
    server.stored[1] = { [BOB]: { amount: "10.00", no_cost: false } };

    const req = axios({
      method: "patch",
      url: "/api/v1/meals/1/bills",
      headers: { "Idempotency-Key": '"k-1"' },
      data: {
        edits: [
          {
            op: "remove",
            resident_id: BOB,
            from: { amount: "10.00", no_cost: false },
            to: null,
          },
        ],
      },
    });

    const answer = await server.answerSave();
    await req;

    expect(answer.status).toBe(200);
    expect(server.stored[1][BOB]).toBeUndefined();
  });

  it("rejects array entries in edits and array values in from or to with 400", async () => {
    const req1 = axios({
      method: "patch",
      url: "/api/v1/meals/1/bills",
      headers: { "Idempotency-Key": '"k-2"' },
      data: { edits: [[]] },
    });
    req1.catch(() => {});
    const ans1 = await server.answerSave();
    expect(ans1.status).toBe(400);
    expect(ans1.data.message).toBe("edits must be a list of changes.");

    const req2 = axios({
      method: "patch",
      url: "/api/v1/meals/1/bills",
      headers: { "Idempotency-Key": '"k-3"' },
      data: {
        edits: [{ op: "remove", resident_id: BOB, from: [] }],
      },
    });
    req2.catch(() => {});
    const ans2 = await server.answerSave();
    expect(ans2.status).toBe(400);
    expect(ans2.data.message).toBe(
      "'from' and 'to' each need amount and no_cost.",
    );
  });
});
