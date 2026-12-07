import { useEffect, useRef, useState } from "react";
import { Check, CheckCheck, ClipboardCheck, FileSpreadsheet, ListChecks, Minus, PackageSearch, Plus, Printer, Save, ScanLine, Trash2, XCircle } from "lucide-react";
import { Badge, Button, Dialog, GRADE_LABEL, IconButton, Input, Money, Panel, Segmented, Select, Switch, useFmt, useToast, When } from "@jc/ui";
import { cairoDay, toMilli } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { go, Link, useCan } from "../lib";
import { api, ApiError, isQueued } from "../data/api";
import { invalidateAll, qs, useAction, useApi } from "../data/hooks";
import { useSyncState } from "../data/sync";
import type { Item } from "../data/types";
import { SearchTools } from "./SearchTools";
import { downloadCsv } from "./Reports";
import { countReport, scopeText, STATUS, type Count, type Line } from "./Counts";

type Tab = "all" | "todo" | "diff" | "match";
type Fmt = ReturnType<typeof useFmt>;
type SetQty = (variantId: string, v: string) => Promise<unknown>;
const PAGE = 200;
/** The shelf picker's value for lines with no location (a real shelf name never holds this character). */
const NO_SHELF = "\u0001";
const signed = (f: Fmt, milli: number) => `${milli > 0 ? "+" : milli < 0 ? "−" : ""}${f.n(Math.abs(milli) / 1000)}`;
const diffColor = (m: number | null) => (m === null || m === 0 ? undefined : m < 0 ? "var(--bad)" : "var(--ok)");

/** What the last save of a row did. The waiting numbers are read from the outbox, so «مستني النت» turns into «اتحفظ» once they are sent. */
type RowSave = { s: "pending" | "saved" | "queued"; v: string };
type RowSaves = { typed: Record<string, string>; type: (variantId: string, v: string) => void; st: Record<string, RowSave>; dirty: Line[]; save: (rows: Line[]) => Promise<boolean> };

/** The text after the user stops typing for `ms`: a scanner types the whole code and presses Enter before that. */
function useDebounced(v: string, ms: number) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

/** Typed-but-unsaved counts per row. They live above the table, so a refresh of the sheet never resets what was typed, and a row stays «احفظ» until it is saved. */
function useRowSaves(d: Count, setQty: SetQty): RowSaves {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [st, setSt] = useState<Record<string, RowSave>>({});
  const busy = useRef(new Map<string, { v: string; p: Promise<boolean> }>());
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const type = (variantId: string, v: string) => setTyped((t) => ({ ...t, [variantId]: v }));
  // A typed text goes once the sheet shows the same number (it is then on the server, or in this device's queue).
  useEffect(() => setTyped((t) => {
    const keep = Object.entries(t).filter(([k, v]) => toMilli(v) !== d.lines.find((l) => l.variantId === k)?.countedQtyMilli);
    return keep.length === Object.keys(t).length ? t : Object.fromEntries(keep);
  }), [d.lines]);
  const dirty = d.lines.filter((l) => { const t = typed[l.variantId]; return t !== undefined && t.trim() !== "" && toMilli(t) !== l.countedQtyMilli && st[l.variantId]?.v !== t; });
  /** One save after the other (offline each save patches the same cached sheet); the same number twice (blur, then the row's «احفظ» or Enter) is sent once. */
  const saveOne = (l: Line): Promise<boolean> => {
    const v = typed[l.variantId], cur = busy.current.get(l.variantId);
    if (v === undefined) return Promise.resolve(false);
    if (cur?.v === v) return cur.p;
    setSt((s) => ({ ...s, [l.variantId]: { s: "pending", v } }));
    const p = chain.current.then(async () => {
      const r = await setQty(l.variantId, v);
      setSt((s) => { const { [l.variantId]: _, ...rest } = s; return r === null ? rest : { ...rest, [l.variantId]: { s: isQueued(r) ? "queued" : "saved", v } }; });
      return r !== null;
    });
    const entry = { v, p };
    chain.current = p;
    busy.current.set(l.variantId, entry);
    void p.then(() => { if (busy.current.get(l.variantId) === entry) busy.current.delete(l.variantId); });
    return p;
  };
  /** False when a row did not save. Also waits for saves already running (a blur save), so approve sees every number. */
  const save = async (rows: Line[]) => {
    const mine = rows.map(saveOne);
    return (await Promise.all([...mine, ...[...busy.current.values()].map((e) => e.p)])).every(Boolean);
  };
  return { typed, type, st, dirty, save };
}

