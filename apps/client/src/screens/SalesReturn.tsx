/**
 * مرتجع المبيعات: give back part or all of a saved statement or direct sale (POST /sales-returns, salesReturn.manage).
 * The value of each line is the server's own math (core returnPlan → returnValuePt): its share of the discount and of the
 * VAT, so the screen shows exactly what the server books. A return needs the server (it is not kept on the device).
 */
import { useEffect, useRef, useState } from "react";
import { CloudOff, EyeOff, LockKeyhole, Undo2 } from "lucide-react";
import { Badge, Button, Dialog, Field, Input, Money, Panel, Select, Textarea, useFmt, When } from "@jc/ui";
import { qtyError, returnPlan, toMilli, uuidv7, WALK_IN_CUSTOMER_ID } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { go, Link } from "../lib";
import { api, onConn } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import { STATEMENT_KIND, type PaymentMethod, type Statement } from "../data/types";
import { wordsOf } from "./lines";

/** GET /statements/:id/returns. Amounts are null when the statement's old prices are hidden from the user. */
export type StatementReturns = {
  returned: Record<string, number>; totalPt: number | null; paidBackPt: number | null; pricesHidden?: true;
  returns: { id: string; number: number; createdAt: string; by: string | null; refundMethodId: string; totalPt: number | null; reason: string; lines: { lineId: string; name: string; qtyMilli: number; valuePt: number | null }[] }[];
};

/** The statement is online-only here: a return is never queued on the device (the server does not replay it). */
function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => onConn((c) => setOnline(c !== "offline")), []);
  return online;
}

/** Why no return can be made from this statement, or null. */
export function noReturnReason(st: Pick<Statement, "status" | "kind" | "pricesHidden" | "lines">, returned: Record<string, number>) {
  if (st.status === "cancelled") return "البيان ملغي. مفيش مرتجع من بيان ملغي.";
  if (st.kind === "byte") return "ده بيان قديم من بايت للأرشيف بس، مفيش منه مرتجع.";
  if (st.pricesHidden) return "الأسعار القديمة مخفية لحسابك. المرتجع من البيان ده يعمله حد يشوف أسعاره.";
  if (!st.lines.some((l) => l.qtyMilli > (returned[l.id] ?? 0))) return "كل بنود البيان اترجعت.";
  return null;
}

/** Refund the way the customer paid: the method holding the most money on the statement; آجل when it was all on credit. */
function defaultRefund(st: Statement, methods: PaymentMethod[]) {
  const net = new Map<string, number>();
  for (const p of st.payments) net.set(p.methodId, (net.get(p.methodId) ?? 0) + (p.amountPt ?? 0));
  const held = [...net].filter(([id, n]) => n > 0 && methods.some((m) => m.id === id)).sort((a, b) => b[1] - a[1]);
  const isCredit = (id: string) => methods.find((m) => m.id === id)?.isCredit;
  return held.find(([id]) => !isCredit(id))?.[0] ?? held[0]?.[0] ?? methods.find((m) => m.isCash)?.id ?? methods[0]?.id ?? "";
}

export function SalesReturnScreen({ id }: { id: string }) {
  const st = useApi<Statement>(`/statements/${id}`);
  const ret = useApi<StatementReturns>(`/statements/${id}/returns`);
  const methods = useApi<PaymentMethod[]>("/payment-methods");
  // The buyer's name: typed on a counter sale, else the customer's (a car statement or a sale to a registered customer).
  const cust = useApi<{ name: string }>(st.data && !st.data.buyerName ? `/customers/${st.data.customerId}` : null);
  if (!st.data || !ret.data || !methods.data) return <PageState loading={st.loading || ret.loading || methods.loading} error={st.error ?? ret.error ?? methods.error} onRetry={() => { st.reload(); ret.reload(); }} />;
  return <ReturnForm st={st.data} ret={ret.data} methods={methods.data.filter((m) => m.active)} customerName={st.data.buyerName ?? cust.data?.name ?? null} />;
}

