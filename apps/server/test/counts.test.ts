/** Stock count: scan or type counts, approve posts only the real differences, once. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { egp, qty, uuidv7 } from "@jc/core";
import { itemCategories, items, stockMovements } from "../src/db/schema";
import { level } from "../src/modules/stock";
import { ADMIN, makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

describe("stock count", () => {
  it("counts by scan and by typing, ignores sales made during the count, and approves once", async () => {
    const filter = await makeItem(t.db, { code: "CN-1", name: "فلتر جرد", type: "part", pricePt: egp(100) });
    const oil = await makeItem(t.db, { code: "CN-2", name: "زيت جرد", type: "oil", pricePt: egp(50) });
    await stockIn(t.db, filter.variantId, 5, egp(40));
    await stockIn(t.db, oil.variantId, 10, egp(20));

    const { id } = (await call("POST", "/stock-counts", t.engineerToken, { note: "رف A" })).json();
    // Engineer scans the filter label 4 times: one is missing from the shelf.
    for (let i = 0; i < 4; i++) expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { code: "JC-CN-1" })).statusCode).toBe(200);
    // Oil counted by typing: 10 on the shelf, then one is sold before approval (not a shortage).
    expect((await call("PUT", `/stock-counts/${id}/lines`, t.engineerToken, { variantId: oil.variantId, countedQtyMilli: qty(10) })).statusCode).toBe(200);
    const { customerId } = await makeWorkOrder(t.db, t.engineerId);
    expect((await call("POST", "/direct-sales", t.adminToken, { id: uuidv7(), customerId, lines: [{ variantId: oil.variantId, qtyMilli: qty(1) }], payments: [{ methodId: "cash", amountPt: egp(50) }] })).statusCode).toBe(201);

    const view = (await call("GET", `/stock-counts/${id}`, t.adminToken)).json();
    expect(view.lines.find((l: { code: string }) => l.code === "CN-1")).toMatchObject({ systemQtyMilli: qty(5), countedQtyMilli: qty(4), diffMilli: -qty(1), diffValuePt: -egp(40) });
    expect((await call("GET", `/stock-counts/${id}`, t.engineerToken)).json().lines[0].diffValuePt).toBeUndefined();

    expect((await call("POST", `/stock-counts/${id}/approve`, t.engineerToken)).statusCode).toBe(403);
    expect((await call("POST", `/stock-counts/${id}/approve`, t.adminToken)).json()).toEqual({ lines: 2, posted: 1, zeroed: 0, skipped: 0 });
    expect((await level(t.db, filter.variantId)).qtyMilli).toBe(qty(4));
    expect((await level(t.db, oil.variantId)).qtyMilli).toBe(qty(9));
    const posted = await t.db.select().from(stockMovements).where(and(eq(stockMovements.refId, id), eq(stockMovements.kind, "count")));
    expect(posted).toHaveLength(1);

    expect((await call("POST", `/stock-counts/${id}/approve`, t.adminToken)).statusCode).toBe(409);
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { code: "JC-CN-1" })).statusCode).toBe(409);
  });

  it("asks to pick the grade when an item code has more than one", async () => {
    const a = await makeItem(t.db, { code: "CN-3", name: "تيل جرد", type: "part", pricePt: egp(10), grade: "original" });
    await t.db.execute(`insert into item_variants (id, item_id, grade, sell_price_pt, min_qty_milli) values ('${uuidv7()}', '${a.itemId}', 'copy', 500, 0)`);
    const { id } = (await call("POST", "/stock-counts", t.engineerToken, { note: "تيل" })).json();
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { code: "CN-3" })).statusCode).toBe(409);
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { code: "nothing-here" })).statusCode).toBe(404);
  });

  type Line = { variantId: string; code: string; countedQtyMilli: number | null; systemQtyMilli: number; diffMilli: number | null; inScope: boolean; barcode: string | null; stockValuePt?: number; diffValuePt?: number };
  const view = async (id: string, token = t.adminToken) => (await call("GET", `/stock-counts/${id}`, token)).json() as { status: string; scope: string; scopeValue: string | null; scopeLabel: string | null; lines: Line[] };
  const line = async (id: string, code: string) => (await view(id)).lines.find((l) => l.code === code);
  const open = async (body: object) => { const r = await call("POST", "/stock-counts", t.adminToken, body); expect(r.statusCode).toBe(201); return r.json().id as string; };
  const shelfItem = async (code: string, shelf: string, units: number, o: { categoryId?: string; trackStock?: boolean } = {}) => {
    const it = await makeItem(t.db, { code, name: `صنف ${code}`, type: o.trackStock === false ? "labor" : "part", pricePt: egp(10) });
    await t.db.update(items).set({ location: shelf, categoryId: o.categoryId ?? null }).where(eq(items.id, it.itemId));
    if (units) await stockIn(t.db, it.variantId, units, egp(5));
    return it;
  };

  it("scopes a count to a shelf or a category, listing what is not counted yet at the live level", async () => {
    const catId = uuidv7();
    await t.db.insert(itemCategories).values({ id: catId, name: "زيوت نطاق" });
    const a = await shelfItem("SC-1", "رف نطاق 1", 2, { categoryId: catId });
    await shelfItem("SC-2", "رف نطاق 1", 0);
    await shelfItem("SC-3", "رف نطاق 1", 0, { trackStock: false }); // a service
    const gone = await shelfItem("SC-4", "رف نطاق 1", 1, { categoryId: catId });
    await t.db.update(items).set({ archivedAt: new Date() }).where(eq(items.id, gone.itemId));
    await shelfItem("SC-5", "رف نطاق 2", 7);

    const id = await open({ note: "رف نطاق", scope: "location", scopeValue: "رف نطاق 1" });
    const v = await view(id);
    expect(v).toMatchObject({ scope: "location", scopeValue: "رف نطاق 1", scopeLabel: "رف نطاق 1" });
    expect(v.lines.map((l) => l.code)).toEqual(["SC-1", "SC-2"]);
    expect(v.lines[0]).toMatchObject({ variantId: a.variantId, countedQtyMilli: null, diffMilli: null, systemQtyMilli: qty(2), inScope: true, barcode: "JC-SC-1", stockValuePt: egp(10) });
    expect((await view(id, t.engineerToken)).lines[0].stockValuePt).toBeUndefined();

    // An item from another shelf, scanned into it, is kept but marked out of scope.
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { code: "JC-SC-5" })).statusCode).toBe(200);
    expect(await line(id, "SC-5")).toMatchObject({ inScope: false, countedQtyMilli: qty(1), systemQtyMilli: qty(7) });

    const byCat = await open({ note: "زيوت", scope: "category", scopeValue: catId });
    expect(await view(byCat)).toMatchObject({ scope: "category", scopeLabel: "زيوت نطاق", lines: [{ code: "SC-1", countedQtyMilli: null, systemQtyMilli: qty(2) }] });
    expect((await view(byCat)).lines).toHaveLength(1);

    const list = (await call("GET", "/stock-counts", t.adminToken)).json() as { id: string; scope: string; scopeLabel: string | null }[];
    expect(list.find((c) => c.id === byCat)).toMatchObject({ scope: "category", scopeLabel: "زيوت نطاق" });
    expect(list.find((c) => c.id === id)).toMatchObject({ scope: "location", scopeLabel: "رف نطاق 1" });

    for (const body of [{ scope: "category", scopeValue: uuidv7() }, { scope: "category", scopeValue: "x" }, { scope: "category" }, { scope: "location", scopeValue: "  " }, { scope: "location" }]) {
      expect((await call("POST", "/stock-counts", t.adminToken, { note: "غلط", ...body })).statusCode).toBe(422);
    }
    // Free counts list only what was counted.
    const free = await open({ note: "حر" });
    expect(await view(free)).toMatchObject({ scope: "free", scopeLabel: null, lines: [] });
  });

  it("keeps goods received after an item was counted", async () => {
    const it = await shelfItem("RC-1", "رف استلام", 5);
    const id = await open({ note: "استلام" });
    expect((await call("PUT", `/stock-counts/${id}/lines`, t.adminToken, { variantId: it.variantId, countedQtyMilli: qty(4) })).statusCode).toBe(200);
    await stockIn(t.db, it.variantId, 3, egp(5));
    expect((await call("POST", `/stock-counts/${id}/approve`, t.adminToken)).json()).toEqual({ lines: 1, posted: 1, zeroed: 0, skipped: 0 });
    expect((await level(t.db, it.variantId)).qtyMilli).toBe(qty(7));
  });

  it("adds every scan and every ± tap, even at the same moment", async () => {
    await shelfItem("CC-1", "رف تزامن", 0);
    const id = await open({ note: "تزامن" });
    const scans = await Promise.all([1, 2].map(() => call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { code: "JC-CC-1" })));
    expect(scans.map((r) => r.statusCode)).toEqual([200, 200]);
    expect((await line(id, "CC-1"))?.countedQtyMilli).toBe(qty(2));

    const other = await shelfItem("CC-2", "رف تزامن", 0);
    const taps = await Promise.all([1, 2, 3].map(() => call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { variantId: other.variantId, delta: 1 })));
    expect(taps.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect((await line(id, "CC-2"))?.countedQtyMilli).toBe(qty(3));
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { variantId: other.variantId, delta: -1 })).json()).toMatchObject({ countedQtyMilli: qty(2) });

    const third = await shelfItem("CC-3", "رف تزامن", 0);
    const below = await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { variantId: third.variantId, delta: -1 });
    expect(below.statusCode).toBe(422);
    expect(below.json().error.code).toBe("bad_qty");
    expect(await line(id, "CC-3")).toBeUndefined(); // the placeholder line rolled back
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { variantId: third.variantId, delta: 2 })).statusCode).toBe(422);

    await call("POST", `/stock-counts/${id}/approve`, t.adminToken);
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { code: "JC-CC-1" })).statusCode).toBe(409);
    expect((await call("POST", `/stock-counts/${id}/scan`, t.engineerToken, { variantId: other.variantId, delta: 1 })).statusCode).toBe(409);
  });

  it("zeroes what nobody counted only when asked", async () => {
    const counted = await shelfItem("ZR-1", "رف تصفير", 2);
    const stocked = await shelfItem("ZR-2", "رف تصفير", 3);
    const empty = await shelfItem("ZR-3", "رف تصفير", 0);
    const keep = await open({ note: "من غير تصفير", scope: "location", scopeValue: "رف تصفير" });
    const id = await open({ note: "تصفير", scope: "location", scopeValue: "رف تصفير" });
    await call("PUT", `/stock-counts/${id}/lines`, t.adminToken, { variantId: counted.variantId, countedQtyMilli: qty(2) });
    expect((await call("POST", `/stock-counts/${id}/approve`, t.adminToken, { zeroUncounted: true })).json()).toEqual({ lines: 3, posted: 1, zeroed: 2, skipped: 0 });
    const moves = await t.db.select().from(stockMovements).where(eq(stockMovements.refId, id));
    expect(moves.map((m) => [m.variantId, m.qtyMilli])).toEqual([[stocked.variantId, -qty(3)]]);
    expect((await level(t.db, stocked.variantId)).qtyMilli).toBe(0);
    const v = await view(id);
    expect(v.lines.map((l) => [l.code, l.countedQtyMilli])).toEqual([["ZR-1", qty(2)], ["ZR-2", 0], ["ZR-3", 0]]);
    expect(v.lines.find((l) => l.variantId === empty.variantId)?.diffMilli).toBe(0);

    // Another shelf count approved with no body leaves its uncounted items alone.
    await stockIn(t.db, stocked.variantId, 3, egp(5));
    await call("PUT", `/stock-counts/${keep}/lines`, t.adminToken, { variantId: counted.variantId, countedQtyMilli: qty(2) });
    expect((await call("POST", `/stock-counts/${keep}/approve`, t.adminToken)).json()).toEqual({ lines: 1, posted: 0, zeroed: 0, skipped: 0 });
    expect((await level(t.db, stocked.variantId)).qtyMilli).toBe(qty(3));
    expect((await view(keep)).lines.map((l) => l.code)).toEqual(["ZR-1"]); // closed counts show only their saved lines
  });

  it("does not post the same difference twice from two counts or after an adjustment", async () => {
    const it = await shelfItem("OV-1", "رف تداخل", 5);
    const first = await open({ note: "تداخل 1" }), second = await open({ note: "تداخل 2" });
    for (const id of [first, second]) await call("PUT", `/stock-counts/${id}/lines`, t.adminToken, { variantId: it.variantId, countedQtyMilli: qty(4) });
    expect((await call("POST", `/stock-counts/${first}/approve`, t.adminToken)).json()).toMatchObject({ posted: 1, skipped: 0 });
    expect((await level(t.db, it.variantId)).qtyMilli).toBe(qty(4));
    expect((await call("POST", `/stock-counts/${second}/approve`, t.adminToken)).json()).toEqual({ lines: 1, posted: 0, zeroed: 0, skipped: 1 });
    expect((await level(t.db, it.variantId)).qtyMilli).toBe(qty(4));

    // A manual adjustment after the line was counted wins too.
    const third = await open({ note: "تداخل 3" });
    await call("PUT", `/stock-counts/${third}/lines`, t.adminToken, { variantId: it.variantId, countedQtyMilli: qty(3) });
    expect((await call("POST", "/stock/adjust", t.adminToken, { variantId: it.variantId, qtyMilli: -qty(1), reason: "كسر" })).statusCode).toBe(200);
    expect((await call("POST", `/stock-counts/${third}/approve`, t.adminToken)).json()).toMatchObject({ posted: 0, skipped: 1 });
    expect((await level(t.db, it.variantId)).qtyMilli).toBe(qty(3));

    // Counting again after the adjustment is a fresh count: it posts.
    const fourth = await open({ note: "تداخل 4" });
    await call("PUT", `/stock-counts/${fourth}/lines`, t.adminToken, { variantId: it.variantId, countedQtyMilli: qty(2) });
    expect((await call("POST", `/stock-counts/${fourth}/approve`, t.adminToken)).json()).toMatchObject({ posted: 1, skipped: 0 });
    expect((await level(t.db, it.variantId)).qtyMilli).toBe(qty(2));

    // Zeroing skips an uncounted item adjusted after the count was opened.
    const shelf = await open({ note: "تداخل رف", scope: "location", scopeValue: "رف تداخل" });
    await call("POST", "/stock/adjust", t.adminToken, { variantId: it.variantId, qtyMilli: qty(1), reason: "لقيناها" });
    expect((await call("POST", `/stock-counts/${shelf}/approve`, t.adminToken, { zeroUncounted: true })).json()).toEqual({ lines: 0, posted: 0, zeroed: 0, skipped: 1 });
    expect((await level(t.db, it.variantId)).qtyMilli).toBe(qty(3));
  });

  it("lists the progress of open scoped counts and names who started and approved", async () => {
    const a = await shelfItem("PG-1", "رف تقدّم", 1);
    await shelfItem("PG-2", "رف تقدّم", 0);
    await shelfItem("PG-3", "رف تقدّم", 2);
    await shelfItem("PG-4", "رف تقدّم 2", 1);
    const id = await open({ note: "تقدّم", scope: "location", scopeValue: "رف تقدّم" });
    const free = await open({ note: "تقدّم حر" });
    await call("PUT", `/stock-counts/${id}/lines`, t.adminToken, { variantId: a.variantId, countedQtyMilli: qty(1) });
    expect((await call("POST", `/stock-counts/${id}/scan`, t.adminToken, { code: "JC-PG-4" })).statusCode).toBe(200); // out of scope
    type Row = { id: string; scopeTotal: number | null; scopeCounted: number | null; closedBy: string | null };
    const list = async () => (await call("GET", "/stock-counts", t.adminToken)).json() as Row[];
    expect((await list()).find((c) => c.id === id)).toMatchObject({ scopeTotal: 3, scopeCounted: 1, closedBy: null });
    expect((await list()).find((c) => c.id === free)).toMatchObject({ scopeTotal: null, scopeCounted: null });
    expect((await call("GET", `/stock-counts/${id}`, t.engineerToken)).json()).toMatchObject({ createdByName: ADMIN.displayName, approvedByName: null });

    await call("POST", `/stock-counts/${id}/approve`, t.adminToken);
    expect((await list()).find((c) => c.id === id)).toMatchObject({ scopeTotal: null, scopeCounted: null, closedBy: ADMIN.displayName });
    expect((await call("GET", `/stock-counts/${id}`, t.adminToken)).json()).toMatchObject({ createdByName: ADMIN.displayName, approvedByName: ADMIN.displayName });
  });

  it("replaces typed counts, removes lines, cancels without moving stock, and approves a clean count with no posting", async () => {
    const it = await shelfItem("RT-1", "رف باقي", 2);
    const id = await open({ note: "باقي" });
    await call("PUT", `/stock-counts/${id}/lines`, t.engineerToken, { variantId: it.variantId, countedQtyMilli: qty(5) });
    expect((await call("PUT", `/stock-counts/${id}/lines`, t.engineerToken, { variantId: it.variantId, countedQtyMilli: qty(1) })).json()).toMatchObject({ countedQtyMilli: qty(1) });
    expect((await call("PUT", `/stock-counts/${id}/lines`, t.engineerToken, { variantId: it.variantId, countedQtyMilli: -qty(1) })).statusCode).toBe(422);
    expect((await call("DELETE", `/stock-counts/${id}/lines/${it.variantId}`, t.engineerToken)).statusCode).toBe(200);
    expect((await view(id)).lines).toEqual([]);

    await call("PUT", `/stock-counts/${id}/lines`, t.engineerToken, { variantId: it.variantId, countedQtyMilli: qty(9) });
    expect((await call("POST", `/stock-counts/${id}/cancel`, t.engineerToken)).statusCode).toBe(403);
    expect((await call("POST", `/stock-counts/${id}/cancel`, t.adminToken)).statusCode).toBe(200);
    expect((await view(id)).status).toBe("cancelled");
    expect(await t.db.select().from(stockMovements).where(eq(stockMovements.refId, id))).toHaveLength(0);
    expect((await call("DELETE", `/stock-counts/${id}/lines/${it.variantId}`, t.engineerToken)).statusCode).toBe(409);

    const clean = await open({ note: "مطابق" });
    await call("PUT", `/stock-counts/${clean}/lines`, t.engineerToken, { variantId: it.variantId, countedQtyMilli: qty(2) });
    const eng = await view(clean, t.engineerToken);
    expect(eng.lines[0].diffValuePt).toBeUndefined();
    expect(eng.lines[0].stockValuePt).toBeUndefined();
    expect((await call("POST", `/stock-counts/${clean}/approve`, t.adminToken, {})).json()).toEqual({ lines: 1, posted: 0, zeroed: 0, skipped: 0 });
    expect((await view(clean)).status).toBe("approved");
  });
});
