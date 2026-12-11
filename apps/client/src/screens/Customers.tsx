import { useEffect, useRef, useState } from "react";
import { egyptMobile, firstName, toPt, uuidv7 } from "@jc/core";
import { ArrowLeftRight, Banknote, Combine, CarFront, Gauge, History as HistoryIcon, Pencil, Plus, Search, SearchX, UserPlus, Users } from "lucide-react";
import { Button, Chip, DL, Dialog, EmptyState, Field, Input, Money, Panel, Select, useFmt, When } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { go, Link, queryParam, useCan, useRecordRecent } from "../lib";
import { api } from "../data/api";
import { qs, useAction, useApi } from "../data/hooks";
import type { Customer, History, LedgerRow, PaymentMethod } from "../data/types";
import { carName, CarPlate, ColorInput, ConflictNote, EMPTY_PLATE, PhoneFilters, usePhoneSlice, useTrySave, type Conflict, MakeSelect, ModelSelect, PhoneNumber, plateError, PlateInput, StatusBadge, WhatsAppButton } from "./common";
import { usePlateTypes } from "../data/plates";
import { SearchTools } from "./SearchTools";

export function Customers() {
  const f = useFmt();
  const seeBalance = useCan("customer.viewBalance");
  const run = useAction();
  const [q, setQ] = useState("");
  const [debt, setDebt] = useState(queryParam("debt") === "1");
  const [newOpen, setNewOpen] = useState(false);
  const [nc, setNc] = useState({ name: "", mobile: "", address: "" });
  const [all, setAll] = useState(false);
  const saving = useRef(false); // a second Enter while the first save runs writes nothing
  const nameRef = useRef<HTMLInputElement>(null);
  const trySave = useTrySave();
  const [ncDup, setNcDup] = useState<Conflict | null>(null);
  const ncId = useRef(uuidv7()); // one id per new customer, so a repeat is the same save
  const saveNew = async (allowDuplicate: boolean) => {
    const r = await trySave(() => api<{ id: string }>("/customers", { method: "POST", body: { id: ncId.current, name: nc.name, mobile: nc.mobile || null, whatsapp: nc.mobile || null, address: nc.address || null, allowDuplicate } }), ["mobile_exists"], "تمت إضافة العميل.");
    if (!r) return;
    if ("conflict" in r) { setNcDup(r.conflict); return; }
    ncId.current = uuidv7(); setNcDup(null); setNewOpen(false); go(`/customers/${r.ok.id}`);
  };
  useEffect(() => { if (newOpen) nameRef.current?.focus(); }, [newOpen]); // the dialog is already open here, so the field can take focus
  const list = useApi<{ rows: Customer[]; total: number }>(`/customers?${qs({ q: q.trim() || undefined, debt: debt ? "1" : undefined, limit: all ? 20000 : undefined })}`);
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const page = usePhoneSlice(rows, `${q}|${debt}|${all}`);
  return (
    <div className="cust">
      <PageHead title="العملاء والسيارات" sub={total > rows.length ? <>آخر {f.n(rows.length)} عميل زاروا الورشة من {f.n(total)}</> : <>{f.n(total)} عميل</>}
        hint={total > rows.length ? "ابحث بالاسم أو الموبايل أو اللوحة أو الشاسيه" : undefined}
        actions={<Button variant="primary" icon={<UserPlus />} onClick={() => setNewOpen(true)}>عميل جديد</Button>} />
      <div className="toolbar">
        <div className="input-group grow"><Search /><Input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && rows.length === 1) go(`/customers/${rows[0].id}`); }} placeholder="الاسم، الموبايل، اللوحة أو الشاسيه" aria-label="بحث في العملاء" /><span className="input-group__end"><SearchTools onText={setQ} /></span></div>
        {seeBalance && <PhoneFilters active={debt ? 1 : 0}><Chip pressed={debt} onToggle={() => setDebt(!debt)}>عليهم مديونية</Chip></PhoneFilters>}
      </div>
      <PageState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      {list.data && rows.length === 0 && (
        <div className="panel">
          <EmptyState icon={q.trim() ? <SearchX /> : <Users />} title={q.trim() ? "لا يوجد عميل بهذا البحث" : debt ? "مفيش عملاء عليهم مديونية" : "لا يوجد عملاء بعد"}
            body={q.trim() ? "جرّب جزءًا من الاسم أو آخر أرقام الموبايل أو اللوحة." : undefined}
            action={!q.trim() && !debt ? <Button variant="primary" icon={<UserPlus />} onClick={() => setNewOpen(true)}>عميل جديد</Button> : undefined} />
        </div>
      )}
      {rows.length > 0 && <div className="panel">
        <div className="table-wrap">
          <table className="table cust-list">
            <thead><tr><th>العميل</th><th>الموبايل</th><th>السيارات</th><th>عميل منذ</th>{seeBalance && <th className="num">المديونية</th>}<th><span className="sr-only">واتساب</span></th></tr></thead>
            <tbody>
              {page.rows.map((c) => (
                <tr key={c.id} className="is-clickable" tabIndex={0} onClick={() => go(`/customers/${c.id}`)} onKeyDown={(e) => e.key === "Enter" && go(`/customers/${c.id}`)}>
                  <td><span className="cell-main">{c.name}</span>{c.address && <span className="cell-sub">{c.address}</span>}</td>
                  <td className="num" style={{ textAlign: "right" }}>{f.s(c.mobile ?? "—")}</td>
                  <td><span className="row" style={{ gap: 6 }}>{c.vehicles.slice(0, 3).map((v) => <CarPlate key={v.id} v={v} />)}{c.vehicles.length > 3 && <span className="subtle">+{f.n(c.vehicles.length - 3)} سيارة</span>}</span></td>
                  <td className="c-since"><When iso={c.createdAt} time={false} /></td>
                  {seeBalance && <td className={(c.balancePt ?? 0) > 0 ? "num c-debt" : "num c-debt is-zero"}>{(c.balancePt ?? 0) > 0 ? <span style={{ color: "var(--warn)", fontWeight: 700 }}><Money pt={c.balancePt!} cur={false} /></span> : <span className="subtle">—</span>}</td>}
                  <td className="c-wa" onClick={(e) => e.stopPropagation()}><WhatsAppButton phone={c.whatsapp ?? c.mobile} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>}
      {page.more}
      {total > rows.length && !list.loading && (
        <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
          <Button onClick={() => setAll(true)}>عرض كل العملاء ({f.n(total)})</Button>
          <span className="hint-line">ممكن ياخد كام ثانية.</span>
        </div>
      )}
      <Dialog open={newOpen} onClose={() => setNewOpen(false)} title="عميل جديد"
        footer={<><Button onClick={() => setNewOpen(false)}>رجوع</Button><Button type="submit" form="new-customer" variant="primary" disabled={nc.name.trim().length < 2}>حفظ</Button></>}>
        <form id="new-customer" onSubmit={async (e) => {
          e.preventDefault();
          if (saving.current || nc.name.trim().length < 2) return;
          saving.current = true;
          try { await saveNew(false); } finally { saving.current = false; }
        }}>
        <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          <Field label="الاسم" required><Input ref={nameRef} value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} /></Field>
          <Field label="الموبايل" hint="يُستخدم للواتساب"><Input num value={nc.mobile} onChange={(e) => { setNc({ ...nc, mobile: e.target.value }); setNcDup(null); }} placeholder="010xxxxxxxx" /></Field>
          <Field label="العنوان" className="span-all"><Input value={nc.address} onChange={(e) => setNc({ ...nc, address: e.target.value })} /></Field>
          {ncDup && <ConflictNote conflict={ncDup} openLabel="افتح ملفه" onOpen={() => { setNewOpen(false); go(`/customers/${ncDup.details.customerId}`); }} anywayLabel="احفظه عميل منفصل" onAnyway={() => saveNew(true)} />}
        </div>
        </form>
      </Dialog>
    </div>
  );
}