export function StockCountDetail({ id }: { id: string }) {
  const c = useApi<Count>(`/stock-counts/${id}`);
  return c.data ? <CountSheet id={id} d={c.data} /> : <PageState loading={c.loading} error={c.error} onRetry={c.reload} />;
}

function CountSheet({ id, d }: { id: string; d: Count }) {
  const f = useFmt();
  const run = useAction();
  const toast = useToast();
  const canApprove = useCan("stockCount.approve");
  const seeCost = useCan("cost.view");
  const [last, setLast] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [shelf, setShelf] = useState("");
  const [filter, setFilter] = useState("");
  const [confirm, setConfirm] = useState<"approve" | "cancel" | null>(null);
  const [printing, setPrinting] = useState(false);
  const open = d.status === "open";
  const scoped = d.scope !== "free";

  const setQty: SetQty = (variantId, v) => {
    const counted = toMilli(v);
    if (!Number.isFinite(counted) || counted < 0) { toast("اكتب العدد رقم موجب.", "warn"); return Promise.resolve(null); }
    return run(() => api(`/stock-counts/${id}/lines`, { method: "PUT", body: { variantId, countedQtyMilli: counted } }));
  };
  const rows = useRowSaves(d, setQty);
  const counted = d.lines.filter((l) => l.countedQtyMilli !== null);
  const todo = d.lines.filter((l) => l.countedQtyMilli === null);
  const diffs = counted.filter((l) => l.diffMilli !== 0);
  const excel = () => { const day = d.createdAt.slice(0, 10); downloadCsv(countReport(d), day, open ? cairoDay() : (d.approvedAt ?? d.createdAt).slice(0, 10)); };

  return (
    <div className="stack cnt">
      <PageHead back={{ to: "/stock-counts", label: "الجرد" }} title={<>جرد: {d.note}</>}
        sub={<>
          <Badge tone={STATUS[d.status].tone} dot>{STATUS[d.status].label}</Badge> · {scopeText(d)} · {d.createdByName ? <>بدأه {d.createdByName}</> : "بدأ"} <When iso={d.createdAt} />
          {d.status === "approved" && d.approvedAt && <> · اعتمده {d.approvedByName ?? "—"} <When iso={d.approvedAt} /></>}
        </>}
        actions={<>
          <Button icon={<Printer />} onClick={() => setPrinting(true)}>طباعة</Button>
          <Button icon={<FileSpreadsheet />} onClick={excel}>Excel</Button>
          {open && canApprove && <>
            <Button icon={<XCircle />} onClick={() => setConfirm("cancel")}>إلغاء الجرد</Button>
            <Button variant="primary" icon={<CheckCheck />} disabled={!d.lines.length} onClick={async () => {
              // A typed number that is not saved yet is saved first, so the review below counts it; if one does not save, nothing is approved.
              if (!(await rows.save(rows.dirty))) return;
              setConfirm("approve");
            }}>اعتماد الفروق</Button>
          </>}
        </>} />

      {open && <ScanBox id={id} d={d} last={last} setLast={setLast} setQty={setQty} />}
      <CountStrip d={d} counted={counted} todo={todo} diffs={diffs} />
      <CountLines id={id} d={d} last={last} setQty={setQty} rows={rows} tab={tab} setTab={setTab} shelf={shelf} setShelf={setShelf} filter={filter} setFilter={setFilter}
        counted={counted} todo={todo} diffs={diffs} />

      <Dialog open={printing} onClose={() => setPrinting(false)} title="طباعة ورقة الجرد">
        <div className="stack cnt-print" style={{ gap: 12 }}>
          <Button block size="lg" icon={<Printer />} onClick={() => go(`/print/stock-count/${id}`)}>ورقة بالأرقام</Button>
          <Button block size="lg" icon={<ClipboardCheck />} onClick={() => go(`/print/stock-count/${id}?blind=1`)}>ورقة للعدّ على الورق (من غير رصيد السيستم)</Button>
          <p className="hint-line">ورقة العدّ على الورق مفيهاش الرصيد ولا الفرق، علشان اللي بيعدّ يكتب اللي شايفه بس.</p>
        </div>
      </Dialog>

      <ApproveDialog key={confirm ?? "closed"} id={id} confirm={confirm} onClose={() => setConfirm(null)} scoped={scoped} todo={todo} diffs={diffs} counted={counted}
        review={() => { setConfirm(null); setShelf(""); setFilter(""); setTab("diff"); }} />
    </div>
  );
}

