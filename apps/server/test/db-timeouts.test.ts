/** A stalled database must not hang the API silently: connecting gives up, and /health answers 503 quickly. */
import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db/client";
import { setup } from "./helpers";

/** A "database" that accepts the TCP connection and then never says a word (a frozen Postgres). */
async function silentServer() {
  const sockets: Socket[] = [];
  const received: Buffer[] = [];
  const server: Server = createServer((s) => { sockets.push(s); s.on("data", (d: Buffer) => received.push(d)); s.on("error", () => {}); });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `postgres://jc:secret@127.0.0.1:${port}/jc`,
    received: () => Buffer.concat(received).toString("latin1"),
    close: () => { for (const s of sockets) s.destroy(); return new Promise<void>((ok) => server.close(() => ok())); },
  };
}

describe("database stall", () => {
  let fake: Awaited<ReturnType<typeof silentServer>>;
  afterEach(async () => { await fake?.close(); });

  it("opening the database gives up after a few seconds instead of waiting forever", async () => {
    fake = await silentServer();
    const started = Date.now();
    const result = await openDb({ databaseUrl: fake.url }).then(() => "opened", (e: Error) => e.message);
    expect(result).not.toBe("opened");
    expect(Date.now() - started).toBeLessThan(9_000);
  }, 15_000);

  it("every connection asks Postgres to stop a statement that runs too long", async () => {
    fake = await silentServer();
    const { openPool } = await import("../src/db/client");
    const pool = openPool(fake.url);
    await pool.query("select 1").catch(() => {});
    await pool.end().catch(() => {});
    // The startup message carries the per-connection settings as name\0value\0 pairs.
    const startup = fake.received();
    expect(startup).toContain("statement_timeout\u000030000\u0000");
    expect(startup).toContain("idle_in_transaction_session_timeout\u000060000\u0000");
  }, 15_000);
});

describe("/health while the database does not answer", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { t = await setup(); });
  afterAll(async () => { vi.restoreAllMocks(); await t.close(); });

  it("answers 503 within a few seconds", async () => {
    const spy = vi.spyOn(t.db, "execute").mockImplementation((() => new Promise(() => {})) as never);
    const started = Date.now();
    const r = await t.app.inject({ method: "GET", url: "/health" });
    spy.mockRestore();
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ ok: false, db: false });
    expect(Date.now() - started).toBeLessThan(4_500);
  }, 15_000);

  it("still answers 200 when the database is fine", async () => {
    const r = await t.app.inject({ method: "GET", url: "/health" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, db: true });
  });
});