function ReturnForm({ st, ret, methods, customerName }: { st: Statement; ret: StatementReturns; methods: PaymentMethod[]; customerName: string | null }) {
  const f = useFmt();
  const run = useAction();
  const online = useOnline();
  // A counter buyer gets the money back: the hidden «عميل كاونتر» holds no credit.
  const counter = st.customerId === WALK_IN_CUSTOMER_ID;
  const refundMethods = methods.filter((m) => !counter || !m.isCredit);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [methodId, setMethodId] = useState(() => defaultRefund(st, refundMethods));
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  // One id per return until it saves (a retry after a lost answer is the same return), and a double click saves once.
  const returnId = useRef(uuidv7());
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);

  const blocked = noReturnReason(st, ret.returned);
  const picks = Object.fromEntries(Object.entries(qty).map(([k, v]) => [k, v.trim() ? toMilli(v) : 0]));
  // A blocked statement (hidden prices among them) is never priced here.
  const plan = returnPlan(blocked ? {} : st.totals ?? {}, blocked ? [] : st.lines, ret.returned, picks);
  const boxError = (lineId: string) => {
    const v = qty[lineId]?.trim();
    if (!v) return null;
    const n = toMilli(v);
    const l = plan.lines.find((x) => x.id === lineId)!;
    return qtyError(n) ?? (n < 0 ? "اكتب كمية صحيحة." : l.over ? `المتاح للمرتجع ${f.n(l.leftMilli / 1000)} بس.` : null);
  };
  const anyBoxError = st.lines.some((l) => boxError(l.id));
  const m = methods.find((x) => x.id === methodId);
  const valid = online && !blocked && plan.count > 0 && !anyBoxError && !!m && reason.trim().length >= 3;

  const save = async () => {
    if (busy.current || !valid) return;
    busy.current = true; setSaving(true);
    try {
      const r = await run(() => api<{ id: string; number: number; totalPt: number }>("/sales-returns", { method: "POST", body: {
        id: returnId.current, statementId: st.id, refundMethodId: methodId, reason: reason.trim(),
        lines: plan.lines.filter((l) => l.qtyMilli > 0).map((l) => ({ lineId: l.id, qtyMilli: l.qtyMilli })),
      } }), <>تم حفظ المرتجع.</>);
      if (r) { setConfirm(false); go(`/statements/${st.id}`); }
    } finally { busy.current = false; setSaving(false); }
  };

  const title = <>مرتجع من {STATEMENT_KIND[st.kind]} <span className="num">{f.s(st.number)}</span></>;
  const head = <PageHead back={{ to: `/statements/${st.id}`, label: `${STATEMENT_KIND[st.kind]} ${f.s(st.number)}` }} title={title}
    sub={<>تاريخ البيان <span className="num">{f.date(st.statementDate)}</span>{customerName && <> · {customerName}{counter && <> <Badge tone="outline">كاونتر</Badge></>}</>}</>} />;
  if (blocked) return (
    <div className="stack">
      {head}
      <div className="lock-note">{st.pricesHidden ? <EyeOff /> : <LockKeyhole />}<div><b>{blocked}</b><br /><Link to={`/statements/${st.id}`} className="link">رجوع للبيان</Link></div></div>
      {ret.returns.length > 0 && <ReturnsPanel ret={ret} methods={methods} />}
    </div>
  );

  return (
    <div className="stack sr">
      {head}
      {!online && <div className="lock-note" role="alert"><CloudOff /><div><b>المرتجع محتاج اتصال بالخادم.</b><br /><span className="muted">مبيتحفظش على الجهاز. استنى لحد ما النت يرجع وبعدين احفظه.</span></div></div>}

      <div className="grid-main-side">
        <div className="stack">
          <Panel title="البنود" sub="اكتب الكمية اللي راجعة من كل بند. القطع ترجع المخزن تلقائي." flush>
            <div className="table-wrap">
              <table className="table table--compact sr-lines">
                <thead><tr><th>البند</th><th className="num">المباع</th><th className="num">اترجع قبل كده</th><th className="num">المتاح</th><th className="num" style={{ width: 170 }}>الكمية المرتجعة</th><th className="num">قيمة المرتجع</th></tr></thead>
                <tbody>
                  {plan.lines.map((l) => {
                    const err = boxError(l.id);
                    const done = l.leftMilli <= 0;
                    return (
                      <tr key={l.id} className={done ? "sr-done" : undefined}>
                        <td><span className="cell-main">{l.name}</span>{l.code && <span className="cell-sub lat">{l.code}</span>}</td>
                        <td className="num">{f.n(l.soldMilli / 1000)}</td>
                        <td className="num">{l.returnedMilli ? f.n(l.returnedMilli / 1000) : <span className="subtle">—</span>}</td>
                        <td className="num">{done ? <Badge>اترجع كله</Badge> : f.n(l.leftMilli / 1000)}</td>
                        <td>
                          {!done && <div className="sr-qty">
                            <Input size="sm" num inputMode="decimal" value={qty[l.id] ?? ""} placeholder="0" aria-label={`الكمية المرتجعة من ${l.name}`}
                              className={err ? "is-invalid" : undefined} aria-invalid={!!err} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />
                            <Button size="sm" variant="ghost" onClick={() => setQty({ ...qty, [l.id]: String(l.leftMilli / 1000) })}>الكل</Button>
                          </div>}
                          {err && <span className="field__error" role="alert">{err}</span>}
                        </td>
                        <td className="num">{l.qtyMilli > 0 && !l.over ? <Money pt={l.valuePt} cur={false} /> : <span className="subtle">—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
          <p className="hint-line">القيمة فيها نصيب البند من الخصم{st.totals?.taxPt ? " والضريبة" : ""}، بنفس حساب البيان.</p>
          {ret.returns.length > 0 && <ReturnsPanel ret={ret} methods={methods} />}
        </div>

        <aside className="sticky-side stack sr-side" aria-label="قيمة المرتجع ورد المبلغ">
          <div className="totals">
            <div className="totals__title"><span>المرتجع</span></div>
            <div className="totals__rows">
              <div className="totals__row"><span>إجمالي البيان</span><Money pt={st.amountDuePt} cur={false} /></div>
              {!!ret.totalPt && <div className="totals__row sub"><span>مرتجع قبل كده</span><Money pt={ret.totalPt} cur={false} /></div>}
              <div className="totals__row"><span>عدد البنود الراجعة</span><span className="num">{f.n(plan.count)}</span></div>
            </div>
            <div className="totals__due">
              <span className="totals__due-label"><span>قيمة المرتجع</span></span>
              <span className="totals__due-value"><Money pt={plan.totalPt} /></span>
              <span className="totals__words">{f.hidden || !plan.totalPt ? "" : wordsOf(plan.totalPt)}</span>
            </div>
          </div>
          <div className="totals sr-refund">
            <div className="totals__title"><span>رد المبلغ</span></div>
            <div className="stack" style={{ gap: 14, padding: "14px 18px 18px" }}>
              <Field label="طريقة الرد" hint={m?.isCredit ? "يتخصم من حساب العميل. مفيش فلوس بتطلع." : m?.isCash ? "الكاش يطلع من الصندوق." : m ? `يترد للعميل ${m.label}.` : undefined}>
                <Select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
                  {refundMethods.map((x) => <option key={x.id} value={x.id}>{x.isCredit ? "خصم من حساب العميل (آجل)" : x.label}</option>)}
                </Select>
              </Field>
              <Field label="سبب المرتجع" required hint="يظهر في سجل البيان والمراجعة.">
                <Textarea value={reason} maxLength={300} rows={2} onChange={(e) => setReason(e.target.value)} placeholder="مثال: القطعة مش مناسبة للعربية" />
              </Field>
              <Button variant="primary" size="lg" icon={<Undo2 />} disabled={!valid || saving} onClick={() => setConfirm(true)}>حفظ المرتجع</Button>
              {!valid && online && <span className="hint-line">{plan.count === 0 ? "اكتب كمية بند واحد على الأقل." : anyBoxError ? "صحّح الكميات اللي باللون الأحمر." : reason.trim().length < 3 ? "اكتب سبب المرتجع." : ""}</span>}
            </div>
          </div>
        </aside>
      </div>

      <div className="wo-paybar phone-only">
        <span className="wo-paybar__sum"><span>قيمة المرتجع</span><Money pt={plan.totalPt} /></span>
        <Button variant="primary" icon={<Undo2 />} disabled={!valid || saving} onClick={() => setConfirm(true)}>حفظ المرتجع</Button>
      </div>

      <Dialog open={confirm} onClose={() => !saving && setConfirm(false)} title="تأكيد المرتجع"
        footer={<><Button onClick={() => setConfirm(false)} disabled={saving}>رجوع</Button><Button variant="primary" disabled={!valid || saving} onClick={() => void save()}>{saving ? "جاري الحفظ…" : "تأكيد المرتجع"}</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          <ul className="sr-confirm">
            {plan.lines.filter((l) => l.qtyMilli > 0).map((l) => <li key={l.id}><span><bdi>{l.name}</bdi> × <span className="num">{f.n(l.qtyMilli / 1000)}</span></span><Money pt={l.valuePt} cur={false} /></li>)}
          </ul>
          <p><b>قيمة المرتجع <Money pt={plan.totalPt} /></b> {m?.isCredit ? "تتخصم من حساب العميل." : <>تترد للعميل {m?.label}{m?.isCash ? " من الصندوق" : ""}.</>}</p>
          <p className="muted">المرتجع مبيتلغيش. القطع ترجع المخزن والبيان يفضل برقمه ويظهر عليه المرتجع.</p>
        </div>
      </Dialog>
    </div>
  );
}

/** The returns of a statement (its screen and the return screen): number, when, who, what, how the money went back, value. */
export function ReturnsPanel({ ret, methods }: { ret: StatementReturns; methods: PaymentMethod[] }) {
  const f = useFmt();
  const amt = (pt: number | null) => (pt === null ? <span className="subtle">—</span> : <Money pt={pt} cur={false} />);
  const label = (id: string) => { const m = methods.find((x) => x.id === id); return m?.isCredit ? "خصم من الحساب" : m?.label ?? id; };
  return (
    <Panel title="المرتجعات" sub="مرتجع المبيعات من البيان ده" flush>
      <div className="table-wrap">
        <table className="table table--compact sr-list">
          <thead><tr><th>رقم المرتجع</th><th>الوقت</th><th>بواسطة</th><th>البنود والسبب</th><th>رد المبلغ</th><th className="num">القيمة</th></tr></thead>
          <tbody>
            {ret.returns.map((r) => (
              <tr key={r.id}>
                <td className="num" style={{ textAlign: "right", fontWeight: 700 }}>{f.s(r.number)}</td>
                <td><When iso={r.createdAt} /></td>
                <td>{r.by ?? "—"}</td>
                <td className="sr-list__lines">
                  {r.lines.map((l, i) => <div key={i}><bdi>{l.name}</bdi> <span className="sr-list__qty"><span className="muted">×</span> <span className="num">{f.n(l.qtyMilli / 1000)}</span></span></div>)}
                  <div className="sr-list__reason">{r.reason}</div>
                </td>
                <td>{label(r.refundMethodId)}</td>
                <td className="num">{amt(r.totalPt)}</td>
              </tr>
            ))}
          </tbody>
          {ret.returns.length > 1 && <tfoot><tr><td colSpan={5}>إجمالي المرتجع</td><td className="num">{amt(ret.totalPt)}</td></tr></tfoot>}
        </table>
      </div>
    </Panel>
  );
}