/** One field for scanning and searching. Enter sends the text to /scan; a pause while typing lists items by name, each with a count box. */
function ScanBox({ id, d, last, setLast, setQty }: { id: string; d: Count; last: string | null; setLast: (v: string) => void; setQty: SetQty }) {
  const f = useFmt();
  const run = useAction();
  const [scan, setScan] = useState("");
  const [err, setErr] = useState("");
  const [flash, setFlash] = useState(0);
  const [pickItem, setPickItem] = useState<Item | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const q = useDebounced(scan.trim(), 300);
  const found = useApi<Item[]>(q.length >= 2 ? `/items?${qs({ q })}` : null);
  const desktop = matchMedia("(pointer: fine)").matches;
  const lastLine = last ? d.lines.find((l) => l.variantId === last && l.countedQtyMilli !== null) : undefined;

  /** ± and the grade buttons: the server adds the delta under the line lock, so quick taps and other phones never lose a piece. */
  const bump = async (variantId: string, delta: 1 | -1) => {
    const r = await run(() => api(`/stock-counts/${id}/scan`, { method: "POST", body: { variantId, delta } }));
    if (r) { setLast(variantId); navigator.vibrate?.(30); }
  };
  /** A failed scan: a longer buzz, a red outline and the message under the field, and the text goes back for the name results. */
  const fail = (code: string, message: string) => {
    setErr(message); setScan((s) => s || code);
    navigator.vibrate?.([80, 60, 80]);
  };
  const scanCode = async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    setScan(""); setPickItem(null); setErr("");
    try {
      const r = await api<{ variantId: string }>(`/stock-counts/${id}/scan`, { method: "POST", body: { code } });
      invalidateAll();
      setLast(r.variantId); setFlash((n) => n + 1);
      navigator.vibrate?.(30);
    } catch (e) {
      if (e instanceof ApiError && e.code === "pick_grade") {
        const items = await api<Item[]>(`/items?${qs({ q: code })}`).catch(() => [] as Item[]);
        // Offline the device answers with the item and its grades itself.
        const item = items.find((i) => i.code === code) ?? (e.details as { item?: Item } | undefined)?.item;
        if (item) setPickItem(item); else fail(code, e.message);
      } else if (e instanceof ApiError && e.status === 404 && code.length >= 2) {
        // Not a label or a code: maybe a name. The text goes back into the field and its name results show under it.
        fail(code, `مفيش باركود ولا كود «${code}». لو ده اسم صنف، اكتب عدده من النتايج اللي تحت.`);
      } else fail(code, e instanceof ApiError ? e.message : "حدث خطأ غير متوقع. حاول مرة أخرى.");
    }
    scanRef.current?.focus();
  };
  const results = (found.data ?? []).filter((i) => i.trackStock).slice(0, 8);

  return (
    <>
      <form className={`cnt-scan${err ? " cnt-scan--bad" : ""}`} onSubmit={(e) => { e.preventDefault(); void scanCode(scan); }}>
        <div className="input-group">
          <ScanLine aria-hidden />
          <Input ref={scanRef} size="lg" value={scan} onChange={(e) => { setScan(e.target.value); setErr(""); }} placeholder="امسح أو اكتب الكود أو الاسم"
            aria-label="بحث عن صنف للجرد" aria-invalid={err ? true : undefined} aria-describedby={err ? "cnt-scan-err" : undefined}
            inputMode="search" enterKeyHint="go" autoComplete="off" autoFocus={desktop} />
          <span className="input-group__end"><SearchTools voice={false} onText={(code) => void scanCode(code)} /></span>
        </div>
        {err && <p className="cnt-scan__err" id="cnt-scan-err" role="alert">{err}</p>}
      </form>
      <p className="sr-only" aria-live="polite">{lastLine ? `اتعدّ ${lastLine.name}: ${f.n(lastLine.countedQtyMilli! / 1000)}` : ""}</p>

      {q.length >= 2 && q === scan.trim() && found.data && (results.length ? (
        <div className="cnt-found" role="group" aria-label="نتايج البحث">
          <table className="table table--compact"><tbody>
            {results.flatMap((i) => i.variants.filter((v) => v.active).map((v) => (
              <tr key={v.id}>
                <td className="cell-main">{i.nameAr}{v.grade && <span className="muted"> · {GRADE_LABEL[v.grade]}</span>}{i.location && <> · <span className="lat muted">{i.location}</span></>}</td>
                <td className="cnt-found__qty"><FoundQty name={i.nameAr} onSave={async (value) => {
                  setScan(""); setErr(""); scanRef.current?.focus();
                  if (await setQty(v.id, value)) setLast(v.id);
                }} /></td>
              </tr>
            )))}
          </tbody></table>
        </div>
      ) : <p className="hint-line">مفيش صنف بيتخزن بالاسم ده.</p>)}
      {q.length >= 2 && q === scan.trim() && !found.data && (found.error
        ? <p className="hint-line" role="alert">تعذر البحث بالاسم. <button type="button" className="link" style={{ border: 0, background: "none", padding: 0 }} onClick={found.reload}>حاول مرة أخرى</button></p>
        : found.loading && <p className="hint-line" aria-live="polite">بيدوّر…</p>)}

      {pickItem ? (
        <div className="cnt-pick" role="group" aria-label={`جودات ${pickItem.nameAr}`}>
          <p><b>{pickItem.nameAr}</b> <span className="lat muted">{pickItem.code}</span> ليه أكتر من جودة. دوس على اللي في إيدك:</p>
          <div className="cnt-pick__btns">
            {pickItem.variants.filter((v) => v.active).map((v) => (
              <Button key={v.id} size="lg" onClick={async () => { setPickItem(null); await bump(v.id, 1); setFlash((n) => n + 1); scanRef.current?.focus(); }}>{v.grade ? GRADE_LABEL[v.grade] : "بدون جودة"}</Button>
            ))}
          </div>
          <Button variant="ghost" onClick={() => setPickItem(null)}>رجوع</Button>
        </div>
      ) : lastLine ? (
        <div key={flash} className={`cnt-last${flash ? " is-flash" : ""}`} role="group" aria-labelledby="cnt-last-cap">
          <div>
            <span className="strip__label" id="cnt-last-cap">آخر صنف اتعدّ</span>
            <Link to={`/items/${lastLine.itemId}`} className="cnt-last__name">{lastLine.name}</Link>
            <span className="cell-sub"><span className="lat">{lastLine.code}</span>{lastLine.grade && <> · {GRADE_LABEL[lastLine.grade]}</>}{lastLine.location && <> · مكانه <span className="lat">{lastLine.location}</span></>} · في السيستم <span className="num">{f.n(lastLine.systemQtyMilli / 1000)}</span></span>
          </div>
          <div className="cnt-step">
            <Button aria-label={`نقّص واحد من ${lastLine.name}`} icon={<Minus />} disabled={!lastLine.countedQtyMilli} onClick={() => void bump(lastLine.variantId, -1)} />
            <output className="cnt-step__n num" aria-label="المعدود">{f.n(lastLine.countedQtyMilli! / 1000)}</output>
            <Button aria-label={`زوّد واحد على ${lastLine.name}`} icon={<Plus />} onClick={() => void bump(lastLine.variantId, 1)} />
          </div>
        </div>
      ) : !err && scan.trim().length < 2 && <p className="hint-line">امسح ملصق أو اكتب اسم الصنف. كل مسحة بتزوّد قطعة، والزرار − و + بيظبطوا العدد.</p>}
    </>
  );
}

