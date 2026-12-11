import { useId, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, History, Lock, Minus, Plus, Unlock } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Field, Input, Money, Panel, Segmented, Select, Textarea, useFmt, When } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import type { CashCurrent } from "../data/types";
import { toPt, uuidv7 } from "@jc/core";
import { submitWith, useBusy } from "./StaffEntry";

const KIND: Record<string, string> = {
  statement_payment: "دفعة بيان", debt_payment: "تحصيل مديونية", refund: "رد مبلغ لعميل", expense: "مصروف", supplier_payment: "دفعة لمورد",
  supplier_refund: "رد من مورد", deposit: "إيداع", withdrawal: "سحب", salary: "مرتب",
};
type Session = { id: string; openedAt: string; closedAt: string | null; openingPt: number; expectedPt: number | null; countedPt: number | null; differencePt: number | null; note: string | null };

export function CashDrawer() {
  const f = useFmt();
  const run = useAction();
  const cur = useApi<CashCurrent>("/cash/current");
  const sessions = useApi<Session[]>("/cash/sessions");
  const cats = useApi<{ id: string; name: string; outside: boolean }[]>("/expense-categories");
  const shopCats = (cats.data ?? []).filter((x) => !x.outside); // outside costs are recorded on «مصاريف خارج المحل»
  const [openAmt, setOpenAmt] = useState("");
  const [closeOpen, setCloseOpen] = useState(false);
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  // `id`: the form id, made when the dialog opens and kept until a save succeeds, so a retry or a double tap is applied once (phase F).
  const [exp, setExp] = useState<{ id: string; categoryId: string; amount: string; paidBy: string; notes: string } | null>(null);
  const [mov, setMov] = useState<{ id: string; kind: "deposit" | "withdrawal"; amount: string; note: string } | null>(null);
  const [busy, once] = useBusy(); // one dialog at a time, so one guard for every save on this screen
  const ids = { open: useId(), close: useId(), exp: useId(), mov: useId() };
  const c = cur.data;
  if (!c) return <div className="stack"><PageHead title="صندوق الكاش" /><PageState loading={cur.loading} error={cur.error} onRetry={cur.reload} /></div>;
  const closed = (sessions.data ?? []).filter((s) => s.closedAt);
  const countedPt = toPt(counted) || 0;
  const diff = c.open && counted ? countedPt - c.expectedPt : 0;
  return (
    <div className="stack bo">
      <PageHead title="صندوق الكاش" sub={c.open ? <>يومية مفتوحة منذ <When iso={c.session.openedAt} /></> : "لا توجد يومية مفتوحة"}
        actions={c.open && <>
          <Button icon={<Minus />} onClick={() => setExp({ id: uuidv7(), categoryId: shopCats[0]?.id ?? "", amount: "", paidBy: "", notes: "" })}>مصروف</Button>
          <Button icon={<Plus />} onClick={() => setMov({ id: uuidv7(), kind: "deposit", amount: "", note: "" })}>إيداع / سحب</Button>
          <Button variant="primary" icon={<Lock />} onClick={() => { setCounted(""); setNote(""); setCloseOpen(true); }}>إقفال اليومية</Button>
        </>} />

      {!c.open ? (
        <Panel title="فتح يومية جديدة">
          <form id={ids.open} className="row" style={{ alignItems: "flex-end" }} onSubmit={submitWith(once, () => run(() => api("/cash/open", { method: "POST", body: { openingPt: toPt(openAmt) } }), "تم فتح اليومية."))}>
            <Field label="رصيد الافتتاح (الموجود في الدرج الآن)"><Input num type="number" min={0} value={openAmt} onChange={(e) => setOpenAmt(e.target.value)} style={{ width: 220 }} /></Field>
            <Button variant="primary" type="submit" icon={<Unlock />} disabled={busy || openAmt === ""}>فتح اليومية</Button>
          </form>
        </Panel>
      ) : (
        <>
          <div className="strip">
            <div className="strip__cell"><span className="strip__label">رصيد الافتتاح</span><span className="strip__value"><Money pt={c.session.openingPt} /></span></div>
            <div className="strip__cell"><span className="strip__label">داخل</span><span className="strip__value" style={{ color: "var(--ok)" }}><Money pt={c.inPt} /></span></div>
            <div className="strip__cell"><span className="strip__label">خارج</span><span className="strip__value" style={{ color: "var(--bad)" }}><Money pt={c.outPt} /></span></div>
            <div className="strip__cell" style={{ background: "var(--surface-raised)" }}><span className="strip__label">المفروض في الدرج الآن</span><span className="strip__value"><Money pt={c.expectedPt} /></span><span className="strip__note">الكاش فقط · الفيزا والتحويلات خارج الصندوق</span></div>
          </div>
          <Panel title="حركات اليومية" flush>
            {c.movements.length ? (
              <div className="table-wrap"><table className="table cash-moves">
                <thead><tr><th>الوقت</th><th>الحركة</th><th>ملاحظة</th><th>بواسطة</th><th className="num">المبلغ</th></tr></thead>
                <tbody>
                  {c.movements.map((m) => (
                    <tr key={m.id}>
                      <td><When iso={m.movedAt} /></td>
                      <td><span className="row" style={{ gap: 8 }}>{m.amountPt > 0 ? <ArrowDownLeft size={16} color="var(--ok)" /> : <ArrowUpRight size={16} color="var(--bad)" />}{KIND[m.kind] ?? m.kind}</span></td>
                      <td className="muted">{m.whileClosed && <Badge tone="warn">اتقبضت والدرج مقفول</Badge>} {m.note ?? ""}</td>
                      <td>{m.by}</td>
                      <td className="num" style={{ fontWeight: 700, color: m.amountPt > 0 ? "var(--ok)" : "var(--bad)" }}>{m.amountPt > 0 ? "+" : "−"}<Money pt={Math.abs(m.amountPt)} cur={false} /></td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            ) : <EmptyState icon={<ArrowDownLeft />} title="لا توجد حركات بعد" body="دفعات الكاش من البيانات والمصروفات تظهر هنا تلقائيًا." />}
          </Panel>
        </>
      )}

      <Panel title="آخر اليوميات" flush>
        {!sessions.data ? <PageState loading={sessions.loading} error={sessions.error} onRetry={sessions.reload} /> : !closed.length ? <EmptyState icon={<History />} title="مفيش يوميات اتقفلت لسه" body="كل يومية بتتقفل بتظهر هنا بالمفروض والفعلي والفرق." /> : <div className="table-wrap"><table className="table table--compact">
          <thead><tr><th>الفتح</th><th>الإقفال</th><th className="num">المفروض</th><th className="num">الفعلي</th><th className="num">الفرق</th><th>ملاحظة</th></tr></thead>
          <tbody>
            {closed.map((s) => (
              <tr key={s.id}>
                <td><When iso={s.openedAt} /></td><td><When iso={s.closedAt!} /></td>
                <td className="num"><Money pt={s.expectedPt ?? 0} cur={false} /></td>
                <td className="num"><Money pt={s.countedPt ?? 0} cur={false} /></td>
                <td className="num">{s.differencePt === 0 ? <Badge tone="ok">مطابق</Badge> : <Badge tone={(s.differencePt ?? 0) < 0 ? "bad" : "warn"}>{(s.differencePt ?? 0) > 0 ? "+" : "−"}<Money pt={Math.abs(s.differencePt ?? 0)} cur={false} /></Badge>}</td>
                <td className="muted">{s.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table></div>}
      </Panel>

      <Dialog open={closeOpen} onClose={() => setCloseOpen(false)} title="إقفال يومية الصندوق"
        footer={<><Button onClick={() => setCloseOpen(false)}>رجوع</Button><Button variant="primary" type="submit" form={ids.close} disabled={busy || !counted || (diff !== 0 && !note.trim())}>إقفال اليومية</Button></>}>
        {c.open && <form id={ids.close} className="stack" style={{ gap: 16 }} onSubmit={submitWith(once, async () => {
          const r = await run(() => api("/cash/close", { method: "POST", body: { countedPt, note: note || undefined } }), "تم إقفال اليومية وحفظ الفرق في السجل.");
          if (r) setCloseOpen(false);
        })}>
          <div className="odo" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
            <div><span className="odo__label">المفروض</span><span className="odo__val"><Money pt={c.expectedPt} cur={false} /></span></div>
            <div><label className="odo__label" htmlFor="counted">العدّ الفعلي</label><input id="counted" className="input num" inputMode="decimal" value={counted} autoFocus placeholder="0" onChange={(e) => setCounted(e.target.value.replace(/[^\d.]/g, ""))} /></div>
            <div><span className="odo__label">الفرق</span><span className="odo__val" style={{ color: diff === 0 ? "var(--ok)" : diff < 0 ? "var(--bad)" : "var(--warn)" }}>{counted ? <>{diff > 0 ? "+" : diff < 0 ? "−" : ""}<Money pt={Math.abs(diff)} cur={false} /></> : "—"}</span></div>
          </div>
          {counted && diff !== 0 && <Field label="سبب الفرق" required hint="يُسجل في سجل المراجعة باسمك."><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={diff < 0 ? "مثال: فكة ناقصة 100 جنيه" : "مثال: دفعة عميل لم تُسجل"} /></Field>}
          {counted && diff === 0 && <p style={{ color: "var(--ok)", fontWeight: 700 }}>الصندوق مطابق.</p>}
        </form>}
      </Dialog>

      <Dialog open={!!exp} onClose={() => setExp(null)} title="تسجيل مصروف من الصندوق"
        footer={<><Button onClick={() => setExp(null)}>رجوع</Button><Button variant="primary" type="submit" form={ids.exp} disabled={busy || !exp?.amount || !exp.categoryId}>حفظ المصروف</Button></>}>
        {exp && <form id={ids.exp} className="form-grid" style={{ ["--cols" as string]: 2 }} onSubmit={submitWith(once, async () => {
          const r = await run(() => api("/expenses", { method: "POST", body: { id: exp.id, categoryId: exp.categoryId, amountPt: toPt(exp.amount), paidBy: exp.paidBy || undefined, notes: exp.notes || undefined, fromCash: true } }), "سُجل المصروف وخُصم من الصندوق.");
          if (r) setExp(null);
        })}>
          <Field label="البند" required hint="البنود تتعدل من الإعدادات"><Select value={exp.categoryId} onChange={(e) => setExp({ ...exp, categoryId: e.target.value })}>{shopCats.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
          <Field label="المبلغ" required><Input num type="number" min={0} value={exp.amount} onChange={(e) => setExp({ ...exp, amount: e.target.value })} /></Field>
          <Field label="دفعه"><Input value={exp.paidBy} onChange={(e) => setExp({ ...exp, paidBy: e.target.value })} /></Field>
          <Field label="ملاحظات"><Input value={exp.notes} onChange={(e) => setExp({ ...exp, notes: e.target.value })} /></Field>
        </form>}
      </Dialog>

      <Dialog open={!!mov} onClose={() => setMov(null)} title="إيداع أو سحب من الصندوق"
        footer={<><Button onClick={() => setMov(null)}>رجوع</Button><Button variant="primary" type="submit" form={ids.mov} disabled={busy || !mov?.amount || (mov?.note.trim().length ?? 0) < 2}>حفظ</Button></>}>
        {mov && <form id={ids.mov} className="form-grid" style={{ ["--cols" as string]: 2 }} onSubmit={submitWith(once, async () => {
          const r = await run(() => api("/cash/movements", { method: "POST", body: { id: mov.id, kind: mov.kind, amountPt: toPt(mov.amount), note: mov.note } }), "سُجلت الحركة.");
          if (r) setMov(null);
        })}>
          <Field label="النوع" className="span-all"><Segmented label="النوع" value={mov.kind} onChange={(k) => setMov({ ...mov, kind: k })} options={[{ value: "deposit", label: "إيداع في الدرج" }, { value: "withdrawal", label: "سحب من الدرج" }]} /></Field>
          <Field label="المبلغ" required><Input num type="number" min={0} value={mov.amount} onChange={(e) => setMov({ ...mov, amount: e.target.value })} /></Field>
          <Field label="السبب" required><Input value={mov.note} onChange={(e) => setMov({ ...mov, note: e.target.value })} placeholder="مثال: توريد للبنك" /></Field>
        </form>}
      </Dialog>
    </div>
  );
}
