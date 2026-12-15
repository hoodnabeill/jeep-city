import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, CircleCheck, Plus, ScanLine, Search, Trash2 } from "lucide-react";
import { Badge, Button, GradeBadge, IconButton, Kbd, Money, Select, useFmt } from "@jc/ui";
import { amountInWords, computeTotals, lineValuePt, ptError, qtyError, toMilli, toPt, type Category, type Discount, type Totals } from "@jc/core";
import { api } from "../data/api";
import { qs } from "../data/hooks";
import type { CatalogHit, Line, Technician } from "../data/types";
import { SearchTools } from "./SearchTools";

/** Totals with the real formulas (packages/core/src/totals.ts). */
export type Vat = { enabled: boolean; rateBp: Partial<Record<Category, number>> };
export const NO_VAT: Vat = { enabled: false, rateBp: {} };
/** Never throws while a screen draws: a half-typed box or a bad stored number leaves that line or discount out instead of blanking the app. */
export const totalsOf = (lines: Pick<Line, "category" | "qtyMilli" | "unitPricePt">[], discounts: Partial<Record<Category, Discount>> = {}, vat: Vat = NO_VAT): Totals => {
  const all = lines.map((l) => ({ category: l.category, qtyMilli: l.qtyMilli, unitPricePt: l.unitPricePt ?? 0 }));
  const vatBp = vat.enabled ? vat.rateBp : undefined;
  try { return computeTotals({ lines: all, discounts, vatBp }); } catch { /* fall through */ }
  const ok = (n: number) => Number.isSafeInteger(n) && n >= 0;
  try { return computeTotals({ lines: all.filter((l) => ok(l.qtyMilli) && ok(l.unitPricePt)), vatBp }); } catch { return computeTotals({ lines: [] }); }
};

/** Line value with the core rule (lineValuePt); a user who cannot see bill prices gets lines without unitPricePt: 0, never a crash. */
export const lineAmount = (l: Pick<Line, "qtyMilli" | "unitPricePt">) => {
  try { return lineValuePt(l.qtyMilli, l.unitPricePt ?? 0); } catch { return 0; }
};
/** «فقط … جنيه مصري»; empty for a total too big to say (it is refused on save anyway). */
export const wordsOf = (pt: number) => (Number.isSafeInteger(pt) && pt >= 0 ? amountInWords(pt) : "");
/** The limit as a normal field error under a small table box. */
const BoxError = ({ msg }: { msg: string | null }) => (msg ? <span className="field__error" role="alert">{msg}</span> : null);
/** «قطعة العميل»: the customer brought the part, only the labor on it is billed. */
export const CustomerPartBadge = () => <Badge tone="outline">قطعة العميل</Badge>;
type LinePatch = { qtyMilli?: number; technicianId?: string | null; finishedAt?: string | null; unitPricePt?: number };

/** A job (عملية) = one labor line plus the parts issued after it; lines arrive in entry order. Parts issued before any labor form one loose job.
 * A service line (washing, outside work) heads its own job like labor, so it never lands under a repair's parts and a washing-only order is not «قطع بدون مصنعية».
 * shortcut: no job id is stored on lines, so parts added after two labor lines in a row show under the second; store a job id if the shop needs exact grouping. */
export type Job = { labor: Line | null; parts: Line[] };
export const jobsOf = (lines: Line[]) => lines.reduce<Job[]>((jobs, l) => {
  const last = jobs[jobs.length - 1];
  if (l.category === "labor" || l.category === "service") jobs.push({ labor: l, parts: [] });
  else if (last) last.parts.push(l);
  else jobs.push({ labor: null, parts: [l] });
  return jobs;
}, []);