/** The count box of a name result: Enter or the «احفظ» button saves it. */
function FoundQty({ name, onSave }: { name: string; onSave: (value: string) => void }) {
  const [v, setV] = useState("");
  const commit = () => { if (v.trim()) { onSave(v); setV(""); } };
  return (
    <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
      <Input size="sm" num placeholder="العدد" aria-label={`عدد ${name}`} inputMode="decimal" enterKeyHint="done" value={v} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
      {v.trim() !== "" && <Button variant="primary" size="sm" icon={<Check />} aria-label={`احفظ عدد ${name}`} onClick={commit}>احفظ</Button>}
    </div>
  );
}

function CountStrip({ d, counted, todo, diffs }: { d: Count; counted: Line[]; todo: Line[]; diffs: Line[] }) {
  const f = useFmt();
  const seeCost = useCan("cost.view");
  const live = d.scope !== "free" && d.status === "open";
  // Out-of-scope scans stay out of «X من Y», as on the list.
  const nDone = counted.filter((l) => l.inScope).length, nAll = d.lines.filter((l) => l.inScope).length;
  const short = diffs.filter((l) => l.diffMilli! < 0).length;
  const shortPt = counted.reduce((a, l) => a + Math.min(0, l.diffValuePt ?? 0), 0);
  const overPt = counted.reduce((a, l) => a + Math.max(0, l.diffValuePt ?? 0), 0);
  return (
    <div className="strip cnt-strip" aria-label="ملخص الجرد">
      <div className="strip__cell">
        <span className="strip__label">اتعدّ</span>
        <span className="strip__value cnt-of"><span className="num">{f.n(live ? nDone : counted.length)}</span>{live && <small> من <span className="num">{f.n(nAll)}</span></small>}</span>
        {live && <span className="cnt-bar" aria-hidden><i style={{ inlineSize: `${nAll ? (nDone / nAll) * 100 : 0}%` }} /></span>}
      </div>
      {live && <div className="strip__cell"><span className="strip__label">لسه</span><span className="strip__value">{f.n(todo.length)}</span></div>}
      <div className="strip__cell">
        <span className="strip__label">فيها فرق</span>
        <span className="strip__value">{f.n(diffs.length)}</span>
        <span className="strip__note">ناقص {f.n(short)} · زيادة {f.n(diffs.length - short)}</span>
      </div>
      {seeCost && <div className="strip__cell">
        <span className="strip__label">قيمة الفرق</span>
        <span className={`strip__value${shortPt + overPt < 0 ? " fin-bad" : shortPt + overPt > 0 ? " fin-ok" : ""}`}><Money pt={shortPt + overPt} /></span>
        <span className="strip__note">ناقص <Money pt={Math.abs(shortPt)} /> · زيادة <Money pt={overPt} /></span>
      </div>}
    </div>
  );
}

