/**
 * Settings › الخصومات turns each discount category on or off; the statement screen shows one box per category that is on.
 * The server takes a discount on any category that is on (oil included), and refuses one on a category that is off.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });

async function oilOrder(n: number) {
  const wo = await makeWorkOrder(t.db, t.adminId, n);
  const oil = await makeItem(t.db, { code: `OIL-${n}`, name: "زيت محرك", type: "oil", unit: "لتر", pricePt: egp(100) });
  await stockIn(t.db, oil.variantId, 10, egp(60));
  const line = await call("POST", `/work-orders/${wo.id}/lines`, { id: uuidv7(), variantId: oil.variantId, qtyMilli: qty(5) });
  expect(line.statusCode).toBe(201);
  return wo;
}

describe("discount categories from Settings", () => {
  it("an oil discount is taken when oil is switched on, and refused when it is off", async () => {
    await call("PUT", "/settings/discounts.categories", { value: ["labor", "oil"] });
    const on = await oilOrder(40001);
    const ok = await call("POST", "/statements", { id: uuidv7(), workOrderId: on.id, discounts: { oil: { mode: "percent", valueBp: 1000 } }, payments: [{ methodId: "cash", amountPt: egp(450) }] });
    expect(ok.statusCode).toBe(201);
    const st = (await call("GET", `/statements/${ok.json().id}`)).json();
    expect(st.totals.discount.oil).toBe(egp(50));
    expect(st.amountDuePt).toBe(egp(450));

    await call("PUT", "/settings/discounts.categories", { value: ["labor"] });
    const off = await oilOrder(40002);
    const refused = await call("POST", "/statements", { id: uuidv7(), workOrderId: off.id, discounts: { oil: { mode: "percent", valueBp: 1000 } }, payments: [{ methodId: "cash", amountPt: egp(450) }] });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.code).toBe("discount_disabled");
    await call("PUT", "/settings/discounts.categories", { value: ["labor", "part", "service"] });
  });
});
