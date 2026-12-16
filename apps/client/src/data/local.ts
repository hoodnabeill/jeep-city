/**
 * This PC's copy of the shop data (pulled from /sync/pull) and its outbox of writes made while offline (D-28, D-29).
 * Online, screens read the server. Offline, reads come from here, and the counter's writes (receive a car,
 * add or change lines, hand over with a statement) are queued and applied to the local copy at once.
 */
import { jobWithoutPrices, normalizePlate, plateKey, PULL_TABLES, searchKey, USER_PUBLIC_FIELDS, uuidv7, westernDigits, makeRanker } from "@jc/core";
import { kvClear, kvGet, kvSet } from "./store";
import type { CatalogHit, History, Line, LookupHit, WorkOrder, WorkOrderRow } from "./types";

type Row = Record<string, any>;
export type Mirror = Record<string, Row[]>;
/** `tries`: how many pushes the server answered with a 5xx (assumption 12 of phase F). */
export type Mutation = { id: string; method: "POST" | "PATCH" | "PUT" | "DELETE"; path: string; body?: any; createdAt: string; userId: string; label: string; tries?: number };
export type Failed = Mutation & { message: string };

let mirror: Mirror = {};
let cursor = 0;
/** The first full download into this PC has finished. Until then the copy is half filled: it must not answer for the server. */
let caughtUp = false;
export const isCaughtUp = () => caughtUp;
let outbox: Mutation[] = [];
let failed: Failed[] = [];
let block: { from: number; to: number; next: number } | null = null;
let loaded: Promise<void> | null = null;
/** The logged-in user may see bill prices (setPriceScope): a job answered from this copy shows none otherwise. */
let billScope = true;

const listeners = new Set<() => void>();
export const onLocalChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const changed = () => listeners.forEach((f) => f());

export function loadLocal() {
  loaded ??= (async () => {
    mirror = (await kvGet<Mirror>("mirror")) ?? {};
    cursor = (await kvGet<number>("cursor")) ?? 0;
    caughtUp = cursor > 0 && ((await kvGet<boolean>("caughtUp")) ?? true); // copies made before this flag existed were complete
    outbox = (await kvGet<Mutation[]>("outbox")) ?? [];
    failed = (await kvGet<Failed[]>("failed")) ?? [];
    block = (await kvGet<typeof block>("numberBlock")) ?? null;
    changed();
  })();
  return loaded;
}

export const getCursor = () => cursor;
const T = (name: string) => (mirror[name] ??= []);
const keyOf = (name: string, r: Row) => (name === "settings" ? r.key : r.id);

/**
 * The server's database is not the one this PC synced with (demo data, a restore, the Byte import): drop the local copy,
 * cached pages and number reserve, and move unsent writes to the failures list so nothing reaches the wrong data.
 * Returns true when the copy was reset and the pull must start again from 0.
 */
export async function adoptDb(dbId: string | undefined) {
  if (!dbId) return false;
  await loadLocal();
  const known = await kvGet<string>("dbId");
  if (known === dbId) return false;
  const reset = !!known || cursor > 0;
  if (reset) {
    failed = [...failed, ...outbox.map((m) => ({ ...m, message: "تغيّرت قاعدة بيانات الخادم، فلم يُرسل هذا التغيير." }))];
    const scope = await kvGet<boolean>("priceScope"), history = await kvGet<boolean>("historyScope");
    const phoneScope = await kvGet<boolean>("phoneScope"), stockScope = await kvGet<boolean>("stockScope");
    await kvClear();
    mirror = {}; cursor = 0; outbox = []; block = null; caughtUp = false;
    await kvSet("failed", failed);
    if (scope !== undefined) await kvSet("priceScope", scope); // the next price-allowed login must still refetch
    if (history !== undefined) await kvSet("historyScope", history);
    for (const [k, v] of [["phoneScope", phoneScope], ["stockScope", stockScope]] as const) if (v !== undefined) await kvSet(k, v);
  }
  await kvSet("dbId", dbId);
  changed();
  return reset;
}

export async function mergePull(rows: Record<string, Row[]>, nextCursor: number, done = true) {
  for (const [name, list] of Object.entries(rows)) {
    if (name === "paymentMethods" || name === "plateTypes") { mirror[name] = list; continue; }
    const byKey = new Map(T(name).map((r) => [keyOf(name, r), r]));
    for (const r of list) byKey.set(keyOf(name, r), r);
    mirror[name] = [...byKey.values()];
  }
  cursor = nextCursor;
  // A page with more behind it leaves a first download unfinished; a copy that was complete stays complete.
  if (done) caughtUp = true;
  await kvSet("mirror", mirror);
  await kvSet("cursor", cursor);
  await kvSet("caughtUp", caughtUp);
  changed();
}