function CountLines({ id, d, last, setQty, rows, tab, setTab, shelf, setShelf, filter, setFilter, counted, todo, diffs }: {
  id: string; d: Count; last: string | null; setQty: SetQty; rows: RowSaves; tab: Tab; setTab: (t: Tab) => void; shelf: string; setShelf: (s: string) => void;
  filter: string; setFilter: (s: string) => void; counted: Line[]; todo: Line[]; diffs: Line[];
}) {
  const f = useFmt();
  const run = useAction();
  const seeCost = useCan("cost.view");
  const waiting = useSyncState().waiting;
  const [limit, setLimit] = useState(PAGE);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  useEffect(() => setLimit(PAGE), [tab, filter, shelf]);
  const open = d.status === "open";
  const tabs: { value: Tab; label: string; n: number }[] = [
    { value: "all", label: "الكل", n: d.lines.length },
    ...(d.scope !== "free" && open ? [{ value: "todo" as const, label: "لسه", n: todo.length }] : []),
    { value: "diff", label: "فيها فرق", n: diffs.length },
    { value: "match", label: "مطابق", n: counted.length - diffs.length },
  ];
  // The shelf picker walks an all-store or category count shelf by shelf; a shelf count is one shelf already.
  const shelves = d.scope === "all" || d.scope === "category" ? [...new Set(d.lines.map((l) => l.location ?? NO_SHELF))].sort((a, b) => a === NO_SHELF ? 1 : b === NO_SHELF ? -1 : a < b ? -1 : 1) : [];
  const needle = filter.trim().toLowerCase();
  const shown = d.lines.filter((l) =>
    (tab === "all" || (tab === "todo" ? l.countedQtyMilli === null : tab === "diff" ? !!l.diffMilli : l.diffMilli === 0))
    && (!shelf || (l.location ?? NO_SHELF) === shelf)
    && (!needle || [l.name, l.code, l.barcode, l.location].some((s) => s?.toLowerCase().includes(needle))));

  return (
    <Panel title="أصناف الجرد" icon={<PackageSearch />} flush>
      <div className="toolbar cnt-tools">
        <Segmented label="عرض الأصناف" value={tab} onChange={setTab} options={tabs.map((t) => ({ value: t.value, label: <>{t.label} <span className="cnt-n">{f.n(t.n)}</span></> }))} />
        {shelves.length > 0 && (
          <Select aria-label="الرف" className="cnt-shelf" value={shelf} onChange={(e) => setShelf(e.target.value)}>
            <option value="">كل الرفوف</option>
            {shelves.map((s) => <option key={s} value={s}>{s === NO_SHELF ? "من غير مكان" : s}</option>)}
          </Select>
        )}
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="فلتر: اسم أو كود أو باركود أو رف" aria-label="فلتر الأصناف" />
        {open && rows.dirty.length > 0 && <Button variant="primary" icon={<Save />} onClick={() => void rows.save(rows.dirty)}>احفظ الكل ({f.n(rows.dirty.length)})</Button>}
      </div>
      {!d.lines.length ? <p className="hint-line" style={{ padding: 16 }}>لسه مفيش أصناف معدودة. امسح أول ملصق.</p>
        : !shown.length ? <p className="hint-line" style={{ padding: 16 }}>مفيش أصناف هنا.</p> : (
        <div className="table-wrap"><table className="table cnt-lines">
          <thead><tr><th>المكان</th><th>الصنف</th><th className="num">في السيستم</th><th className="num">المعدود</th><th className="num">الفرق</th>{seeCost && <th className="num">قيمة الفرق</th>}{open && <th />}</tr></thead>
          <tbody>{shown.slice(0, limit).map((l, i) => {
            const t = rows.typed[l.variantId], sv = rows.st[l.variantId];
            const isDirty = rows.dirty.includes(l);
            const queued = waiting.some((m) => m.method === "PUT" && m.path === `/stock-counts/${id}/lines` && m.body?.variantId === l.variantId);
            return (
            <tr key={l.variantId} data-variant={l.variantId} className={l.variantId === last ? "is-selected" : undefined}>
              <td className="lat muted cnt-c-loc">{l.location ?? "—"}</td>
              <td className="cnt-c-item">
                <Link to={`/items/${l.itemId}`} className="cell-main">{l.name}</Link>
                <span className="cell-sub"><span className="lat">{l.code}</span>{l.grade && <> · {GRADE_LABEL[l.grade]}</>}{l.location && <span className="cnt-loc-sm"> · <span className="lat">{l.location}</span></span>}</span>
                {!l.inScope && <Badge tone="warn">مش من نطاق الجرد</Badge>}
              </td>
              <td className="num cnt-c-sys">{f.n(l.systemQtyMilli / 1000)}</td>
              <td className="num cnt-c-qty">{open
                ? <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", justifyContent: "flex-end" }}>
                  <Input size="sm" num value={t ?? (l.countedQtyMilli === null ? "" : String(l.countedQtyMilli / 1000))} onChange={(e) => rows.type(l.variantId, e.target.value)} placeholder="—"
                    aria-label={`المعدود من ${l.name}`} inputMode="decimal" enterKeyHint="next" className="cnt-qty"
                    ref={(el) => { if (el) inputs.current.set(l.variantId, el); else inputs.current.delete(l.variantId); }}
                    onBlur={() => { if (isDirty) void rows.save([l]); }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      const el = e.currentTarget;
                      // The next row is picked before saving: on «لسه» the saved row leaves the list.
                      const next = shown[i + 1] && inputs.current.get(shown[i + 1].variantId);
                      if (isDirty) void rows.save([l]);
                      if (next) { next.focus(); next.select(); } else el.blur();
                    }} />
                  {sv?.s === "pending" ? <Badge tone="neutral">بيحفظ…</Badge>
                    : isDirty ? <Button variant="primary" size="sm" icon={<Check />} aria-label={`احفظ عدد ${l.name}`} onClick={() => void rows.save([l])}>احفظ</Button>
                    : queued ? <Badge tone="warn">مستني النت</Badge>
                    : sv && <Badge tone="ok">اتحفظ</Badge>}
                </div>
                : l.countedQtyMilli === null ? "—" : f.n(l.countedQtyMilli / 1000)}</td>
              <td className="num cnt-c-diff" style={{ fontWeight: 700, color: diffColor(l.diffMilli) }}>{l.diffMilli === null ? "—" : signed(f, l.diffMilli)}</td>
              {seeCost && <td className="num cnt-c-val">{l.diffValuePt === undefined ? "—" : <Money pt={l.diffValuePt} />}</td>}
              {open && <td className="cnt-c-act">{l.countedQtyMilli === null
                ? <Button variant="ghost" size="sm" onClick={() => void setQty(l.variantId, "0")}>مش موجود</Button>
                : <IconButton label={`شيل ${l.name} من الجرد`} onClick={() => run(() => api(`/stock-counts/${id}/lines/${l.variantId}`, { method: "DELETE" }))}><Trash2 /></IconButton>}</td>}
            </tr>
          );})}</tbody>
        </table></div>
      )}
      {shown.length > limit && <div className="row" style={{ justifyContent: "center", padding: 12 }}><Button onClick={() => setLimit(limit + PAGE)}>اعرض 200 كمان ({f.n(limit)} من {f.n(shown.length)})</Button></div>}
    </Panel>
  );
}

