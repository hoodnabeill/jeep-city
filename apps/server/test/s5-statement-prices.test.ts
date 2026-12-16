/** Statement amounts follow the bill-price switches, not only the old-price limit: today's bill is hidden from a price-blind user too. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { makeItem, makeWorkOrder, setup } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
let wo: { id: string; vehicleId: string }, stId = "";
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
beforeAll(async () => {
  t = await setup();
  const labor = await makeItem(t.db, { code: "S5-ST", name: "صيانة", type: "labor", pricePt: egp(500) });
  wo = await makeWorkOrder(t.db, t.engineerId);
  await call("POST", `/work-orders/${wo.id}/lines`, t.adminToken, { variantId: labor.variantId, qtyMilli: qty(1) });
  const r = await call("POST", "/statements", t.adminToken, { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "instapay", amountPt: egp(500), reference: "R1" }] });
  expect(r.statusCode).toBe(201);
  stId = r.json().id;
});
afterAll(async () => { await t.close(); });

describe("statement amounts without bill price", () => {
  it("a reception-only user does not see today's bill on the list, the statement or the car file", async () => {
    const rec = await userWith(t, ["workOrder.create", "workOrder.edit", "customer.manage"]);
    const row = ((await call("GET", "/statements?limit=50", rec.token)).json() as { id: string; amountDuePt: number | null; paidPt: number | null; pricesHidden?: boolean }[]).find((s) => s.id === stId)!;
    expect(row).toMatchObject({ amountDuePt: null, paidPt: null, pricesHidden: true });
    const one = (await call("GET", `/statements/${stId}`, rec.token)).json();
    expect(one).toMatchObject({ amountDuePt: null, totals: null, pricesHidden: true });
    expect(one.lines[0].unitPricePt).toBeNull();
    expect(one.payments[0].amountPt).toBeNull();
    expect(one.payments[0].reference).toBeNull(); // the InstaPay reference goes with the amount
    const hist = (await call("GET", `/vehicles/${wo.vehicleId}/history`, rec.token)).json();
    expect(hist.visits[0].statement).toMatchObject({ amountDuePt: null, pricesHidden: true });
    // the device copy carries no amount and no reference either
    const pulled = (await call("GET", "/sync/pull?since=0&limit=5000", rec.token)).json();
    const pay = (pulled.rows.payments as Record<string, unknown>[]).find((p) => p.statementId === stId)!;
    expect(pay).toBeTruthy();
    expect(pay).not.toHaveProperty("amountPt");
    expect(pay).not.toHaveProperty("reference");
  });

  it("an admin-role account with custom switches and no bill price sees no amounts either", async () => {
    const adm = await userWith(t, ["customer.manage", "workOrder.edit", "report.view"], { role: "admin" });
    const one = (await call("GET", `/statements/${stId}`, adm.token)).json();
    expect(one.amountDuePt).toBeNull();
  });

  it("a status link made by a price-blind user shows no amounts; the admin's link does", async () => {
    const rec = await userWith(t, ["workOrder.create", "workOrder.edit", "customer.manage"]);
    const blind = await call("POST", "/share", rec.token, { workOrderId: wo.id });
    expect(blind.statusCode).toBe(201);
    const page = (await t.app.inject({ method: "GET", url: `/public/status/${blind.json().token}` })).json();
    expect(page.statement).toMatchObject({ amountDuePt: null, paidPt: null });
    const full = (await call("POST", "/share", t.adminToken, { workOrderId: wo.id })).json();
    const page2 = (await t.app.inject({ method: "GET", url: `/public/status/${full.token}` })).json();
    expect(page2.statement).toMatchObject({ amountDuePt: egp(500), paidPt: egp(500) });
  });

  it("a user with no switches cannot list or open bills; each switch that shows bills on a screen still can", async () => {
    const none = await userWith(t, []);
    expect((await call("GET", "/statements?limit=50", none.token)).statusCode).toBe(403);
    expect((await call("GET", `/statements/${stId}`, none.token)).statusCode).toBe(403);
    for (const p of ["workOrder.edit", "customer.manage", "statement.create", "report.view", "statement.editSaved", "statement.cancel", "salesReturn.manage"]) {
      const u = await userWith(t, [p]);
      expect((await call("GET", "/statements?limit=50", u.token)).statusCode, p).toBe(200);
      expect((await call("GET", `/statements/${stId}`, u.token)).statusCode, p).toBe(200);
    }
  });

  it("the engineer with the default switches still sees today's bill", async () => {
    const one = (await call("GET", `/statements/${stId}`, t.engineerToken)).json();
    expect(one.amountDuePt).toBe(egp(500));
    expect(one.payments[0].reference).toBe("R1");
  });
});
