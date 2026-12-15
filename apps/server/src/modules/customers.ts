/** Customers, their vehicles, the car file (history, odometer), customer ledger and debt collection. */
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { can, deniedMessage, seesPhones, egyptMobile, normalizePlate, parsePlate, plateKey, searchKey, uuidv7, westernDigits, lookupRank, WALK_IN_CUSTOMER_ID } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { askPaymentConfirm, checkReceiver } from "./confirm";
import {
  customerLedger, customers, docLines, odometerReadings, paymentMethods, payments, plateTypes, reminders, salesReturns, settings, statements, users, vehicles, workOrders,
} from "../db/schema";
import { AppError, notFound } from "../errors";
import { customerBalancePt } from "./ledger";
import { hiddenStatements } from "./prices";
import { once } from "./repeat";
import { getSetting } from "./settings";
import { insertCash } from "./cash";
import { Id, opt, ptIn } from "../http";

const CustomerIn = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2, "اكتب اسم العميل.").max(120),
  mobile: opt(30), officePhone: opt(30), homePhone: opt(30), whatsapp: opt(30),
  governorate: opt(40), address: opt(200), occupation: opt(60), notes: opt(1000), internalNotes: opt(1000),
  openingBalancePt: ptIn.optional(),
  /** The person saw "this mobile belongs to X" and still wants a separate customer. */
  allowDuplicate: z.boolean().optional(),
});
const VehicleIn = z.object({
  id: z.uuid().optional(),
  customerId: z.uuid(),
  plateType: z.string().max(32).optional(),
  plateLetters: z.string().max(12).nullable().optional(),
  plateDigits: z.string().max(12).nullable().optional(),
  chassis: z.string().trim().toUpperCase().max(17).nullable().optional(),
  licenseNo: opt(30), make: opt(40), model: opt(60), variant: opt(40), year: z.number().int().min(1950).max(2100).nullable().optional(),
  engineSize: opt(20), engineNo: opt(40), modelNo: opt(40), color: opt(30), warrantyEnd: opt(10), notes: opt(1000),
  /** The person saw "this plate is on X's car" and still wants another car with it. */
  allowDuplicate: z.boolean().optional(),
});

/** One stored form for every mobile: 01xxxxxxxxx, Arabic digits and spaces gone. Anything else is refused (landlines go in officePhone). */
export function cleanMobile(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!raw.trim()) return null;
  const intl = egyptMobile(raw);
  if (!intl) throw new AppError(422, "bad_mobile", "رقم الموبايل غير صحيح. اكتب رقم موبايل مصري زي 01001234567، والأرضي يتكتب في «تليفون المكتب».");
  return "0" + intl.slice(2);
}
const cleanPhone = (raw: string | null | undefined) => (raw ? westernDigits(raw).replace(/[^\d+]/g, "") || null : raw);

function checkPhones(c: z.infer<typeof CustomerIn>) {
  const wa = c.whatsapp ?? c.mobile;
  if (c.whatsapp && !egyptMobile(c.whatsapp)) throw new AppError(422, "bad_whatsapp", "رقم الواتساب غير صحيح. اكتب رقم موبايل مصري مثل 01001234567.");
  return wa && egyptMobile(wa) ? egyptMobile(wa) : null;
}

/** Structured plate (D-69): type + letters + digits, sent together. No digits = no plate yet. */
async function plateFields(db: Db, v: { plateType?: string; plateLetters?: string | null; plateDigits?: string | null }) {
  if (v.plateType === undefined && v.plateLetters === undefined && v.plateDigits === undefined) return {};
  const [type] = await db.select().from(plateTypes).where(eq(plateTypes.id, v.plateType ?? "private"));
  if (!type) throw new AppError(422, "bad_plate_type", "نوع اللوحة غير موجود. اختر نوعًا من القائمة.");
  if (!v.plateDigits?.trim() && !v.plateLetters?.trim()) return { plateType: type.id, plateLetters: null, plateDigits: null, plateKey: null };
  try {
    const p = normalizePlate({ letters: v.plateLetters, digits: v.plateDigits }, { digitsOnly: type.digitsOnly });
    return { plateType: type.id, plateLetters: p.letters || null, plateDigits: p.digits, plateKey: plateKey(p) };
  } catch {
    throw new AppError(422, "bad_plate", type.digitsOnly
      ? "لوحة هذا النوع أرقام فقط، مثل: 123 - 45."
      : "رقم اللوحة غير صحيح. اكتب حتى 3 حروف عربية ثم الأرقام، مثل: ل ف و 281.");
  }
}

