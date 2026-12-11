/** Renaming an item reaches the lines of cars still in the shop; a released car keeps the old name. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty } from "@jc/core";
import { workOrders } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const names = async (woId: string) => ((await call("GET", `/work-orders/${woId}`, t.adminToken)).json().lines as { name: string }[]).map((l) => l.name);

describe("item rename", () => {
  it("updates open work orders, leaves delivered ones alone", async () => {
    const labor = await makeItem(t.db, { code: "RN-1", name: "اسم قديم", type: "labor", pricePt: egp(100) });
    const open = await makeWorkOrder(t.db, t.engineerId);
    const gone = await makeWorkOrder(t.db, t.engineerId);
    for (const wo of [open, gone]) expect((await call("POST", `/work-orders/${wo.id}/lines`, t.engineerToken, { variantId: labor.variantId, qtyMilli: qty(1) })).statusCode).toBe(201);
    await t.db.update(workOrders).set({ status: "delivered" }).where(eq(workOrders.id, gone.id));

    expect((await call("PATCH", `/items/${labor.itemId}`, t.adminToken, { nameAr: "اسم جديد" })).statusCode).toBe(200);
    expect(await names(open.id)).toEqual(["اسم جديد"]);
    expect(await names(gone.id)).toEqual(["اسم قديم"]);
  });
});