/** Approve (with the largest differences to review first) or cancel the count. */
function ApproveDialog({ id, confirm, onClose, review, scoped, counted, todo, diffs }: {
  id: string; confirm: "approve" | "cancel" | null; onClose: () => void; review: () => void; scoped: boolean; counted: Line[]; todo: Line[]; diffs: Line[];
}) {
  const f = useFmt();
  const run = useAction();
  const toast = useToast();
  const seeCost = useCan("cost.view");
  const [zero, setZero] = useState(false);
  const netPt = counted.reduce((a, l) => a + (l.diffValuePt ?? 0), 0);
  const zeroPt = todo.reduce((a, l) => a + (l.stockValuePt ?? 0), 0);
  // Largest value first for whoever sees costs; the rest see the largest quantity first.
  const top = [...diffs].sort((a, b) => seeCost ? Math.abs(b.diffValuePt ?? 0) - Math.abs(a.diffValuePt ?? 0) : Math.abs(b.diffMilli!) - Math.abs(a.diffMilli!)).slice(0, 5);
  return (
    <Dialog open={!!confirm} onClose={onClose} title={confirm === "approve" ? "اعتماد فروق الجرد" : "إلغاء الجرد"}
      footer={<><Button onClick={onClose}>رجوع</Button><Button variant={confirm === "approve" ? "primary" : "danger"} onClick={async () => {
        if (confirm === "cancel") {
          if (await run(() => api(`/stock-counts/${id}/cancel`, { method: "POST" }), "تم إلغاء الجرد.")) onClose();
          return;
        }
        const r = await run(() => api<{ posted: number; zeroed: number; skipped: number }>(`/stock-counts/${id}/approve`, { method: "POST", body: { zeroUncounted: scoped && zero } }));
        if (!r) return;
        onClose();
        toast(`اتعدّل رصيد ${f.n(r.posted)} صنف${r.zeroed ? `، واتصفّر ${f.n(r.zeroed)}` : ""}${r.skipped ? `، و ${f.n(r.skipped)} اتسابوا علشان اتعدّوا في جرد تاني أو اتعملهم تسوية بعد ما اتعدّوا هنا` : ""}.`, r.skipped ? "warn" : "ok");
      }}>{confirm === "approve" ? "اعتماد" : "إلغاء الجرد"}</Button></>}>
      {confirm === "approve" ? <div className="stack" style={{ gap: 12 }}>
        <p>هيتعدل رصيد {f.n(diffs.length)} صنف علشان يبقى زي المعدود{seeCost && <>، وقيمة الفرق <Money pt={netPt} /></>}.</p>
        {top.length > 0 && <div className="cnt-review">
          <table className="table table--compact" aria-label="أكبر الفروق">
            <thead><tr><th>الصنف</th><th>في السيستم ← المعدود</th><th className="num">الفرق</th>{seeCost && <th className="num">القيمة</th>}</tr></thead>
            <tbody>{top.map((l) => (
              <tr key={l.variantId}>
                <td className="cell-main">{l.name}{l.grade && <span className="muted"> · {GRADE_LABEL[l.grade]}</span>}</td>
                <td className="cnt-review__qty"><span className="num">{f.n(l.systemQtyMilli / 1000)}</span> ← <span className="num">{f.n(l.countedQtyMilli! / 1000)}</span></td>
                <td className="num" style={{ fontWeight: 700, color: diffColor(l.diffMilli) }}>{signed(f, l.diffMilli!)}</td>
                {seeCost && <td className="num">{l.diffValuePt === undefined ? "—" : <Money pt={l.diffValuePt} />}</td>}
              </tr>
            ))}</tbody>
          </table>
          <Button variant="ghost" icon={<ListChecks />} onClick={review}>راجع كل الفروق{diffs.length > top.length && <> ({f.n(diffs.length)})</>}</Button>
        </div>}
        {scoped && todo.length > 0 && <div className="cnt-zero">
          <Switch checked={zero} onChange={setZero}>اللي متعدّش اعتبره صفر ({f.n(todo.length)} صنف)</Switch>
          <p className={zero ? "cnt-zero__warn" : "hint-line"}>{zero
            ? <>هيتصفّر رصيد {f.n(todo.length)} صنف{seeCost && <> بقيمة <Money pt={zeroPt} /></>}. اتأكد إنهم مش موجودين فعلًا: بص على الرف والمخزن اللي ورا.</>
            : "اللي متعدّش هيفضل رصيده زي ما هو."}</p>
        </div>}
        <p className="hint-line">الاعتماد مايترجعش، وكل تعديل بيتسجل كحركة «جرد» في كارت الصنف.</p>
      </div> : <p>الجرد هيتقفل من غير ما يغيّر أي رصيد.</p>}
    </Dialog>
  );
}
