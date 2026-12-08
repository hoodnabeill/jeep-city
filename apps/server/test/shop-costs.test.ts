/** Phase J shop costs: the five fixed categories, and a cash expense cannot be dated before the open drawer session. */
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, uuidv7 } from "@jc/core";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const FIXED = ["إيجار", "كهربا", "مياه", "أكل", "مشروبات"];
type Cat = { id: string; name: string; outside: boolean };
// Shop categories only: phase K adds outside ones (one is also «أكل»).
const cats = async () => ((await call("GET", "/expense-categories", t.adminToken)).json() as Cat[]).filter((c) => !c.outside);
const expected = async () => ((await call("GET", "/cash/current", t.adminToken)).json() as { expectedPt: number }).expectedPt;

describe("shop costs", () => {
  it("the five fixed categories exist exactly once, also after running the migration again", async () => {
    for (const n of FIXED) expect((await cats()).filter((c) => c.name === n)).toHaveLength(1);
    await t.db.execute(sql.raw(readFileSync(new URL("../drizzle/0016_fixed_expense_categories.sql", import.meta.url), "utf8")));
    for (const n of FIXED) expect((await cats()).filter((c) => c.name === n)).toHaveLength(1);
  });

  it("engineers cannot list expenses", async () => {
    expect((await call("GET", "/expenses", t.engineerToken)).statusCode).toBe(403);
  });

  it("refuses a cash expense dated before the open session; a non-cash one saves and counts in its month only", async () => {
    expect((await call("POST", "/cash/open", t.adminToken, { openingPt: egp(1000) })).statusCode).toBe(201);
    const all = await cats();
    const food = all.find((c) => c.name === "أكل")!, power = all.find((c) => c.name === "كهربا")!;
    const back = new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10);
    const spentAt = `${back}T10:00:00.000Z`;
    const before = await expected();

    const bad = await call("POST", "/expenses", t.adminToken, { id: uuidv7(), categoryId: food.id, amountPt: egp(200), spentAt, fromCash: true });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/من برا الصندوق/);
    expect(await expected()).toBe(before);

    const ok = await call("POST", "/expenses", t.adminToken, { id: uuidv7(), categoryId: power.id, amountPt: egp(1250), spentAt, fromCash: false, paidBy: "أحمد" });
    expect(ok.statusCode).toBe(201);
    expect(await expected()).toBe(before);
    const month = back.slice(0, 7);
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const income = (await call("GET", `/reports/income?from=${month}-01&to=${last}`, t.adminToken)).json() as { rows: { section: string; item: string; amount: number }[] };
    expect(income.rows.find((r) => r.section === "المصروفات" && r.item === "كهربا")?.amount).toBe(-egp(1250));
    const listed = (await call("GET", `/expenses?from=${month}-01&to=${last}`, t.adminToken)).json() as { e: { amountPt: number; fromCash: boolean }; category: string }[];
    expect(listed.filter((r) => r.category === "كهربا").map((r) => [r.e.amountPt, r.e.fromCash])).toEqual([[egp(1250), false]]);

    // A cash expense for now still leaves the drawer as before.
    expect((await call("POST", "/expenses", t.adminToken, { id: uuidv7(), categoryId: food.id, amountPt: egp(200), fromCash: true })).statusCode).toBe(201);
    expect(await expected()).toBe(before - egp(200));
  });
});