/** One job as a collapsible card: name, technician and state in the head; one table with a header row per section (labor / parts / oils, empty ones kept); the finish action and subtotal / tax / job total in one footer row. */
export function JobCard({ job, n, editable, technicians, onChange, onRemove, picker, vat = NO_VAT, priceEditable, hidePrices }: {
  job: Job; n: number; editable: boolean; technicians: Technician[]; picker?: ReactNode; vat?: Vat;
  /** Admin (item.manage): the price of each line can be changed on the open work order; the server audits it. */
  priceEditable?: boolean;
  /** Old prices (phase L): a closed job whose prices are hidden from this user; every amount shows «—». */
  hidePrices?: boolean;
  onChange: (line: Line, patch: LinePatch) => void; onRemove: (line: Line) => void;
}) {
  const f = useFmt();
  const { labor, parts } = job;
  const service = labor?.category === "service";
  const jt = totalsOf(labor ? [labor, ...parts] : parts, {}, vat);
  const M = (pt: number, cur = false) => (hidePrices ? <span className="subtle">—</span> : <Money pt={pt} cur={cur} />);
  const empty = !labor && !parts.length;
  const techName = (l: Line) => l.technician ?? technicians.find((t) => t.id === l.technicianId)?.name;
  const tech = labor && techName(labor);
  // Sections like a printed estimate: labor, then parts, then oils and materials. Each section has its own header row
  // (its own quantity word), and an empty section keeps its place with one quiet row, so every job has the same shape.
  // No <thead>: each cell carries its own phone label (Shell's labelCells only fills labels from a <thead>).
  const spares = parts.filter((l) => l.category === "part"), fluids = parts.filter((l) => l.category !== "part");
  const cols = editable ? 6 : 5;
  const section = (title: ReactNode, qtyLabel: string, rows: Line[]) => (
    <tbody>
      <tr className="job__sec">
        <th scope="col">{title}</th>
        <th scope="col">الفني</th>
        <th scope="col" className="num">{qtyLabel}</th>
        <th scope="col" className="num">السعر</th>
        <th scope="col" className="num">القيمة</th>
        {editable && <th scope="col"><span className="sr-only">حذف</span></th>}
      </tr>
      {rows.length ? rows.map((l) => row(l, qtyLabel)) : <tr className="job__none"><td colSpan={cols}>لا توجد بنود</td></tr>}
    </tbody>
  );
  const row = (l: Line, qtyLabel: string) => (
    <tr key={l.id}>
      <td><span className="cell-main">{l.name}</span><span className="cell-sub"><span className="lat">{l.code}</span>{l.grade && <GradeBadge grade={l.grade} />}{l.customerSupplied && <CustomerPartBadge />}{l.category === "oil" ? " · زيت يباع باللتر" : ""}</span></td>
      <td data-label="الفني">
        {editable ? (
          <Select size="sm" className="tech-select" value={l.technicianId ?? ""} aria-label={`الفني على ${l.name}`} onChange={(e) => onChange(l, { technicianId: e.target.value || null })}>
            <option value="">—</option>
            {technicians.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        ) : techName(l) ?? <span className="subtle">—</span>}
      </td>
      <td className="num" data-label={qtyLabel}>{editable ? <QtyInput key={l.qtyMilli} line={l} onCommit={(q) => onChange(l, { qtyMilli: q })} /> : <>{f.n(l.qtyMilli / 1000)} <span className="job__unit">{l.unit}</span></>}</td>
      <td className="num" data-label="السعر">{editable && priceEditable && !l.customerSupplied ? <PriceInput key={l.unitPricePt} line={l} onCommit={(pt) => onChange(l, { unitPricePt: pt })} /> : M(l.unitPricePt)}</td>
      <td className="num job__amt" data-label="القيمة">{M(lineAmount(l))}</td>
      {editable && <td><IconButton size="sm" label={`حذف ${l.name}`} className="row-del" onClick={() => onRemove(l)}><Trash2 /></IconButton></td>}
    </tr>
  );
  return (
    <details className={`job${labor ? labor.finishedAt ? " job--done" : "" : empty ? " job--empty" : " job--loose"}`} open>
      <summary className="job__head">
        <span className="job__n num">{f.n(n)}</span>
        <span className="job__title"><b>{labor?.name ?? (empty ? editable ? "عملية جديدة" : "لا توجد عمليات" : "قطع بدون مصنعية")}</b>{labor?.code && <span className="lat">{labor.code}</span>}</span>
        {tech && <span className="job__tech">الفني <b>{tech}</b></span>}
        {labor && (labor.finishedAt ? <Badge tone="ok" dot>انتهى</Badge> : <Badge tone="work" dot>جاري</Badge>)}
        <span className="job__sum">{M(jt.amountDuePt)}</span>
        <ChevronDown className="job__chev" aria-hidden />
      </summary>
      <div className="table-wrap">
        <table className="table lines job__table">
          {service ? section("الخدمة", "الكمية", [labor!]) : section("المصنعية", "الوقت", labor ? [labor] : [])}
          {section(<>قطع الغيار <span>· إذن صرف</span></>, "الكمية", spares)}
          {section("الزيوت والخامات والرسوم", "الكمية", fluids)}
        </table>
      </div>
      {picker}
      <div className="job__foot">
        <div className="job__act">
          {labor ? (labor.finishedAt
            ? <span className="job__done"><CircleCheck aria-hidden />انتهى الشغل · <span className="num">{f.time(labor.finishedAt)}</span></span>
            : editable
              ? <Button size="sm" icon={<CircleCheck />} title="سجّل انتهاء العمل الآن" onClick={() => onChange(labor, { finishedAt: new Date().toISOString() })}>سجّل انتهاء الشغل</Button>
              : <Badge tone="work">جاري</Badge>)
            : empty && <span className="job__hint">{editable ? "ابدأ بمصنعية أو اصرف قطعة من خانة الإضافة." : "لم تُسجل عمليات على أمر الشغل."}</span>}
        </div>
        <dl className="job__sums">
          <div><dt>الإجمالي الفرعي</dt><dd>{M(jt.statementGrossPt)}</dd></div>
          <div><dt>الضريبة</dt><dd>{vat.enabled ? M(jt.taxPt) : <span className="subtle" title="الضريبة غير مفعلة في الإعدادات">—</span>}</dd></div>
          <div className="job__total"><dt>إجمالي العملية <span>قبل الخصم</span></dt><dd>{M(jt.amountDuePt, true)}</dd></div>
        </dl>
      </div>
    </details>
  );
}

export function LinesTable({ kind, lines, editable, technicians = [], onAdd, onChange, onRemove, issueMode, hidePrices }: {
  kind: "labor" | "parts" | "services"; lines: Line[]; editable: boolean; technicians?: Technician[]; issueMode?: boolean;
  /** Old prices (phase L): a statement whose prices are hidden from this user; every amount shows «—». */
  hidePrices?: boolean;
  onAdd?: (hit: CatalogHit, qtyMilli: number) => Promise<unknown>;
  onChange?: (line: Line, patch: { qtyMilli?: number; technicianId?: string | null; finishedAt?: string | null }) => void;
  onRemove?: (line: Line) => void;
}) {
  const f = useFmt();
  const rows = lines.filter((l) => (kind === "labor" ? l.category === "labor" : kind === "services" ? l.category === "service" : l.category !== "labor" && l.category !== "service"));
  const sum = rows.reduce((a, l) => a + lineAmount(l), 0);
  const M = (pt: number) => (hidePrices ? <span className="subtle">—</span> : <Money pt={pt} cur={false} />);
  return (
    <div className="table-wrap">
      <table className="table lines">
        <thead>
          <tr>
            <th>اسم الصنف <span className="subtle" style={{ fontWeight: 500 }}>· الكود</span></th>
            {kind === "parts" && <th>الجودة</th>}
            <th className="num" style={{ width: 96 }}>{kind === "labor" ? "الوقت / الكمية" : "الكمية"}</th>
            <th className="num" style={{ width: 104 }}>السعر</th>
            <th className="num" style={{ width: 104 }}>القيمة</th>
            <th style={{ width: 150 }}>اسم الفني</th>
            {kind === "labor" && <th style={{ width: 110 }}>انتهاء العمل</th>}
            {editable && <th style={{ width: 48 }}><span className="sr-only">حذف</span></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr key={l.id}>
              <td><span className="cell-main">{l.name}</span><span className="cell-sub"><span className="lat">{l.code}</span>{l.category === "oil" ? " · زيت يباع باللتر" : ""}</span></td>
              {kind === "parts" && <td>{l.grade ? <GradeBadge grade={l.grade} /> : l.customerSupplied ? <CustomerPartBadge /> : <span className="subtle">—</span>}</td>}
              <td className="num">
                {editable && onChange ? (
                  <QtyInput key={l.qtyMilli} line={l} onCommit={(q) => onChange(l, { qtyMilli: q })} />
                ) : <>{f.n(l.qtyMilli / 1000)} <span className="muted" style={{ fontFamily: "var(--font-ar)", fontSize: 12 }}>{l.unit}</span></>}
              </td>
              <td className="num">{M(l.unitPricePt)}</td>
              <td className="num" style={{ fontWeight: 700 }}>{M(lineAmount(l))}</td>
              <td>
                {editable && onChange ? (
                  <Select size="sm" className="tech-select" value={l.technicianId ?? ""} aria-label="الفني" onChange={(e) => onChange(l, { technicianId: e.target.value || null })}>
                    <option value="">—</option>
                    {technicians.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </Select>
                ) : l.technician ?? technicians.find((t) => t.id === l.technicianId)?.name ?? <span className="subtle">—</span>}
              </td>
              {kind === "labor" && (
                <td className="num" style={{ fontSize: 14 }}>
                  {l.finishedAt ? f.time(l.finishedAt) : editable && onChange
                    ? <button type="button" className="badge badge--work" style={{ border: 0, cursor: "pointer" }} title="سجّل انتهاء العمل الآن" onClick={() => onChange(l, { finishedAt: new Date().toISOString() })}>جاري · انتهى؟</button>
                    : <Badge tone="work">جاري</Badge>}
                </td>
              )}
              {editable && <td>{onRemove && <IconButton size="sm" label={`حذف ${l.name}`} className="row-del" onClick={() => onRemove(l)}><Trash2 /></IconButton>}</td>}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={9} style={{ height: 72, textAlign: "center", color: "var(--text-muted)" }}>
              {kind === "services" ? "لا توجد خدمات." : kind === "labor" ? "لا توجد مصنعيات بعد. اختر من المصنعيات السريعة أو اكتب اسم العملية بالأسفل." : "لم تُصرف قطع بعد. امسح باركود القطعة أو اكتب اسمها بالأسفل."}
            </td></tr>
          )}
        </tbody>
        {rows.length > 0 && (
          <tfoot><tr>
            <td colSpan={kind === "parts" ? 4 : 3}>{kind === "labor" ? "إجمالي المصنعيات" : kind === "services" ? "إجمالي الخدمات" : "إجمالي قطع الغيار والزيوت والخامات"}</td>
            <td className="num">{M(sum)}</td>
            <td colSpan={(editable ? 3 : 2) - (kind === "services" ? 1 : 0)} />
          </tr></tfoot>
        )}
      </table>
      {editable && onAdd && <ItemPicker kind={kind === "parts" ? "parts" : "labor"} issueMode={issueMode} onPick={onAdd} />}
    </div>
  );
}

/** Unit price in pounds; commits on blur or Enter, accepts Arabic digits and commas. Past the limit it stays typed with the error under it. */
export function PriceInput({ line, onCommit }: { line: Line; onCommit: (unitPricePt: number) => void }) {
  const [v, setV] = useState(String(line.unitPricePt / 100));
  const [err, setErr] = useState<string | null>(null);
  const commit = () => {
    const pt = toPt(v);
    if (!v.trim() || !Number.isFinite(pt) || pt < 0) { setV(String(line.unitPricePt / 100)); setErr(null); return; }
    const e = ptError(pt);
    setErr(e);
    if (!e && pt !== line.unitPricePt) onCommit(pt);
  };
  return (
    <>
      <input className={`input input--sm num qty-input${err ? " is-invalid" : ""}`} style={{ width: 92 }} inputMode="decimal" value={v} aria-label={`سعر ${line.name}`} aria-invalid={!!err}
        onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
      <BoxError msg={err} />
    </>
  );
}

export function QtyInput({ line, onCommit }: { line: Line; onCommit: (qtyMilli: number) => void }) {
  const [v, setV] = useState(String(line.qtyMilli / 1000));
  const [err, setErr] = useState<string | null>(null);
  const commit = () => {
    const q = toMilli(v);
    if (!Number.isFinite(q) || q <= 0) { setV(String(line.qtyMilli / 1000)); setErr(null); return; }
    const e = qtyError(q);
    setErr(e);
    if (!e && q !== line.qtyMilli) onCommit(q);
  };
  return (
    <>
      <input className={`input input--sm num qty-input${err ? " is-invalid" : ""}`} inputMode="decimal" value={v} aria-label={`كمية ${line.name}`} aria-invalid={!!err}
        onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
      <BoxError msg={err} />
    </>
  );
}

/** Catalog search from the server; Enter adds the highlighted item (scanner-friendly).
 *  Labor not in the list: with `onFree` the typed name is added with a price typed next to it (Enter, price, Enter).
 *  Parts: with `onCustomer` the typed name can be added as «قطعة العميل» with a quantity and no price. */
export function ItemPicker({ kind, onPick, issueMode, onFree, onCustomer }: {
  kind: "labor" | "parts"; onPick: (hit: CatalogHit, qtyMilli: number) => Promise<unknown>; issueMode?: boolean;
  onFree?: (name: string, unitPricePt: number) => Promise<unknown>;
  onCustomer?: (name: string, qtyMilli: number) => Promise<unknown>;
}) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [opts, setOpts] = useState<CatalogHit[]>([]);
  const [searched, setSearched] = useState("");
  const [price, setPrice] = useState("");
  const [custQty, setCustQty] = useState("1");
  const [boxErr, setBoxErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  const f = useFmt();
  useEffect(() => {
    if (!q.trim()) { setOpts([]); setSearched(""); return; }
    let alive = true;
    const t = setTimeout(() => api<CatalogHit[]>(`/catalog?${qs({ q: q.trim(), kind })}`).then((r) => { if (alive) { setOpts(r); setSel(0); setSearched(q.trim()); } }).catch(() => {}), 150);
    return () => { alive = false; clearTimeout(t); };
  }, [q, kind]);
  const name = q.trim().replace(/\s+/g, " ");
  // Offered once the search for this text has answered and no labor has exactly this name; a customer part under any name.
  const showNew = name.length >= 2 && searched === q.trim() && (kind === "labor" ? !opts.some((o) => o.name.trim() === name) : !!onCustomer);
  const open = opts.length > 0 || showNew;
  // The list opens below the field, or above it when there is more room there, and is as tall as that room:
  // typing an item name never needs the page scrolled (the add field often sits at the bottom of the screen).
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const r = boxRef.current?.getBoundingClientRect();
      if (!r) return;
      const z = parseFloat(document.documentElement.style.zoom) || 1; // screen-size setting (CSS zoom on <html>)
      const bars = Math.max(0, ...[...document.querySelectorAll(".topbar, .appbar")].map((b) => b.getBoundingClientRect().bottom));
      const below = window.innerHeight - r.bottom - 12, above = r.top - bars - 12;
      setPlace(below >= 360 || below >= above
        ? { maxHeight: Math.max(160, below) / z }
        : { top: "auto", bottom: "calc(100% + 4px)", maxHeight: above / z });
    };
    fit();
    window.addEventListener("resize", fit); window.addEventListener("scroll", fit, true);
    return () => { window.removeEventListener("resize", fit); window.removeEventListener("scroll", fit, true); };
  }, [open]);
  const addFree = async () => {
    // The same reading as every other money box (toPt): «1,500» is 1500 EGP, «2,5» is 2.50.
    const pt = toPt(price);
    const e = Number.isFinite(pt) ? ptError(pt) : null;
    setBoxErr(e);
    if (!onFree || busy || !price.trim() || !Number.isFinite(pt) || pt < 0 || e) { priceRef.current?.focus(); return; }
    setBusy(true);
    await onFree(name, pt);
    setBusy(false);
    setQ(""); setOpts([]); setPrice("");
    ref.current?.focus();
  };

  const addCustomer = async () => {
    const q3 = toMilli(custQty);
    const e = Number.isFinite(q3) ? qtyError(q3) : null;
    setBoxErr(e);
    if (!onCustomer || busy || !Number.isFinite(q3) || q3 <= 0 || e) { priceRef.current?.focus(); return; }
    setBusy(true);
    await onCustomer(name, q3);
    setBusy(false);
    setQ(""); setOpts([]); setCustQty("1");
    ref.current?.focus();
  };

  const add = async (o?: CatalogHit) => {
    if (!o || busy) return;
    setBusy(true);
    await onPick(o, 1000);
    setBusy(false);
    setQ(""); setOpts([]);
    ref.current?.focus();
  };

  return (
    <div className="add-line">
      <div className="grow" ref={boxRef}>
        <div className="input-group">
          {kind === "parts" ? <ScanLine /> : <Search />}
          <input ref={ref} className="input" value={q} disabled={busy}
            placeholder={kind === "labor" ? "أضف مصنعية: اكتب اسم العملية أو كودها ثم Enter" : issueMode ? "إذن صرف: امسح باركود القطعة أو اكتب اسمها ثم Enter" : "أضف صنفًا: اسم، كود أو باركود ثم Enter"}
            aria-label={kind === "labor" ? "إضافة مصنعية" : "إضافة قطعة"}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, opts.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              if (e.key === "Enter") { e.preventDefault(); if (opts.length) add(opts[sel]); else if (showNew && onFree) priceRef.current?.focus(); }
              if (e.key === "Escape") setQ("");
            }} />
          <span className="input-group__end">{kind === "parts" && <SearchTools onText={setQ} voice={false} />}<Kbd>Enter</Kbd></span>
        </div>
        {open && (
          <div className="picker" role="listbox" style={place}>
            {opts.map((o, i) => {
              const out = o.trackStock && o.qtyMilli <= 0;
              const low = !out && o.trackStock && o.minQtyMilli > 0 && o.qtyMilli <= o.minQtyMilli;
              return (
                <button key={o.variantId} type="button" role="option" aria-selected={i === sel} className="picker__row" style={o.sellPricePt == null ? { gridTemplateColumns: "minmax(0, 1fr) auto auto" } : undefined} onMouseEnter={() => setSel(i)} onClick={() => add(o)}>
                  <span>
                    <span className="picker__name">{o.name}</span>{" "}
                    <span className="picker__meta lat">{o.code}</span>
                    {o.location && <span className="picker__meta"> · مكان التخزين <span className="lat">{o.location}</span></span>}
                  </span>
                  <span>{o.grade && <GradeBadge grade={o.grade} />}</span>
                  {o.type === "labor" || !o.trackStock ? <span /> : (
                    <span className={`picker__stock${out ? " out" : low ? " low" : ""}`}>{out ? "نفد" : `${f.n(o.qtyMilli / 1000)} ${o.unit}`}</span>
                  )}
                  {o.sellPricePt != null && <span className="num" style={{ fontWeight: 700, minWidth: 80, textAlign: "left" }}><Money pt={o.sellPricePt} cur={false} /></span>}
                </button>
              );
            })}
            {showNew && kind === "parts" && (
              <div className="picker__free">
                <span className="picker__name"><Plus aria-hidden size={15} /> قطعة العميل: «{name}» <span className="subtle">· من غير سعر ولا مخزن</span></span>
                <input ref={priceRef} className="input num" inputMode="decimal" placeholder="الكمية" aria-label={`كمية قطعة العميل «${name}»`} value={custQty} disabled={busy}
                  onChange={(e) => { setCustQty(e.target.value); setBoxErr(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomer(); } if (e.key === "Escape") ref.current?.focus(); }} />
                <Button size="sm" variant="primary" onClick={addCustomer} disabled={busy}>أضف</Button>
                <BoxError msg={boxErr} />
              </div>
            )}
            {showNew && kind === "labor" && (onFree ? (
              <div className="picker__free">
                <span className="picker__name"><Plus aria-hidden size={15} /> مصنعية جديدة: «{name}»</span>
                <input ref={priceRef} className="input num" inputMode="decimal" placeholder="السعر بالجنيه" aria-label={`سعر مصنعية «${name}» بالجنيه`} value={price} disabled={busy}
                  onChange={(e) => { setPrice(e.target.value); setBoxErr(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addFree(); } if (e.key === "Escape") ref.current?.focus(); }} />
                <Button size="sm" variant="primary" onClick={addFree} disabled={busy}>أضف</Button>
                <BoxError msg={boxErr} />
              </div>
            ) : !opts.length && <p className="picker__none">لا توجد مصنعية بهذا الاسم. الإدارة تضيفها من الأصناف، أو تعطيك صلاحية «إضافة مصنعية جديدة بالاسم والسعر».</p>)}
          </div>
        )}
      </div>
    </div>
  );
}
