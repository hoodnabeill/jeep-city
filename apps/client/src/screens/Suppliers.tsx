import { useEffect, useId, useState } from "react";
import { Banknote, FilePlus2, History, Pencil, Plus, RotateCcw, Search, Trash2, Truck, UserPlus, X } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Field, GradeBadge, GRADE_LABEL, IconButton, Input, Money, Panel, Segmented, Select, Switch, useFmt, When } from "@jc/ui";
import { uuidv7, toPt, toMilli, cairoDay, ptFieldError, qtyFieldError } from "@jc/core";
import { lineAmount } from "./lines";
import { PageHead, PageState } from "../shell/Shell";
import { queryParam, useCan } from "../lib";
import { api, ApiError } from "../data/api";
import { qs, useAction, useApi } from "../data/hooks";
import type { CatalogHit, Grade, LedgerRow, PaymentMethod, Supplier, SupplierInvoices } from "../data/types";
import { useIsPhone, WhatsAppButton } from "./common";
import { noEnter, TYPE_LABEL, useSubmitOnce } from "./Items";

const NO_SUPPLIER = { name: "", contact: "", phone: "", whatsapp: "", address: "", opening: "", methodId: "", details: "" };
const STATUS: Record<string, { tone: "ok" | "warn" | "bad"; label: string }> = { paid: { tone: "ok", label: "مدفوعة" }, partial: { tone: "warn", label: "جزء" }, unpaid: { tone: "bad", label: "آجل" } };
type PayForm = { id: string; methodId: string; amount: string; reference: string; date: string; note: string; fromCash: boolean }; // id: the form id (phase F), kept until a save succeeds
type OldForm = { edit?: boolean; id: string; ref: string; date: string; due: string; amount: string; note: string; paid: string; methodId: string; reference: string; fromCash: boolean };
const LEDGER_LABEL: Record<string, string> = { opening: "رصيد افتتاحي", purchase: "فاتورة مشتريات", payment: "دفعة", purchase_return: "مرتجع مشتريات", refund_received: "رد نقدي من المورد", old_invoice: "فاتورة قديمة", old_invoice_fix: "تعديل فاتورة قديمة" };

