/** Attendance (Phase L): manual check-in and check-out per employee per Cairo day, month totals, permission, clearing. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { cairoDay } from "@jc/core";
import { attendance, employees } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
let emp: string;
beforeAll(async () => {
  t = await setup();
  [{ id: emp }] = await t.db.select({ id: employees.id }).from(employees).where(eq(employees.userId, t.engineerId));
});
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "PUT", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const day = cairoDay();

describe("attendance", () => {
  it("keeps engineers out", async () => {
    expect((await call("GET", "/attendance", t.engineerToken)).statusCode).toBe(403);
    expect((await call("PUT", "/attendance", t.engineerToken, { employeeId: emp, day, checkIn: null, checkOut: null, note: "x" })).statusCode).toBe(403);
    expect((await call("GET", "/attendance/month", t.engineerToken)).statusCode).toBe(403);
  });

  it("checks in and out, repeats safely, and counts the month", async () => {
    const checkIn = new Date(`${day}T06:00:00Z`).toISOString(), checkOut = new Date(`${day}T14:30:00Z`).toISOString();
    const body = { employeeId: emp, day, checkIn, checkOut: null };
    expect((await call("PUT", "/attendance", t.adminToken, body)).statusCode).toBe(200);
    const full = { ...body, checkOut };
    expect((await call("PUT", "/attendance", t.adminToken, full)).statusCode).toBe(200);
    expect((await call("PUT", "/attendance", t.adminToken, full)).statusCode).toBe(200);
    expect(await t.db.select().from(attendance).where(eq(attendance.employeeId, emp))).toHaveLength(1);

    const d = (await call("GET", `/attendance?day=${day}`, t.adminToken)).json();
    expect(d.startTime).toBe("09:00");
    const mine = d.employees.find((e: { id: string }) => e.id === emp);
    expect(mine.row).toMatchObject({ checkIn, checkOut, note: null });
    expect(d.employees.filter((e: { row: unknown }) => e.row)).toHaveLength(1);

    const m = (await call("GET", `/attendance/month?month=${day.slice(0, 7)}`, t.adminToken)).json();
    const me = m.employees.find((e: { id: string }) => e.id === emp);
    expect(me).toMatchObject({ daysPresent: 1, totalMinutes: 510 });
    expect(me.days).toEqual([{ day, checkIn, checkOut }]);
  });

  it("refuses checkout before check-in, future days and unknown employees", async () => {
    const a = new Date(`${day}T10:00:00Z`).toISOString(), b = new Date(`${day}T09:00:00Z`).toISOString();
    expect((await call("PUT", "/attendance", t.adminToken, { employeeId: emp, day, checkIn: a, checkOut: b })).statusCode).toBe(400);
    expect((await call("PUT", "/attendance", t.adminToken, { employeeId: emp, day: "2999-01-01", checkIn: a, checkOut: null })).statusCode).toBe(400);
    expect((await call("PUT", "/attendance", t.adminToken, { employeeId: "00000000-0000-7000-8000-000000000001", day, checkIn: a, checkOut: null })).statusCode).toBe(404);
  });

  it("clearing deletes the row", async () => {
    expect((await call("PUT", "/attendance", t.adminToken, { employeeId: emp, day, checkIn: null, checkOut: null })).json()).toMatchObject({ cleared: true });
    expect(await t.db.select().from(attendance)).toHaveLength(0);
    const d = (await call("GET", `/attendance?day=${day}`, t.adminToken)).json();
    expect(d.employees.every((e: { row: unknown }) => e.row === null)).toBe(true);
  });
});
