/**
 * C1 on a real PostgreSQL (PGlite has one connection, so it cannot hold a transaction open while another commits).
 * Runs only with JC_TEST_PG_URL pointing at an empty throwaway database, e.g. a stock postgres container.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { searchKey, uuidv7 } from "@jc/core";
import { openDb, type Db } from "../src/db/client";
import { customers } from "../src/db/schema";
import { currentSeq, pull } from "../src/modules/sync";

const url = process.env.JC_TEST_PG_URL;
const admin = { role: "admin" as const };

describe.skipIf(!url)("pull cursor on a real PostgreSQL (C1)", () => {
  let db: Db, close: () => Promise<void>, held: pg.Client;
  beforeAll(async () => {
    ({ db, close } = await openDb({ databaseUrl: url! }));
    held = new pg.Client({ connectionString: url });
    await held.connect();
  });
  afterAll(async () => { await held?.end(); await close?.(); });

  const customer = (name: string) => ({ id: uuidv7(), name, nameKey: searchKey(name) });

  it("a row committed after a pull by a transaction that was already open is still pulled", async () => {
    const since = await currentSeq(db);
    const slow = customer("عميل معاملة بطيئة");
    await held.query("begin");
    await held.query("insert into customers (id, name, name_key) values ($1, $2, $3)", [slow.id, slow.name, slow.nameKey]);
    // Meanwhile another PC saves a customer, and a device pulls.
    const quick = customer("عميل معاملة سريعة");
    await db.insert(customers).values(quick);
    const first = await pull(db, admin, since);
    expect(first.rows.customers.map((c) => c.id)).not.toContain(slow.id);
    await held.query("commit");
    // The device pulls again from the cursor it was given: the slow transaction's customer arrives.
    const second = await pull(db, admin, first.cursor);
    const got = [...first.rows.customers, ...second.rows.customers].map((c) => c.id);
    expect(got).toContain(slow.id);
    expect(got).toContain(quick.id);
  });

  it("a transaction open alone, with nothing committed after it got its id, is not skipped", async () => {
    // The plainest case (review of C1): no other write moves PostgreSQL's «latest completed» past the open transaction.
    const since = await currentSeq(db);
    const slow = customer("عميل لوحده في معاملة مفتوحة");
    await held.query("begin");
    await held.query("insert into customers (id, name, name_key) values ($1, $2, $3)", [slow.id, slow.name, slow.nameKey]);
    const first = await pull(db, admin, since);
    expect(first.rows.customers.map((c) => c.id)).not.toContain(slow.id);
    expect(first.cursor).toBe(since);
    await held.query("commit");
    const second = await pull(db, admin, first.cursor);
    expect(second.rows.customers.map((c) => c.id)).toContain(slow.id);
  });

  it("many writers at once, a device pulling all the time: every row and every last change arrives", async () => {
    const pool = new pg.Pool({ connectionString: url, max: 12 });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      let cursor = await currentSeq(db);
      const seen = new Map<string, unknown>();
      const want = new Map<string, string>();
      let writing = true;
      const device = (async () => {
        while (writing) {
          const r = await pull(db, admin, cursor);
          for (const c of r.rows.customers) seen.set(c.id as string, c.notes);
          cursor = r.cursor;
          await wait(5);
        }
      })();
      await Promise.all(Array.from({ length: 60 }, async (_, i) => {
        const c = customer(`عميل زحمة ${i}`);
        const conn = await pool.connect();
        try {
          await wait(Math.random() * 30);
          await conn.query("begin");
          await conn.query("insert into customers (id, name, name_key) values ($1, $2, $3)", [c.id, c.name, c.nameKey]);
          want.set(c.id, "أول");
          await conn.query("update customers set notes = 'أول' where id = $1", [c.id]);
          await wait(Math.random() * 60);
          if (i % 3 === 0) {
            await conn.query("update customers set notes = 'تاني' where id = $1", [c.id]);
            want.set(c.id, "تاني");
          }
          await conn.query("commit");
        } finally { conn.release(); }
      }));
      writing = false;
      await device;
      // Everything has committed: a few more pulls bring the device to the latest change.
      for (let n = 0; n < 5; n++) {
        const r = await pull(db, admin, cursor);
        for (const c of r.rows.customers) seen.set(c.id as string, c.notes);
        cursor = r.cursor;
      }
      expect(cursor).toBe(await currentSeq(db));
      const missing = [...want.keys()].filter((id) => !seen.has(id));
      expect(missing).toEqual([]);
      const stale = [...want].filter(([id, notes]) => seen.get(id) !== notes);
      expect(stale).toEqual([]);
    } finally { await pool.end(); }
  }, 30_000);

  it("an update made by a transaction left open is not skipped either", async () => {
    const c = customer("عميل يتعدل ببطء");
    await db.insert(customers).values(c);
    const since = (await pull(db, admin, 0)).cursor;
    await held.query("begin");
    await held.query("update customers set notes = 'اتعدل' where id = $1", [c.id]);
    await db.insert(customers).values(customer("عميل تاني"));
    const first = await pull(db, admin, since);
    await held.query("commit");
    const second = await pull(db, admin, first.cursor);
    expect(second.rows.customers.find((r) => r.id === c.id)?.notes).toBe("اتعدل");
  });

  it("a first download held back by an open transaction says so (the device must not count it as complete)", async () => {
    // A fresh API process (no marks yet), as after a restart.
    const second = await openDb({ databaseUrl: url! });
    try {
      await held.query("begin");
      await held.query("insert into customers (id, name, name_key) values ($1, $2, $3)", Object.values(customer("عميل والسيرفر لسه قايم")));
      await second.db.insert(customers).values(customer("عميل تاني بعد القيام"));
      const r = await pull(second.db, admin, 0);
      expect(r).toMatchObject({ cursor: 0, more: false, held: true });
      await held.query("commit");
      expect(await pull(second.db, admin, 0)).toMatchObject({ held: false, more: false });
    } finally { await second.close(); }
  });

  it("with nothing open the cursor reaches the latest change at once", async () => {
    await db.insert(customers).values(customer("عميل أخير"));
    const r = await pull(db, admin, 0);
    expect(r.cursor).toBe(await currentSeq(db));
    expect(r.more).toBe(false);
    expect(r.held).toBe(false);
  });
});
