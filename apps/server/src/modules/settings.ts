/** Shop settings: the first-run defaults, one reader that falls back to them, and the writers. */
import { eq } from "drizzle-orm";
import { DEFAULT_CAR_MAKES, DEFAULT_CAR_MODELS } from "@jc/core";
import { audit, type Actor } from "../audit";
import type { Db } from "../db/client";
import { settings } from "../db/schema";

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  "shop.nameAr": "جيب سيتي – الطنطاوي يو إس إيه",
  "shop.nameEn": "Jeep City – El Tantawy USA",
  "shop.address": "الرحاب، السوق الشرقي، القاهرة الجديدة",
  "shop.phones": [],
  "print.ack": "تم استلام السيارة بحالة جيدة و تم عمل الأصلاحات المطلوبة",
  "print.jobCardTerms": "",
  "discounts.categories": ["labor", "part", "service"],
  "vat": { enabled: false, rateBp: {} },
  "session.idleMinutes": 15,
  "display.digits": "latn",
  "workshop.longStayDays": 3,
  "alerts.debtDays": 30,
  // The shop opens at this Cairo time; a check-in after it is late (attendance).
  "attendance.startTime": "09:00",
  // Condition report (4c): the checks a new report starts with.
  "condition.checklist": [
    { system: "المحرك", item: "تهريب زيت" },
    { system: "المحرك", item: "مستوى الزيت" },
    { system: "المحرك", item: "سيور المحرك" },
    { system: "المحرك", item: "قواعد المحرك" },
    { system: "الفرامل", item: "تيل أمامي" },
    { system: "الفرامل", item: "تيل خلفي" },
    { system: "الفرامل", item: "طنابير" },
    { system: "الفرامل", item: "زيت الفرامل" },
    { system: "العفشة", item: "مساعدين أمامي" },
    { system: "العفشة", item: "مساعدين خلفي" },
    { system: "العفشة", item: "جلب المقصات" },
    { system: "العفشة", item: "بلي العجل" },
    { system: "التوجيه", item: "علبة الدريكسيون" },
    { system: "التوجيه", item: "أطراف الدريكسيون" },
    { system: "الإطارات", item: "حالة الإطارات" },
    { system: "الإطارات", item: "الاستبن" },
    { system: "السوائل", item: "مياه الرادياتير" },
    { system: "السوائل", item: "زيت الفتيس" },
    { system: "السوائل", item: "زيت الباور" },
    { system: "البطارية", item: "البطارية" },
    { system: "الكهرباء", item: "الإضاءة الخارجية" },
    { system: "الكهرباء", item: "الإضاءة الداخلية" },
    { system: "الكهرباء", item: "المساحات" },
    { system: "التكييف", item: "كفاءة التكييف" },
    { system: "التكييف", item: "فلتر التكييف" },
    { system: "الجسم والدهان", item: "السقف" },
    { system: "الجسم والدهان", item: "الكابوت" },
    { system: "الجسم والدهان", item: "الرفارف الأمامية" },
    { system: "الجسم والدهان", item: "الأبواب" },
    { system: "الجسم والدهان", item: "الرفارف الخلفية" },
    { system: "الجسم والدهان", item: "الشنطة" },
    { system: "الجسم والدهان", item: "الزجاج" },
    { system: "العداد والأوراق", item: "الكيلومتر مطابق" },
    { system: "العداد والأوراق", item: "رقم الشاسيه مطابق" },
  ],
  // Car makes in the new-car forms; anyone who adds cars can add one (POST /vehicles/makes).
  "vehicles.makes": DEFAULT_CAR_MAKES,
  // Car models per make; POST /vehicles/models adds one.
  "vehicles.models": DEFAULT_CAR_MODELS,
  "share.days": 30,
  // Public address of the server for QR status links (the VPS, Phase 6). Empty = this PC's own address.
  "share.baseUrl": "",
  // One-click WhatsApp texts (wa.me). Placeholders: {الاسم} {السيارة} {رقم_الأمر} {الموعد}
  "whatsapp.templates": [
    { id: "received", label: "تم استلام السيارة", text: "أهلًا {الاسم}، استلمنا {السيارة} في Jeep City. رقم أمر الشغل {رقم_الأمر}. هنبلغك أول ما نخلص الكشف." },
    { id: "estimate", label: "التكلفة محتاجة موافقة", text: "أهلًا {الاسم}، تكلفة إصلاح {السيارة} زادت عن التقدير. ممكن تتواصل معانا للموافقة؟" },
    { id: "ready", label: "السيارة جاهزة للاستلام", text: "أهلًا {الاسم}، {السيارة} جاهزة للاستلام من Jeep City الرحاب." },
    { id: "thanks", label: "شكرًا لزيارتك", text: "شكرًا {الاسم} لزيارتك Jeep City. نتمنى لك طريق آمن." },
    { id: "reminder", label: "تذكير بالصيانة", text: "أهلًا {الاسم}، ميعاد الصيانة القادمة لـ {السيارة} {الموعد}. احجز معانا في Jeep City الرحاب." },
  ],
};

export async function getSetting<T = unknown>(db: Db, key: string): Promise<T> {
  const [r] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  return (r?.value ?? DEFAULT_SETTINGS[key]) as T;
}

/** Save one setting and audit the change (prev → next). */
export async function putSetting(db: Db, actor: Actor, key: string, next: unknown, prev: unknown) {
  await db.insert(settings).values({ key, value: next ?? null, updatedBy: actor.id })
    .onConflictDoUpdate({ target: settings.key, set: { value: next ?? null, updatedAt: new Date(), updatedBy: actor.id } });
  await audit(db, actor, "settings.update", "setting", key, prev ?? null, next);
}

/**
 * Read-modify-write of one setting (a list someone adds to): in one transaction with the row locked, so two devices
 * adding at the same moment both land (H14). `change` gets the current value and returns the new one, or undefined
 * to leave it as it is. Returns the value after the change.
 */
export async function updateSetting<T>(db: Db, actor: Actor, key: string, change: (current: T) => T | undefined): Promise<T> {
  return db.transaction(async (tx) => {
    // The row to lock (bootstrap writes every default; this only covers a key that was never written).
    await tx.insert(settings).values({ key, value: DEFAULT_SETTINGS[key] ?? null }).onConflictDoNothing();
    const [r] = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).for("update");
    const current = (r?.value ?? DEFAULT_SETTINGS[key]) as T;
    const next = change(current);
    if (next === undefined) return current;
    await putSetting(tx, actor, key, next, current);
    return next;
  });
}