/**
 * The copy on a shared PC follows who logs in (Phase C, assumption 8): a user without the bill price wipes the selling
 * prices already on disk; the next user allowed to see them pulls everything again from 0 (mergePull upserts).
 * Old prices (phase L): a user with a price limit (`allHistory` false) wipes every statement amount the same way.
 */
export async function setPriceScope(canSee: boolean, allHistory = true, phones = true, stock = true) {
  await loadLocal();
  billScope = canSee;
  const was = await kvGet<boolean>("priceScope"), wasAll = await kvGet<boolean>("historyScope");
  const wasPhones = await kvGet<boolean>("phoneScope"), wasStock = await kvGet<boolean>("stockScope");
  if (!canSee) for (const v of T("itemVariants")) delete v.sellPricePt;
  // Reception only: no customer numbers and no stock stay on the device.
  if (!phones) {
    for (const c of T("customers")) { c.mobile = null; c.whatsapp = null; c.officePhone = null; c.homePhone = null; }
    for (const s of T("statements")) s.buyerMobile = null;
  }
  if (!stock) mirror.stockLevels = [];
  if (!allHistory || !canSee) {
    for (const s of T("statements")) { delete s.amountDuePt; delete s.totals; delete s.discounts; }
    for (const p of T("payments")) { delete p.amountPt; delete p.reference; }
    for (const l of T("docLines")) if (l.statementId || !canSee) delete l.unitPricePt;
    if (!canSee) for (const w of T("workOrders")) delete w.estimatePt;
    if (!canSee) for (const a of T("estimateApprovals")) { delete a.oldPt; delete a.newPt; }
  }
  if (!canSee || !allHistory || !phones || !stock) {
    await kvSet("mirror", mirror);
    changed();
  }
  if ((canSee && was === false) || (allHistory && wasAll === false) || (phones && wasPhones === false) || (stock && wasStock === false)) {
    cursor = 0; caughtUp = false;
    await kvSet("cursor", cursor); await kvSet("caughtUp", false);
  }
  await kvSet("priceScope", canSee);
  await kvSet("historyScope", allHistory);
  await kvSet("phoneScope", phones);
  await kvSet("stockScope", stock);
}

/**
 * The tables (and two field scopes) the logged-in user may keep, as the server sends them with every pull (pullScope, S5).
 * Fewer than the last user: what is now out of scope leaves this device. More: the copy downloads again from 0, as setPriceScope
 * does. The outbox is not touched. Returns true when the pull must start again from 0.
 */
export async function setDataScope(scope: string[] | undefined) {
  if (!scope) return false; // a server from before S5 sends everything
  await loadLocal();
  const was = await kvGet<string[]>("dataScope");
  let wiped = false;
  for (const t of PULL_TABLES) if (!scope.includes(t) && mirror[t]?.length) { mirror[t] = []; wiped = true; }
  if (!scope.includes("customers.internalNotes")) for (const c of T("customers")) if ("internalNotes" in c) { delete c.internalNotes; wiped = true; }
  if (!scope.includes("users.full")) {
    const keep = new Set<string>(USER_PUBLIC_FIELDS);
    for (const u of T("users")) for (const k of Object.keys(u)) if (!keep.has(k)) { delete u[k]; wiped = true; }
  }
  if (wiped) { await kvSet("mirror", mirror); changed(); }
  await kvSet("dataScope", scope);
  // No scope stored yet: the copy came from a server that sent everything, so nothing is missing.
  if (!was || !scope.some((s) => !was.includes(s))) return false;
  cursor = 0; caughtUp = false;
  await kvSet("cursor", cursor); await kvSet("caughtUp", false);
  return true;
}

