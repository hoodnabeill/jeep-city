import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { count, eq, ne, sql } from "drizzle-orm";
import { WALK_IN_CUSTOMER_ID } from "@jc/core";
import { describe, expect, it } from "vitest";
import { bootstrap, createUser } from "../src/bootstrap";
import { openDb } from "../src/db/client";
import { customers, employees, itemVariants, items, settings, statements, stockLevels, stockMovements, technicians, users, workOrders } from "../src/db/schema";
import { importByte } from "../src/import/byte";
import { stockIn } from "./helpers";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

describe("Byte import (IMPORT_REPLACE_HISTORY)", () => {
  it("replaces the history and keeps users, employees and technician links", async () => {
    const { db, close } = await openDb({});
    try {
      await bootstrap(db);
      const first = await importByte(db, fixture("byte-small"), { password: "import-pass-123" });
      expect(first).toMatchObject({ customers: 2, workOrders: 2, statements: 2, items: 2 });

      const userId = await createUser(db, { username: "tester", displayName: "مستخدم تجربة", role: "engineer", password: "tester-pass-123" });
      const [tech] = await db.select().from(technicians).where(eq(technicians.name, "فني تجربة"));
      // New users and technicians each get an employee file (0012 trigger): merge them into one file linked to both.
      await db.delete(employees).where(eq(employees.technicianId, tech.id));
      const [{ id: employeeId }] = await db.update(employees).set({ technicianId: tech.id }).where(eq(employees.userId, userId)).returning({ id: employees.id });
      const [variant] = await db.select({ id: itemVariants.id }).from(itemVariants).innerJoin(items, eq(items.id, itemVariants.itemId)).where(eq(items.code, "TP-2"));
      await stockIn(db, variant.id, 5, 60000);
      const dbIdBefore = (await db.select().from(settings).where(eq(settings.key, "system.dbId")))[0].value;

      await importByte(db, fixture("byte-bigger"), { replace: true });

      expect((await db.select().from(users).where(eq(users.id, userId))).length).toBe(1);
      const [emp] = await db.select().from(employees).where(eq(employees.id, employeeId));
      expect(emp.technicianId).toBe(tech.id);
      expect((await db.select().from(technicians).where(eq(technicians.id, tech.id))).length).toBe(1);

      expect((await db.select({ n: count() }).from(stockLevels))[0].n).toBe(0);
      expect((await db.select({ n: count() }).from(stockMovements))[0].n).toBe(0);
      expect((await db.select({ n: count() }).from(customers).where(ne(customers.id, WALK_IN_CUSTOMER_ID)))[0].n).toBe(3); // the hidden counter customer stays
      expect((await db.select({ number: workOrders.number }).from(workOrders).orderBy(workOrders.number)).map((w) => w.number)).toEqual([9001, 9002, 9003, 9004]);
      expect((await db.select({ number: statements.number }).from(statements).orderBy(statements.number)).map((s) => s.number)).toEqual([9001, 9002, 9003, 9004]);

      const triggers = rows<{ tgname: string; tgenabled: string }>(await db.execute(sql`select tgname, tgenabled from pg_trigger where tgname like '%append_only'`));
      expect(triggers.length).toBeGreaterThan(0);
      expect(triggers.filter((t) => t.tgenabled !== "O")).toEqual([]);

      const dbIdAfter = (await db.select().from(settings).where(eq(settings.key, "system.dbId")))[0].value;
      expect(dbIdAfter).not.toBe(dbIdBefore);

      // Work order 9003 was entered 2026-01-15 00:30 Cairo (2026-01-14 22:30 UTC): the statement carries the Cairo day.
      const [late] = await db.select().from(statements).where(eq(statements.number, 9003));
      expect(late.statementDate).toBe("2026-01-15");

      // Migration 0015 repairs Byte statements saved with the UTC day.
      await db.update(statements).set({ statementDate: "2026-01-14" }).where(eq(statements.id, late.id));
      await db.execute(sql.raw(readFileSync(fileURLToPath(new URL("../drizzle/0015_byte_statement_cairo_date.sql", import.meta.url)), "utf8")));
      expect((await db.select().from(statements).where(eq(statements.id, late.id)))[0].statementDate).toBe("2026-01-15");
    } finally {
      await close();
    }
  });

  it("refuses a second import into a database that has customers", async () => {
    const { db, close } = await openDb({});
    try {
      await importByte(db, fixture("byte-small"), { password: "import-pass-123" });
      await expect(importByte(db, fixture("byte-small"), { password: "import-pass-123" })).rejects.toThrow("already has customers");
      await expect(importByte(db, fixture("byte-small"), {})).rejects.toThrow("IMPORT_ADMIN_PASSWORD");
    } finally {
      await close();
    }
  });
});
