/** system.dbId tells every device which database it syncs with (D-79): no settings route may change it. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { settings } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const put = (key: string, value: unknown) => t.app.inject({ method: "PUT", url: `/settings/${key}`, headers: t.as(t.adminToken), payload: { value } as object });
const dbId = async () => (await t.db.select().from(settings).where(eq(settings.key, "system.dbId")))[0]?.value;

describe("reserved settings", () => {
  it("an admin cannot rewrite system.dbId or add another system.* key; other settings still save", async () => {
    const before = await dbId();
    expect(typeof before).toBe("string");

    const r = await put("system.dbId", "x");
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("setting_reserved");
    expect(r.json().error.message).toMatch(/[؀-ۿ]/);
    expect(await dbId()).toBe(before);

    expect((await put("system.other", 1)).statusCode).toBe(403);
    expect((await t.db.select().from(settings).where(eq(settings.key, "system.other"))).length).toBe(0);

    // The pull every device makes still reports the same database.
    expect((await t.app.inject({ method: "GET", url: "/sync/pull", headers: t.as(t.adminToken) })).json().dbId).toBe(before);

    expect((await put("print.ack", "تم الاستلام")).statusCode).toBe(200);
    expect((await put("systemNote", "ok")).statusCode).toBe(200);
  });
});
