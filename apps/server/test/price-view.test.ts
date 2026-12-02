/** price.view: the selling price leaves the item endpoints for users without it, and the migration keeps saved lists whole. */
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, roleDefaults } from "@jc/core";
import { createUser } from "../src/bootstrap";
import { users } from "../src/db/schema";
import { makeItem, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const get = (url: string, token: string) => t.app.inject({ method: "GET", url, headers: t.as(token) });
const setPerms = (id: string, permissions: string[] | null) => t.db.update(users).set({ permissions }).where(eq(users.id, id));
const hasPrice = (variants: object[]) => variants.some((v) => "sellPricePt" in v);

describe("price.view on item endpoints", () => {
  it("hides sellPricePt from an engineer without it and keeps the rest", async () => {
    const low = await makeItem(t.db, { code: "PV-1", name: "قطعة سعر", type: "part", pricePt: egp(120), minMilli: 5000 });
    await stockIn(t.db, low.variantId, 2, egp(70));
    const off = roleDefaults("engineer").filter((a) => a !== "price.view");

    await setPerms(t.engineerId, null);
    let list = (await get("/items", t.engineerToken)).json();
    expect(hasPrice(list.find((i: { code: string }) => i.code === "PV-1").variants)).toBe(true);

    await setPerms(t.engineerId, off);
    list = (await get("/items", t.engineerToken)).json();
    const it = list.find((i: { code: string }) => i.code === "PV-1");
    expect(it).toMatchObject({ code: "PV-1", nameAr: "قطعة سعر", variants: [{ qtyMilli: 2000 }] });
    expect(hasPrice(it.variants)).toBe(false);
    const one = (await get(`/items/${low.itemId}`, t.engineerToken)).json();
    expect(one.nameAr).toBe("قطعة سعر");
    expect(hasPrice(one.variants)).toBe(false);
    const ls = (await get("/items/low-stock", t.engineerToken)).json();
    expect(ls.length).toBeGreaterThan(0);
    expect(ls[0].variant.qtyMilli).toBe(2000);
    expect(ls.some((r: { variant: object }) => "sellPricePt" in r.variant)).toBe(false);
    await setPerms(t.engineerId, null);
  });

  it("an admin with a custom list lacking price.view still sees it (item.manage)", async () => {
    await setPerms(t.adminId, roleDefaults("admin").filter((a) => a !== "price.view"));
    const list = (await get("/items", t.adminToken)).json();
    expect(list.length).toBeGreaterThan(0);
    expect(hasPrice(list[0].variants)).toBe(true);
    await setPerms(t.adminId, null);
  });
});

describe("migration 0011_price_view", () => {
  const mig = readFileSync(new URL("../drizzle/0011_price_view.sql", import.meta.url), "utf8");
  it("adds price.view only to non-null lists holding item.view, once", async () => {
    const mk = async (username: string) => createUser(t.db, { username, displayName: username, role: "engineer", password: "pass-1234-xyz" });
    const [a, b, c] = [await mk("mig-a"), await mk("mig-b"), await mk("mig-c")];
    await setPerms(a, ["item.view", "cost.view"]);
    await setPerms(b, ["cost.view"]);
    await setPerms(c, null);
    const perms = async (id: string) => (await t.db.select({ p: users.permissions }).from(users).where(eq(users.id, id)))[0].p;
    await t.db.execute(sql.raw(mig));
    await t.db.execute(sql.raw(mig));
    expect(await perms(a)).toEqual(["item.view", "cost.view", "price.view"]);
    expect(await perms(b)).toEqual(["cost.view"]);
    expect(await perms(c)).toBeNull();
  });
});