export const pending = () => outbox;
export const failures = () => failed;
export async function enqueue(m: Mutation) { outbox.push(m); await kvSet("outbox", outbox); changed(); }
/** A change the server failed to save (5xx) this many times goes to the failures, so the ones after it can go on. */
const MAX_TRIES = 20;
export async function settle(done: string[], rejected: { id: string; message: string }[], serverFailed: string[] = []) {
  if (!done.length && !rejected.length && !serverFailed.length) return; // nothing to save: do not write the outbox over another tab's
  for (const m of outbox) {
    if (!serverFailed.includes(m.id)) continue;
    m.tries = (m.tries ?? 0) + 1;
    if (m.tries >= MAX_TRIES) rejected = [...rejected, { id: m.id, message: "الخادم مقدرش يحفظ التغيير ده." }];
  }
  const gone = new Set([...done, ...rejected.map((r) => r.id)]);
  failed.push(...rejected.map((r) => ({ ...outbox.find((m) => m.id === r.id)!, message: r.message })));
  outbox = outbox.filter((m) => !gone.has(m.id));
  await kvSet("outbox", outbox); await kvSet("failed", failed); changed();
}
export async function dismissFailure(id: string) { failed = failed.filter((f) => f.id !== id); await kvSet("failed", failed); changed(); }

/* ---------- Work-order numbers reserved for this PC (D-15) ---------- */
export const blockLeft = () => (block ? block.to - block.next + 1 : 0);
export async function setBlock(from: number, to: number) { block = { from, to, next: from }; await kvSet("numberBlock", block); }
async function takeNumber() {
  if (!block || block.next > block.to) throw new Error("لا يوجد رصيد أرقام أوامر شغل على هذا الجهاز. اتصل بالخادم مرة واحدة ليحجز الجهاز أرقامًا.");
  const n = block.next++;
  await kvSet("numberBlock", block);
  return n;
}

const live = (r: Row) => !r.archivedAt;
export const userName = (id?: string | null) => T("users").find((u) => u.id === id)?.displayName ?? null;
/** Name and unit of a variant on this device, for the waiting list. */
export const variantInfo = (id?: string | null) => {
  const v = T("itemVariants").find((x) => x.id === id), it = v && T("items").find((x) => x.id === v.itemId);
  return it ? { name: it.nameAr as string, unit: it.unit as string } : null;
};
const techName = (id?: string | null) => T("technicians").find((t) => t.id === id)?.name ?? null;

function vehicleRow(v: Row) {
  return { id: v.id, plateType: v.plateType ?? "private", plateLetters: v.plateLetters, plateDigits: v.plateDigits, chassis: v.chassis, make: v.make, model: v.model, variant: v.variant, year: v.year };
}

function woRow(w: Row): WorkOrderRow {
  const v = T("vehicles").find((x) => x.id === w.vehicleId);
  const c = T("customers").find((x) => x.id === w.customerId);
  return {
    id: w.id, number: w.number, type: w.type, status: w.status, enteredAt: w.enteredAt, expectedAt: w.expectedAt, complaint: w.complaint, engineerNotes: w.engineerNotes,
    engineerId: w.receptionUserId, engineer: userName(w.receptionUserId), customer: { id: w.customerId, name: c?.name ?? "" }, vehicle: v ? vehicleRow(v) : null,
  };
}

