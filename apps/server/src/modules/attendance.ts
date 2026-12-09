/**
 * Attendance (الحضور والانصراف), attendance.manage: one row per employee per Cairo day with a check-in, a check-out and a note,
 * typed by hand until the fingerprint machine writes to the same table (`source`). PUT sets absolute values, so a repeat is harmless.
 */
import { and, asc, between, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { cairoDay, uuidv7 } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { attendance, employees } from "../db/schema";
import { AppError, notFound } from "../errors";
import { opt } from "../http";
import { getSetting } from "./settings";

const Day = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "اليوم بالشكل 2026-11-05.");
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "الشهر بالشكل 2026-11.");
const Put = z.object({ employeeId: z.uuid(), day: Day, checkIn: z.iso.datetime().nullable(), checkOut: z.iso.datetime().nullable(), note: opt(300) });

/** "HH:MM" on the Cairo wall clock. */
const cairoHm = (d: Date) => d.toLocaleTimeString("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

export function attendanceRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const manage = [auth, requirePerm("attendance.manage")];
  const staff = () => db.select({ id: employees.id, name: employees.name, job: employees.job }).from(employees)
    .where(and(eq(employees.active, true), isNull(employees.archivedAt))).orderBy(asc(employees.name));
  const startTime = async () => String((await getSetting<string>(db, "attendance.startTime")) ?? "09:00");

  app.get("/attendance", { preHandler: manage }, async (req) => {
    const { day } = z.object({ day: Day.optional() }).parse(req.query);
    const d = day ?? cairoDay();
    const rows = await db.select().from(attendance).where(eq(attendance.day, d));
    const byEmp = new Map(rows.map((r) => [r.employeeId, r]));
    return {
      day: d, startTime: await startTime(),
      employees: (await staff()).map((e) => {
        const r = byEmp.get(e.id);
        return { ...e, row: r ? { id: r.id, checkIn: r.checkIn?.toISOString() ?? null, checkOut: r.checkOut?.toISOString() ?? null, note: r.note } : null };
      }),
    };
  });

  app.put("/attendance", { preHandler: manage }, async (req) => {
    const actor = actorOf(req);
    const b = Put.parse(req.body);
    const checkIn = b.checkIn ? new Date(b.checkIn) : null, checkOut = b.checkOut ? new Date(b.checkOut) : null;
    if (checkIn && checkOut && checkOut < checkIn) throw new AppError(400, "bad_times", "الانصراف لازم يكون بعد الحضور.");
    if (b.day > cairoDay()) throw new AppError(400, "future_day", "مينفعش تسجّل حضور ليوم لسه ماجاش.");
    const note = b.note?.trim() || null;
    const [emp] = await db.select({ id: employees.id }).from(employees).where(and(eq(employees.id, b.employeeId), isNull(employees.archivedAt)));
    if (!emp) throw notFound("الموظف");
    return db.transaction(async (tx) => {
      const [old] = await tx.select().from(attendance).where(and(eq(attendance.employeeId, b.employeeId), eq(attendance.day, b.day)));
      if (!checkIn && !checkOut && !note) {
        if (old) await tx.delete(attendance).where(eq(attendance.id, old.id));
        await audit(tx, actor, "attendance.set", "attendance", old?.id, old ?? null, null);
        return { cleared: true, row: null };
      }
      const vals = { checkIn, checkOut, note };
      const same = old && old.checkIn?.getTime() === checkIn?.getTime() && old.checkOut?.getTime() === checkOut?.getTime() && old.note === note;
      let row = old;
      // A repeat (offline replay, double tap) changes nothing and writes no audit row; two first saves at once meet on the unique index.
      if (!same) {
        [row] = await tx.insert(attendance).values({ id: uuidv7(), employeeId: b.employeeId, day: b.day, source: "manual", createdBy: actor.id, ...vals })
          .onConflictDoUpdate({ target: [attendance.employeeId, attendance.day], set: { ...vals, updatedAt: new Date() } }).returning();
        await audit(tx, actor, "attendance.set", "attendance", row!.id, old ?? null, row);
      }
      row = row!;
      return { cleared: false, row: { id: row.id, checkIn: row.checkIn?.toISOString() ?? null, checkOut: row.checkOut?.toISOString() ?? null, note: row.note } };
    });
  });

  app.get("/attendance/month", { preHandler: manage }, async (req) => {
    const { month } = z.object({ month: Month.optional() }).parse(req.query);
    const m = month ?? cairoDay().slice(0, 7);
    const start = await startTime();
    const rows = await db.select().from(attendance).where(between(attendance.day, `${m}-01`, lastDay(m)));
    return {
      month: m, startTime: start,
      employees: (await staff()).map((e) => {
        const days = rows.filter((r) => r.employeeId === e.id).sort((a, b) => a.day.localeCompare(b.day));
        const present = days.filter((r) => r.checkIn);
        const totalMinutes = days.reduce((n, r) => n + (r.checkIn && r.checkOut ? Math.max(0, Math.round((r.checkOut.getTime() - r.checkIn.getTime()) / 60000)) : 0), 0);
        return {
          ...e, daysPresent: present.length, lateDays: present.filter((r) => cairoHm(r.checkIn!) > start).length, totalMinutes,
          days: days.map((r) => ({ day: r.day, checkIn: r.checkIn?.toISOString() ?? null, checkOut: r.checkOut?.toISOString() ?? null })),
        };
      }),
    };
  });
}
