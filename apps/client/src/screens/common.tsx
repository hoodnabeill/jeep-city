import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, Eraser, MessageCircle, Phone, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { Avatar, Badge, Button, Field, Input, Plate, Select, useFmt, useToast } from "@jc/ui";
import { DEFAULT_CAR_MAKES, DEFAULT_CAR_MODELS, normalizePlate, PLATE_LETTERS, unusualPlateLetters, westernDigits, whatsappLink } from "@jc/core";
import { copyText, daysIn, Link, since } from "../lib";
import { usePlateTypes } from "../data/plates";
import { invalidateAll, useAction, useApi, useSetting } from "../data/hooks";
import { api, ApiError } from "../data/api";
import type { PlateType, Vehicle, WOStatus, WOType, WorkOrderRow } from "../data/types";
import type { Category } from "@jc/core";

/** A line category as Settings and the statement name it («خصم المصنعيات», «خصم على الزيوت»). */
export const CATEGORY_NAME: Record<Category, string> = { labor: "المصنعيات", part: "قطع الغيار", oil: "الزيوت", material: "الخامات", paint: "البويات", service: "الخدمات" };

export const WO_STATUS: Record<WOStatus, { label: string; tone: "work" | "ok" | "neutral" | "bad" }> = {
  open: { label: "جاري الشغل", tone: "work" },
  ready: { label: "جاهز للتسليم", tone: "ok" },
  delivered: { label: "تم التسليم", tone: "neutral" },
  closed: { label: "مقفول", tone: "neutral" },
  cancelled: { label: "ملغي", tone: "bad" },
};
export const WO_TYPE: Record<WOType, string> = { repair: "عميل", inquiry: "استعلام", condition: "تقرير حالة" };

export function StatusBadge({ status, size }: { status: WOStatus; size?: "lg" }) {
  const s = WO_STATUS[status];
  return <Badge tone={s.tone} dot size={size}>{s.label}</Badge>;
}

/** One-click WhatsApp texts from Settings (whatsapp.templates). */
export type WaTemplate = { id: string; label: string; text: string };
export function useWaTemplates(): WaTemplate[] {
  const s = useApi<Record<string, unknown>>("/settings");
  return (s.data?.["whatsapp.templates"] as WaTemplate[] | undefined) ?? [];
}

const CAR_COLORS = ["أبيض", "أسود", "فضي", "رمادي", "أحمر", "أزرق", "كحلي", "أخضر", "زيتي", "بيج", "بني", "ذهبي", "برتقالي", "أصفر"];
const ADD_MAKE = "\u0000add";

/** Make picker: the shop's list (setting "vehicles.makes"), and «+ ماركة جديدة» to add one to it for everyone. */
export function MakeSelect({ value, onChange }: { value: string; onChange: (make: string) => void }) {
  const makes = useSetting<string[]>("vehicles.makes", DEFAULT_CAR_MAKES);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const add = useAction();
  if (adding) {
    const save = async () => {
      const r = await add(() => api<string[]>("/vehicles/makes", { method: "POST", body: { name } }), "اتضافت للقايمة.");
      if (!r) return;
      onChange((Array.isArray(r) ? r.find((m) => m.toLowerCase() === name.trim().toLowerCase()) : undefined) ?? name.trim());
      setAdding(false); setName("");
    };
    return (
      <div className="row" style={{ gap: 6 }}>
        <Input className="lat" dir="ltr" autoFocus maxLength={40} placeholder="Land Rover" value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) { e.preventDefault(); void save(); } if (e.key === "Escape") setAdding(false); }} />
        <Button variant="primary" disabled={!name.trim()} onClick={() => void save()}>إضافة</Button>
        <Button variant="ghost" onClick={() => setAdding(false)}>رجوع</Button>
      </div>
    );
  }
  // An old car can carry a make that is not on the list; keep it selectable.
  const list = value && !makes.includes(value) ? [value, ...makes] : makes;
  return (
    <Select value={value} onChange={(e) => (e.target.value === ADD_MAKE ? setAdding(true) : onChange(e.target.value))}>
      {list.map((x) => <option key={x} value={x}>{x}</option>)}
      <option value={ADD_MAKE}>+ ماركة جديدة…</option>
    </Select>
  );
}
/** Model picker for a make: the shop's list (setting "vehicles.models"), «—» for none, «+ موديل جديد» to add one for everyone. */
export function ModelSelect({ make, value, onChange }: { make: string; value: string; onChange: (model: string) => void }) {
  const map = useSetting<Record<string, string[]>>("vehicles.models", DEFAULT_CAR_MODELS);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const add = useAction();
  if (adding) {
    const save = async () => {
      const r = await add(() => api<Record<string, string[]>>("/vehicles/models", { method: "POST", body: { make: make.trim(), name } }), "اتضافت للقايمة.");
      if (!r) return;
      const key = Object.keys(r).find((k) => k.toLowerCase() === make.trim().toLowerCase());
      onChange((key ? r[key]?.find((m) => m.toLowerCase() === name.trim().toLowerCase()) : undefined) ?? name.trim());
      setAdding(false); setName("");
    };
    return (
      <div className="row" style={{ gap: 6 }}>
        <Input className="lat" dir="ltr" autoFocus maxLength={60} placeholder="Grand Cherokee WK2" value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) { e.preventDefault(); void save(); } if (e.key === "Escape") setAdding(false); }} />
        <Button variant="primary" disabled={!name.trim() || !make.trim()} onClick={() => void save()}>إضافة</Button>
        <Button variant="ghost" onClick={() => setAdding(false)}>رجوع</Button>
      </div>
    );
  }
  const key = Object.keys(map).find((k) => k.toLowerCase() === make.trim().toLowerCase());
  const models = key ? map[key] ?? [] : [];
  // An old car's model (or one typed before the make changed) stays selectable.
  const list = value && !models.includes(value) ? [value, ...models] : models;
  return (
    <Select value={value} onChange={(e) => (e.target.value === ADD_MAKE ? setAdding(true) : onChange(e.target.value))}>
      <option value="">—</option>
      {list.map((x) => <option key={x} value={x}>{x}</option>)}
      <option value={ADD_MAKE}>+ موديل جديد…</option>
    </Select>
  );
}
export const ColorInput = (p: { value: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void }) =>
  <><Input list="jc-car-colors" maxLength={30} placeholder="أبيض، أسود، فضي..." {...p} /><datalist id="jc-car-colors">{CAR_COLORS.map((x) => <option key={x} value={x} />)}</datalist></>;

