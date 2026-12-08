import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { searchKey, uuidv7 } from "@jc/core";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { employees, expenseCategories, items, paymentMethods, settings, technicians, workOrderTechnicians } from "../src/db/schema";
import { makeWorkOrder, setup } from "./helpers";

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const OUTSIDE = ["شغل برا / خراطة", "أوبر ومواصلات", "أكل", "أخرى"];
/** The hand-written part of 0017 (after the generated ALTERs), one statement per breakpoint. */
const custom = (() => {
  const parts = readFileSync(fileURLToPath(new URL("../drizzle/0017_phase_k.sql", import.meta.url)), "utf8").split("--> statement-breakpoint");
  return parts.slice(parts.findIndex((p) => p.includes("Phase K custom SQL"))).map((p) => p.trim()).filter(Boolean);
})();
const runCustom = async (db: Awaited<ReturnType<typeof setup>>["db"]) => { for (const s of custom) await db.execute(sql.raw(s)); };

describe("migration 0017 phase K", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { t = await setup(); });
  afterAll(async () => { await t.close(); });

  it("adds the new columns with null or false for rows written the old way", async () => {
    const { id: woId } = await makeWorkOrder(t.db, t.adminId);
    const [cat] = await t.db.select().from(expenseCategories).limit(1);
    const emp = (await t.db.select().from(employees).where(eq(employees.userId, t.adminId)))[0];
    const exp = uuidv7(), line = uuidv7(), entry = uuidv7();
    // Old body shapes: only the columns that existed before 0017.
    await t.db.execute(sql.raw(`insert into expenses (id, category_id, amount_pt, spent_at, from_cash) values ('${exp}', '${cat.id}', 1500, now(), true)`));
    await t.db.execute(sql.raw(`insert into doc_lines (id, work_order_id, category, name, qty_milli, unit_price_pt) values ('${line}', '${woId}', 'part', 'فلتر', 1000, 2500)`));
    await t.db.execute(sql.raw(`insert into staff_entries (id, employee_id, kind, amount_pt, at, from_cash) values ('${entry}', '${emp.id}', 'advance', 10000, now(), true)`));
    const [e] = rows<Record<string, unknown>>(await t.db.execute(sql.raw(`select work_order_id, supplier, payment_method_id, bill_line_id, from_cash from expenses where id = '${exp}'`)));
    expect(e).toEqual({ work_order_id: null, supplier: null, payment_method_id: null, bill_line_id: null, from_cash: true });
    const [l] = rows<Record<string, unknown>>(await t.db.execute(sql.raw(`select customer_supplied, unit_price_pt from doc_lines where id = '${line}'`)));
    expect(l.customer_supplied).toBe(false);
    const [s] = rows<Record<string, unknown>>(await t.db.execute(sql.raw(`select approved_by, payment_method_id, amount_pt from staff_entries where id = '${entry}'`)));
    expect(s).toMatchObject({ approved_by: null, payment_method_id: null });
    const [i] = rows<Record<string, unknown>>(await t.db.execute(sql.raw(`select column_default, is_nullable from information_schema.columns where table_name = 'items' and column_name = 'is_service'`)));
    expect(i).toEqual({ column_default: "false", is_nullable: "NO" });
    const [c] = rows<Record<string, unknown>>(await t.db.execute(sql.raw(`select column_default, is_nullable from information_schema.columns where table_name = 'expense_categories' and column_name = 'outside'`)));
    expect(c).toEqual({ column_default: "false", is_nullable: "NO" });
    // The enum value exists once the migration has committed.
    const labels = rows<{ enumlabel: string }>(await t.db.execute(sql`select enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'line_category'`)).map((r) => r.enumlabel);
    expect(labels).toContain("service");
  });

  it("seeds bank_transfer and the outside categories once, marks washing labor as a service, backfills technicians", async () => {
    // Data as an older build left it.
    const keepTech = uuidv7();
    await t.db.insert(technicians).values({ id: keepTech, name: "فني قديم" });
    const { id: woId } = await makeWorkOrder(t.db, t.adminId);
    await t.db.insert(workOrderTechnicians).values({ workOrderId: woId, technicianId: keepTech });
    const mk = async (name: string, job: string | null, extra: Partial<typeof employees.$inferInsert> = {}) => {
      const id = uuidv7();
      await t.db.insert(employees).values({ id, name, job, phone: "0100", ...extra });
      return id;
    };
    const mech = await mk("سيد الميكانيكي", "فني ميكانيكا");
    const elec = await mk("عادل", "كهربائي عربيات");
    const clerk = await mk("منى", "محاسبة");
    const gone = await mk("قديم", "فني", { archivedAt: new Date() });
    const off = await mk("موقوف", "سمكري", { active: false });
    const item = async (name: string, type: "labor" | "part") => {
      const id = uuidv7();
      await t.db.insert(items).values({ id, code: id.slice(-8), nameAr: name, nameKey: searchKey(name), type, unit: "عملية" });
      return id;
    };
    const wash = await item("غسيل موتور", "labor"), oilChange = await item("تغيير زيت", "labor"), soap = await item("شامبو غسيل", "part");
    await t.db.insert(settings).values({ key: "discounts.categories", value: ["labor", "part"] }).onConflictDoUpdate({ target: settings.key, set: { value: ["labor", "part"] } });
    await t.db.delete(paymentMethods).where(eq(paymentMethods.id, "bank_transfer"));
    const techsBefore = (await t.db.select().from(technicians)).length;
    const empsBefore = (await t.db.select().from(employees)).length;

    await runCustom(t.db);
    await runCustom(t.db); // a second run adds nothing

    expect((await t.db.select().from(paymentMethods).where(eq(paymentMethods.id, "bank_transfer")))).toMatchObject([{ label: "تحويل بنكي", needsReference: true, isCredit: false, isCash: false, sort: 6 }]);
    for (const name of OUTSIDE) {
      expect((await t.db.select().from(expenseCategories).where(and(eq(expenseCategories.name, name), eq(expenseCategories.outside, true)))).length).toBe(1);
    }
    const svc = async (id: string) => (await t.db.select().from(items).where(eq(items.id, id)))[0].isService;
    expect([await svc(wash), await svc(oilChange), await svc(soap)]).toEqual([true, false, false]);
    expect((await t.db.select().from(settings).where(eq(settings.key, "discounts.categories")))[0].value).toEqual(["labor", "part", "service"]);

    const emp = async (id: string) => (await t.db.select().from(employees).where(eq(employees.id, id)))[0];
    for (const id of [mech, elec]) {
      const e = await emp(id);
      expect(e.technicianId).not.toBeNull();
      const [tech] = await t.db.select().from(technicians).where(eq(technicians.id, e.technicianId!));
      expect(tech).toMatchObject({ name: e.name, phone: "0100", active: true });
    }
    for (const id of [clerk, gone, off]) expect((await emp(id)).technicianId).toBeNull();
    // Two new technicians, no new employee file (the trigger's duplicate is removed), users untouched.
    expect((await t.db.select().from(technicians)).length).toBe(techsBefore + 2);
    expect((await t.db.select().from(employees)).length).toBe(empsBefore);
    expect((await t.db.select().from(employees).where(eq(employees.userId, t.engineerId)))[0].technicianId).toBeNull();
    expect(await t.db.select().from(workOrderTechnicians).where(eq(workOrderTechnicians.workOrderId, woId))).toEqual([{ workOrderId: woId, technicianId: keepTech }]);
  });
});