export function CustomerFile({ id, vehicleId }: { id?: string; vehicleId?: string }) {
  const f = useFmt();
  const seeBalance = useCan("customer.viewBalance");
  const canCollect = useCan("payment.collectDebt");
  const run = useAction();
  const hist0 = useApi<History>(vehicleId ? `/vehicles/${vehicleId}/history` : null);
  const customerId = id ?? hist0.data?.vehicle.customerId;
  const cq = useApi<Customer>(customerId ? `/customers/${customerId}` : null);
  const [carId, setCarId] = useState<string | undefined>(vehicleId);
  const c = cq.data;
  const activeCar = carId ?? c?.vehicles[0]?.id;
  useRecordRecent(c ? { to: vehicleId ? `/cars/${vehicleId}` : `/customers/${c.id}`, title: c.name, sub: carName(c.vehicles.find((v) => v.id === (vehicleId ?? activeCar))) || undefined } : null);
  const hist = useApi<History>(activeCar ? `/vehicles/${activeCar}/history` : null);
  const ledger = useApi<LedgerRow[]>(seeBalance && customerId ? `/customers/${customerId}/ledger` : null);
  const methods = useApi<PaymentMethod[]>("/payment-methods");
  const [collect, setCollect] = useState<{ id: string; methodId: string; amount: string; reference: string } | null>(null); // id: the form id (phase F), kept until a save succeeds
  const [carOpen, setCarOpen] = useState(false);
  const [edit, setEdit] = useState<{ name: string; mobile: string; whatsapp: string; officePhone: string; address: string; notes: string } | null>(null);
  const [nv, setNv] = useState({ ...EMPTY_PLATE, chassis: "", make: "Jeep", model: "", year: "", color: "" });
  const plateTypes = usePlateTypes();
  type CarForm = typeof EMPTY_PLATE & { chassis: string; make: string; model: string; year: string; color: string; licenseNo: string };
  const [carEdit, setCarEdit] = useState<CarForm | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeQ, setMergeQ] = useState("");
  const [mergeFrom, setMergeFrom] = useState<Customer | null>(null);
  const [mergeReason, setMergeReason] = useState("");
  const mergeHits = useApi<{ rows: Customer[] }>(mergeOpen && mergeQ.trim().length >= 2 ? `/customers?${qs({ q: mergeQ.trim(), limit: 8 })}` : null);
  const trySave = useTrySave();
  const [carDup, setCarDup] = useState<Conflict | null>(null);
  const saveCar = async (allowDuplicate: boolean) => {
    const r = await trySave(() => api<{ id: string }>("/vehicles", { method: "POST", body: { customerId: customerId, plateType: nv.plateType, plateLetters: nv.plateLetters, plateDigits: nv.plateDigits, chassis: nv.chassis || null, make: nv.make.trim() || null, model: nv.model || null, year: nv.year ? Number(nv.year) : null, color: nv.color.trim() || null, allowDuplicate } }), ["plate_exists"], "تمت إضافة السيارة.");
    if (!r) return;
    if ("conflict" in r) { setCarDup(r.conflict); return; }
    setCarDup(null); setCarOpen(false); setCarId(r.ok.id);
  };
  const [moveQ, setMoveQ] = useState("");
  const [moveTo, setMoveTo] = useState<Customer | null>(null);
  const moveHits = useApi<{ rows: Customer[] }>(moveOpen && moveQ.trim().length >= 2 ? `/customers?${qs({ q: moveQ.trim(), limit: 8 })}` : null);
  const visits = usePhoneSlice(hist.data?.visits ?? [], activeCar ?? "", 5); // a phone shows the last 5 visits, then «عرض المزيد»
  const ledgerRows = usePhoneSlice(ledger.data ?? [], customerId ?? "", 10);
  if (!c) return <PageState loading={cq.loading || hist0.loading} error={cq.error ?? hist0.error} onRetry={cq.reload} />;
  const h = hist.data;
  const car = h?.vehicle;
  // The same number in another form (0127 334 9081 vs 201273349081) counts as the same.
  const waFollowsMobile = !c.whatsapp || (!!c.mobile && egyptMobile(c.mobile) === egyptMobile(c.whatsapp));
  const lastKm = h?.odometer[0]?.km;
  return (
    <div className="stack">
      <PageHead back={{ to: "/customers", label: "العملاء والسيارات" }} title={c.name}
        sub={<><PhoneNumber phone={c.mobile} />{c.officePhone && <> · مكتب <span className="num">{f.s(c.officePhone)}</span></>}{c.address && <> · {c.address}</>} · عميل منذ <span className="num">{f.date(c.createdAt)}</span></>}
        actions={<>
          <WhatsAppButton phone={c.whatsapp ?? c.mobile} size="md" label="واتساب" />
          {seeBalance && <Button icon={<Combine />} onClick={() => { setMergeQ(""); setMergeFrom(null); setMergeReason(""); setMergeOpen(true); }}>دمج ملف مكرر</Button>}
          <Button icon={<Pencil />} onClick={() => setEdit({ name: c.name, mobile: c.mobile ?? "", whatsapp: c.whatsapp ?? "", officePhone: c.officePhone ?? "", address: c.address ?? "", notes: c.notes ?? "" })}>تعديل البيانات</Button>
          {canCollect && (c.balancePt ?? 0) > 0 && <Button icon={<Banknote />} onClick={() => setCollect({ id: uuidv7(), methodId: "cash", amount: String((c.balancePt ?? 0) / 100), reference: "" })}>تحصيل مديونية</Button>}
          <Button variant="primary" icon={<Plus />} onClick={() => go("/intake")}>استقبال سيارة</Button>
        </>} />

      {seeBalance && (c.balancePt ?? 0) > 0 && (
        <div className="lock-note" style={{ background: "var(--warn-bg)", borderColor: "transparent", color: "var(--warn)" }}>
          <Banknote /><div><b>على العميل <Money pt={c.balancePt!} /></b><br /><span>من البيانات الآجلة. التفاصيل في كشف الحساب بالأسفل.</span></div>
        </div>
      )}
      {!seeBalance && c.hasDebt && <div className="lock-note"><Banknote /><div><b>عليه مديونية.</b> <span className="muted">التحصيل من الإدارة.</span></div></div>}

      <div className="car-switch" role="tablist" aria-label="سيارات العميل">
        {c.vehicles.map((v) => (
          <a key={v.id} href={`#/cars/${v.id}`} aria-current={v.id === activeCar} role="tab" onClick={(e) => { e.preventDefault(); setCarId(v.id); }}>
            <CarPlate v={v} />
            <span><b className="lat">{carName(v)}</b><span>{[v.year, v.color].filter(Boolean).join(" · ")}</span></span>
          </a>
        ))}
        <button type="button" className="chip chip--add" style={{ minHeight: 62 }} onClick={() => setCarOpen(true)}><CarFront size={16} />إضافة سيارة</button>
      </div>

      {car ? (
        <div className="grid-main-side">
          <Panel title="سجل الزيارات والصيانة" icon={<HistoryIcon />}>
            <ol className="timeline">
              {visits.rows.map(({ workOrder: w, lines, statement }) => (
                <li key={w.id} className="visit">
                  <div className="visit__date"><b>{f.date(w.enteredAt)}</b>{w.odometerIn != null && <span className="num" style={{ textAlign: "right" }}>{f.n(w.odometerIn)} كم</span>}</div>
                  <div className="visit__body">
                    <div className="visit__head">
                      <Link to={`/work-orders/${w.id}`} className="link">أمر شغل {f.s(w.number)}</Link>
                      {statement && <Link to={`/statements/${statement.id}`} className="link">بيان {f.s(statement.number)}</Link>}
                      <StatusBadge status={w.status} />
                      {w.engineer && <span className="hint-line">{w.engineer}</span>}
                    </div>
                    {w.complaint && <p>{w.complaint}</p>}
                    {lines.length > 0 && <p className="visit__lines">{lines.map((l) => l.name).join(" · ")}</p>}
                    {statement && <p><b>المطلوب {statement.amountDuePt === null ? <span className="muted" title="الأسعار القديمة مخفية لحسابك.">—</span> : <Money pt={statement.amountDuePt} />}</b></p>}
                  </div>
                </li>
              ))}
              {!h!.visits.length && <li className="hint-line">لا توجد زيارات لهذه السيارة بعد.</li>}
            </ol>
            {visits.more}
          </Panel>
          <aside className="stack sticky-side">
            <Panel title="ملف السيارة" raised actions={<>
              <Button size="sm" icon={<Pencil />} onClick={() => setCarEdit({ plateType: car.plateType, plateLetters: car.plateLetters ?? "", plateDigits: car.plateDigits ?? "", chassis: car.chassis ?? "", make: car.make ?? "", model: car.model ?? "", year: car.year ? String(car.year) : "", color: car.color ?? "", licenseNo: car.licenseNo ?? "" })}>تعديل</Button>
              <Button size="sm" icon={<ArrowLeftRight />} onClick={() => { setMoveQ(""); setMoveTo(null); setMoveOpen(true); }}>نقل لمالك جديد</Button>
            </>}>
              <div className="stack" style={{ gap: 14 }}>
                <CarPlate v={car} size="lg" />
                <DL cols={2} items={[
                  { label: "الشاسيه", value: <span className="lat" style={{ fontSize: 13 }}>{car.chassis ?? "—"}</span> },
                  { label: "رقم الرخصة", value: <span className="num">{f.s(car.licenseNo ?? "—")}</span> },
                  { label: "المحرك", value: <span className="lat">{car.engineSize ?? "—"}</span> },
                  { label: "اللون", value: car.color ?? "—" },
                ]} />
              </div>
            </Panel>
            <Panel title="العداد" icon={<Gauge />} flush>
              <table className="table table--compact">
                <thead><tr><th>التاريخ</th><th className="num">كم</th><th className="num">الفرق</th></tr></thead>
                <tbody>
                  {h!.odometer.map((o, i) => (
                    <tr key={i}>
                      <td className="num" style={{ textAlign: "right" }}>{f.date(o.at)}</td>
                      <td className="num">{f.n(o.km)}</td>
                      <td className="num" style={{ color: "var(--ok)" }}>{h!.odometer[i + 1] ? `+${f.n(o.km - h!.odometer[i + 1].km)}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
            {lastKm !== undefined && (
              <Panel title="تذكير الصيانة القادمة">
                <div className="stack" style={{ gap: 12 }}>
                  <p>تغيير الزيت القادم تقريبًا عند <b className="num">{f.n(lastKm + 10000)}</b> كم.</p>
                  <WhatsAppButton phone={c.whatsapp ?? c.mobile} label="تذكير العميل على واتساب" text={`أهلًا ${firstName(c.name)}، ميعاد تغيير زيت ${carName(car)} قرب. تحب نحجز لك ميعاد في Jeep City؟`} />
                </div>
              </Panel>
            )}
            {c.internalNotes && <Panel title="ملاحظة داخلية" raised><p className="hint-line">{c.internalNotes}</p></Panel>}
          </aside>
        </div>
      ) : <PageState loading={hist.loading} error={hist.error} />}

      {seeBalance && !!ledger.data?.length && (
        <Panel title="كشف حساب العميل" flush>
          <table className="table table--compact table--ledger cust-ledger">
            <thead><tr><th>التاريخ</th><th>الحركة</th><th className="num">المبلغ</th><th className="num">الرصيد</th></tr></thead>
            <tbody>
              {ledgerRows.rows.map((r, i) => (
                <tr key={i}><td><When iso={r.at} /></td><td>{{ statement: "بيان", payment: "دفعة", debt_payment: "تحصيل مديونية", refund: "رد مبلغ", statement_edit: "تعديل بيان", statement_cancel: "إلغاء بيان", sales_return: "مرتجع", opening: "رصيد افتتاحي", merge_in: "منقول من ملف مدموج", merge_out: "اتنقل لملف تاني (دمج)" }[r.kind] ?? r.kind}</td>
                  <td className="num"><Money pt={r.amountPt} cur={false} /></td><td className="num" style={{ fontWeight: 700 }}><Money pt={r.balancePt} cur={false} /></td></tr>
              ))}
            </tbody>
          </table>
          {ledgerRows.more}
        </Panel>
      )}

      <Dialog open={!!collect} onClose={() => setCollect(null)} title={`تحصيل مديونية · ${c.name}`}
        footer={<><Button onClick={() => setCollect(null)}>رجوع</Button><Button variant="primary" disabled={!collect?.amount} onClick={async () => {
          const r = await run(() => api(`/customers/${c.id}/payments`, { method: "POST", body: { id: collect!.id, methodId: collect!.methodId, amountPt: toPt(collect!.amount), reference: collect!.reference || undefined } }), "سُجل التحصيل.");
          if (r) setCollect(null);
        }}>تسجيل التحصيل</Button></>}>
        {collect && <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          <Field label="المديونية الحالية"><Input num readOnly value={f.pt(c.balancePt ?? 0)} /></Field>
          <Field label="المبلغ المحصل" required><Input num type="number" min={0} value={collect.amount} onChange={(e) => setCollect({ ...collect, amount: e.target.value })} /></Field>
          <Field label="طريقة الدفع"><Select value={collect.methodId} onChange={(e) => setCollect({ ...collect, methodId: e.target.value })}>{(methods.data ?? []).filter((m) => m.active && !m.isCredit).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select></Field>
          <Field label="رقم المرجع" hint="للدفع الإلكتروني فقط"><Input value={collect.reference} onChange={(e) => setCollect({ ...collect, reference: e.target.value })} /></Field>
        </div>}
      </Dialog>

      <Dialog open={!!edit} onClose={() => setEdit(null)} title={`تعديل بيانات ${c.name}`}
        footer={<><Button onClick={() => setEdit(null)}>رجوع</Button><Button variant="primary" disabled={(edit?.name.trim().length ?? 0) < 2} onClick={async () => {
          const e = edit!;
          // WhatsApp follows the mobile when it was the same number (or empty) before the edit.
          const wa = waFollowsMobile ? (egyptMobile(e.mobile) ? e.mobile : "") : e.whatsapp;
          const r = await run(() => api(`/customers/${c.id}`, { method: "PATCH", body: { name: e.name.trim(), mobile: e.mobile.trim() || null, whatsapp: wa.trim() || null, officePhone: e.officePhone.trim() || null, address: e.address.trim() || null, notes: e.notes.trim() || null } }), "تم حفظ بيانات العميل.");
          if (r) setEdit(null);
        }}>حفظ</Button></>}>
        {edit && <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          <Field label="الاسم" required><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="الموبايل"><Input num value={edit.mobile} onChange={(e) => setEdit({ ...edit, mobile: e.target.value })} placeholder="010xxxxxxxx" /></Field>
          {!waFollowsMobile && <Field label="واتساب"><Input num value={edit.whatsapp} onChange={(e) => setEdit({ ...edit, whatsapp: e.target.value })} placeholder="010xxxxxxxx" /></Field>}
          <Field label="تليفون المكتب"><Input num value={edit.officePhone} onChange={(e) => setEdit({ ...edit, officePhone: e.target.value })} /></Field>
          <Field label="العنوان" className="span-all"><Input value={edit.address} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></Field>
          <Field label="ملاحظات" className="span-all"><Input value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
        </div>}
      </Dialog>

      <Dialog open={mergeOpen} onClose={() => setMergeOpen(false)} title={`دمج ملف مكرر في ملف ${c.name}`}
        footer={<><Button onClick={() => setMergeOpen(false)}>رجوع</Button><Button variant="danger" disabled={!mergeFrom || mergeReason.trim().length < 3} onClick={async () => {
          const r = await run(() => api<{ moved: Record<string, number> }>(`/customers/${c.id}/merge`, { method: "POST", body: { fromId: mergeFrom!.id, reason: mergeReason.trim() } }), `اتدمج ملف ${mergeFrom!.name} في ملف ${c.name}.`);
          if (r) setMergeOpen(false);
        }}>{mergeFrom ? `ادمج «${mergeFrom.name}» هنا` : "ادمج"}</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          <p className="muted">لما نفس العميل يبقى ليه ملفين. كل حاجة في الملف التاني تتنقل هنا: العربيات وأوامر الشغل والبيانات والمديونية. الملف التاني يتقفل ومايتمسحش، والعملية تتسجل في السجل.</p>
          <Field label="الملف المكرر"><Input autoFocus value={mergeQ} onChange={(e) => { setMergeQ(e.target.value); setMergeFrom(null); }} placeholder="الاسم أو الموبايل أو اللوحة" /></Field>
          <div className="stack" style={{ gap: 6 }}>
            {(mergeHits.data?.rows ?? []).filter((x) => x.id !== c.id).map((x) => (
              <Button key={x.id} variant={mergeFrom?.id === x.id ? "primary" : undefined} onClick={() => setMergeFrom(x)}>
                {x.name}{x.mobile ? ` · ${x.mobile}` : ""}{x.vehicles.length ? ` · ${x.vehicles.map(carName).join("، ")}` : ""}{x.balancePt ? ` · عليه ${f.pt(x.balancePt)}` : ""}
              </Button>
            ))}
          </div>
          {mergeFrom && <Field label="سبب الدمج" required><Input value={mergeReason} onChange={(e) => setMergeReason(e.target.value)} placeholder="مثال: نفس العميل اتسجل مرتين" /></Field>}
        </div>
      </Dialog>

      {car && <Dialog open={!!carEdit} onClose={() => setCarEdit(null)} title={`تعديل السيارة ${carName(car)}`}
        footer={<><Button onClick={() => setCarEdit(null)}>رجوع</Button><Button variant="primary" disabled={!carEdit || !!plateError(carEdit, plateTypes)} onClick={async () => {
          const e = carEdit!;
          const r = await run(() => api(`/vehicles/${car.id}`, { method: "PATCH", body: { plateType: e.plateType, plateLetters: e.plateLetters, plateDigits: e.plateDigits, chassis: e.chassis.trim() || null, make: e.make.trim() || null, model: e.model || null, year: e.year ? Number(e.year) : null, color: e.color.trim() || null, licenseNo: e.licenseNo.trim() || null } }), "تم حفظ بيانات السيارة.");
          if (r) setCarEdit(null);
        }}>حفظ</Button></>}>
        {carEdit && <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          <PlateInput value={carEdit} onChange={(p) => setCarEdit({ ...carEdit, ...p })} />
          <Field label="الشاسيه"><Input className="lat" dir="ltr" maxLength={17} value={carEdit.chassis} onChange={(e) => setCarEdit({ ...carEdit, chassis: e.target.value })} /></Field>
          <Field label="الماركة"><MakeSelect value={carEdit.make} onChange={(make) => setCarEdit({ ...carEdit, make })} /></Field>
          <Field label="الموديل"><ModelSelect make={carEdit.make} value={carEdit.model} onChange={(model) => setCarEdit({ ...carEdit, model })} /></Field>
          <Field label="السنة"><Input num value={carEdit.year} onChange={(e) => setCarEdit({ ...carEdit, year: e.target.value })} /></Field>
          <Field label="اللون"><ColorInput value={carEdit.color} onChange={(e) => setCarEdit({ ...carEdit, color: e.target.value })} /></Field>
          <Field label="رقم الرخصة"><Input num value={carEdit.licenseNo} onChange={(e) => setCarEdit({ ...carEdit, licenseNo: e.target.value })} /></Field>
        </div>}
      </Dialog>}

      {car && <Dialog open={moveOpen} onClose={() => setMoveOpen(false)} title={`نقل ${carName(car)} لمالك جديد`}
        footer={<><Button onClick={() => setMoveOpen(false)}>رجوع</Button><Button variant="primary" disabled={!moveTo} onClick={async () => {
          const r = await run(() => api(`/vehicles/${car.id}`, { method: "PATCH", body: { customerId: moveTo!.id } }), `اتنقلت السيارة لـ ${moveTo!.name}.`);
          if (r) { setMoveOpen(false); go(`/customers/${moveTo!.id}`); }
        }}>نقل السيارة</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          <p className="muted">لما العربية تتباع. البيانات القديمة ومديونيتها تفضل على حساب {c.name}، والزيارات الجاية تبقى باسم المالك الجديد. لو المالك الجديد مش موجود، اعمله «عميل جديد» الأول.</p>
          <Field label="المالك الجديد"><Input autoFocus value={moveQ} onChange={(e) => { setMoveQ(e.target.value); setMoveTo(null); }} placeholder="الاسم أو الموبايل" /></Field>
          <div className="stack" style={{ gap: 6 }}>
            {(moveHits.data?.rows ?? []).filter((x) => x.id !== c.id).map((x) => (
              <Button key={x.id} variant={moveTo?.id === x.id ? "primary" : undefined} onClick={() => setMoveTo(x)}>{x.name}{x.mobile ? ` · ${x.mobile}` : ""}</Button>
            ))}
          </div>
        </div>
      </Dialog>}

      <Dialog open={carOpen} onClose={() => setCarOpen(false)} title={`سيارة جديدة لـ ${c.name}`}
        footer={<><Button onClick={() => setCarOpen(false)}>رجوع</Button><Button variant="primary" disabled={!!plateError(nv, plateTypes)} onClick={async () => {
          await saveCar(false);
        }}>حفظ</Button></>}>
        <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          {carDup && <ConflictNote conflict={carDup} openLabel="افتح العربية دي" onOpen={() => { setCarOpen(false); go(`/cars/${carDup.details.vehicleId}`); }} anywayLabel="ضيفها برضه" onAnyway={() => saveCar(true)} />}
          <PlateInput value={nv} onChange={(p) => { setNv({ ...nv, ...p }); setCarDup(null); }} />
          <Field label="الشاسيه"><Input className="lat" dir="ltr" maxLength={17} value={nv.chassis} onChange={(e) => setNv({ ...nv, chassis: e.target.value })} /></Field>
          <Field label="الماركة"><MakeSelect value={nv.make} onChange={(make) => setNv({ ...nv, make })} /></Field>
          <Field label="الموديل"><ModelSelect make={nv.make} value={nv.model} onChange={(model) => setNv({ ...nv, model })} /></Field>
          <Field label="السنة"><Input num value={nv.year} onChange={(e) => setNv({ ...nv, year: e.target.value })} /></Field>
          <Field label="اللون"><ColorInput value={nv.color} onChange={(e) => setNv({ ...nv, color: e.target.value })} /></Field>
        </div>
      </Dialog>
    </div>
  );
}