export const carName = (v?: { make: string | null; model: string | null; variant?: string | null } | null) =>
  v ? [v.make, v.model, v.variant].filter(Boolean).join(" ") : "";

type PlateLike = { plateType?: string | null; plateLetters: string | null; plateDigits: string | null };
export function CarPlate({ v, size }: { v?: PlateLike | null; size?: "lg" }) {
  const types = usePlateTypes();
  if (!v || (!v.plateLetters && !v.plateDigits)) return <span className="subtle">بدون لوحة</span>;
  const t = types.find((x) => x.id === (v.plateType ?? "private"));
  const d = v.plateDigits ?? "";
  // Diplomatic plates read ### - ##
  const digits = t?.digitsOnly && d.length > 3 ? `${d.slice(0, 3)} - ${d.slice(3)}` : d;
  return <Plate letters={v.plateLetters ?? ""} digits={digits} size={size} bar={t ? t.barColor : undefined} ink={t?.textColor} small={t?.small} kind={t?.label} />;
}

/* ---------- Plate input: type + letters + digits (D-69) ---------- */
export type PlateValue = { plateType: string; plateLetters: string; plateDigits: string };
export const EMPTY_PLATE: PlateValue = { plateType: "private", plateLetters: "", plateDigits: "" };

/** Arabic error for the form, or "" when the plate can be saved. */
export function plateError(v: PlateValue, types: PlateType[]) {
  const t = types.find((x) => x.id === v.plateType);
  if (!v.plateDigits.trim()) return "اكتب أرقام اللوحة.";
  try { normalizePlate({ letters: v.plateLetters, digits: v.plateDigits }, { digitsOnly: !!t?.digitsOnly }); return ""; } catch {
    return t?.digitsOnly ? "لوحة هذا النوع أرقام فقط، مثل: 123 - 45." : "اكتب حتى 3 حروف عربية، والأرقام من 1 إلى 7 أرقام.";
  }
}

