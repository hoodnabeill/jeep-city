/**
 * H17: one rule for «paid» (core netByMethod / paidNetPt): payments minus refunds per method, only methods still
 * holding money, credit left out. The statements list, the direct-sale log, the customer's status link and the
 * statement's revision record all follow it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });
const call = (method: "GET" | "POST", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });

describe("net paid", () => {
  it("a refund on a method the bill was not paid with: the status link shows the same paid amount as the statements list", async () => {
    const part = await makeItem(t.db, { code: "NP-1", name: "طلمبة بنزين", type: "part", pricePt: egp(400) });
    await stockIn(t.db, part.variantId, 5, egp(200));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    expect((await call("POST", `/work-orders/${wo.id}/lines`, { variantId: part.variantId, qtyMilli: qty(2) })).statusCode).toBe(201);
    const stId = uuidv7();
    expect((await call("POST", "/statements", { id: stId, workOrderId: wo.id, payments: [{ methodId: "cash", amountPt: egp(800) }] })).statusCode).toBe(201);
    const st = (await call("GET", `/statements/${stId}`)).json();
    expect((await call("POST", "/sales-returns", { id: uuidv7(), statementId: stId, lines: [{ lineId: st.lines[0].id, qtyMilli: qty(1) }], refundMethodId: "card", reason: "مرتجع" })).statusCode).toBe(201);

    const listed = (await call("GET", `/statements?customerId=${wo.customerId}`)).json().find((x: { id: string }) => x.id === stId);
    const { token } = (await call("POST", "/share", { workOrderId: wo.id })).json();
    const pub = (await t.app.inject({ method: "GET", url: `/public/status/${token}` })).json();
    expect(listed.paidPt).toBe(egp(800));
    expect(pub.statement.paidPt).toBe(listed.paidPt);
  });
});