export function buildWorkOrder(id: string): WorkOrder | null {
  const w = T("workOrders").find((x) => x.id === id);
  if (!w) return null;
  const v = T("vehicles").find((x) => x.id === w.vehicleId) ?? null;
  const c = T("customers").find((x) => x.id === w.customerId);
  const st = T("statements").find((s) => s.workOrderId === id && s.status === "final");
  const prev = T("odometerReadings").filter((o) => o.vehicleId === w.vehicleId && o.workOrderId !== id).sort((a, b) => String(b.readAt).localeCompare(String(a.readAt)))[0];
  // Old prices (phase L): a limited user's copy has no statement amounts, so a closed job shows none.
  // A user who may not see bill prices sees none on any job, as online (no estimate, no approved amounts, no line prices).
  const off = !billScope || (!!st && !("amountDuePt" in st) && w.status !== "open" && w.status !== "ready");
  const wo: WorkOrder = {
    ...(w as WorkOrder), ...woRow(w), vehicle: v as WorkOrder["vehicle"],
    customer: { id: w.customerId, name: c?.name ?? "", mobile: c?.mobile ?? null, whatsapp: c?.whatsapp ?? null, internalNotes: c?.internalNotes ?? null },
    technicians: (w.technicianIds ?? []).map((t: string) => ({ id: t, name: techName(t) ?? "" })),
    marks: T("intakeMarks").filter((m) => m.workOrderId === id) as WorkOrder["marks"],
    approvals: T("estimateApprovals").filter((a) => a.workOrderId === id) as WorkOrder["approvals"],
    statement: st ? { id: st.id, number: st.number } : null,
    previousOdometer: prev ? { km: prev.km, at: prev.readAt } : null,
    editable: w.status === "open" || w.status === "ready",
    lines: T("docLines").filter((l) => l.workOrderId === id && live(l)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map((l) => ({ ...(l as Line), technician: techName(l.technicianId) })), // a hidden job's lines carry no unitPricePt here
  };
  return off ? jobWithoutPrices(wo) : wo;
}

function catalog(q: string, kind?: string | null): CatalogHit[] {
  const text = q.trim(), key = searchKey(text);
  if (!key) return [];
  const items = new Map(T("items").filter((i) => live(i) && i.active).map((i) => [i.id, i]));
  return T("itemVariants").filter((v) => live(v) && v.active && items.has(v.itemId)).map((v) => ({ v, i: items.get(v.itemId)! }))
    .filter(({ i }) => (kind === "labor" ? i.type === "labor" : kind === "parts" ? i.type !== "labor" : true))
    .filter(({ i, v }) => String(i.nameKey).includes(key) || String(i.code).toLowerCase().includes(text.toLowerCase()) || v.barcode === text || String(i.nameEn ?? "").toLowerCase().includes(text.toLowerCase()))
    .slice(0, 20)
    .map(({ i, v }) => ({
      variantId: v.id, itemId: i.id, code: i.code, name: i.nameAr, nameEn: i.nameEn, type: i.type, isService: !!i.isService, unit: i.unit, location: i.location, grade: v.grade,
      sellPricePt: v.sellPricePt, trackStock: i.trackStock, qtyMilli: T("stockLevels").find((s) => s.variantId === v.id)?.qtyMilli ?? 0, minQtyMilli: v.minQtyMilli, barcode: v.barcode,
    }));
}

function lookup(q: string): LookupHit[] {
  const text = westernDigits(q).trim(), key = searchKey(text);
  if (key.length < 2) return [];
  const customers = new Map(T("customers").map((c) => [c.id, c]));
  const rankOf = makeRanker(text);
  // Rank below 7 = plate, chassis or owner name matched; the phone number is the one match the rank leaves out.
  return T("vehicles").filter(live).map((v) => {
    const c = customers.get(v.customerId);
    return { v, c, rank: rankOf({ plateLetters: String(v.plateLetters ?? ""), plateDigits: String(v.plateDigits ?? ""), chassis: String(v.chassis ?? "") }, String(c?.nameKey ?? "")) };
  }).filter(({ c, rank }) => rank < 7 || String(c?.mobile ?? "").replace(/\D/g, "").includes(key))
    .sort((a, b) => a.rank - b.rank).slice(0, 30).map(({ v }) => {
    const c = customers.get(v.customerId);
    return { vehicle: v as LookupHit["vehicle"], customer: { id: v.customerId, name: c?.name ?? "", mobile: c?.mobile ?? null, whatsapp: c?.whatsapp ?? null } };
  });
}

/** Answer a GET from the local copy, or undefined when this PC has nothing to show. */
export function localGet(path: string): unknown {
  const [p, qs] = path.split("?");
  const q = new URLSearchParams(qs ?? "");
  let m: RegExpMatchArray | null;
  if (p === "/technicians") return T("technicians").filter(live);
  if (p === "/payment-methods") return mirror.paymentMethods;
  if (p === "/plate-types") return mirror.plateTypes;
  if (p === "/users") return T("users").filter((u) => live(u) && u.active).map((u) => ({ id: u.id, displayName: u.displayName, role: u.role, username: u.username, active: u.active }));
  if (p === "/settings") return Object.fromEntries(T("settings").map((s) => [s.key, s.value]));
  if (p === "/packages") return T("servicePackages").filter(live).map((s) => ({ ...s, lines: T("packageLines").filter((l) => l.packageId === s.id) }));
  if (p === "/catalog") return catalog(q.get("q") ?? "", q.get("kind"));
  if (p === "/lookup") return lookup(q.get("q") ?? "");
  if (p === "/work-orders") {
    const s = q.get("status");
    return T("workOrders").filter((w) => !w.archivedAt).filter((w) => !s || (s === "in_shop" ? ["open", "ready"].includes(w.status) : w.status === s))
      .sort((a, b) => String(b.enteredAt).localeCompare(String(a.enteredAt))).slice(0, Number(q.get("limit") ?? 200)).map(woRow);
  }
  if ((m = p.match(/^\/work-orders\/([0-9a-f-]{36})$/))) return buildWorkOrder(m[1]) ?? undefined;
  if ((m = p.match(/^\/vehicles\/([0-9a-f-]{36})\/history$/))) {
    const v = T("vehicles").find((x) => x.id === m![1]);
    if (!v) return undefined;
    const h: History = {
      vehicle: v as History["vehicle"],
      odometer: T("odometerReadings").filter((o) => o.vehicleId === v.id).sort((a, b) => String(b.readAt).localeCompare(String(a.readAt))).map((o) => ({ km: o.km, at: o.readAt, workOrderId: o.workOrderId, overrideReason: o.overrideReason })),
      visits: T("workOrders").filter((w) => w.vehicleId === v.id && !w.archivedAt).sort((a, b) => String(b.enteredAt).localeCompare(String(a.enteredAt))).map((w) => {
        const st = T("statements").find((s) => s.workOrderId === w.id && s.status === "final");
        return {
          workOrder: { id: w.id, number: w.number, type: w.type, status: w.status, enteredAt: w.enteredAt, odometerIn: w.odometerIn, complaint: w.complaint, engineer: userName(w.receptionUserId) },
          lines: T("docLines").filter((l) => l.workOrderId === w.id && live(l)).map((l) => ({ name: l.name, category: l.category })),
          statement: st ? { id: st.id, number: st.number, amountDuePt: st.amountDuePt ?? null, status: st.status, exitAt: st.exitAt, ...("amountDuePt" in st ? {} : { pricesHidden: true }) } : null,
        };
      }),
    };
    return h;
  }
  if (p === "/dashboard") {
    const inShop = T("workOrders").filter((w) => ["open", "ready"].includes(w.status));
    const minOf = new Map(T("itemVariants").map((v) => [v.id, v.minQtyMilli]));
    return { carsInShop: inShop.length, readyForPickup: inShop.filter((w) => w.status === "ready").length, myOpen: 0, lowStock: T("stockLevels").filter((s) => (minOf.get(s.variantId) ?? 0) > 0 && s.qtyMilli <= minOf.get(s.variantId)).length };
  }
  return undefined;
}

const ID = "[0-9a-f-]{36}";
const QUEUEABLE: [RegExp, string][] = [
  [/^POST \/customers$/, "عميل جديد"],
  [/^POST \/vehicles$/, "سيارة جديدة"],
  [/^POST \/work-orders$/, "فتح أمر شغل"],
  [/^PATCH \/work-orders\/[0-9a-f-]{36}$/, "تعديل أمر شغل"],
  [/^POST \/work-orders\/[0-9a-f-]{36}\/lines$/, "إضافة بند"],
  [/^PATCH \/work-orders\/[0-9a-f-]{36}\/lines\/[0-9a-f-]{36}$/, "تعديل بند"],
  [/^DELETE \/work-orders\/[0-9a-f-]{36}\/lines\/[0-9a-f-]{36}$/, "حذف بند"],
  [/^POST \/statements$/, "حفظ بيان"],
  [/^PUT \/attendance$/, "حضور وانصراف"],
  // Phase F: inventory and money writes (each money and stock create carries its form id, so a repeat is applied once).
  [new RegExp(`^PUT /stock-counts/${ID}/lines$`), "إدخال جرد"],
  [new RegExp(`^POST /stock-counts/${ID}/scan$`), "إدخال جرد"],
  [/^POST \/purchases$/, "فاتورة مشتريات"],
  [/^POST \/purchase-returns$/, "مرتجع مشتريات"],
  [/^POST \/stock\/adjust$/, "تسوية رصيد"],
  [/^POST \/items$/, "صنف جديد"],
  [new RegExp(`^PATCH /items/${ID}$`), "تعديل صنف"],
  [new RegExp(`^POST /customers/${ID}/payments$`), "دفعة عميل"],
  [new RegExp(`^POST /suppliers/${ID}/payments$`), "دفعة مورد"],
  [new RegExp(`^POST /suppliers/${ID}/old-invoices$`), "فاتورة مورد قديمة"],
  [/^POST \/cash\/movements$/, "حركة خزنة"],
  [/^POST \/expenses$/, "مصروف"],
  [/^POST \/staff\/entries$/, "حركة موظف"],
  [/^POST \/staff\/salaries$/, "قبض مرتب"],
  [new RegExp(`^PATCH /users/${ID}$`), "تغيير اسم مستخدم"],
];
/** The queue label, or undefined for a write that needs the server. A user change queues only as a rename (the server replays nothing else). */
export const queueLabel = (method: string, path: string, body?: unknown) => {
  if (method === "PATCH" && path.startsWith("/users/") && Object.keys(body ?? {}).join() !== "displayName") return undefined;
  return QUEUEABLE.find(([r]) => r.test(`${method} ${path}`))?.[1];
};
/** A refusal made on this device that the screen handles like the server's (pick_grade, not_found). */
const refuse = (status: number, code: string, message: string, details?: unknown) => Object.assign(new Error(message), { status, code, details });

/** Add to this device's stock copy (purchase +, return −, adjustment ±). The next pull replaces it with the server's number. */
function addStock(variantId: string, qtyMilli: number) {
  const lvl = T("stockLevels").find((s) => s.variantId === variantId);
  if (lvl) lvl.qtyMilli += qtyMilli; // only existing rows: a made-up row would survive the next pull (it merges by id)
}

/** Put a counted number on a count sheet, adding the line from the device's items if needed. Null when the device does not know the item. */
function patchCountLine(sheet: { lines: Row[] }, variantId: string, countedQtyMilli: number) {
  let line = sheet.lines.find((l) => l.variantId === variantId);
  if (!line) {
    const v = T("itemVariants").find((x) => x.id === variantId), it = v && T("items").find((x) => x.id === v.itemId);
    if (!v || !it) return null;
    line = { variantId, itemId: it.id, code: it.code, name: it.nameAr, unit: it.unit, location: it.location ?? null, grade: v.grade ?? null, barcode: v.barcode ?? null, inScope: false,
      systemQtyMilli: T("stockLevels").find((s) => s.variantId === variantId)?.qtyMilli ?? 0, countedQtyMilli: null, diffMilli: null };
    sheet.lines.push(line);
  }
  line.countedQtyMilli = countedQtyMilli;
  line.diffMilli = countedQtyMilli - line.systemQtyMilli;
  delete line.diffValuePt; // the value needs the server's cost: shown after sync
  return line;
}

/** A count sheet (from the server or the cache) with this device's waiting numbers laid over it, oldest first, until the queue is sent. */
export function withWaitingCounts<T>(path: string, sheet: T): T {
  const s = sheet as { status?: string; lines?: Row[] } | undefined;
  if (!/^\/stock-counts\/[0-9a-f-]{36}$/.test(path) || s?.status !== "open" || !Array.isArray(s.lines)) return sheet;
  for (const m of outbox) if (m.method === "PUT" && m.path === `${path}/lines`) patchCountLine(s as { lines: Row[] }, m.body.variantId, m.body.countedQtyMilli);
  return sheet;
}

/**
 * The device key of a cached page for the user logged in now (api.ts: pages are filed under their owner), or null when this
 * page is not kept for them.
 */
export type PageKey = (path: string) => string | null;

/** Patch the cached count sheet (the last one loaded online) with a typed number. */
async function setCountLine(pageKey: PageKey, countId: string, variantId: string, countedQtyMilli: number) {
  const key = pageKey(`/stock-counts/${countId}`);
  const sheet = key ? await kvGet<{ status: string; lines: Row[] }>(key) : undefined;
  if (!key || !sheet) throw new Error("افتح الجرد ده مرة والنت شغال، علشان الجهاز يحفظ نسخة منه.");
  if (sheet.status !== "open") throw new Error("الجرد ده اتقفل.");
  const line = patchCountLine(sheet, variantId, countedQtyMilli);
  if (!line) throw refuse(404, "not_found", "الصنف غير موجود في النسخة المحلية على هذا الجهاز.");
  await kvSet(key, sheet);
  return line;
}

/** An offline scan: resolve the code like the server (barcode, then item code; several grades ask for the grade). */
function scanVariant(code: string) {
  const byBarcode = T("itemVariants").find((v) => live(v) && v.barcode === code);
  if (byBarcode) return byBarcode.id as string;
  const it = T("items").find((i) => live(i) && i.code === code);
  const vs = it ? T("itemVariants").filter((v) => v.itemId === it.id && live(v)) : [];
  if (vs.length > 1) throw refuse(409, "pick_grade", "الصنف ده ليه أكتر من جودة: اختاره من البحث أو امسح ملصق الجودة نفسها.",
    { item: { id: it!.id, code: it!.code, nameAr: it!.nameAr, variants: vs.map((v) => ({ id: v.id, grade: v.grade ?? null, active: v.active !== false })) } });
  if (!vs.length) throw refuse(404, "not_found", `مفيش صنف بالكود ده: ${code}`);
  return vs[0].id as string;
}

/** Apply an offline write to the local copy and return what the server would have answered (marked queued). */
export async function localWrite(method: string, path: string, body: any, userId: string, pageKey: PageKey): Promise<{ body: any; result: any; method?: "PUT"; path?: string }> {
  const now = new Date().toISOString();
  body = body && typeof body === "object" ? { ...body } : body;
  let m: RegExpMatchArray | null;
  if (method === "POST" && (path === "/customers" || path === "/vehicles")) {
    body.id ??= uuidv7();
    if (path === "/customers") T("customers").push({ ...body, nameKey: searchKey(body.name ?? ""), createdAt: now });
    else {
      const type = (mirror.plateTypes ?? []).find((t) => t.id === (body.plateType ?? "private"));
      const p = body.plateDigits ? normalizePlate({ letters: body.plateLetters, digits: body.plateDigits }, { digitsOnly: !!type?.digitsOnly }) : null;
      T("vehicles").push({ ...body, plateType: body.plateType ?? "private", plateLetters: p?.letters || null, plateDigits: p?.digits ?? null, plateKey: p ? plateKey(p) : null, createdAt: now });
    }
    await kvSet("mirror", mirror); changed();
    return { body, result: { id: body.id, queued: true } };
  }
  if (method === "POST" && path === "/work-orders") {
    body.id ??= uuidv7();
    body.number ??= await takeNumber();
    const v = T("vehicles").find((x) => x.id === body.vehicleId);
    const prev = T("odometerReadings").filter((o) => o.vehicleId === body.vehicleId).reduce((a, o) => Math.max(a, o.km), -1);
    T("workOrders").push({ ...body, customerId: v?.customerId, status: "open", type: body.type ?? "repair", receptionUserId: body.receptionUserId ?? userId, enteredAt: now, technicianIds: body.technicianIds ?? [], createdAt: now });
    T("odometerReadings").push({ id: uuidv7(), vehicleId: body.vehicleId, km: body.odometerIn, readAt: now, workOrderId: body.id });
    for (const mk of body.marks ?? []) T("intakeMarks").push({ id: uuidv7(), workOrderId: body.id, ...mk });
    await kvSet("mirror", mirror); changed();
    return { body, result: { id: body.id, number: body.number, previousKm: prev >= 0 ? prev : null, differenceKm: prev >= 0 ? body.odometerIn - prev : null, queued: true } };
  }
  if ((m = path.match(/^\/work-orders\/([0-9a-f-]{36})$/)) && method === "PATCH") {
    const w = T("workOrders").find((x) => x.id === m![1]);
    if (w) Object.assign(w, body, body.technicianIds ? { technicianIds: body.technicianIds } : {});
    await kvSet("mirror", mirror); changed();
    return { body, result: buildWorkOrder(m[1]) };
  }
  if ((m = path.match(/^\/work-orders\/([0-9a-f-]{36})\/lines$/)) && method === "POST") {
    body.id ??= uuidv7();
    if (!body.variantId && body.name) { // free line (typed name and price), or «قطعة العميل» (price 0, as the server saves it)
      const cust = !!body.customerSupplied;
      T("docLines").push({ id: body.id, workOrderId: m[1], category: cust ? "part" : body.category, itemId: null, variantId: null, code: null, name: body.name, grade: null, unit: null, qtyMilli: body.qtyMilli, unitPricePt: cust ? 0 : body.unitPricePt, customerSupplied: cust, technicianId: body.technicianId ?? null, finishedAt: null, createdAt: now });
      await kvSet("mirror", mirror); changed();
      return { body, result: { lineId: body.id, lowStock: false, queued: true } };
    }
    const v = T("itemVariants").find((x) => x.id === body.variantId);
    const it = v && T("items").find((x) => x.id === v.itemId);
    if (!v || !it) throw new Error("الصنف غير موجود في النسخة المحلية على هذا الجهاز.");
    if (v.sellPricePt == null) throw new Error("سعر الصنف مش موجود في نسخة الجهاز.");
    T("docLines").push({ id: body.id, workOrderId: m[1], category: it.isService && it.type === "labor" ? "service" : it.type, itemId: it.id, variantId: v.id, code: it.code, name: it.nameAr, grade: v.grade, unit: it.unit, qtyMilli: body.qtyMilli, unitPricePt: v.sellPricePt, technicianId: body.technicianId ?? null, finishedAt: null, createdAt: now });
    const lvl = T("stockLevels").find((s) => s.variantId === v.id);
    if (lvl && it.trackStock) lvl.qtyMilli -= body.qtyMilli;
    await kvSet("mirror", mirror); changed();
    return { body, result: { lineId: body.id, lowStock: false, queued: true } };
  }
  if ((m = path.match(/^\/work-orders\/([0-9a-f-]{36})\/lines\/([0-9a-f-]{36})$/))) {
    const l = T("docLines").find((x) => x.id === m![2]);
    if (l && method === "DELETE") l.archivedAt = now;
    if (l && method === "PATCH") Object.assign(l, body);
    await kvSet("mirror", mirror); changed();
    return { body, result: buildWorkOrder(m[1]) };
  }
  if (method === "POST" && path === "/statements") {
    body.id ??= uuidv7();
    const w = T("workOrders").find((x) => x.id === body.workOrderId);
    if (w) w.status = "delivered";
    await kvSet("mirror", mirror); changed();
    return { body, result: { id: body.id, number: null, queued: true } };
  }
  if ((m = path.match(/^\/stock-counts\/([0-9a-f-]{36})\/(lines|scan)$/))) {
    // Offline a scan adds to the number this device shows and is sent as a typed number: the last write wins (phase F, assumption 7).
    let countedQtyMilli = body.countedQtyMilli;
    if (m[2] === "scan") {
      const variantId = body.code ? scanVariant(String(body.code).trim()) : body.variantId;
      // The number shown: this device's newest waiting number for the item, else the cached sheet (a refetch may not have it yet).
      const waiting = [...outbox].reverse().find((x) => x.method === "PUT" && x.path === `/stock-counts/${m![1]}/lines` && x.body?.variantId === variantId);
      const sheetKey = pageKey(`/stock-counts/${m[1]}`);
      const sheet = sheetKey ? await kvGet<{ lines: Row[] }>(sheetKey) : undefined;
      const shown = waiting?.body.countedQtyMilli ?? sheet?.lines.find((l) => l.variantId === variantId)?.countedQtyMilli ?? 0;
      countedQtyMilli = Math.max(0, shown + (body.delta ?? 1) * 1000);
      body = { variantId, countedQtyMilli };
    }
    const line = await setCountLine(pageKey, m[1], body.variantId, countedQtyMilli);
    changed();
    return { body, method: "PUT", path: `/stock-counts/${m[1]}/lines`, result: { variantId: line.variantId, countedQtyMilli, systemQtyMilli: line.systemQtyMilli, queued: true } };
  }
  if (method === "POST" && (path === "/purchases" || path === "/purchase-returns" || path === "/stock/adjust")) {
    body.id ??= uuidv7();
    if (path === "/stock/adjust") addStock(body.variantId, body.qtyMilli);
    else for (const l of body.lines ?? []) addStock(l.variantId, path === "/purchases" ? l.qtyMilli : -l.qtyMilli);
    await kvSet("mirror", mirror); changed();
    return { body, result: { id: body.id, number: null, queued: true } };
  }
  if (path === "/items" || (m = path.match(/^\/items\/([0-9a-f-]{36})$/))) {
    const create = path === "/items";
    if (create) body.id ??= uuidv7();
    const id = create ? body.id : m![1];
    let it = T("items").find((x) => x.id === id);
    const { variants, ...fields } = body;
    if (!it) { it = { trackStock: body.type !== "labor", active: true, createdAt: now, ...fields, id } as Row; T("items").push(it); } else Object.assign(it, fields);
    it.nameKey = searchKey(`${it.nameAr ?? ""} ${it.nameEn ?? ""}`);
    for (const v of variants ?? []) {
      v.id ??= uuidv7(); // the same id on the server, so the next pull updates this row instead of adding a second one
      const { openingQtyMilli, openingCostPt, ...vf } = v;
      const row = T("itemVariants").find((x) => x.id === v.id);
      if (row) Object.assign(row, vf); else T("itemVariants").push({ active: true, ...vf, itemId: id, createdAt: now });
    }
    await kvSet("mirror", mirror); changed();
    return { body, result: { id, queued: true } };
  }
  if ((m = path.match(/^\/users\/([0-9a-f-]{36})$/))) {
    const u = T("users").find((x) => x.id === m![1]);
    if (u) u.displayName = body.displayName;
    await kvSet("mirror", mirror); changed();
    return { body, result: { id: m[1], queued: true } };
  }
  if (method === "POST" && queueLabel(method, path)) {
    // Money writes: nothing on this device holds their totals. Balances, the drawer and the salary sheet update after sync.
    body.id ??= uuidv7();
    return { body, result: { id: body.id, netPt: body.netPt, queued: true } };
  }
  throw new Error("هذا التغيير يحتاج اتصالًا بالخادم.");
}