export function PlateInput({ value, onChange, error }: { value: PlateValue; onChange: (v: PlateValue) => void; error?: string }) {
  const types = usePlateTypes();
  const t = types.find((x) => x.id === value.plateType);
  const letters = [...value.plateLetters.replace(/[\sـ]/g, "")];
  const odd = unusualPlateLetters(value.plateLetters);
  const set = (p: Partial<PlateValue>) => onChange({ ...value, ...p });
  const preview = plateError(value, types) ? null : normalizePlate({ letters: value.plateLetters, digits: value.plateDigits }, { digitsOnly: !!t?.digitsOnly });
  return (
    <div className="stack" style={{ gap: 8, gridColumn: "1 / -1" }}>
      <div className="form-grid" style={{ ["--cols" as string]: t?.digitsOnly ? 2 : 3 }}>
        <Field label="نوع اللوحة">
          <Select value={value.plateType} onChange={(e) => set({ plateType: e.target.value, ...(types.find((x) => x.id === e.target.value)?.digitsOnly ? { plateLetters: "" } : {}) })}>
            {types.filter((x) => x.active || x.id === value.plateType).map((x) => <option key={x.id} value={x.id}>{x.label}{x.toConfirm ? " (للتأكيد)" : ""}</option>)}
            {!types.length && <option value="private">ملاكي</option>}
          </Select>
        </Field>
        {!t?.digitsOnly && <Field label="حروف اللوحة" hint="حتى 3 حروف"><Input value={value.plateLetters} onChange={(e) => set({ plateLetters: e.target.value })} placeholder="ل ف و" /></Field>}
        <Field label="أرقام اللوحة" required error={error}><Input num value={value.plateDigits} onChange={(e) => set({ plateDigits: e.target.value })} placeholder={t?.digitsOnly ? "123 - 45" : "281"} /></Field>
      </div>
      {!t?.digitsOnly && (
        <div className="plate-keys" role="group" aria-label="حروف اللوحة">
          {PLATE_LETTERS.map((l) => <button type="button" key={l} className="plate-key" disabled={letters.length >= 3} onClick={() => set({ plateLetters: [...letters, l.replace("ـ", "")].join(" ") })}>{l}</button>)}
          <button type="button" className="plate-key" aria-label="مسح آخر حرف" disabled={!letters.length} onClick={() => set({ plateLetters: letters.slice(0, -1).join(" ") })}>⌫</button>
        </div>
      )}
      {odd.length > 0 && <p className="plate-warn" role="status">حرف غير معتاد على اللوحات المصرية: {odd.join(" ")}. تأكد منه قبل الحفظ.</p>}
      {preview && <div className="row" style={{ gap: 8 }}><span className="subtle">شكل اللوحة:</span><CarPlate v={{ plateType: value.plateType, plateLetters: preview.letters, plateDigits: preview.digits }} /></div>}
    </div>
  );
}

/* ---------- One car form: add from the customer file, new car at intake, edit a car ---------- */
export type CarForm = PlateValue & { chassis: string; make: string; model: string; year: string; color: string; licenseNo: string };
export const EMPTY_CAR: CarForm = { ...EMPTY_PLATE, chassis: "", make: "Jeep", model: "", year: "", color: "", licenseNo: "" };
export const carFormOf = (v: Vehicle): CarForm => ({ plateType: v.plateType, plateLetters: v.plateLetters ?? "", plateDigits: v.plateDigits ?? "", chassis: v.chassis ?? "", make: v.make ?? "", model: v.model ?? "", year: v.year ? String(v.year) : "", color: v.color ?? "", licenseNo: v.licenseNo ?? "" });
/** The car part of a POST / PATCH /vehicles body, the same from every form: each text trimmed (blank = none), the year read in Arabic digits too. */
export function carBody(c: CarForm) {
  const text = (s: string | undefined) => (s ?? "").trim() || null;
  const year = westernDigits(c.year ?? "").trim();
  return { plateType: c.plateType, plateLetters: c.plateLetters, plateDigits: c.plateDigits, chassis: text(c.chassis), make: text(c.make), model: text(c.model), year: year ? Number(year) : null, color: text(c.color), licenseNo: text(c.licenseNo) };
}
/** The car fields, to put inside a form-grid (the plate takes a whole row). */
export function CarFields({ value, onChange, plateError }: { value: CarForm; onChange: (v: CarForm) => void; plateError?: string }) {
  const set = (p: Partial<CarForm>) => onChange({ ...value, ...p });
  return (
    <>
      <PlateInput value={value} onChange={(p) => set(p)} error={plateError} />
      <Field label="رقم الشاسيه (VIN)" hint="17 حرفًا ورقمًا"><Input className="lat" dir="ltr" value={value.chassis} onChange={(e) => set({ chassis: e.target.value })} placeholder="1C4RJFAG5FC625874" maxLength={17} /></Field>
      <Field label="الماركة"><MakeSelect value={value.make} onChange={(make) => set({ make })} /></Field>
      <Field label="الموديل"><ModelSelect make={value.make} value={value.model} onChange={(model) => set({ model })} /></Field>
      <Field label="سنة الصنع"><Input num value={value.year} onChange={(e) => set({ year: e.target.value })} placeholder="2018" /></Field>
      <Field label="اللون"><ColorInput value={value.color ?? ""} onChange={(e) => set({ color: e.target.value })} /></Field>
      <Field label="رقم الرخصة"><Input num value={value.licenseNo ?? ""} onChange={(e) => set({ licenseNo: e.target.value })} /></Field>
    </>
  );
}

