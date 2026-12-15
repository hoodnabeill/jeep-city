import { useEffect, useRef, useState } from "react";
import { PenLine, Plus, Save, Search, SearchX, Trash2, X } from "lucide-react";
import { Badge, Button, EmptyState, Field, GradeBadge, IconButton, Input, Money, Panel, Segmented, Select, useFmt } from "@jc/ui";
import { ptError, qtyError, toMilli, toPt, uuidv7, type Category } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { go, useCan } from "../lib";
import { api } from "../data/api";
import { qs, useAction, useApi, useSetting } from "../data/hooks";
import type { CatalogHit, Customer, PaymentMethod } from "../data/types";
import { lineAmount, NO_VAT, totalsOf, wordsOf, type Vat } from "./lines";
import { SearchTools } from "./SearchTools";
import { isInstapay, ReceiverPick, useReceivers } from "./Receiver";

/** One sale line: a catalog item (parts, oil, labor, services), or a typed «بند حر» with its own name and price. */
type SaleLine = { key: string; hit: CatalogHit | null; name: string; category: Category; unitPricePt: number; qty: string };
type FreeKind = "service" | "part" | "labor";
const FREE_KINDS: { value: FreeKind; label: string }[] = [{ value: "service", label: "خدمة" }, { value: "part", label: "قطعة" }, { value: "labor", label: "مصنعية" }];
type Buyer = { name: string | null; mobile: string | null };
type SaleRow = {
  id: string; number: number; date: string; status: "final" | "cancelled"; counter: boolean; buyer: string; mobile: string | null;
  items: string; lineCount: number; amountDuePt: number | null; paidPt: number | null; pricesHidden?: true;
};

/** بيع مباشر: sell over the counter, no car or work order. The buyer is a counter buyer (typed, kept apart) or a registered customer. */
export function DirectSale() {
  const [tab, setTab] = useState<"new" | "log">("new");
  return (
    <div className="stack ds">
      <PageHead back={{ to: "/", label: "الرئيسية" }} title="بيع مباشر" hint="قطع، زيت، خدمة أو مصنعية على الكاونتر بدون سيارة. له ترقيم مستقل."
        actions={<Segmented label="بيع مباشر" value={tab} onChange={setTab} options={[{ value: "new", label: "بيع جديد" }, { value: "log", label: "السجل" }]} />} />
      {tab === "new" ? <NewSale /> : <SaleLog />}
    </div>
  );
}

