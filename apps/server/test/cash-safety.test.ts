/** Stress-test fixes, step 1: one drawer at a time, a close counts once, cash taken while closed lands in the next session. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, uuidv7 } from "@jc/core";
import { cashMovements, cashSessions } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });

describe("cash drawer safety", () => {
  it("two opens at once give one open drawer; two closes at once close it once", async () => {
    const opens = await Promise.all([1, 2, 3].map(() => call("POST", "/cash/open", { openingPt: egp(100) })));
    expect(opens.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect((await t.db.select().from(cashSessions)).filter((s) => !s.closedAt)).toHaveLength(1);
    const closes = await Promise.all([1, 2].map(() => call("POST", "/cash/close", { countedPt: egp(100) })));
    expect(closes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it("cash taken while the drawer is closed counts in the next session and is marked", async () => {
    await t.db.insert(cashMovements).values({ id: uuidv7(), amountPt: egp(2500), kind: "statement_payment", movedAt: new Date(), createdBy: t.adminId });
    expect((await call("POST", "/cash/open", { openingPt: egp(100) })).statusCode).toBe(201);
    const cur = (await call("GET", "/cash/current")).json();
    expect(cur.expectedPt).toBe(egp(2600));
    expect(cur.movements).toMatchObject([{ amountPt: egp(2500), whileClosed: true }]);
    // The closed session before it is not touched.
    const closed = (await call("GET", "/cash/sessions")).json().find((s: { closedAt: string | null }) => s.closedAt);
    expect(closed.expectedPt).toBe(egp(100));
  });
});