export function CarTile({ wo, longDays }: { wo: WorkOrderRow; longDays: number }) {
  const f = useFmt();
  const days = daysIn(wo.enteredAt);
  return (
    <Link to={`/work-orders/${wo.id}`} className="car-tile">
      <div className="car-tile__top">
        <CarPlate v={wo.vehicle} />
        <span className="car-tile__wo">#{f.s(wo.number)}</span>
      </div>
      <div>
        <p className="car-tile__model"><span className="lat">{carName(wo.vehicle)}</span></p>
        <p className="car-tile__cust">{wo.customer.name}</p>
      </div>
      {wo.complaint && <p className="car-tile__complaint">{wo.complaint}</p>}
      <div className="car-tile__foot">
        <span className="car-tile__eng">{wo.engineer && <><Avatar name={wo.engineer} />{wo.engineer}</>}</span>
        {days >= longDays ? <Badge tone="warn">{since(wo.enteredAt)}</Badge> : <span>{since(wo.enteredAt)}</span>}
      </div>
      {wo.type !== "repair" && <div><Badge tone="outline">{WO_TYPE[wo.type]}</Badge></div>}
    </Link>
  );
}

/** One car in the shop as a single short row (phone lists): plate, customer, car and complaint, status and time in. */
export function CarRow({ wo, longDays, flag }: { wo: WorkOrderRow; longDays: number; flag?: { text: string; tone: string } }) {
  const late = daysIn(wo.enteredAt) >= longDays;
  const s = WO_STATUS[wo.status];
  return (
    <Link to={`/work-orders/${wo.id}`} className="car-row">
      <span className="car-row__plate"><CarPlate v={wo.vehicle} /></span>
      <span className="car-row__main">
        <b className="car-row__who">{wo.customer.name}</b>
        {flag && <span className={`car-row__flag is-${flag.tone}`}>{flag.text}</span>}
        <span className="car-row__what">{[carName(wo.vehicle), wo.complaint].filter(Boolean).join(" · ") || (wo.type !== "repair" ? WO_TYPE[wo.type] : "")}</span>
      </span>
      <span className="car-row__end">
        <span className={`car-row__status is-${s.tone}`}>{s.label}</span>
        <span className={`car-row__since${late ? " is-late" : ""}`}>{since(wo.enteredAt)}</span>
      </span>
    </Link>
  );
}

export function WhatsAppButton({ phone, text, size = "sm", label = "واتساب" }: { phone?: string | null; text?: string; size?: "sm" | "md"; label?: string }) {
  const href = phone ? whatsappLink(phone, text) : null;
  if (!href) return <Button size={size} variant="whatsapp" disabled title="رقم الواتساب غير صحيح أو غير مسجل" icon={<MessageCircle />}>{label}</Button>;
  return (
    <a className={`btn btn--whatsapp${size === "sm" ? " btn--sm" : ""}`} href={href} target="_blank" rel="noreferrer" title={`فتح محادثة واتساب: +${href.split("/")[3].split("?")[0]}`}>
      <MessageCircle />{label}
    </a>
  );
}

/** Customer signature on the screen or a tablet; reports the PNG, or null when cleared. */
export function SignaturePad({ onSigned }: { onSigned: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [has, setHas] = useState(false);
  useEffect(() => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    c.width = r.width * devicePixelRatio; c.height = r.height * devicePixelRatio;
    const ctx = c.getContext("2d")!;
    ctx.scale(devicePixelRatio, devicePixelRatio);
    ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#0B0B0B";
  }, []);
  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="sig">
        <canvas ref={ref} aria-label="مساحة توقيع العميل"
          onPointerDown={(e) => { drawing.current = true; e.currentTarget.setPointerCapture(e.pointerId); const ctx = ref.current!.getContext("2d")!; const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); }}
          onPointerMove={(e) => { if (!drawing.current) return; const ctx = ref.current!.getContext("2d")!; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); if (!has) setHas(true); }}
          onPointerUp={() => { if (drawing.current && has) onSigned(ref.current!.toDataURL("image/png")); drawing.current = false; }} />
        <span className="sig__line" />
        {!has && <span className="sig__hint">وقّع هنا بالماوس أو بالإصبع</span>}
      </div>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span className="hint-line">«أقر بأن بيانات السيارة والمتعلقات صحيحة، وأوافق على الشروط المطبوعة بكارت الإصلاح.»</span>
        <Button size="sm" variant="ghost" icon={<Eraser />} onClick={() => { const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setHas(false); onSigned(null); }}>مسح التوقيع</Button>
      </div>
    </div>
  );
}