export function Suppliers() {
  const f = useFmt();
  const run = useAction();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(queryParam("id"));
  const [doc, setDoc] = useState<"purchase" | "return" | null>(null);
  const [pay, setPay] = useState<PayForm | null>(null);
  const [old, setOld] = useState<OldForm | null>(null);
  const [tab, setTab] = useState<"invoices" | "ledger">("invoices");
  const [newOpen, setNewOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null); // the supplier being edited (the same dialog as a new one)
  const [ns, setNs] = useState(NO_SUPPLIER);
  const payForm = useId(), newForm = useId(), oldForm = useId();
  const paySubmit = useSubmitOnce(), newSubmit = useSubmitOnce(), oldSubmit = useSubmitOnce();
  const list = useApi<Supplier[]>(`/suppliers?${qs({ q: q.trim() || undefined })}`);
  const methods = useApi<PaymentMethod[]>("/payment-methods");
  const rows = list.data ?? [];
  const s = rows.find((x) => x.id === sel) ?? null;
  const ledger = useApi<LedgerRow[]>(s ? `/suppliers/${s.id}/ledger` : null);
  const invoices = useApi<SupplierInvoices>(s ? `/suppliers/${s.id}/invoices` : null);
  const real = (methods.data ?? []).filter((m) => m.active && !m.isCredit);
  const methodOf = (id: string | null) => methods.data?.find((m) => m.id === id);
  const reload = () => { list.reload(); ledger.reload(); invoices.reload(); };
  const openPay = () => setPay({ id: uuidv7(), methodId: s?.paymentMethodId ?? "cash", amount: "", reference: "", date: cairoDay(), note: "", fromCash: true });
  const openOld = () => setOld({ id: uuidv7(), ref: "", date: cairoDay(), due: "", amount: "", note: "", paid: "", methodId: s?.paymentMethodId ?? "cash", reference: "", fromCash: true });
  const editOld = (v: SupplierInvoices["invoices"][number]) => setOld({ edit: true, id: v.id, ref: v.supplierRef ?? "", date: v.date, due: v.dueDate ?? "", amount: String(v.totalPt / 100), note: v.note ?? "", paid: "", methodId: "cash", reference: "", fromCash: true });
  const openEdit = () => { if (!s) return; setNs({ name: s.name, contact: s.contact ?? "", phone: s.phone ?? "", whatsapp: s.whatsapp ?? "", address: s.address ?? "", opening: "", methodId: s.paymentMethodId ?? "", details: s.paymentDetails ?? "" }); setEditing(s.id); setNewOpen(true); };
  const closeSupplier = () => { setNewOpen(false); setEditing(null); setNs(NO_SUPPLIER); };
  const od = invoices.data;
  const OPEN_ST = STATUS[!od || od.openingRemainingPt === 0 ? "paid" : od.openingRemainingPt < od.openingPt ? "partial" : "unpaid"];
  const payMethod = methodOf(pay?.methodId ?? null), oldMethod = methodOf(old?.methodId ?? null);
  const owed = rows.reduce((a, x) => a + x.balancePt, 0);
  // Why the purchase buttons are greyed out: no supplier at all, or none left by the search.
  const why = !list.data || rows.length ? "" : q.trim() ? "امسح البحث واختار مورد الأول" : "ضيف مورد الأول";
  // The 460px side panel only beside the table on a wide screen; narrower, the grid stacks (app.css).
  const wide = typeof matchMedia !== "undefined" && matchMedia("(min-width: 1101px)").matches;
  // A phone has no room beside the list: the chosen supplier takes the screen, and its ✕ brings the list back.
  const phone = useIsPhone();
  useEffect(() => { if (phone && sel) window.scrollTo({ top: 0 }); }, [phone, sel]);
  return (
    <div className="bo">
      <PageHead title="الموردين والمشتريات" sub={why ? <span role="status">{why}: فاتورة المشتريات والمرتجع بيتعملوا على مورد.</span> : <>علينا للموردين <Money pt={owed} /></>}
        actions={<>
          <Button icon={<UserPlus />} onClick={() => setNewOpen(true)}>مورد جديد</Button>
          <Button icon={<RotateCcw />} disabled={!rows.length} title={why || undefined} onClick={() => setDoc("return")}>مرتجع مشتريات</Button>
          <Button variant="primary" icon={<FilePlus2 />} disabled={!rows.length} title={why || undefined} onClick={() => setDoc("purchase")}>فاتورة مشتريات</Button>
        </>} />
      <PageState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      <div className={s ? phone ? "grid-main-side sup-open" : "grid-main-side" : ""} style={s && wide ? { gridTemplateColumns: "minmax(0, 1fr) 460px" } : undefined}>
        <div>
          <div className="toolbar">
            <div className="input-group grow"><Search /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="اسم المورد أو التليفون" aria-label="بحث في الموردين" /></div>
          </div>
          {list.data && !rows.length ? (q.trim()
            ? <EmptyState icon={<Search />} title="مفيش مورد بالاسم ده" body="جرّب جزء من الاسم أو رقم التليفون." action={<Button onClick={() => setQ("")}>مسح البحث</Button>} />
            : <EmptyState icon={<Truck />} title="مفيش موردين لسه" body="ضيف المورد الأول، وبعدها تقدر تسجّل فواتير المشتريات والمرتجعات والدفعات." action={<Button icon={<UserPlus />} onClick={() => setNewOpen(true)}>مورد جديد</Button>} />
          ) : list.data && <div className="panel"><div className="table-wrap">
            <table className="table">
              <thead><tr><th>المورد</th><th>التليفون</th><th>آخر شراء</th><th className="num">الرصيد المستحق</th><th>واتساب</th></tr></thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.id} className={`is-clickable${x.id === sel ? " is-selected" : ""}`} tabIndex={0} onClick={() => setSel(x.id)} onKeyDown={(e) => e.key === "Enter" && setSel(x.id)}>
                    <td><span className="cell-main">{x.name}</span>{x.contact && <span className="cell-sub">{x.contact}</span>}</td>
                    <td className="num" style={{ textAlign: "right" }}>{f.s(x.phone ?? "—")}</td>
                    <td className="num" style={{ textAlign: "right" }}>{x.lastPurchase ? f.date(x.lastPurchase) : "—"}</td>
                    <td className="num">{x.balancePt !== 0 ? <b><Money pt={x.balancePt} cur={false} /></b> : <span className="subtle">—</span>}</td>
                    <td onClick={(e) => e.stopPropagation()}><WhatsAppButton phone={x.whatsapp} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div></div>}
        </div>
        {s && (
          <aside className="sticky-side">
            <Panel title={s.name} sub={[s.contact, s.address].filter(Boolean).join(" · ")} actions={<><IconButton label="تعديل المورد" onClick={openEdit}><Pencil /></IconButton><IconButton label="إغلاق" onClick={() => setSel(null)}><X /></IconButton></>} flush
              footer={<><Button size="sm" icon={<Banknote />} onClick={openPay}>تسجيل دفعة</Button><Button size="sm" icon={<History />} onClick={openOld}>فاتورة قديمة</Button><Button size="sm" icon={<FilePlus2 />} onClick={() => setDoc("purchase")}>فاتورة مشتريات</Button></>}>
              <div className="row" style={{ padding: "16px 20px", justifyContent: "space-between", borderBottom: "1px solid var(--line)" }}>
                <div><span className="hint-line">الرصيد المستحق للمورد</span><p style={{ font: "700 1.6rem var(--font-lat)" }}><Money pt={s.balancePt} /></p>
                  {(s.paymentMethodId || s.paymentDetails) && <span className="hint-line">{[methodOf(s.paymentMethodId)?.label, s.paymentDetails].filter(Boolean).join(" · ")}</span>}</div>
                <WhatsAppButton phone={s.whatsapp} size="md" label="واتساب" text="السلام عليكم، عايزين نطلب قطع لـ Jeep City الرحاب." />
              </div>
              <div style={{ padding: "12px 20px 4px" }}><Segmented label="عرض" value={tab} onChange={setTab} options={[{ value: "invoices", label: "الفواتير" }, { value: "ledger", label: "كشف الحساب" }]} /></div>
              {tab === "invoices" ? (
                <table className="table table--compact">
                  <thead><tr><th>الفاتورة</th><th className="num">الإجمالي</th><th className="num">المدفوع</th><th className="num">الباقي</th><th>الحالة</th></tr></thead>
                  <tbody>
                    {(invoices.data?.openingPt ?? 0) > 0 && <tr><td><span className="cell-main">رصيد افتتاحي</span></td><td className="num"><Money pt={invoices.data!.openingPt} cur={false} /></td><td className="num"><Money pt={invoices.data!.openingPt - invoices.data!.openingRemainingPt} cur={false} /></td><td className="num"><Money pt={invoices.data!.openingRemainingPt} cur={false} /></td><td><Badge tone={OPEN_ST.tone}>{OPEN_ST.label}</Badge></td></tr>}
                    {(invoices.data?.invoices ?? []).map((v) => (
                      <tr key={v.id}>
                        <td><span className="cell-main">{v.supplierRef || f.s(String(v.number))} {v.kind === "old" && <><Badge>قديمة</Badge> <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => editOld(v)}>تعديل</Button></>}</span><span className="cell-sub"><When iso={v.date} time={false} />{v.dueDate ? <> · استحقاق <When iso={v.dueDate} time={false} /></> : null}</span></td>
                        <td className="num"><Money pt={v.totalPt} cur={false} /></td>
                        <td className="num"><Money pt={v.paidPt} cur={false} /></td>
                        <td className="num" style={{ fontWeight: 700 }}><Money pt={v.remainingPt} cur={false} /></td>
                        <td><Badge tone={STATUS[v.status].tone}>{STATUS[v.status].label}</Badge></td>
                      </tr>
                    ))}
                    {invoices.data && !invoices.data.invoices.length && !(invoices.data.openingPt > 0) && <tr><td colSpan={5} className="hint-line" style={{ textAlign: "center" }}>لا توجد فواتير.</td></tr>}
                  </tbody>
                </table>
              ) : (
                <table className="table table--compact">
                  <thead><tr><th>التاريخ</th><th>البيان</th><th className="num">المبلغ</th><th className="num">الرصيد</th></tr></thead>
                  <tbody>
                    {(ledger.data ?? []).map((r, i) => {
                      const m = methodOf(r.methodId);
                      const sub = [m?.label, r.reference, r.fromCash === false && m?.isCash ? "من برا الخزنة" : null, r.supplierRef && r.kind !== "payment" ? r.supplierRef : null, r.note].filter(Boolean).join(" · ");
                      return <tr key={i}><td><When iso={r.paidAt ?? r.at} time={false} /></td><td>{LEDGER_LABEL[r.kind] ?? r.kind}{sub && <span className="cell-sub">{sub}</span>}</td><td className="num"><Money pt={r.amountPt} cur={false} /></td><td className="num" style={{ fontWeight: 700 }}><Money pt={r.balancePt} cur={false} /></td></tr>;
                    })}
                    {ledger.data?.length === 0 && <tr><td colSpan={4} className="hint-line" style={{ textAlign: "center" }}>لا توجد حركات.</td></tr>}
                  </tbody>
                </table>
              )}
              <p className="hint-line" style={{ padding: "12px 20px" }}>{tab === "ledger" ? "موجب = علينا للمورد · سالب = له علينا." : "الدفعات والمرتجعات بتسدّد الأقدم الأول، والرصيد الافتتاحي قبل الفواتير."}</p>
            </Panel>
          </aside>
        )}
      </div>

      {doc && <PurchaseDialog kind={doc} suppliers={rows} supplierId={s?.id ?? rows[0]?.id} methods={methods.data ?? []} onClose={() => { setDoc(null); reload(); }} />}
      <Dialog open={!!pay} onClose={() => setPay(null)} title={`دفعة للمورد · ${s?.name ?? ""}`}
        footer={<><Button onClick={() => setPay(null)}>رجوع</Button><Button type="submit" form={payForm} variant="primary" disabled={!(toPt(pay?.amount ?? "") > 0) || !!ptFieldError(pay?.amount ?? "") || !s || paySubmit.saving}>{paySubmit.saving ? "جاري الحفظ…" : "حفظ الدفعة"}</Button></>}>
        {pay && <form id={payForm} className="form-grid" style={{ ["--cols" as string]: 2 }} onSubmit={paySubmit.submit(toPt(pay.amount) > 0 && !ptFieldError(pay.amount) && s, async () => {
          const r = await run(() => api(`/suppliers/${s!.id}/payments`, { method: "POST", body: { id: pay.id, methodId: pay.methodId, amountPt: toPt(pay.amount), reference: pay.reference || undefined, paidAt: pay.date || undefined, note: pay.note || undefined, fromCash: payMethod?.isCash ? pay.fromCash : undefined } }), "سُجلت الدفعة.");
          if (r) { setPay(null); reload(); }
        })}>
          <p className="hint-line span-all">الرصيد الحالي للمورد <b><Money pt={s?.balancePt ?? 0} /></b>{s?.paymentDetails && <> · بيانات التحويل: <span className="lat">{s.paymentDetails}</span></>}</p>
          <Field label="المبلغ" required error={ptFieldError(pay.amount)}><Input num type="number" min={0} value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Field>
          <Field label="طريقة الدفع"><Select value={pay.methodId} onChange={(e) => setPay({ ...pay, methodId: e.target.value })}>{real.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select></Field>
          <Field label="التاريخ"><Input type="date" value={pay.date} max={cairoDay()} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></Field>
          <Field label="رقم المرجع" required={!!payMethod?.needsReference}><Input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field>
          <Field label="ملاحظة" className="span-all"><Input value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></Field>
          {payMethod?.isCash && <div className="span-all"><Switch checked={pay.fromCash} onChange={(v) => setPay({ ...pay, fromCash: v })}>من خزنة المحل</Switch></div>}
        </form>}
      </Dialog>
      <Dialog open={!!old} onClose={() => setOld(null)} title={`${old?.edit ? "تعديل فاتورة قديمة" : "فاتورة قديمة"} · ${s?.name ?? ""}`}
        footer={<><Button onClick={() => setOld(null)}>رجوع</Button><Button type="submit" form={oldForm} variant="primary" disabled={!(toPt(old?.amount ?? "") > 0) || !!ptFieldError(old?.amount ?? "") || !!ptFieldError(old?.paid ?? "") || !s || oldSubmit.saving}>{oldSubmit.saving ? "جاري الحفظ…" : old?.edit ? "حفظ التعديل" : "حفظ الفاتورة"}</Button></>}>
        {old && <form id={oldForm} className="form-grid" style={{ ["--cols" as string]: 2 }} onSubmit={oldSubmit.submit(toPt(old.amount) > 0 && (toPt(old.paid || "0") || 0) <= toPt(old.amount) && !ptFieldError(old.amount) && !ptFieldError(old.paid) && s, async () => {
          const paid = toPt(old.paid) > 0 ? toPt(old.paid) : 0;
          const r = old.edit
            ? await run(() => api(`/suppliers/${s!.id}/old-invoices/${old.id}`, { method: "PATCH", body: { supplierRef: old.ref, invoiceDate: old.date, dueDate: old.due || null, amountPt: toPt(old.amount), note: old.note || null } }), "تم تعديل الفاتورة.")
            : await run(() => api(`/suppliers/${s!.id}/old-invoices`, { method: "POST", body: { id: old.id, supplierRef: old.ref || undefined, invoiceDate: old.date, dueDate: old.due || undefined, amountPt: toPt(old.amount), note: old.note || undefined, ...(paid ? { paidPt: paid, methodId: old.methodId, reference: old.reference || undefined, fromCash: oldMethod?.isCash ? old.fromCash : undefined } : {}) } }), "تم تسجيل الفاتورة القديمة على حساب المورد.");
          if (r) { setOld(null); reload(); }
        })}>
          <p className="hint-line span-all">{old.edit ? "تغيير المبلغ بيتسجل في كشف الحساب كتعديل، ومينفعش يبقى أقل من اللي اتدفع وقت تسجيل الفاتورة." : "فاتورة من قبل النظام: بتزوّد اللي علينا للمورد بس، ومبتدخلش المخزن."}</p>
          <Field label="رقم فاتورة المورد"><Input value={old.ref} onChange={(e) => setOld({ ...old, ref: e.target.value })} /></Field>
          <Field label="المبلغ" required error={ptFieldError(old.amount)}><Input num type="number" min={0} value={old.amount} onChange={(e) => setOld({ ...old, amount: e.target.value })} /></Field>
          <Field label="التاريخ" required><Input type="date" value={old.date} max={cairoDay()} onChange={(e) => setOld({ ...old, date: e.target.value })} /></Field>
          <Field label="تاريخ الاستحقاق"><Input type="date" value={old.due} onChange={(e) => setOld({ ...old, due: e.target.value })} /></Field>
          <Field label="ملاحظة" className="span-all"><Input value={old.note} onChange={(e) => setOld({ ...old, note: e.target.value })} /></Field>
          {!old.edit && <Field label="اتدفع منها" hint="اتركه فاضي لو لسه متدفعش حاجة" error={ptFieldError(old.paid) ?? (toPt(old.paid) > toPt(old.amount) ? "أكبر من مبلغ الفاتورة" : undefined)}><Input num type="number" min={0} value={old.paid} onChange={(e) => setOld({ ...old, paid: e.target.value })} /></Field>}
          {!old.edit && toPt(old.paid) > 0 && <>
            <Field label="طريقة الدفع"><Select value={old.methodId} onChange={(e) => setOld({ ...old, methodId: e.target.value })}>{real.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select></Field>
            <Field label="رقم المرجع" required={!!oldMethod?.needsReference}><Input value={old.reference} onChange={(e) => setOld({ ...old, reference: e.target.value })} /></Field>
            {oldMethod?.isCash && <div className="span-all"><Switch checked={old.fromCash} onChange={(v) => setOld({ ...old, fromCash: v })}>من خزنة المحل</Switch></div>}
          </>}
        </form>}
      </Dialog>
      <Dialog open={newOpen} onClose={closeSupplier} title={editing ? "تعديل المورد" : "مورد جديد"}
        footer={<><Button onClick={closeSupplier}>رجوع</Button><Button type="submit" form={newForm} variant="primary" disabled={ns.name.trim().length < 2 || newSubmit.saving}>{newSubmit.saving ? "جاري الحفظ…" : "حفظ"}</Button></>}>
        <form id={newForm} className="form-grid" style={{ ["--cols" as string]: 2 }} onSubmit={newSubmit.submit(ns.name.trim().length >= 2 && !ptFieldError(ns.opening), async () => {
          const body = { name: ns.name, contact: ns.contact || null, phone: ns.phone || null, whatsapp: ns.whatsapp || null, address: ns.address || null, paymentMethodId: ns.methodId || null, paymentDetails: ns.details || null };
          const r = editing
            ? await run(() => api<{ id: string }>(`/suppliers/${editing}`, { method: "PATCH", body }), "تم حفظ بيانات المورد.")
            : await run(() => api<{ id: string }>("/suppliers", { method: "POST", body: { ...body, ...(toPt(ns.opening) > 0 ? { openingBalancePt: toPt(ns.opening) } : {}) } }), "تمت إضافة المورد.");
          if (r) { closeSupplier(); if (!editing) { setQ(""); setSel(r.id); } reload(); }
        })}>
          <Field label="اسم المورد" required><Input value={ns.name} onChange={(e) => setNs({ ...ns, name: e.target.value })} /></Field>
          <Field label="المسؤول"><Input value={ns.contact} onChange={(e) => setNs({ ...ns, contact: e.target.value })} /></Field>
          <Field label="التليفون"><Input num value={ns.phone} onChange={(e) => setNs({ ...ns, phone: e.target.value })} /></Field>
          <Field label="واتساب" hint="موبايل مصري"><Input num value={ns.whatsapp} onChange={(e) => setNs({ ...ns, whatsapp: e.target.value })} /></Field>
          <Field label="العنوان" className="span-all"><Input value={ns.address} onChange={(e) => setNs({ ...ns, address: e.target.value })} /></Field>
          {editing
            ? <p className="hint-line span-all">الرصيد القديم: <b><Money pt={rows.find((x) => x.id === editing)?.openingBalancePt ?? 0} /></b> (مبيتعدلش من هنا. استخدم فاتورة قديمة أو دفعة للتصحيح)</p>
            : <Field label="رصيد قديم علينا للمورد" hint="اختياري" className="span-all" error={ptFieldError(ns.opening)}><Input num type="number" min={0} value={ns.opening} onChange={(e) => setNs({ ...ns, opening: e.target.value })} /></Field>}
          <Field label="طريقة الدفع المعتادة" hint="اختياري"><Select value={ns.methodId} onChange={(e) => setNs({ ...ns, methodId: e.target.value })}><option value="">بدون</option>{real.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select></Field>
          <Field label="بيانات التحويل (رقم حساب / إنستاباي)"><Input value={ns.details} maxLength={300} onChange={(e) => setNs({ ...ns, details: e.target.value })} /></Field>
        </form>
      </Dialog>
    </div>
  );
}

// The names are the ones every other screen shows (TYPE_LABEL, GRADE_LABEL), so «كوبي» here is «كوبي» on the item and its label.
const NEW_TYPES = ["part", "oil", "material", "paint"] as const;
const GRADES: Grade[] = ["original", "copy", "used"];
type NewItem = { name: string; type: (typeof NEW_TYPES)[number]; unit: string; grade: Grade; price: string; code: string; qty: string; cost: string };
type PLine = { key: string; hit: CatalogHit; qty: string; cost: string };
function PurchaseDialog({ kind, suppliers, supplierId, methods, onClose }: { kind: "purchase" | "return"; suppliers: Supplier[]; supplierId?: string; methods: PaymentMethod[]; onClose: () => void }) {
  const f = useFmt();
  const run = useAction();
  const [sup, setSup] = useState(supplierId ?? "");
  const [date, setDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [ref, setRef] = useState("");
  const [payment, setPayment] = useState<"credit" | "paid" | "partial" | "cash">("credit");
  const [paidAmt, setPaidAmt] = useState("");
  const [fromCash, setFromCash] = useState(true);
  const [methodId, setMethodId] = useState("cash");
  const [payRef, setPayRef] = useState("");
  const [lines, setLines] = useState<PLine[]>([]);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<CatalogHit[]>([]);
  const [formId] = useState(uuidv7); // made when the dialog opens: a retry after a lost answer sends the same id (phase F)
  const fid = useId();
  const { saving, submit } = useSubmitOnce();
  const canNew = useCan("item.manage") && kind === "purchase";
  // Paying a purchase now is a supplier payment: only with the cash drawer permission (the server refuses it otherwise).
  const canPay = useCan("cash.manage");
  const [ni, setNi] = useState<NewItem | null>(null); // the inline «صنف جديد» form
  const openNew = () => setNi({ name: q.trim(), type: "part", unit: "قطعة", grade: "original", price: "", code: "", qty: "1", cost: "" });
  const niOk = !!ni && ni.name.trim().length >= 2 && ni.price !== "" && toPt(ni.price) >= 0 && toMilli(ni.qty) > 0 && (toPt(ni.cost || "0") || 0) >= 0 && !ptFieldError(ni.price) && !qtyFieldError(ni.qty) && !ptFieldError(ni.cost);
  // Created right away (client-made ids); a generated-code clash (409) is retried once. Then it is a line like a picked hit.
  const addNew = async () => {
    if (!ni || !niOk) return;
    const itemId = uuidv7(), variantId = uuidv7();
    const body = { id: itemId, code: ni.code.trim() || undefined, nameAr: ni.name.trim(), type: ni.type, unit: ni.unit.trim() || "قطعة", trackStock: true, variants: [{ id: variantId, grade: ni.grade, sellPricePt: toPt(ni.price) }] };
    const post = () => api<{ id: string; code: string }>("/items", { method: "POST", body });
    const r = await run(() => post().catch((e) => (e instanceof ApiError && e.status === 409 && !ni.code.trim() ? post() : Promise.reject(e))), "تم إنشاء الصنف.");
    if (!r) return;
    const hit: CatalogHit = { variantId, itemId, code: r.code ?? ni.code, name: ni.name.trim(), nameEn: null, type: ni.type, unit: body.unit, location: null, grade: ni.grade, trackStock: true, qtyMilli: 0, minQtyMilli: 0, barcode: null };
    setLines((ls) => [...ls, { key: uuidv7(), hit, qty: ni.qty, cost: ni.cost }]);
    setNi(null); setQ(""); setHits([]);
  };
  useEffect(() => {
    if (!q.trim()) { setHits([]); return; }
    const t = setTimeout(() => api<CatalogHit[]>(`/catalog?${qs({ q: q.trim(), kind: "parts" })}`).then((r) => setHits(r.filter((h) => h.trackStock))).catch(() => {}), 150);
    return () => clearTimeout(t);
  }, [q]);
  // The server's rule (core lineValuePt on toMilli × toPt), not floats: the total on screen is the one saved.
  const value = (l: PLine) => lineAmount({ qtyMilli: toMilli(l.qty) || 0, unitPricePt: toPt(l.cost) || 0 });
  const total = lines.reduce((a, l) => a + value(l), 0);
  const payM = methods.find((m) => m.id === methodId);
  const isCash = !!payM?.isCash;
  const pays = kind === "purchase" && (payment === "paid" || payment === "partial");
  const partialOk = payment !== "partial" || (toPt(paidAmt) > 0 && toPt(paidAmt) < total && !ptFieldError(paidAmt));
  const save = async () => {
    const body = kind === "purchase"
      ? { id: formId, supplierId: sup, purchaseDate: date, supplierRef: ref || undefined, payment: payment === "credit" ? "credit" : payment === "partial" ? "partial" : "paid", ...(payment === "partial" ? { paidPt: toPt(paidAmt) } : {}), paidMethodId: methodId, paidReference: payRef || undefined, ...(isCash && payment !== "credit" ? { fromCash } : {}), lines: lines.map((l) => ({ variantId: l.hit.variantId, qtyMilli: toMilli(l.qty), unitCostPt: toPt(l.cost) })) }
      : { id: formId, supplierId: sup, purchaseDate: date, refund: payment === "cash" ? "cash" : "credit", reason: ref, lines: lines.map((l) => ({ variantId: l.hit.variantId, qtyMilli: toMilli(l.qty), unitCostPt: toPt(l.cost) })) };
    const r = await run(() => api<{ number: number }>(kind === "purchase" ? "/purchases" : "/purchase-returns", { method: "POST", body }), kind === "purchase" ? "تم حفظ فاتورة المشتريات ودخلت الكميات المخزن." : "تم حفظ المرتجع وخرجت الكميات من المخزن.");
    if (r) onClose();
  };
  const valid = sup && lines.length && lines.every((l) => toMilli(l.qty) > 0 && toPt(l.cost) >= 0 && !qtyFieldError(l.qty) && !ptFieldError(l.cost)) && (kind === "purchase" || ref.trim().length >= 3) && partialOk && (!pays || !payM?.needsReference || payRef.trim());
  return (
    <Dialog open wide onClose={onClose} title={kind === "purchase" ? "فاتورة مشتريات" : "مرتجع مشتريات"}
      footer={<><span className="hint-line" style={{ marginInlineEnd: "auto" }}>الإجمالي <b><Money pt={total} /></b></span><Button onClick={onClose}>رجوع</Button><Button type="submit" form={fid} variant="primary" disabled={!valid || saving}>{saving ? "جاري الحفظ…" : "حفظ"}</Button></>}>
      <form id={fid} className="stack" style={{ gap: 16 }} onSubmit={submit(valid, save)}>
        <div className="form-grid" style={{ ["--cols" as string]: 3 }}>
          <Field label="المورد" required><Select value={sup} onChange={(e) => setSup(e.target.value)}>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label="التاريخ" hint="سنة-شهر-يوم"><Input num value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label={kind === "purchase" ? "رقم فاتورة المورد" : "سبب المرتجع"} required={kind === "return"}><Input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
          <Field label={kind === "purchase" ? "الدفع" : "طريقة الرد"}>
            <Segmented label="الدفع" value={payment} onChange={setPayment} options={kind === "purchase" ? [{ value: "credit", label: "آجل على الحساب" }, ...(canPay ? [{ value: "partial" as const, label: "جزء مدفوع" }, { value: "paid" as const, label: "مدفوعة" }] : [])] : [{ value: "credit", label: "خصم من الحساب" }, { value: "cash", label: "استلام كاش" }]} />
          </Field>
          {kind === "purchase" && payment === "partial" && <Field label="المبلغ المدفوع" required error={paidAmt && !partialOk ? "لازم يكون أكبر من صفر وأقل من الإجمالي" : undefined}><Input num type="number" min={0} value={paidAmt} onChange={(e) => setPaidAmt(e.target.value)} /></Field>}
          {pays && <Field label="طريقة الدفع"><Select value={methodId} onChange={(e) => setMethodId(e.target.value)}>{methods.filter((m) => m.active && !m.isCredit).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select></Field>}
          {pays && payM?.needsReference && <Field label="رقم المرجع" required><Input value={payRef} onChange={(e) => setPayRef(e.target.value)} /></Field>}
          {pays && isCash && <div className="span-all"><Switch checked={fromCash} onChange={setFromCash}>من خزنة المحل</Switch></div>}
        </div>
        <table className="table table--compact">
          <thead><tr><th>الصنف</th><th className="num" style={{ width: 110 }}>الكمية</th><th className="num" style={{ width: 130 }}>تكلفة الوحدة</th><th className="num" style={{ width: 120 }}>القيمة</th><th style={{ width: 44 }} /></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td><span className="cell-main">{l.hit.name}</span> {l.hit.grade && <GradeBadge grade={l.hit.grade} />}<span className="cell-sub lat">{l.hit.code} · الرصيد {f.n(l.hit.qtyMilli / 1000)}</span></td>
                <td><Input size="sm" num type="number" min={0} value={l.qty} className={qtyFieldError(l.qty) ? "is-invalid" : undefined} aria-invalid={!!qtyFieldError(l.qty)} onChange={(e) => setLines(lines.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x)))} />{qtyFieldError(l.qty) && <span className="field__error" role="alert">{qtyFieldError(l.qty)}</span>}</td>
                <td><Input size="sm" num type="number" min={0} value={l.cost} className={ptFieldError(l.cost) ? "is-invalid" : undefined} aria-invalid={!!ptFieldError(l.cost)} onChange={(e) => setLines(lines.map((x) => (x.key === l.key ? { ...x, cost: e.target.value } : x)))} />{ptFieldError(l.cost) && <span className="field__error" role="alert">{ptFieldError(l.cost)}</span>}</td>
                <td className="num"><Money pt={value(l)} cur={false} /></td>
                <td><IconButton size="sm" label="حذف" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 /></IconButton></td>
              </tr>
            ))}
            {!lines.length && <tr><td colSpan={5} className="hint-line" style={{ textAlign: "center", height: 56 }}>ابحث عن الصنف بالأسفل وأضفه.</td></tr>}
          </tbody>
        </table>
        <div style={{ position: "relative" }}>
          {ni ? (
            <div className="panel" style={{ padding: 16 }}>
              <div className="form-grid" style={{ ["--cols" as string]: 3 }}>
                <Field label="الاسم" required><Input value={ni.name} onKeyDown={noEnter} onChange={(e) => setNi({ ...ni, name: e.target.value })} /></Field>
                <Field label="النوع"><Select value={ni.type} onChange={(e) => setNi({ ...ni, type: e.target.value as NewItem["type"], unit: e.target.value === "oil" ? "لتر" : ni.unit })}>{NEW_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</Select></Field>
                <Field label="الوحدة"><Input value={ni.unit} onKeyDown={noEnter} onChange={(e) => setNi({ ...ni, unit: e.target.value })} /></Field>
                <Field label="الجودة"><Select value={ni.grade} onChange={(e) => setNi({ ...ni, grade: e.target.value as NewItem["grade"] })}>{GRADES.map((g) => <option key={g} value={g}>{GRADE_LABEL[g]}</option>)}</Select></Field>
                <Field label="سعر البيع" required error={ptFieldError(ni.price)}><Input num type="number" min={0} value={ni.price} onKeyDown={noEnter} onChange={(e) => setNi({ ...ni, price: e.target.value })} /></Field>
                <Field label="الكود" hint="يتعمل لوحده لو سبته فاضي"><Input className="lat" dir="ltr" value={ni.code} onKeyDown={noEnter} onChange={(e) => setNi({ ...ni, code: e.target.value })} /></Field>
                <Field label="الكمية" required error={qtyFieldError(ni.qty)}><Input num type="number" min={0} value={ni.qty} onKeyDown={noEnter} onChange={(e) => setNi({ ...ni, qty: e.target.value })} /></Field>
                <Field label="تكلفة الوحدة" error={ptFieldError(ni.cost)}><Input num type="number" min={0} value={ni.cost} onKeyDown={noEnter} onChange={(e) => setNi({ ...ni, cost: e.target.value })} /></Field>
              </div>
              <div className="row" style={{ marginTop: 12, gap: 8 }}><Button type="button" variant="primary" disabled={!niOk} onClick={addNew}>إضافة</Button><Button type="button" onClick={() => setNi(null)}>إلغاء</Button></div>
            </div>
          ) : <>
          <div className="input-group"><Plus /><Input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={noEnter} placeholder="أضف صنفًا: اسم، كود أو باركود" aria-label="إضافة صنف" /></div>
          {canNew && <Button type="button" size="sm" variant="ghost" icon={<Plus />} onClick={openNew}>صنف جديد</Button>}
          {(hits.length > 0 || (canNew && q.trim())) && (
            <div className="picker" role="listbox">
              {hits.map((h) => (
                <button key={h.variantId} type="button" className="picker__row" onClick={() => { setLines([...lines, { key: uuidv7(), hit: h, qty: "1", cost: "" }]); setQ(""); setHits([]); }}>
                  <span><span className="picker__name">{h.name}</span> <span className="picker__meta lat">{h.code}</span></span>
                  <span>{h.grade && <GradeBadge grade={h.grade} />}</span>
                  <span className="picker__stock">{f.n(h.qtyMilli / 1000)} {h.unit}</span>
                  <span />
                </button>
              ))}
              {canNew && !hits.length && <button type="button" className="picker__row" onClick={openNew}><span className="picker__name">+ صنف جديد «{q.trim()}»</span><span /><span /><span /></button>}
            </div>
          )}
          </>}
        </div>
      </form>
    </Dialog>
  );
}
