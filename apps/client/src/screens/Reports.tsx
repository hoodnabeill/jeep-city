import { useEffect, useState, type ReactNode } from "react";
import { cairoDay } from "@jc/core";
import { ArrowDown, ArrowUp, ChevronDown, FileSpreadsheet, Printer, Table2, BarChart3 } from "lucide-react";
import { Button, Input, Money, Panel, Segmented, Select, useFmt } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { useApi } from "../data/hooks";
import { go, queryParam } from "../lib";
import { useIsPhone } from "./common";

export type ReportCol = { key: string; label: string; type: "text" | "date" | "int" | "money" | "qty" };
export type ReportData = { title: string; columns: ReportCol[]; rows: Record<string, unknown>[]; totals?: Record<string, number>; summary?: Record<string, number>; note?: string };

// Categorical slots validated with the dataviz palette checker (light surface): labor, parts, oils, services (violet: orange failed next to the oils yellow).
const SERIES = [
  { key: "labor", label: "المصنعيات", color: "#2a78d6" },
  { key: "parts", label: "قطع الغيار والخامات", color: "#1baf7a" },
  { key: "oils", label: "الزيوت", color: "#eda100" },
  { key: "services", label: "الخدمات", color: "#6a4ce2" },
] as const;
const DOW = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

const shift = (iso: string, days: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
/** The day after the same date n months ago, so "3 months" ends today and covers exactly 3 months. */
function monthsBack(t: string, n: number) {
  const d = new Date(`${t}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function presetRange(p: string): [string, string] {
  const t = cairoDay();
  if (p === "day") return [t, t];
  if (p === "week") return [shift(t, -6), t];
  if (p === "3m" || p === "6m" || p === "12m") return [monthsBack(t, Number(p.slice(0, -1))), t];
  if (p === "year") return [`${t.slice(0, 4)}-01-01`, t];
  return [`${t.slice(0, 7)}-01`, t];
}

/**
 * The window the figures are compared with: the same length just before [from, to] when it had sales,
 * else the same length ending on the last earlier day that did. null: no sales before `from` (lastSale missing).
 */
export function baseRange(from: string, to: string, lastSale?: string): [string, string] | null {
  if (!lastSale) return null;
  const len = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  return lastSale >= shift(from, -len) ? [shift(from, -len), shift(from, -1)] : [shift(lastSale, 1 - len), lastSale];
}

/** One cell, formatted by its column type. */
export function useCell() {
  const f = useFmt();
  return (c: ReportCol, v: unknown) => {
    if (v === null || v === undefined || v === "") return "—";
    if (c.type === "money") return <Money pt={Number(v)} cur={false} />;
    if (c.type === "qty") return f.n(Number(v) / 1000);
    if (c.type === "int") return f.n(Number(v));
    if (c.type === "date") return f.date(String(v));
    return String(v);
  };
}

/** Columns that take money off the bill: shown in the loss colour. */
const DEDUCT_COLS = new Set(["discount"]);

/** How a cell should read at a glance. The classes only style inside .rpt (this screen), so the printed report stays plain. */
function cellTone(c: ReportCol, row: Record<string, unknown>): string | undefined {
  const raw = row[c.key];
  if (c.key === "code") return "rpt-code";
  if (c.type === "text" || c.type === "date") return raw === null || raw === undefined || raw === "" ? "rpt-quiet" : undefined;
  const v = Number(raw);
  if (c.key === "qty" && row.min !== undefined && v <= Number(row.min)) return "rpt-bad"; // at or under the minimum (zero included): reorder
  if (raw === null || raw === undefined || !v) return "rpt-quiet";
  if (c.key === "difference") return v < 0 ? "rpt-bad" : "rpt-ok"; // cash short or over at closing
  if (v < 0 || DEDUCT_COLS.has(c.key)) return "rpt-bad";
  return undefined;
}

export function ReportTable({ r, sticky }: { r: ReportData; sticky?: boolean }) {
  const cell = useCell();
  const num = (c: ReportCol) => c.type !== "text" && c.type !== "date";
  // The figure the report is about (the last totalled money column) leads: bold and tinted down the column.
  const lead = [...r.columns].reverse().find((c) => c.type === "money" && r.totals && c.key in r.totals)?.key;
  const cls = (...xs: (string | false | undefined)[]) => xs.filter(Boolean).join(" ") || undefined;
  return (
    <table className={`table table--compact${sticky ? " table--sticky" : ""}`}>
      <thead><tr>{r.columns.map((c) => <th key={c.key} className={cls(num(c) && "num", c.key === lead && "rpt-lead")}>{c.label}</th>)}</tr></thead>
      <tbody>
        {r.rows.map((row, i) => <tr key={i}>{r.columns.map((c, k) => <td key={c.key} className={cls(num(c) ? "num" : k === 0 && "cell-main", c.key === lead && "rpt-lead", cellTone(c, row))}>{c.key === "section" && i > 0 && r.rows[i - 1].section === row.section ? "" : cell(c, row[c.key])}</td>)}</tr>)}
        {!r.rows.length && <tr><td colSpan={r.columns.length} className="subtle">لا توجد بيانات في هذه الفترة.</td></tr>}
      </tbody>
      {r.totals && r.rows.length > 0 && (
        <tfoot><tr>{r.columns.map((c, k) => <td key={c.key} className={cls(num(c) && "num", c.key === lead && "rpt-lead", k > 0 && c.key in r.totals! && cellTone(c, r.totals!))} style={{ fontWeight: 700 }}>{k === 0 ? "الإجمالي" : c.key in r.totals! ? cell(c, r.totals![c.key]) : ""}</td>)}</tr></tfoot>
      )}
    </table>
  );
}

/** Excel opens UTF-8 CSV with a BOM correctly, Arabic included. */
export function downloadCsv(r: ReportData, from: string, to: string) {
  const val = (c: ReportCol, v: unknown) => v === null || v === undefined ? "" : c.type === "money" ? (Number(v) / 100).toFixed(2) : c.type === "qty" ? String(Number(v) / 1000) : String(v);
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
  const lines = [r.columns.map((c) => q(c.label)).join(","), ...r.rows.map((row) => r.columns.map((c) => q(val(c, row[c.key]))).join(","))];
  if (r.totals) lines.push(r.columns.map((c, k) => (k === 0 ? "الإجمالي" : c.key in r.totals! ? val(c, r.totals![c.key]) : "")).join(","));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.download = `${r.title} ${from} - ${to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** fixed: one report shown on its own screen (the staff performance page), with no report picker. */
export function Reports({ fixed, preset: start = "month" }: { fixed?: string; preset?: string } = {}) {
  const f = useFmt();
  const list = useApi<{ id: string; title: string; ranged: boolean }[]>(fixed ? null : "/reports");
  const [id, setId] = useState(fixed ?? queryParam("r") ?? "sales");
  const [preset, setPreset] = useState(start);
  const [[from, to], setRange] = useState(presetRange(start));
  const [view, setView] = useState<"chart" | "table">("chart");
  const [hover, setHover] = useState<number | null>(null);
  const meta = list.data?.find((x) => x.id === id);
  const q = useApi<ReportData>(`/reports/${id}?from=${from}&to=${to}`);
  const r = q.data;
  // The year before `from` finds the last day with sales, so an empty window just before never leaves the strip with nothing to compare.
  const ranged = id === "sales" && meta?.ranged !== false;
  const hist = useApi<ReportData>(ranged ? `/reports/sales?from=${shift(from, -365)}&to=${shift(from, -1)}` : null);
  const lastSale = hist.data?.rows.map((x) => String(x.date)).filter((d) => d < from).sort().at(-1);
  const base = ranged && !hist.loading && hist.data ? baseRange(from, to, lastSale) : undefined;
  const prev = useApi<ReportData>(base ? `/reports/sales?from=${base[0]}&to=${base[1]}` : null);
  /** Until the advisor picks a period, an empty opening month jumps to the last calendar month that has sales (looked up over 12 months). */
  const [auto, setAuto] = useState(!fixed && start === "month");
  const [fellBack, setFellBack] = useState(false);
  const pick = (p: string) => { setAuto(false); setFellBack(false); setPreset(p); if (p !== "custom") setRange(presetRange(p)); };
  const setDates = (x: [string, string]) => { setAuto(false); setFellBack(false); setRange(x); };
  const cur = q.loading ? undefined : r;
  const look = useApi<ReportData>(auto && id === "sales" && cur && !cur.rows.length ? `/reports/sales?from=${presetRange("12m")[0]}&to=${cairoDay()}` : null);
  const past = look.loading ? undefined : look.data;
  useEffect(() => {
    if (!auto || !cur) return;
    if (id !== "sales" || cur.rows.length) { setAuto(false); return; }
    if (!past) return;
    setAuto(false);
    if (!past.rows.length) return;
    const last = past.rows.map((x) => String(x.date)).sort().at(-1)!;
    const end = new Date(`${last.slice(0, 7)}-01T12:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
    setPreset("custom"); setRange([`${last.slice(0, 7)}-01`, end.toISOString().slice(0, 10)]); setFellBack(true);
  }, [auto, id, cur, past]);
  /** An empty period offers the widest preset in one tap, instead of leaving the advisor to guess. */
  const widen = meta?.ranged !== false && preset !== "12m" ? () => pick("12m") : undefined;
  return (
    <div className="stack bo">
      <PageHead title={fixed ? (r?.title ?? "") : `التقرير العام · ${r?.title ?? meta?.title ?? ""}`} sub={meta?.ranged === false ? "الوضع الحالي" : <>من <span className="num">{f.date(from)}</span> إلى <span className="num">{f.date(to)}</span></>}
        actions={<>
          <Button icon={<FileSpreadsheet />} disabled={!r} onClick={() => r && downloadCsv(r, from, to)}>Excel</Button>
          <Button variant="primary" icon={<Printer />} disabled={!r} onClick={() => go(`/print/report/${id}?from=${from}&to=${to}`)}>طباعة / PDF</Button>
        </>} />
      <div className="toolbar" style={{ marginBottom: 0 }}>
        {!fixed && <Select aria-label="التقرير" style={{ width: 240 }} value={id} onChange={(e) => setId(e.target.value)}>
          {(list.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
        </Select>}
        {meta?.ranged !== false && <>
          <Segmented label="الفترة" value={preset} onChange={pick} options={[{ value: "day", label: "اليوم" }, { value: "week", label: "7 أيام" }, { value: "month", label: "الشهر" }, { value: "3m", label: "3 شهور" }, { value: "6m", label: "6 شهور" }, { value: "12m", label: "12 شهر" }, { value: "year", label: "السنة" }, { value: "custom", label: "فترة مخصصة" }]} />
          {preset === "custom" && <>
            <Input type="date" aria-label="من" value={from} max={to} onChange={(e) => e.target.value && setDates([e.target.value, to])} style={{ width: 145 }} />
            <Input type="date" aria-label="إلى" value={to} min={from} onChange={(e) => e.target.value && setDates([from, e.target.value])} style={{ width: 145 }} />
          </>}
        </>}
      </div>
      {fellBack && <p className="rpt-fellback" role="status">الشهر الحالي لسه مفيهوش مبيعات، فبنعرض آخر شهر فيه مبيعات. <button type="button" onClick={() => pick("month")}>اعرض الشهر الحالي</button></p>}
      <PageState loading={q.loading && !r} error={q.error} onRetry={q.reload} />
      {r && id === "sales" && <SalesView r={r} prev={base === null ? null : base && !prev.loading ? prev.data : undefined} base={base ?? undefined} from={from} view={view} setView={setView} hover={hover} setHover={setHover} widen={widen} />}
      {r && (id === "daily" || id === "income") && <StatementView r={r} daily={id === "daily"} />}
      {r && id !== "sales" && id !== "daily" && id !== "income" && <Panel title={r.title} flush>{r.rows.length ? <div className="table-wrap rpt" style={{ maxHeight: 560, overflow: "auto" }}><ReportTable r={r} sticky /></div> : <NoData widen={widen} now={meta?.ranged === false} />}</Panel>}
      {r?.note && <p className="hint-line">{r.note}</p>}
    </div>
  );
}

/** Rows that close a section: shaded and bold, like a statement's subtotal lines. */
const SUBTOTALS = new Set(["إجمالي اللي اتحصّل فعلًا", "صافي حركة الخزنة", "صافي الإيرادات", "مجمل الربح", "إجمالي المصروفات"]);
const NET = "صافي الربح";
/** Lines that are taken off: shown red with a minus. The daily report sends them as positive sums, the income statement already negative. */
const DEDUCT = new Set(["الخصومات", "مرتجعات المبيعات", "تكلفة القطع المباعة", "المصروفات", "الحوافز", "المرتجعات بعد رجوع القطع", "ناقص: مرتجعات المبيعات", "تكلفة القطع المباعة بعد المرتجع", "إجمالي المصروفات"]);
/** Daily-report lines that break down the line above them: indented and quieter. */
const CHILD = new Set(["المصنعيات", "قطع الغيار", "الزيوت", "الخامات والدهان"]);
const OUT_SECTION = "المصروفات والمدفوعات";

/** Daily report and income statement: the four figures that matter first, then one card per section with its subtotal lines and the net profit called out. */
function StatementView({ r, daily }: { r: ReportData; daily: boolean }) {
  const f = useFmt();
  /** Always two decimals and the currency, and never "-0". */
  const money = (pt: number) => <Money pt={pt || 0} />;
  const deduct = (item: string, sec: string) =>
    DEDUCT.has(item) || item.startsWith("رد فلوس لعميل") || (sec === OUT_SECTION && !item.startsWith("سداد من الموظفين")) || (!daily && sec === "المصروفات");
  const v = (item: string) => Number(r.rows.find((x) => x.item === item)?.amount ?? 0);
  const pct = (a: number, b: number) => (b ? `⁦${f.n(Math.round((a / b) * 100))}%⁩` : "—"); // isolated so the % stays after the number in RTL
  const sections = [...new Set(r.rows.map((x) => String(x.section)))];
  const phone = useIsPhone();
  const [openSec, setOpenSec] = useState<string[]>([]); // a phone shows the figures on top; each section opens on a tap
  const profit = v(NET);
  const base = daily ? v("المبيعات من غير ضريبة") : v("صافي الإيرادات");
  const all: { label: string; pt: number; note: ReactNode; tone?: "ok" | "bad" }[] = daily
    ? [
      { label: "المبيعات", pt: v("البيانات والبيع المباشر"), note: <>{f.n(Number(r.rows.find((x) => x.item === "البيانات والبيع المباشر")?.count ?? 0))} بيان · خصومات <Money pt={v("الخصومات")} cur={false} /></> },
      { label: "اتحصّل فعلًا", pt: v("إجمالي اللي اتحصّل فعلًا"), note: `${pct(v("إجمالي اللي اتحصّل فعلًا"), v("البيانات والبيع المباشر"))} من المبيعات` },
      { label: "صافي حركة الخزنة", pt: v("صافي حركة الخزنة"), note: "اللي دخل الخزنة ناقص اللي خرج" },
      { label: NET, pt: profit, note: `هامش ${pct(profit, base)}`, tone: profit < 0 ? "bad" : profit > 0 ? "ok" : undefined },
    ]
    : [
      { label: "صافي الإيرادات", pt: base, note: "من غير ضريبة وبعد المرتجعات" },
      { label: "مجمل الربح", pt: v("مجمل الربح"), note: `هامش ${pct(v("مجمل الربح"), base)}` },
      { label: "إجمالي المصروفات", pt: -v("إجمالي المصروفات"), note: `${pct(-v("إجمالي المصروفات"), base)} من الإيرادات` },
      { label: NET, pt: profit, note: `هامش ${pct(profit, base)}`, tone: profit < 0 ? "bad" : profit > 0 ? "ok" : undefined },
    ];
  // Without «يشوف سعر التكلفة والربح» the server sends no profit rows: no «صافي الربح 0.00» in their place.
  const kpis = r.rows.some((x) => x.item === NET) ? all : all.filter((k) => k.label !== NET);
  return (
    <>
      <div className="strip">
        {kpis.map((k) => (
          <div className={`strip__cell${k.label === NET ? " fin-kpi--net" : ""}`} key={k.label}>
            <span className="strip__label">{k.label}</span>
            <span className={`strip__value${k.tone ? ` fin-${k.tone}` : ""}`}>{money(k.pt)}</span>
            <span className="strip__note">{k.note}</span>
          </div>
        ))}
      </div>
      <div className="fin-cols">
        {sections.map((sec) => (
          <Panel key={sec} title={sec} flush className={phone && !openSec.includes(sec) ? "fin-card panel--folded" : "fin-card"}
            actions={phone ? <button type="button" className="fold-link" aria-expanded={openSec.includes(sec)} onClick={() => setOpenSec(openSec.includes(sec) ? openSec.filter((x) => x !== sec) : [...openSec, sec])}>{openSec.includes(sec) ? "إخفاء" : "التفاصيل"}<ChevronDown aria-hidden /></button> : undefined}>
            <table className="fin-table">
              <thead><tr><th scope="col">البند</th><th scope="col" className="num">{r.rows.some((x) => x.section === sec && x.amount != null) ? "المبلغ" : "العدد"}</th></tr></thead>
              <tbody>
                {r.rows.filter((x) => x.section === sec).map((x, i) => {
                  const item = String(x.item), count = x.count as number | null | undefined, amt = x.amount as number | null;
                  const minus = amt !== null && deduct(item, sec);
                  const shown = amt === null ? count ?? null : minus ? -Math.abs(amt) : amt; // the workshop rows carry only a count
                  const cls = item === NET ? (profit < 0 ? "fin-row--loss" : "fin-row--net") : SUBTOTALS.has(item) ? "fin-row--sub" : daily && CHILD.has(item) ? "fin-row--child" : undefined;
                  return (
                    <tr key={i} className={`${cls ?? ""}${!shown ? " fin-row--zero" : ""}`.trim() || undefined}>
                      <th scope="row">{item}{amt !== null && count != null && <span className="fin-count" title="العدد">{f.n(count)}</span>}</th>
                      <td className={`num${item !== NET && shown !== null && shown < 0 ? " fin-bad" : ""}`}>{shown === null ? "—" : amt === null ? f.n(shown) : money(shown)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>
        ))}
      </div>
    </>
  );
}

/** Nothing sold or recorded in the chosen period: one quiet line, with the wider period one tap away. */
function NoData({ widen, now }: { widen?: () => void; now?: boolean }) {
  return (
    <div className="rpt-none" role="status">
      <BarChart3 size={18} aria-hidden />
      <span>{now ? "لا توجد بيانات حاليًا." : "لا توجد بيانات في هذه الفترة."}</span>
      {widen && <Button size="sm" onClick={widen}>اعرض آخر 12 شهر</Button>}
    </div>
  );
}

/** A strip figure with its change against the baseline: the big number with a coloured arrow chip beside it, then the baseline figure under it. Higher is better for every figure on this strip.
 *  prev: undefined while the baseline loads, null when there is no baseline at all. */
function Fig({ cur, prev, tone }: { cur: number; prev?: number | null; tone?: string }) {
  const f = useFmt();
  const value = <span className={`strip__value${tone ? ` ${tone}` : ""}`}><Money pt={cur} /></span>;
  if (prev === undefined) return <><span className="rpt-fig">{value}</span><span className="rpt-was" /></>; // still loading: keep the lines' height, say nothing yet
  if (prev === null) return <><span className="rpt-fig">{value}<b className="rpt-chip rpt-chip--flat" title="مفيش مبيعات في السنة اللي قبل الفترة دي">—</b></span><span className="rpt-was">مفيش فترة سابقة للمقارنة</span></>;
  const pct = prev ? ((cur - prev) / Math.abs(prev)) * 100 : 0;
  const up = pct >= 0, flat = Math.abs(pct) < 0.5;
  // This figure was zero in the baseline: no % to give.
  const chip = !prev ? (cur ? <b className="rpt-chip rpt-chip--up"><ArrowUp size={14} aria-hidden />جديد</b> : <b className="rpt-chip rpt-chip--flat">بدون تغيير</b>)
    : <b className={`rpt-chip rpt-chip--${flat ? "flat" : up ? "up" : "down"}`}>
      {!flat && (up ? <ArrowUp size={14} aria-label="زيادة" /> : <ArrowDown size={14} aria-label="نقص" />)}{`⁦${f.n(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0)}%⁩`}
    </b>;
  return <><span className="rpt-fig">{value}{chip}</span><span className="rpt-was">الفترة السابقة <Money pt={prev} /></span></>;
}

/** prev: the baseline report; undefined while it loads, null when nothing sold in the year before. */
function SalesView({ r, prev, base, from, view, setView, hover, setHover, widen }: { r: ReportData; prev?: ReportData | null; base?: [string, string]; from: string; view: "chart" | "table"; setView: (v: "chart" | "table") => void; hover: number | null; setHover: (i: number | null) => void; widen?: () => void }) {
  const f = useFmt();
  /** A baseline figure: undefined while it loads, null when there is no baseline. */
  const was = (v: (t: Record<string, number>) => number) => (prev ? v(prev.totals ?? {}) : prev);
  const days = r.rows.map((d) => ({ date: String(d.date), count: Number(d.count), labor: Number(d.labor), parts: Number(d.parts) + Number(d.materials), oils: Number(d.oils), services: Number(d.services ?? 0), total: Number(d.total) }));
  const t = r.totals ?? {}, s = r.summary ?? {};
  const gross = (t.labor ?? 0) + (t.parts ?? 0) + (t.materials ?? 0) + (t.oils ?? 0) + (t.services ?? 0);
  const share = (v: number) => (gross ? Math.round((v / gross) * 100) : 0);
  const max = Math.max(1, ...days.map((d) => d.labor + d.parts + d.oils + d.services));
  const step = 10 ** Math.max(0, String(Math.round(max / 100)).length - 1) * 100;
  const top = Math.ceil(max / step) * step;
  const ticks = [0, top / 2, top];
  // Under 3 days a bar chart says nothing the table doesn't: show the table and drop the toggle.
  const chart = view === "chart" && days.length >= 3;
  return (
    <>
      <div className={`strip rpt-kpis${days.length ? "" : " rpt-kpis--empty"}`}>
        <div className="strip__cell rpt-kpi--lead"><span className="strip__label">إجمالي المبيعات</span><Fig cur={t.total ?? 0} prev={was((p) => p.total ?? 0)} /><span className="strip__note">{f.n(t.count ?? 0)} بيان · خصم <Money pt={t.discount ?? 0} cur={false} /></span></div>
        {[{ ...SERIES[0], v: t.labor ?? 0, p: was((p) => p.labor ?? 0) }, { ...SERIES[1], v: (t.parts ?? 0) + (t.materials ?? 0), p: was((p) => (p.parts ?? 0) + (p.materials ?? 0)) }, { ...SERIES[2], v: t.oils ?? 0, p: was((p) => p.oils ?? 0) }, { ...SERIES[3], v: t.services ?? 0, p: was((p) => p.services ?? 0) }].map((x) => (
          <div className="strip__cell" key={x.key}>
            <span className="strip__label" style={{ display: "flex", alignItems: "center", gap: 8 }}><i style={{ width: 10, height: 10, background: x.color, display: "inline-block" }} />{x.label}</span>
            <Fig cur={x.v} prev={x.p} />
            <span className="strip__note">{f.n(share(x.v))}% من المبيعات</span>
          </div>
        ))}
        {/* No profit for a user without «يشوف سعر التكلفة والربح»: the server leaves it out of the summary. */}
        {s.profitPt !== undefined && <div className="strip__cell"><span className="strip__label">صافي الربح</span>
          <Fig cur={s.profitPt ?? 0} prev={prev ? prev.summary?.profitPt ?? 0 : prev} tone={(s.profitPt ?? 0) < 0 ? "rpt-bad" : (s.profitPt ?? 0) > 0 ? "rpt-ok" : undefined} />
          <span className="strip__note">تكلفة القطع <Money pt={s.cogsPt ?? 0} cur={false} /> · مصروفات <Money pt={s.expensesPt ?? 0} cur={false} /></span></div>}
      </div>
      {base && prev !== null && <p className="rpt-vs">{base[1] === shift(from, -1) ? "مقارنة بالفترة اللي قبلها بنفس الطول" : "مقارنة بآخر فترة فيها مبيعات بنفس الطول"}: من <span className="num">{f.date(base[0])}</span> إلى <span className="num">{f.date(base[1])}</span></p>}
      <Panel title="المبيعات اليومية" actions={days.length >= 3 &&
        <Segmented size="sm" label="طريقة العرض" value={view} onChange={setView} options={[{ value: "chart", label: <><BarChart3 size={15} />رسم</> }, { value: "table", label: <><Table2 size={15} />جدول</> }]} />}>
        {!days.length ? <NoData widen={widen} /> : chart ? (
          <div className="stack" style={{ gap: 12 }}>
            <div className="key" aria-hidden>{SERIES.map((x) => <span key={x.key}><i style={{ background: x.color }} />{x.label}</span>)}</div>
            <div style={{ position: "relative", paddingInlineEnd: 56 }}>
              {ticks.map((tk) => (
                <div key={tk} aria-hidden style={{ position: "absolute", insetInline: 0, bottom: `${(tk / top) * 220}px`, borderTop: `1px ${tk ? "dashed" : "solid"} var(--line)`, pointerEvents: "none" }}>
                  <span className="num" style={{ position: "absolute", left: 0, top: -9, fontSize: 11, color: "var(--text-muted)", background: "var(--surface)", paddingInline: 4 }}>{f.n(tk / 100000)}k</span>
                </div>
              ))}
              <div className="bars" role="img" aria-label="المبيعات اليومية مقسمة إلى مصنعيات وقطع غيار وزيوت وخدمات. التفاصيل في عرض الجدول." style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 56px))`, justifyContent: "space-around" }}>
                {days.map((d, i) => {
                  const sum = d.labor + d.parts + d.oils + d.services || 1;
                  return (
                    <div key={d.date} className="bars__col" style={{ height: `${(sum / top) * 100}%`, alignSelf: "end", gap: 2 }} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                      {SERIES.map((x) => <span key={x.key} style={{ height: `${(d[x.key] / sum) * 100}%`, background: x.color }} />)}
                      {hover === i && (
                        <div className="bar-tip">
                          <b>{DOW[new Date(`${d.date}T12:00:00Z`).getUTCDay()]} {f.date(d.date)}</b><br />
                          {SERIES.map((x) => <span key={x.key} style={{ display: "flex", gap: 12, justifyContent: "space-between" }}><span><i style={{ width: 8, height: 8, background: x.color, display: "inline-block", marginInlineEnd: 6 }} />{x.label}</span><span className="num"><Money pt={d[x.key]} cur={false} /></span></span>)}
                          <span style={{ display: "flex", gap: 12, justifyContent: "space-between", borderTop: "1px solid #444", marginTop: 4, paddingTop: 4 }}><span>الإجمالي ({f.n(d.count)} بيان)</span><b className="num"><Money pt={d.total} cur={false} /></b></span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="bars__x" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 56px))`, justifyContent: "space-around" }}>
                {days.map((d, i) => <span key={d.date}>{i % Math.max(1, Math.ceil(days.length / 8)) === 0 || i === days.length - 1 ? f.date(d.date).slice(5) : ""}</span>)}
              </div>
            </div>
            <p className="hint-line">مرّر الماوس على أي يوم لتفاصيله.</p>
          </div>
        ) : (
          <div className={`table-wrap rpt${days.length === 1 ? " rpt--one" : ""}`} style={{ maxHeight: 420, overflow: "auto" }}><ReportTable r={r} sticky /></div>
        )}
      </Panel>
    </>
  );
}
