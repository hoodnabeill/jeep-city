/**
 * H14 on a real PostgreSQL (PGlite runs one query at a time, so two adds never interleave there): a car make added
 * while another device's change to the list is still being saved is appended to that change, not written over it.
 * Runs only with JC_TEST_PG_URL pointing at an empty throwaway database, e.g. a stock postgres container.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../src/app";
import { bootstrap, createUser } from "../src/bootstrap";
import { loadConfig } from "../src/config";
import { openDb, type Db } from "../src/db/client";

const url = process.env.JC_TEST_PG_URL;
const ENG = { username: "race-eng", displayName: "مهندس السباق", role: "engineer" as const, password: "race-pass-1234" };

describe.skipIf(!url)("settings lists on a real PostgreSQL (H14)", () => {
  let db: Db, close: () => Promise<void>, held: pg.Client, app: Awaited<ReturnType<typeof buildApp>>, token: string;
  beforeAll(async () => {
    ({ db, close } = await openDb({ databaseUrl: url! }));
    await bootstrap(db);
    app = await buildApp(db, loadConfig({ NODE_ENV: "test", JWT_SECRET: "test-secret-".padEnd(48, "x") } as NodeJS.ProcessEnv));
    await createUser(db, ENG);
    token = (await app.inject({ method: "POST", url: "/auth/login", payload: { username: ENG.username, password: ENG.password, deviceId: "pc-r" } })).json().accessToken;
    held = new pg.Client({ connectionString: url });
    await held.connect();
  });
  afterAll(async () => { await held?.end(); await app?.close(); await close?.(); });

  const makes = async () => (await app.inject({ method: "GET", url: "/settings", headers: { authorization: `Bearer ${token}` } })).json()["vehicles.makes"] as string[];

  it("a make added while another change to the list is being saved keeps both", async () => {
    // Another device's add, saved but not committed yet: it holds the row.
    await held.query("begin");
    await held.query(`update settings set value = value || '["Held"]'::jsonb where key = 'vehicles.makes'`);
    const adding = app.inject({ method: "POST", url: "/vehicles/makes", headers: { authorization: `Bearer ${token}`, "x-device-id": "pc-r" }, payload: { name: "Toyota" } });
    await new Promise((r) => setTimeout(r, 300));
    await held.query("commit");
    expect((await adding).statusCode).toBe(200);
    expect(await makes()).toEqual(expect.arrayContaining(["Held", "Toyota"]));
  });
});