function NewSale() {
  const f = useFmt();
  const run = useAction();
  const canFree = useCan("labor.free");
  const canOver = useCan("stock.issueOverAvailable");
  const methods = useApi<PaymentMethod[]>("/payment-methods");
  const vat = useSetting<Vat>("vat", NO_VAT);
  // Buyer: a counter buyer by default (name and mobile optional, suggested from past counter sales), or a registered customer.
  const [mode, setMode] = useState<"counter" | "registered">("counter");
  const [buyer, setBuyer] = useState<Buyer>({ name: "", mobile: "" });
  const [sugQ, setSugQ] = useState("");
  const sugs = useApi<Buyer[]>(mode === "counter" && sugQ.trim() ? `/direct-sales/buyers?${qs({ q: sugQ.trim() })}` : null);
  const [cq, setCq] = useState("");
  const customers = useApi<{ rows: Customer[] }>(mode === "registered" && cq.trim().length >= 2 ? `/customers?${qs({ q: cq.trim() })}` : null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  // Items
  const [lines, setLines] = useState<SaleLine[]>([]);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<CatalogHit[]>([]);
  const [free, setFree] = useState<{ name: string; kind: FreeKind; price: string; qty: string } | null>(null);
  const addRef = useRef<HTMLInputElement>(null);
  const [methodId, setMethodId] = useState("cash");
  const [reference, setReference] = useState("");
  const [receiverId, setReceiverId] = useState("");
  const receivers = useReceivers();
  useEffect(() => {
    if (!q.trim()) { setHits([]); return; }
    const t = setTimeout(() => api<CatalogHit[]>(`/catalog?${qs({ q: q.trim() })}`).then(setHits).catch(() => {}), 150);
    return () => clearTimeout(t);
  }, [q]);

  // A counter buyer pays in full: no آجل.
  const payMethods = (methods.data ?? []).filter((x) => x.active && (mode === "registered" || !x.isCredit));
  useEffect(() => { if (methods.data && !payMethods.some((x) => x.id === methodId)) setMethodId(payMethods[0]?.id ?? "cash"); }, [mode, methods.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = payMethods.find((x) => x.id === methodId);

  const addHit = (h: CatalogHit) => {
    const at = lines.findIndex((l) => l.hit?.variantId === h.variantId);
    if (at >= 0) setLines(lines.map((l, k) => (k === at ? { ...l, qty: String(((toMilli(l.qty) || 0) + 1000) / 1000) } : l)));
    // Billing: the server sends sellPricePt to whoever can bill, so `?? 0` only satisfies the optional type.
    else setLines([...lines, { key: uuidv7(), hit: h, name: h.name, category: h.isService ? "service" : h.type, unitPricePt: h.sellPricePt ?? 0, qty: "1" }]);
    setQ(""); setHits([]);
    addRef.current?.focus();
  };
  const freePt = free ? toPt(free.price || "0") : 0;
  const freeQty = free ? toMilli(free.qty || "0") : 0;
  // The approved limits (100,000 units, 10,000,000 EGP), shown under the box like any field error.
  const freePriceErr = free?.price.trim() ? ptError(freePt) : null, freeQtyErr = free?.qty.trim() ? qtyError(freeQty) : null;
  const freeOk = !!free && free.name.trim().length >= 2 && free.price.trim() !== "" && Number.isFinite(freePt) && freePt >= 0 && freeQty > 0 && !freePriceErr && !freeQtyErr;
  const qtyErr = (qty: string) => (qty.trim() ? qtyError(toMilli(qty)) : null);
  const addFree = () => {
    if (!free || !freeOk) return;
    setLines([...lines, { key: uuidv7(), hit: null, name: free.name.trim(), category: free.kind, unitPricePt: freePt, qty: free.qty }]);
    setFree(null); setQ("");
    addRef.current?.focus();
  };

  const t = totalsOf(lines.map((l) => ({ category: l.category, qtyMilli: toMilli(l.qty) || 0, unitPricePt: l.unitPricePt })), {}, vat);
  // More than the shelf holds (D-42, as on work orders): an admin writes why, an engineer is refused by the server.
  const over = lines.some((l) => l.hit?.trackStock && toMilli(l.qty) > l.hit.qtyMilli);
  const [overReason, setOverReason] = useState("");
  // One id per sale until it saves (a retry after a lost answer is the same sale), and a double click saves once.
  const saleId = useRef(uuidv7());
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (busy.current) return;
    busy.current = true; setSaving(true);
    try { await doSave(); } finally { busy.current = false; setSaving(false); }
  };
  const doSave = async () => {
    const r = await run(() => api<{ id: string; number: number }>("/direct-sales", { method: "POST", body: {
      id: saleId.current,
      ...(mode === "registered" ? { customerId: customer!.id } : { buyerName: buyer.name?.trim() || undefined, buyerMobile: buyer.mobile?.trim() || undefined }),
      lines: lines.map((l) => (l.hit
        ? { variantId: l.hit.variantId, qtyMilli: toMilli(l.qty) }
        : { name: l.name, category: l.category, qtyMilli: toMilli(l.qty), unitPricePt: l.unitPricePt })),
      payments: t.amountDuePt ? [{ methodId, amountPt: t.amountDuePt, reference: reference || undefined, receiverId: isInstapay(methodId) ? receiverId || undefined : undefined }] : [],
      reason: over && overReason.trim() ? overReason.trim() : undefined,
    } }), "تم حفظ البيع المباشر.");
    if (r) go(`/statements/${r.id}`);
  };
  // One payment carries the whole amount, and a payment is at most 10,000,000 EGP.
  const dueErr = ptError(t.amountDuePt);
  const valid = (mode === "counter" || customer) && lines.length > 0 && lines.every((l) => toMilli(l.qty) > 0 && !qtyErr(l.qty)) && !dueErr && (!m?.needsReference || reference.trim()) && (!over || !canOver || overReason.trim());
  const typeBuyer = (patch: Partial<Buyer>, typed: string) => { setBuyer({ ...buyer, ...patch }); setSugQ(typed); };
  const sugList = sugQ.trim() ? (sugs.data ?? []).filter((s) => s.name !== buyer.name || s.mobile !== buyer.mobile) : [];

  return (
    <>
      <Panel title="العميل" actions={<Segmented size="sm" label="نوع العميل" value={mode} onChange={setMode} options={[{ value: "counter", label: "عميل كاونتر" }, { value: "registered", label: "عميل مسجل" }]} />}>
        {mode === "counter" ? (
          <div className="ds-buyer">
            <div className="ds-buyer__fields">
              <Field label="الاسم"><Input value={buyer.name ?? ""} onChange={(e) => typeBuyer({ name: e.target.value }, e.target.value)} onBlur={() => setTimeout(() => setSugQ(""), 150)} placeholder="اختياري" maxLength={80} autoComplete="off" /></Field>
              <Field label="الموبايل"><Input num inputMode="tel" value={buyer.mobile ?? ""} onChange={(e) => typeBuyer({ mobile: e.target.value }, e.target.value)} onBlur={() => setTimeout(() => setSugQ(""), 150)} placeholder="اختياري" maxLength={20} autoComplete="off" /></Field>
            </div>
            {sugList.length > 0 && (
              <div className="picker ds-buyer__sugs" role="listbox" aria-label="عملاء كاونتر سابقين">
                {sugList.map((s) => (
                  <button key={`${s.name}|${s.mobile}`} type="button" className="picker__row" onMouseDown={(e) => e.preventDefault()} onClick={() => { setBuyer({ name: s.name ?? "", mobile: s.mobile ?? "" }); setSugQ(""); }}>
                    <span className="picker__name">{s.name}</span><span className="num muted">{s.mobile}</span>
                  </button>
                ))}
              </div>
            )}
            <p className="hint-line">عميل الكاونتر مش بيتسجل في قائمة العملاء. البيع له لازم يتدفع كامل.</p>
          </div>
        ) : customer ? (
          <div className="row" style={{ justifyContent: "space-between" }}><b>{customer.name} <span className="num muted">{customer.mobile}</span></b><Button size="sm" variant="ghost" onClick={() => setCustomer(null)}>تغيير</Button></div>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            <div className="input-group"><Search /><Input value={cq} onChange={(e) => setCq(e.target.value)} placeholder="اسم العميل أو الموبايل" aria-label="بحث عن العميل" autoFocus /></div>
            {(customers.data?.rows ?? []).slice(0, 6).map((c) => <button key={c.id} type="button" className="pop__item" style={{ border: "1px solid var(--line)" }} onClick={() => setCustomer(c)}>{c.name} <span className="num muted">{c.mobile}</span></button>)}
            {cq.trim().length >= 2 && customers.data?.rows.length === 0 && <p className="hint-line">لا يوجد عميل بهذا الاسم. أضفه من «العملاء والسيارات» أولًا، أو بيع له كعميل كاونتر.</p>}
          </div>
        )}
      </Panel>

      <Panel title="الأصناف" flush>
        {lines.length > 0 && (
          <table className="table table--compact ds-lines">
            <thead><tr><th>الصنف</th><th className="num" style={{ width: 120 }}>الكمية</th><th className="num">السعر</th><th className="num">القيمة</th><th style={{ width: 44 }} /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td>
                    <span className="cell-main">{l.name}</span> {l.hit?.grade && <GradeBadge grade={l.hit.grade} />}
                    {l.hit ? <span className="cell-sub lat">{l.hit.code}</span> : <span className="cell-sub">بند حر · {FREE_KINDS.find((k) => k.value === l.category)?.label}</span>}
                  </td>
                  <td><Input size="sm" num type="number" min={0} step={l.hit?.type === "oil" ? 0.5 : 1} value={l.qty} aria-label={`كمية ${l.name}`} className={qtyErr(l.qty) ? "is-invalid" : undefined} aria-invalid={!!qtyErr(l.qty)} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, qty: e.target.value } : x)))} />{qtyErr(l.qty) && <span className="field__error" role="alert">{qtyErr(l.qty)}</span>}</td>
                  <td className="num"><Money pt={l.unitPricePt} cur={false} /></td>
                  <td className="num"><Money pt={lineAmount({ qtyMilli: toMilli(l.qty) || 0, unitPricePt: l.unitPricePt })} cur={false} /></td>
                  <td><IconButton size="sm" label="حذف" onClick={() => setLines(lines.filter((_, k) => k !== i))}><Trash2 /></IconButton></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="ds-add">
          <div className="ds-add__row">
            <div className="input-group grow"><Plus /><Input ref={addRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="اسم الصنف أو الخدمة، الكود أو امسح الباركود" aria-label="إضافة صنف"
              onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) { e.preventDefault(); addHit(hits[0]); } if (e.key === "Escape") setQ(""); }} /><span className="input-group__end"><SearchTools onText={setQ} voice={false} /></span></div>
            {canFree && <Button icon={<PenLine />} onClick={() => setFree(free ? null : { name: q.trim(), kind: "service", price: "", qty: "1" })} aria-expanded={!!free}>بند حر</Button>}
          </div>
          {free && (
            <div className="ds-free" role="group" aria-label="بند حر">
              <Field label="الاسم"><Input value={free.name} onChange={(e) => setFree({ ...free, name: e.target.value })} placeholder="مثلًا: غسيل" maxLength={80} autoFocus onKeyDown={(e) => e.key === "Enter" && addFree()} /></Field>
              <Field label="النوع"><Segmented size="sm" label="نوع البند" value={free.kind} onChange={(kind) => setFree({ ...free, kind })} options={FREE_KINDS} /></Field>
              <Field label="السعر" error={freePriceErr}><Input num inputMode="decimal" value={free.price} onChange={(e) => setFree({ ...free, price: e.target.value })} placeholder="بالجنيه" onKeyDown={(e) => e.key === "Enter" && addFree()} /></Field>
              <Field label="الكمية" error={freeQtyErr}><Input num inputMode="decimal" value={free.qty} onChange={(e) => setFree({ ...free, qty: e.target.value })} onKeyDown={(e) => e.key === "Enter" && addFree()} /></Field>
              <div className="ds-free__act">
                <Button variant="secondary" icon={<Plus />} disabled={!freeOk} onClick={addFree}>أضف</Button>
                <IconButton label="إلغاء" onClick={() => setFree(null)}><X /></IconButton>
              </div>
            </div>
          )}
          {hits.length > 0 && (
            <div className="picker ds-picker" role="listbox" aria-label="نتائج البحث">
              {hits.map((h) => {
                const out = h.trackStock && h.qtyMilli <= 0, low = h.trackStock && !out && h.minQtyMilli > 0 && h.qtyMilli <= h.minQtyMilli;
                return (
                  <button key={h.variantId} type="button" className="picker__row" onClick={() => addHit(h)}>
                    <span><span className="picker__name">{h.name}</span> <span className="picker__meta lat">{h.code}</span></span>
                    <span>{h.grade && <GradeBadge grade={h.grade} />}{!h.trackStock && <Badge tone="outline">{h.isService ? "خدمة" : h.type === "labor" ? "مصنعية" : "بدون مخزن"}</Badge>}</span>
                    <span className={`picker__stock${out ? " out" : low ? " low" : ""}`}>{h.trackStock ? `${f.n(h.qtyMilli / 1000)} ${h.unit}` : ""}</span>
                    <span className="num" style={{ fontWeight: 700 }}><Money pt={h.sellPricePt ?? 0} cur={false} /></span>
                  </button>
                );
              })}
            </div>
          )}
          {q.trim().length >= 2 && hits.length === 0 && !free && (
            <p className="picker__none">لا يوجد صنف بهذا الاسم.{canFree ? " اضغط «بند حر» لو هي خدمة أو حاجة مش في الأصناف." : ""}</p>
          )}
        </div>
      </Panel>

      <div className="ds-bar">
        <div className="totals__due ds-bar__due">
          <span className="totals__due-label"><span>المطلوب</span></span>
          <span className="totals__due-value"><Money pt={t.amountDuePt} /></span>
          <span className="totals__words">{f.hidden ? "" : wordsOf(t.amountDuePt)}</span>
          {dueErr && !f.hidden && <span className="field__error" role="alert">{dueErr} قسّم البيع على أكتر من فاتورة.</span>}
        </div>
        <div className="ds-bar__pay">
          <Field label="طريقة الدفع"><Select value={methodId} onChange={(e) => { setMethodId(e.target.value); setReceiverId(""); }}>{payMethods.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</Select></Field>
          {isInstapay(methodId) && receivers.length > 0 && <Field label="استلمها"><ReceiverPick receivers={receivers} value={receiverId} onPick={(r) => { setReceiverId(r?.id ?? ""); setReference(r ? r.number : receiverId ? "" : reference); }} /></Field>}
          {m?.needsReference && <Field label="رقم المرجع" required><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
          {over && canOver && <Field label="سبب البيع بأكتر من الرصيد" required><Input value={overReason} maxLength={300} onChange={(e) => setOverReason(e.target.value)} placeholder="مثال: القطع على الرف ومتسجلتش" /></Field>}
          <Button variant="primary" size="lg" icon={<Save />} disabled={!valid || saving} onClick={() => void save()}>{saving ? "جاري الحفظ…" : "حفظ البيع"}</Button>
        </div>
      </div>
      <div className="wo-paybar phone-only">
        <span className="wo-paybar__sum"><span>المطلوب</span><Money pt={t.amountDuePt} /></span>
        <Button variant="primary" icon={<Save />} disabled={!valid || saving} onClick={() => void save()}>{saving ? "جاري الحفظ…" : "حفظ البيع"}</Button>
      </div>
    </>
  );
}