/** A small button that copies a number, plate or chassis, with a toast. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const toast = useToast();
  return (
    <button type="button" className="copy-btn" aria-label={`انسخ ${label}`} title={`انسخ ${label}`}
      onClick={async (e) => { e.stopPropagation(); const ok = await copyText(text); toast(ok ? <>اتنسخ {label}.</> : "مقدرناش ننسخ. علّم الرقم وانسخه بالإيد.", ok ? "ok" : "bad"); }}>
      <Copy aria-hidden />
    </button>
  );
}

/** A phone number: on a phone it is a call link; on a computer it can be copied. */
export function PhoneNumber({ phone }: { phone?: string | null }) {
  const f = useFmt();
  if (!phone) return <span className="num">—</span>;
  const onPhone = typeof matchMedia !== "undefined" && matchMedia("(max-width: 760px)").matches;
  return onPhone
    ? <a className="num link" href={`tel:${phone.replace(/[^d+]/g, "")}`}><Phone size={14} aria-hidden /> {f.s(phone)}</a>
    : <span className="num">{f.s(phone)}<CopyButton text={phone} label="الرقم" /></span>;
}

/** A save the server answered with "this already exists" (mobile, plate, car in the shop): the screen asks what to do. */
export type Conflict = { code: string; message: string; details: Record<string, unknown> };

/** Runs a save. A 409 with one of `codes` comes back as a Conflict; any other error goes to the toast and gives null. */
export function useTrySave() {
  const toast = useToast();
  return async <T,>(fn: () => Promise<T>, codes: string[], okMessage?: ReactNode): Promise<{ ok: T } | { conflict: Conflict } | null> => {
    try {
      const ok = await fn();
      invalidateAll();
      if (okMessage) toast(okMessage, "ok");
      return { ok };
    } catch (e) {
      if (e instanceof ApiError && codes.includes(e.code)) return { conflict: { code: e.code, message: e.message, details: (e.details ?? {}) as Record<string, unknown> } };
      toast(e instanceof ApiError ? e.message : "حدث خطأ غير متوقع. حاول مرة أخرى.", "bad");
      return null;
    }
  };
}

/** The warning box for a Conflict: open the existing record, or go ahead anyway. */
export function ConflictNote({ conflict, openLabel, onOpen, anywayLabel, onAnyway }: { conflict: Conflict; openLabel?: string; onOpen?: () => void; anywayLabel: string; onAnyway: () => void }) {
  return (
    <div className="lock-note span-all" role="alert" style={{ background: "var(--warn-bg)", borderColor: "transparent", color: "var(--warn)" }}>
      <TriangleAlert />
      <div className="stack" style={{ gap: 8 }}>
        <b>{conflict.message}</b>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {onOpen && openLabel && <Button size="sm" variant="primary" onClick={onOpen}>{openLabel}</Button>}
          <Button size="sm" onClick={onAnyway}>{anywayLabel}</Button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Phone lists: 30 rows at a time, filters folded under one button. Desktop renders exactly as before. ---------- */
const PHONE_Q = "(max-width: 760px)";
/** True on a phone-width screen; follows a resize or a turn. */
export function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof matchMedia !== "undefined" && matchMedia(PHONE_Q).matches);
  useEffect(() => {
    const m = matchMedia(PHONE_Q);
    const on = () => setPhone(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return phone;
}

/** On a phone only the first `step` rows render, then «عرض المزيد». `reset` (the filters) starts again from the top. */
export function usePhoneSlice<T>(rows: T[], reset: string, step = 30) {
  const f = useFmt();
  const phone = useIsPhone();
  const [n, setN] = useState(step);
  useEffect(() => setN(step), [reset, step]);
  const left = phone ? rows.length - n : 0;
  return {
    rows: left > 0 ? rows.slice(0, n) : rows,
    more: left > 0 ? <div className="show-more"><Button onClick={() => setN(n + step)}>عرض المزيد ({f.n(left)})</Button></div> : null,
  };
}

/** A phone folds a toolbar's filters under one «تصفية» button that shows how many are on; a computer shows them inline. */
export function PhoneFilters({ active, children }: { active: number; children: ReactNode }) {
  const f = useFmt();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`btn pf__btn phone-only${active ? " is-on" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <SlidersHorizontal aria-hidden />تصفية{active > 0 && <span className="pf__n num">{f.n(active)}</span>}
      </button>
      <div className={`pf${open ? " pf--open" : ""}`}>{children}</div>
    </>
  );
}
