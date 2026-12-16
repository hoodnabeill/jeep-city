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