/** «سجل البيع المباشر»: past direct sales, counter buyers marked; old-price rules hide amounts («—»). */
function SaleLog() {
  const f = useFmt();
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const list = useApi<SaleRow[]>(`/direct-sales?${qs({ q: q.trim() || undefined, from: from || undefined, to: to || undefined })}`);
  const rows = list.data ?? [];
  const amt = (pt: number | null) => (pt === null ? <span className="muted">—</span> : <Money pt={pt} cur={false} />);
  const open = (id: string) => go(`/statements/${id}`);
  return (
    <>
      <div className="toolbar">
        <div className="input-group grow"><Search /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="رقم البيع، اسم العميل أو الموبايل" aria-label="بحث في البيع المباشر" /></div>
        <label className="ds-date"><span>من</span><Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="ds-date"><span>إلى</span><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <PageState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      {rows.some((r) => r.pricesHidden) && <p className="hint-line">الأسعار القديمة مخفية لحسابك.</p>}
      {list.data && (rows.length ? (
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>رقم</th><th>التاريخ</th><th>العميل</th><th>الموبايل</th><th>الأصناف</th><th className="num">الإجمالي</th><th className="num">المدفوع</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="is-clickable" tabIndex={0} onClick={() => open(r.id)} onKeyDown={(e) => e.key === "Enter" && open(r.id)}>
                    <td className="num" style={{ textAlign: "right", fontWeight: 700 }}>{f.s(r.number)} {r.status === "cancelled" && <Badge tone="bad">ملغي</Badge>}</td>
                    <td className="num" style={{ textAlign: "right" }}>{f.date(r.date)}</td>
                    <td className="cell-main">{r.buyer} {r.counter && <Badge tone="outline">كاونتر</Badge>}</td>
                    <td className="num" style={{ textAlign: "right" }}>{r.mobile ?? "—"}</td>
                    <td className="ds-log__items">{r.items}{r.lineCount > 4 && <span className="muted"> +{f.n(r.lineCount - 4)}</span>}</td>
                    <td className="num">{amt(r.amountDuePt)}</td>
                    <td className="num">{amt(r.paidPt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : <EmptyState icon={<SearchX />} title="مفيش بيع مباشر" body={q || from || to ? "جرّب بحث أو تاريخ تاني." : "أول بيع مباشر هيظهر هنا."} />)}
    </>
  );
}
