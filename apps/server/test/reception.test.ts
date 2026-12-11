/** A reception-only user: receives cars, types a new customer's number once, never sees numbers, prices or stock. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { egp, qty, uuidv7 } from "@jc/core";
import { customers, docLines, users } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
const RECEPTION = ["session.use", "workOrder.create", "workOrder.edit", "customer.manage"];
const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, token = t.engineerToken) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

beforeAll(async () => {
  t = await setup();
  await t.db.update(users).set({ permissions: RECEPTION }).where(eq(users.id, t.engineerId));
});
afterAll(async () => { await t.close(); });

describe("reception only", () => {
  it("adds a new customer with a number, then never sees it again, and cannot wipe it", async () => {
    const id = uuidv7();
    const r = await call("POST", "/customers", { id, name: "عميل جديد للاستقبال", mobile: "01001234567" });
    expect(r.statusCode).toBe(201);
    const [row] = await t.db.select().from(customers).where(eq(customers.id, id));
    expect(row.mobile).toBe("01001234567");
    const c = (await call("GET", `/customers/${id}`)).json();
    expect([c.mobile, c.whatsapp]).toEqual([null, null]);
    expect(JSON.stringify((await call("GET", "/customers?q=" + encodeURIComponent("عميل جديد"))).json())).not.toContain("01001234567");
    // saving the edit window (phone fields empty) keeps the number
    expect((await call("PATCH", `/customers/${id}`, { name: "عميل جديد للاستقبال 2", mobile: null, whatsapp: null })).statusCode).toBe(200);
    const [after] = await t.db.select().from(customers).where(eq(customers.id, id));
    expect([after.name, after.mobile]).toEqual(["عميل جديد للاستقبال 2", "01001234567"]);
    // the admin still sees it
    expect((await call("GET", `/customers/${id}`, undefined, t.adminToken)).json().mobile).toBe("01001234567");
  });

  it("sees a job without its prices and keeps no numbers, prices or stock on the device", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    await t.db.insert(docLines).values({ id: uuidv7(), workOrderId: wo.id, category: "labor", name: "صيانة", qtyMilli: qty(1), unitPricePt: egp(900) });
    const item = await makeItem(t.db, { code: "RCP-1", name: "فلتر زيت", type: "part", pricePt: egp(450) }); await stockIn(t.db, item.variantId, 5, egp(200));
    const job = (await call("GET", `/work-orders/${wo.id}`)).json();
    expect(job.lines[0].unitPricePt).toBeNull();
    expect(job.customer.mobile).toBeNull();
    const p = (await call("GET", "/sync/pull?since=0")).json();
    expect(p.rows.customers.every((c: { mobile: string | null }) => c.mobile === null)).toBe(true);
    expect(p.rows.stockLevels).toEqual([]);
    expect(p.rows.itemVariants.every((v: object) => !("sellPricePt" in v))).toBe(true);
    expect(p.rows.docLines.length).toBeGreaterThan(0);
    expect(p.rows.docLines.every((l: object) => !("unitPricePt" in l))).toBe(true);
  });

  it("the switch brings the numbers back", async () => {
    await t.db.update(users).set({ permissions: [...RECEPTION, "customer.viewPhone"] }).where(eq(users.id, t.engineerId));
    const p = (await call("GET", "/sync/pull?since=0")).json();
    expect(p.rows.customers.some((c: { mobile: string | null }) => c.mobile === "01001234567")).toBe(true);
  });
});
