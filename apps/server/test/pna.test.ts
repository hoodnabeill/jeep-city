/** The apps reach the shop server on its private LAN address: a private-network preflight must be allowed. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

describe("private network access", () => {
  it("answers a private-network preflight from the Windows app", async () => {
    const r = await t.app.inject({ method: "OPTIONS", url: "/health", headers: { origin: "http://tauri.localhost", "access-control-request-method": "GET", "access-control-request-private-network": "true" } });
    expect(r.headers["access-control-allow-private-network"]).toBe("true");
    expect(r.headers["access-control-allow-origin"]).toBe("http://tauri.localhost");
  });
});
