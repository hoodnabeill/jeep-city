/** A user who may not see customers' numbers cannot find customers by number either (no digit-by-digit guessing). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, searchKey, uuidv7 } from "@jc/core";
import { customers, vehicles } from "../src/db/schema";
import { makeItem, setup, stockIn } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const NAME = "يوسف سامي", MOBILE = "01010079190", BUYER = "01229988776";
let customerId = "", vehicleId = "";
beforeAll(async () => {
  t = await setup();
  customerId = uuidv7(); vehicleId = uuidv7();
  await t.db.insert(customers).values({ id: customerId, name: NAME, nameKey: searchKey(NAME), mobile: MOBILE });
  await t.db.insert(vehicles).values({ id: vehicleId, customerId, plateType: "private", plateLetters: "س ص ع", plateDigits: "777", plateKey: "سصع777" });
  const it = await makeItem(t.db, { code: "S5-DS", name: "فلتر هواء", type: "part", pricePt: egp(100) });
  await stockIn(t.db, it.variantId, 5, egp(50));
  const r = await call("POST", "/direct-sales", t.adminToken, { id: uuidv7(), buyerName: "مشتري كاونتر", buyerMobile: BUYER, lines: [{ variantId: it.variantId, qtyMilli: qty(1) }], payments: [{ methodId: "cash", amountPt: egp(100) }] });
  expect(r.statusCode).toBe(201);
});
afterAll(async () => { await t.close(); });

const ids = (hits: { vehicle: { id: string } }[]) => hits.map((h) => h.vehicle.id);

describe("search without customer.viewPhone", () => {
  it("lookup, the customer list and the direct-sale lists do not match the hidden numbers", async () => {
    const rec = await userWith(t, ["workOrder.create", "workOrder.edit", "customer.manage", "statement.create"]);
    expect(ids((await call("GET", `/lookup?q=${MOBILE.slice(0, 7)}`, rec.token)).json())).not.toContain(vehicleId);
    expect(((await call("GET", `/customers?q=${MOBILE.slice(2, 9)}`, rec.token)).json().rows as { id: string }[]).map((c) => c.id)).not.toContain(customerId);
    expect((await call("GET", `/direct-sales?q=${BUYER.slice(0, 8)}`, rec.token)).json()).toEqual([]);
    expect((await call("GET", `/direct-sales/buyers?q=${BUYER.slice(0, 8)}`, rec.token)).json()).toEqual([]);
    // the name still finds them
    expect(ids((await call("GET", `/lookup?q=${encodeURIComponent("يوسف")}`, rec.token)).json())).toContain(vehicleId);
    expect(((await call("GET", `/direct-sales?q=${encodeURIComponent("مشتري")}`, rec.token)).json() as object[]).length).toBe(1);
  });

  it("a user with the switch still finds a customer by number", async () => {
    expect(ids((await call("GET", `/lookup?q=${MOBILE.slice(0, 7)}`, t.engineerToken)).json())).toContain(vehicleId);
    expect(((await call("GET", `/customers?q=${MOBILE.slice(2, 9)}`, t.engineerToken)).json().rows as { id: string }[]).map((c) => c.id)).toContain(customerId);
    expect(((await call("GET", `/direct-sales?q=${BUYER.slice(0, 8)}`, t.engineerToken)).json() as object[]).length).toBe(1);
  });

  it("a number already on file does not tell a user without the switch whose it is", async () => {
    const rec = await userWith(t, ["customer.manage"]);
    const r = await call("POST", "/customers", rec.token, { name: "عميل جديد", mobile: MOBILE });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("mobile_exists");
    expect(r.body).not.toContain(NAME);
    expect(r.body).not.toContain(customerId);
    // with the switch the warning names the customer and links to them
    const e = await call("POST", "/customers", t.engineerToken, { name: "عميل جديد", mobile: MOBILE });
    expect(e.statusCode).toBe(409);
    expect(e.body).toContain(NAME);
    expect(e.json().error.details?.customerId).toBe(customerId);
  });
});