/**
 * Free-text lookup across customers and their cars: name, phone, plate (any order), chassis (any part).
 * `phones` false (no customer.viewPhone): the number is not searched, or typing digits one by one would rebuild a hidden number.
 */
export async function lookup(db: Db, q: string, phones = true) {
  const text = westernDigits(q).trim();
  const key = searchKey(text);
  if (key.length < 2) return [];
  const plate = parsePlate(text);
  const vMatch = await db.select({ v: vehicles, c: customers }).from(vehicles).innerJoin(customers, eq(customers.id, vehicles.customerId))
    .where(and(isNull(vehicles.archivedAt), or(
      ilike(vehicles.chassis, `%${text.toUpperCase()}%`),
      text.length >= 8 ? sql`length(${vehicles.chassis}) >= 5 and ${text.toUpperCase()} like '%' || upper(${vehicles.chassis})` : undefined,
      plate?.letters ? ilike(vehicles.plateKey, `%${searchKey(plate.letters)}%${plate.digits}%`) : undefined,
      plate && !plate.letters && plate.digits ? ilike(vehicles.plateDigits, `%${plate.digits}%`) : undefined,
      ilike(customers.nameKey, `%${key}%`), phones ? ilike(customers.mobile, `%${key}%`) : undefined,
    )))
    // Exact plate numbers first so they survive the cap, then the shared ranking decides the order.
    .orderBy(sql`case when ${vehicles.plateDigits} = ${plate?.digits ?? ""} then 0 else 1 end`, desc(vehicles.updatedAt)).limit(300);
  return vMatch
    .map((r) => ({ ...r, rank: lookupRank(text, r.v, r.c.nameKey ?? "") }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 30)
    .map(({ v, c }) => ({ vehicle: v, customer: { id: c.id, name: c.name, mobile: c.mobile, whatsapp: c.whatsapp } }));
}

export function customerRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const manage = [auth, requirePerm("customer.manage")];

  app.get("/customers", { preHandler: manage }, async (req) => {
    const q = z.object({ q: z.string().max(80).optional(), debt: z.string().optional(), limit: z.coerce.number().int().min(1).max(20000).default(300) }).parse(req.query);
    const key = q.q ? searchKey(q.q) : "";
    const showBal = can(actorOf(req), "customer.viewBalance");
    const owing = sql`${customers.id} in (select ${customerLedger.customerId} from ${customerLedger} group by ${customerLedger.customerId} having sum(${customerLedger.amountPt}) > 0)`;
    // A customer is also found by any of their cars: plate (letters and/or number) or chassis.
    const plate = q.q ? parsePlate(westernDigits(q.q)) : null;
    const platePattern = plate?.letters ? `%${searchKey(plate.letters)}%${plate.digits}%` : plate?.digits ? `%${plate.digits}%` : null;
    const byCar = key ? sql`exists (select 1 from ${vehicles} v where v.customer_id = ${customers.id} and v.archived_at is null and (${platePattern ? sql`v.plate_key ilike ${platePattern} or ` : sql``}upper(v.chassis) like ${"%" + westernDigits(q.q!).trim().toUpperCase() + "%"}))` : undefined;
    const where = and(isNull(customers.archivedAt), key ? or(ilike(customers.nameKey, `%${key}%`), seesPhones(actorOf(req)) ? ilike(customers.mobile, `%${key}%`) : undefined, byCar) : undefined, q.debt && showBal ? owing : undefined);
    // Most recent visit first; customers never seen in the shop go last. One grouped pass over work orders, not one lookup per customer.
    const lv = db.select({ customerId: workOrders.customerId, last: sql<Date>`max(${workOrders.enteredAt})`.as("last_visit") }).from(workOrders).groupBy(workOrders.customerId).as("lv");
    const list = (await db.select({ c: customers }).from(customers).leftJoin(lv, eq(lv.customerId, customers.id)).where(where).orderBy(sql`${lv.last} desc nulls last`, desc(customers.createdAt)).limit(q.limit)).map((r) => r.c);
    const [{ total }] = await db.select({ total: count() }).from(customers).where(where);
    const ids = list.map((c) => c.id);
    const cars = ids.length ? await db.select().from(vehicles).where(and(inArray(vehicles.customerId, ids), isNull(vehicles.archivedAt))) : [];
    const bal = ids.length ? await db.select({ id: customerLedger.customerId, b: sql<string>`sum(${customerLedger.amountPt})` }).from(customerLedger).where(inArray(customerLedger.customerId, ids)).groupBy(customerLedger.customerId) : [];
    const out = list.map((c) => {
      const { openingBalancePt: _o, ...pub } = c;
      const balance = Number(bal.find((b) => b.id === c.id)?.b ?? 0);
      // Engineers see that a debt exists, not the amount (D-23).
      return { ...(showBal ? c : pub), vehicles: cars.filter((v) => v.customerId === c.id), ...(showBal ? { balancePt: balance } : { hasDebt: balance > 0 }) };
    });
    return { rows: out, total };
  });

  app.get("/lookup", { preHandler: manage }, async (req) => lookup(db, z.object({ q: z.string().max(80) }).parse(req.query).q, seesPhones(actorOf(req))));

  app.get("/customers/:id", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const [c] = await db.select().from(customers).where(eq(customers.id, id));
    if (!c) throw notFound("العميل");
    const cars = await db.select().from(vehicles).where(and(eq(vehicles.customerId, id), isNull(vehicles.archivedAt)));
    const balancePt = await customerBalancePt(db, id);
    // Engineers see that a debt exists, not the amount or history (D-23).
    return can(actorOf(req), "customer.viewBalance") ? { ...c, vehicles: cars, balancePt } : { ...c, openingBalancePt: undefined, vehicles: cars, hasDebt: balancePt > 0 };
  });

  app.post("/customers", { preHandler: manage }, async (req, reply) => {
    const { allowDuplicate, ...parsed } = CustomerIn.parse(req.body);
    const c = { ...parsed, mobile: cleanMobile(parsed.mobile), officePhone: cleanPhone(parsed.officePhone), homePhone: cleanPhone(parsed.homePhone) };
    const actor = actorOf(req);
    if (c.openingBalancePt && !can(actor, "customer.viewBalance")) throw new AppError(403, "forbidden", "الرصيد الافتتاحي من صلاحية الإدارة.");
    const wa = checkPhones(c);
    const id = c.id ?? uuidv7();
    await once(db, actor, customers, c.id, async (tx) => {
      if (c.mobile && !allowDuplicate) {
        const [dup] = await tx.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.mobile, c.mobile), isNull(customers.archivedAt)));
        // Without customer.viewPhone the answer names no one: typing a number must not tell whose it is.
        if (dup && !seesPhones(actor)) throw new AppError(409, "mobile_exists", "الموبايل ده مسجل لعميل تاني. دوّر عليه بالاسم أو برقم العربية.");
        if (dup) throw new AppError(409, "mobile_exists", `الموبايل ده مسجل للعميل «${dup.name}».`, { customerId: dup.id, name: dup.name });
      }
      await tx.insert(customers).values({ ...c, id, whatsapp: wa ?? c.whatsapp ?? null, nameKey: searchKey(c.name), openingBalancePt: c.openingBalancePt ?? 0, createdBy: actor.id, deviceId: actor.deviceId ?? null });
      if (c.openingBalancePt) await tx.insert(customerLedger).values({ id: uuidv7(), customerId: id, amountPt: c.openingBalancePt, kind: "opening", createdBy: actor.id });
    }, () => undefined);
    reply.status(201);
    return { id };
  });

  app.patch("/customers/:id", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const { allowDuplicate: _a, ...input } = CustomerIn.partial().omit({ openingBalancePt: true }).parse(req.body);
    // Someone who cannot see the numbers cannot change them either (an empty field must not wipe a number).
    const parsed = seesPhones(actorOf(req)) ? input : { ...input, mobile: undefined, whatsapp: undefined, officePhone: undefined, homePhone: undefined };
    const c = { ...parsed, ...(parsed.mobile !== undefined ? { mobile: cleanMobile(parsed.mobile) } : {}), ...(parsed.officePhone !== undefined ? { officePhone: cleanPhone(parsed.officePhone) } : {}), ...(parsed.homePhone !== undefined ? { homePhone: cleanPhone(parsed.homePhone) } : {}) };
    const [old] = await db.select().from(customers).where(eq(customers.id, id));
    if (!old) throw notFound("العميل");
    const wa = c.whatsapp ? checkPhones({ ...c, name: old.name }) : undefined;
    await db.update(customers).set({ ...c, ...(wa ? { whatsapp: wa } : {}), ...(c.name ? { nameKey: searchKey(c.name) } : {}), updatedAt: new Date() }).where(eq(customers.id, id));
    await audit(db, actorOf(req), "customer.update", "customer", id, old, c);
    return { id };
  });

  /* Add a make to the new-car list. Reception adds cars, so this needs customer.manage, not settings.manage. */
  app.post("/vehicles/makes", { preHandler: manage }, async (req) => {
    const name = z.object({ name: z.string().trim().min(1).max(40) }).parse(req.body).name.replace(/\s+/g, " ");
    const list = await getSetting<string[]>(db, "vehicles.makes");
    if (list.some((m) => m.toLowerCase() === name.toLowerCase())) return list;
    const next = [...list, name];
    await db.insert(settings).values({ key: "vehicles.makes", value: next, updatedBy: actorOf(req).id })
      .onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date(), updatedBy: actorOf(req).id } });
    await audit(db, actorOf(req), "settings.update", "setting", "vehicles.makes", list, next);
    return next;
  });

  /* Add a model under a make (case ignored, no duplicates); same permission as makes. */
  app.post("/vehicles/models", { preHandler: manage }, async (req) => {
    const b = z.object({ make: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(60) }).parse(req.body);
    const make = b.make.replace(/\s+/g, " "), name = b.name.replace(/\s+/g, " ");
    const map = await getSetting<Record<string, string[]>>(db, "vehicles.models");
    const key = Object.keys(map).find((k) => k.toLowerCase() === make.toLowerCase()) ?? make;
    const list = map[key] ?? [];
    if (list.some((m) => m.toLowerCase() === name.toLowerCase())) return map;
    const next = { ...map, [key]: [...list, name] };
    await db.insert(settings).values({ key: "vehicles.models", value: next, updatedBy: actorOf(req).id })
      .onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date(), updatedBy: actorOf(req).id } });
    await audit(db, actorOf(req), "settings.update", "setting", "vehicles.models", map, next);
    return next;
  });

  app.post("/vehicles", { preHandler: manage }, async (req, reply) => {
    const { allowDuplicate, ...v } = VehicleIn.parse(req.body);
    const id = v.id ?? uuidv7();
    const actor = actorOf(req);
    await once(db, actor, vehicles, v.id, async (tx) => {
      const plate = await plateFields(tx, { plateType: v.plateType, plateLetters: v.plateLetters, plateDigits: v.plateDigits });
      if (plate.plateKey && !allowDuplicate) {
        const [dup] = await tx.select({ id: vehicles.id, customerId: vehicles.customerId, name: customers.name }).from(vehicles).innerJoin(customers, eq(customers.id, vehicles.customerId))
          .where(and(eq(vehicles.plateKey, plate.plateKey), isNull(vehicles.archivedAt)));
        if (dup) throw new AppError(409, "plate_exists", `اللوحة دي مسجلة على عربية العميل «${dup.name}».`, { vehicleId: dup.id, customerId: dup.customerId, name: dup.name });
      }
      if (v.chassis) {
        const [dup] = await tx.select({ id: vehicles.id }).from(vehicles).where(and(eq(vehicles.chassis, v.chassis), isNull(vehicles.archivedAt)));
        if (dup) throw new AppError(409, "chassis_exists", "رقم الشاسيه مسجل لسيارة أخرى. ابحث عنها وافتح ملفها.", { vehicleId: dup.id });
      }
      const { plateType, plateLetters, plateDigits, ...rest } = v;
      await tx.insert(vehicles).values({ ...rest, ...(await plateFields(tx, { plateType, plateLetters, plateDigits })), id, createdBy: actor.id, deviceId: actor.deviceId ?? null });
    }, () => undefined);
    reply.status(201);
    return { id };
  });

  /**
   * Merge two files of the same person (Admin). Everything of `fromId` moves to :id: cars, jobs, invoices, returns,
   * reminders. The ledger is append-only, so the balance moves as a pair of rows (merge_out / merge_in). Blank contact
   * fields are filled from the other file, which is then archived, never deleted.
   */
  app.post("/customers/:id/merge", { preHandler: [auth, requirePerm("customer.viewBalance")] }, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ fromId: z.uuid(), reason: z.string().trim().min(3, "اكتب سبب الدمج.").max(300) }).parse(req.body);
    const actor = actorOf(req);
    if (!can(actor, "customer.manage")) throw new AppError(403, "forbidden", deniedMessage("customer.manage"));
    if (b.fromId === id) throw new AppError(422, "same_customer", "اختار عميل تاني غير العميل ده.");
    if (b.fromId === WALK_IN_CUSTOMER_ID || id === WALK_IN_CUSTOMER_ID) throw new AppError(422, "walk_in", "عميل الكاونتر ما ينفعش يتدمج.");
    return db.transaction(async (tx) => {
      const rows = await tx.select().from(customers).where(inArray(customers.id, [id, b.fromId])).for("update");
      const into = rows.find((r) => r.id === id), from = rows.find((r) => r.id === b.fromId);
      if (!into || into.archivedAt || !from || from.archivedAt) throw notFound("العميل");
      const now = new Date();
      const moved = {
        vehicles: (await tx.update(vehicles).set({ customerId: id, updatedAt: now }).where(eq(vehicles.customerId, from.id)).returning({ id: vehicles.id })).length,
        workOrders: (await tx.update(workOrders).set({ customerId: id, updatedAt: now }).where(eq(workOrders.customerId, from.id)).returning({ id: workOrders.id })).length,
        statements: (await tx.update(statements).set({ customerId: id, updatedAt: now }).where(eq(statements.customerId, from.id)).returning({ id: statements.id })).length,
        salesReturns: (await tx.update(salesReturns).set({ customerId: id, updatedAt: now }).where(eq(salesReturns.customerId, from.id)).returning({ id: salesReturns.id })).length,
        reminders: (await tx.update(reminders).set({ customerId: id, updatedAt: now }).where(eq(reminders.customerId, from.id)).returning({ id: reminders.id })).length,
      };
      const balancePt = await customerBalancePt(tx, from.id);
      if (balancePt) {
        await tx.insert(customerLedger).values([
          { id: uuidv7(), customerId: from.id, amountPt: -balancePt, kind: "merge_out", refType: "customer", refId: id, createdBy: actor.id },
          { id: uuidv7(), customerId: id, amountPt: balancePt, kind: "merge_in", refType: "customer", refId: from.id, createdBy: actor.id },
        ]);
      }
      const fill = <K extends keyof typeof into>(k: K) => (into[k] == null || into[k] === "" ? from[k] : into[k]);
      await tx.update(customers).set({
        mobile: fill("mobile"), whatsapp: fill("whatsapp"), officePhone: fill("officePhone"), homePhone: fill("homePhone"),
        governorate: fill("governorate"), address: fill("address"), occupation: fill("occupation"),
        notes: [into.notes, from.notes].filter(Boolean).join("\n") || null, updatedAt: now,
      }).where(eq(customers.id, id));
      await tx.update(customers).set({ archivedAt: now, updatedAt: now }).where(eq(customers.id, from.id));
      await audit(tx, actor, "customer.merge", "customer", id, { from: { id: from.id, name: from.name, mobile: from.mobile } }, { reason: b.reason, moved, balancePt });
      return { id, moved, balancePt };
    });
  });

  /** Edit a car. A new customerId moves the car to another owner (sold); past invoices stay on the old owner's account. */
  app.patch("/vehicles/:id", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const { allowDuplicate: _a, ...v } = VehicleIn.partial().parse(req.body);
    const actor = actorOf(req);
    await db.transaction(async (tx) => {
      const [old] = await tx.select().from(vehicles).where(eq(vehicles.id, id)).for("update");
      if (!old) throw notFound("السيارة");
      if (v.chassis && v.chassis !== old.chassis) {
        const [dup] = await tx.select({ id: vehicles.id }).from(vehicles).where(and(eq(vehicles.chassis, v.chassis), isNull(vehicles.archivedAt), ne(vehicles.id, id)));
        if (dup) throw new AppError(409, "chassis_exists", "رقم الشاسيه مسجل لسيارة أخرى. ابحث عنها وافتح ملفها.", { vehicleId: dup.id });
      }
      const transfer = v.customerId !== undefined && v.customerId !== old.customerId;
      if (transfer) {
        const [to] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, v.customerId!));
        if (!to) throw notFound("العميل");
        const [open] = await tx.select({ number: workOrders.number }).from(workOrders).where(and(eq(workOrders.vehicleId, id), inArray(workOrders.status, ["open", "ready"]), isNull(workOrders.archivedAt)));
        if (open) throw new AppError(409, "car_in_shop", `السيارة عليها أمر شغل مفتوح رقم ${open.number}. سلّمه الأول وبعدين انقلها.`);
      }
      const { plateType, plateLetters, plateDigits, ...rest } = v;
      await tx.update(vehicles).set({ ...rest, ...(await plateFields(tx, { plateType, plateLetters, plateDigits })), updatedAt: new Date() }).where(eq(vehicles.id, id));
      await audit(tx, actor, transfer ? "vehicle.transfer" : "vehicle.update", "vehicle", id, old, v);
    });
    return { id };
  });

  /** Car file: every visit with odometer, lines, statement; newest first. */
  app.get("/vehicles/:id/history", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const [v] = await db.select().from(vehicles).where(eq(vehicles.id, id));
    if (!v) throw notFound("السيارة");
    const wos = await db.select({ wo: workOrders, engineer: users.displayName }).from(workOrders).leftJoin(users, eq(users.id, workOrders.receptionUserId))
      .where(and(eq(workOrders.vehicleId, id), isNull(workOrders.archivedAt))).orderBy(desc(workOrders.enteredAt));
    const woIds = wos.map((w) => w.wo.id);
    const lines = woIds.length ? await db.select({ workOrderId: docLines.workOrderId, name: docLines.name, category: docLines.category }).from(docLines).where(and(inArray(docLines.workOrderId, woIds), isNull(docLines.archivedAt))) : [];
    const sts = woIds.length ? await db.select({ id: statements.id, number: statements.number, workOrderId: statements.workOrderId, amountDuePt: statements.amountDuePt, status: statements.status, exitAt: statements.exitAt, vehicleId: statements.vehicleId, customerId: statements.customerId, statementDate: statements.statementDate }).from(statements).where(inArray(statements.workOrderId, woIds)) : [];
    const hidden = await hiddenStatements(db, actorOf(req), sts);
    const odo = await db.select().from(odometerReadings).where(eq(odometerReadings.vehicleId, id)).orderBy(desc(odometerReadings.readAt));
    return {
      vehicle: v,
      odometer: odo.map((o) => ({ km: o.km, at: o.readAt, workOrderId: o.workOrderId, overrideReason: o.overrideReason })),
      visits: wos.map(({ wo, engineer }) => ({
        workOrder: { id: wo.id, number: wo.number, type: wo.type, status: wo.status, enteredAt: wo.enteredAt, odometerIn: wo.odometerIn, complaint: wo.complaint, engineer },
        lines: lines.filter((l) => l.workOrderId === wo.id).map((l) => ({ name: l.name, category: l.category })),
        statement: ((s) => s && ({ id: s.id, number: s.number, workOrderId: s.workOrderId, status: s.status, exitAt: s.exitAt, ...(hidden.has(s.id) ? { amountDuePt: null, pricesHidden: true } : { amountDuePt: s.amountDuePt }) }))(sts.find((s) => s.workOrderId === wo.id && s.status === "final")) ?? null,
      })),
    };
  });

  /* Customer ledger and debt collection (Admin) */
  app.get("/customers/:id/ledger", { preHandler: [auth, requirePerm("customer.viewBalance")] }, async (req) => {
    const { id } = Id.parse(req.params);
    const rows = await db.select().from(customerLedger).where(eq(customerLedger.customerId, id)).orderBy(asc(customerLedger.createdAt));
    let bal = 0;
    return rows.map((r) => ({ at: r.createdAt, kind: r.kind, refType: r.refType, refId: r.refId, amountPt: r.amountPt, balancePt: (bal += r.amountPt) }));
  });

  app.post("/customers/:id/payments", { preHandler: [auth, requirePerm("payment.collectDebt")] }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const p = z.object({ id: z.uuid().optional(), methodId: z.string(), amountPt: ptIn.positive(), reference: z.string().trim().max(64).optional(), receiverId: z.uuid().optional() }).parse(req.body);
    const actor = actorOf(req);
    const r = await once(db, actor, payments, p.id, async (tx) => {
      const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, p.methodId));
      if (!m || !m.active || m.isCredit) throw new AppError(422, "bad_method", "اختر طريقة دفع فعلية (كاش، فيزا، تحويل).");
      if (m.needsReference && !p.reference) throw new AppError(422, "reference_required", `اكتب رقم المرجع لدفعة ${m.label}.`);
      if (p.receiverId && m.isCash) throw new AppError(422, "bad_receiver", "المستلم بيتحدد لدفعة إنستاباي أو تحويل بس.");
      if (p.receiverId) await checkReceiver(tx, p.receiverId);
      // Lock the customer row so two collectors at once cannot both pass the balance check.
      await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, id)).for("update");
      const balance = await customerBalancePt(tx, id);
      if (p.amountPt > balance) throw new AppError(422, "over_payment", "المبلغ أكبر من مديونية العميل.", { balancePt: balance });
      const pid = p.id ?? uuidv7();
      await tx.insert(payments).values({ id: pid, customerId: id, methodId: m.id, amountPt: p.amountPt, reference: p.reference ?? null, kind: "debt_settlement", paidAt: new Date(), createdBy: actor.id, deviceId: actor.deviceId ?? null });
      await tx.insert(customerLedger).values({ id: uuidv7(), customerId: id, amountPt: -p.amountPt, kind: "debt_payment", refType: "payment", refId: pid, createdBy: actor.id });
      if (m.isCash) await insertCash(tx, { id: uuidv7(), amountPt: p.amountPt, kind: "debt_payment", refType: "payment", refId: pid, createdBy: actor.id });
      if (p.receiverId) await askPaymentConfirm(tx, actor, { paymentId: pid, receiverId: p.receiverId, amountPt: p.amountPt, methodLabel: m.label, statementId: null, customerId: id });
      await audit(tx, actor, "payment.debt", "customer", id, { balancePt: balance }, { amountPt: p.amountPt, methodId: m.id });
      return { id: pid, balancePt: balance - p.amountPt };
    }, async (row, tx) => ({ id: row.id, balancePt: await customerBalancePt(tx, row.customerId) }));
    reply.status(r.repeat ? 200 : 201);
    return r.body;
  });
}
