/** H14: car makes or models added at the same moment from several devices all land (on PGlite; settings-race-pg.test.ts holds the real race). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });
const post = (url: string, payload: object) => t.app.inject({ method: "POST", url, headers: t.as(t.engineerToken), payload });
const settings = async () => (await t.app.inject({ method: "GET", url: "/settings", headers: t.as(t.engineerToken) })).json();

describe("settings lists under concurrent adds", () => {
  it("keeps every make added at once", async () => {
    const names = ["Toyota", "Kia", "Hyundai", "Nissan", "Mazda"];
    const rs = await Promise.all(names.map((name) => post("/vehicles/makes", { name })));
    expect(rs.map((r) => r.statusCode)).toEqual(names.map(() => 200));
    expect((await settings())["vehicles.makes"]).toEqual(expect.arrayContaining(names));
  });

  it("keeps every model added at once", async () => {
    const names = ["Wagoneer", "Gladiator", "Commander"];
    const rs = await Promise.all(names.map((name) => post("/vehicles/models", { make: "Jeep", name })));
    expect(rs.map((r) => r.statusCode)).toEqual(names.map(() => 200));
    expect((await settings())["vehicles.models"].Jeep).toEqual(expect.arrayContaining(names));
  });
});
