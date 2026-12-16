import { useEffect, useState } from "react";
import {
  ArrowRight, BellRing, ChevronLeft, CircleCheck, ClipboardCheck, Stethoscope, EyeOff, FileSignature, Fuel, Hammer, MessageCircle, MoreHorizontal, Plus, Printer, ReceiptText, Trash2, Wrench, PackagePlus,
} from "lucide-react";
import { Badge, Button, Chip, DL, Dialog, Field, Input, Menu, Money, Panel, Segmented, Select, Tabs, Textarea, useFmt, useToast, When } from "@jc/ui";
import { PageState } from "../shell/Shell";
import { go, Link, queryParam, useCan, useHotkey, useRecordRecent, useSession } from "../lib";
import { api } from "../data/api";
import { useAction, useApi, useSetting } from "../data/hooks";
import type { CatalogHit, Line, Package, Technician, User, WorkOrder, WOStatus } from "../data/types";
import { ItemPicker, JobCard, jobsOf, NO_VAT, totalsOf, type Vat } from "./lines";
import { CarDiagram, MARK_KIND, toDiagramMarks } from "./CarDiagram";
import { CarPhotos } from "./CarPhotos";
import type { Condition } from "./ConditionReport";
import "../diagnosis.css";
import { CostDialog, paidWay, type CostRow } from "./ShopCosts";
import { carName, CarPlate, CopyButton, useIsPhone, PhoneNumber, SignaturePad, useWaTemplates, WhatsAppButton, WO_TYPE } from "./common";
import { fillTemplate, firstName, ptError, seesBillPrice, toPt, westernDigits, whatsappLink } from "@jc/core";


export function WorkOrderScreen({ id }: { id: string }) {
  const f = useFmt();
  const run = useAction();
  const toast = useToast();
  const q = useApi<WorkOrder>(`/work-orders/${id}`);
  const techs = useApi<Technician[]>("/technicians");
  const pkgs = useApi<Package[]>("/packages");
  // shortcut: quick labor = first labor items by code; make it a Settings list when the shop picks its favourites.
  const quick = useApi<CatalogHit[]>("/catalog?q=L-&kind=labor");
  const [tab, setTab] = useState<"work" | "intake" | "approvals" | "notes">("work");
  const [sumOpen, setSumOpen] = useState(false); // phone: the totals breakdown, folded
  const [factsOpen, setFactsOpen] = useState(false); // phone: every visit detail, folded
  const [approveOpen, setApproveOpen] = useState(false);
  // Empty order only: the add field starts a job by name, or issues a part first (a loose job).
  const [firstAdd, setFirstAdd] = useState<"labor" | "parts">("labor");
  const cond = useApi<Condition>(`/work-orders/${id}/condition`);
  const [addWork, setAddWork] = useState(false); // a check-up visit: the parts and labor box opens on request
  const [waOpen, setWaOpen] = useState(false);
  const templates = useWaTemplates().filter((t) => t.id !== "reminder");
  const [remOpen, setRemOpen] = useState(false);
  const [sigOpen, setSigOpen] = useState(false);
  const [staff, setStaff] = useState<{ engineer: string; techs: string[] } | null>(null);
  const users = useApi<User[]>(staff ? "/users" : null);
  const [sig, setSig] = useState<string | null>(null);
  const canDelete = useCan("workOrder.delete");
  const canBill = useCan("statement.create"); // without it the server refuses the statement, online or from the queue
  const canCash = useCan("cash.manage"); // outside costs are money: only who runs the drawer sees them
  const billPrice = seesBillPrice(useSession().user);
  const canFreeLabor = useCan("labor.free"), canPrice = useCan("item.manage");
  const [del, setDel] = useState<string | null>(null);
  const canFixOdo = useCan("odometer.lowerThanPrevious");
  const [odoFix, setOdoFix] = useState<{ km: string; reason: string } | null>(null);
  const [rem, setRem] = useState({ dueDate: "", dueKm: "", note: "" });
  const [approval, setApproval] = useState({ newPt: "", by: "", method: "phone" as "phone" | "whatsapp" | "in_person" });
  const vat = useSetting<Vat>("vat", NO_VAT);
  const wo = q.data;
  useHotkey("p", () => wo && go(`/print/job-card/${wo.id}`), [wo?.id]);
  // A check-up visit on a phone: the inspection is the job, so it opens straight on the report (its back arrow returns here).
  const phone = useIsPhone();
  const straight = phone && wo?.type === "condition" && !wo.lines.length && wo.editable && !queryParam("job");
  useEffect(() => { if (straight) location.replace(`#/condition/${id}`); }, [straight, id]);
  useRecordRecent(wo ? { to: `/work-orders/${wo.id}`, title: `أمر شغل ${wo.number}`, sub: [wo.customer.name, carName(wo.vehicle)].filter(Boolean).join(" · ") } : null);
  if (!wo) return <PageState loading={q.loading} error={q.error} onRetry={q.reload} />;

  const v = wo.vehicle, c = wo.customer;
  const t = totalsOf(wo.lines, {}, vat);
  const editable = wo.editable;
  // Old prices (phase L): a closed job whose statement is hidden from this user comes with no prices.
  const hidden = !!wo.pricesHidden;
  const over = wo.estimatePt ? t.statementGrossPt > wo.estimatePt : false;
  const car = carName(v);
  const technicians = (techs.data ?? []).filter((x) => x.active);
  const jobs = jobsOf(wo.lines);
  /** a check-up visit with no work on it yet: the inspection is the job, no parts or money in the way */
  const checkup = wo.type === "condition" && !wo.lines.length;
  const laborJobs = jobs.filter((j) => j.labor).length;
  const doneJobs = jobs.filter((j) => j.labor?.finishedAt).length;

  const addLine = (hit: CatalogHit, qtyMilli: number) => run(async () => {
    const r = await api<{ lowStock: boolean }>(`/work-orders/${id}/lines`, { method: "POST", body: { variantId: hit.variantId, qtyMilli } });
    return r;
  }).then((r) => { if (r?.lowStock) run(async () => null, <>«{hit.name}» أصبح تحت الحد الأدنى. اطلب من المورد.</>); });
  const addFree = (name: string, unitPricePt: number) => run(() => api(`/work-orders/${id}/lines`, { method: "POST", body: { category: "labor", name, unitPricePt, qtyMilli: 1000 } }), <>أُضيفت مصنعية «{name}».</>);
  const freeLabor = canFreeLabor || canPrice ? addFree : undefined;
  const addCustomerPart = (name: string, qtyMilli: number) => run(() => api(`/work-orders/${id}/lines`, { method: "POST", body: { customerSupplied: true, name, qtyMilli } }), <>أُضيفت قطعة العميل «{name}» من غير سعر.</>);
  const changeLine = (l: Line, patch: object) => run(() => api(`/work-orders/${id}/lines/${l.id}`, { method: "PATCH", body: patch }));
  // Removing a line offers Undo for a few seconds: it adds the same item, quantity and technician back.
  const removeLine = async (l: Line) => {
    const ok = await run(() => api(`/work-orders/${id}/lines/${l.id}`, { method: "DELETE" }));
    if (ok === null) return;
    const msg = l.qtyMilli && l.variantId ? "حُذف البند ورجعت الكمية للمخزن." : "حُذف البند.";
    // A free line (typed name and price) comes back the same way it was added.
    const again = l.variantId ? { variantId: l.variantId } : l.customerSupplied ? { customerSupplied: true, name: l.name } : { category: l.category, name: l.name, unitPricePt: l.unitPricePt };
    toast(msg, "ok", { label: "تراجع", onClick: () => void run(() => api(`/work-orders/${id}/lines`, { method: "POST", body: { ...again, qtyMilli: l.qtyMilli, technicianId: l.technicianId ?? undefined } }), "رجّعنا البند.") });
  };
  const setStatus = (s: WOStatus) => run(() => api(`/work-orders/${id}`, { method: "PATCH", body: { status: s } }), s === "ready" ? "السيارة جاهزة للتسليم. ابعت للعميل رسالة «جاهزة للاستلام»." : undefined);
  const patchNotes = (patch: object) => run(() => api(`/work-orders/${id}`, { method: "PATCH", body: patch }), "تم حفظ الملاحظات.");

  return (
    <div className="stack wo-page">
      <header className="wo-bar">
        <div className="wo-bar__row">
          <div className="wo-bar__id">
            <Link to="/reception" className="page-head__back"><ArrowRight aria-hidden />الاستقبال وأوامر الشغل</Link>
            <h1>أمر شغل <span className="num">{f.s(wo.number)}</span><Badge tone="outline" className={wo.type === "repair" ? "hide-sm" : undefined}>{WO_TYPE[wo.type]}</Badge>{wo.comeback && <Badge tone="bad">صيانة مرتجعة</Badge>}</h1>
          </div>
          <div className="wo-bar__car">
            <CarPlate v={v} />
            <div className="wo-bar__who">
              {v && <Link to={`/cars/${v.id}`} className="wo-bar__model lat">{car}{v.year ? ` · ${v.year}` : ""}</Link>}
              <span className="wo-bar__cust"><Link to={`/customers/${c.id}`} className="link">{c.name}</Link><PhoneNumber phone={c.mobile} /></span>
            </div>
          </div>
          <div className="status-steps wo-status" role="radiogroup" aria-label="حالة السيارة">
            {(["open", "ready", "delivered"] as const).map((s) => (
              <button key={s} type="button" role="radio" data-s={s} aria-checked={wo.status === s} disabled={!editable && s !== wo.status}
                onClick={() => { if (s === "delivered") { if (!wo.statement) run(async () => null, "التسليم يتم بتحويل الأمر إلى بيان عميل وتسجيل وقت الخروج."); return; } if (editable && s !== wo.status) setStatus(s); }}>
                {wo.status === s && <CircleCheck />}{{ open: "جاري الشغل", ready: "جاهز للتسليم", delivered: "تم التسليم" }[s]}
              </button>
            ))}
          </div>
          <div className="wo-bar__actions">
            {wo.statement
              ? <Button variant="primary" icon={<ReceiptText />} onClick={() => go(`/statements/${wo.statement!.id}`)}>فتح البيان {f.s(wo.statement.number)}</Button>
              : checkup ? <Button variant="primary" icon={<Stethoscope />} onClick={() => go(`/condition/${wo.id}`)}>تقرير الحالة</Button>
              : wo.type !== "inquiry" && editable && canBill && <Button variant="primary" icon={<ReceiptText />} disabled={!wo.lines.length} onClick={() => go(`/statements/new?wo=${wo.id}`)}>تحويل إلى بيان عميل</Button>}
            <Menu label="إجراءات أخرى" icon={<MoreHorizontal />} items={[
              { label: "اطبع كارت الإصلاح (Ctrl P)", icon: <Printer />, onSelect: () => go(`/print/job-card/${wo.id}`) },
              ...(!checkup ? [{ label: wo.type === "condition" ? "تقرير الحالة" : "تقرير الحالة (فحص العربية)", icon: <Stethoscope />, onSelect: () => go(`/condition/${wo.id}`) }] : []),
              ...(checkup && !addWork && editable ? [{ label: "العميل وافق على إصلاح: أضف شغل", icon: <Plus />, onSelect: () => setAddWork(true) }] : []),
              ...(billPrice && !hidden ? [{ label: "اطبع بيان مبدئي", icon: <ReceiptText />, onSelect: () => go(`/print/draft-statement/${wo.id}`) }] : []),
              { label: "رسالة واتساب", icon: <MessageCircle />, onSelect: () => setWaOpen(true) },
              ...(wo.vehicle ? [{ label: "تذكير صيانة", icon: <BellRing />, onSelect: () => setRemOpen(true) }] : []),
              { label: "توقيع العميل", icon: <FileSignature />, onSelect: () => { setSig(null); setSigOpen(true); } },
              ...(canDelete && editable && !wo.statement ? [{ label: "مسح أمر الشغل", icon: <Trash2 />, danger: true, onSelect: () => setDel("") }] : []),
            ]} />
          </div>
        </div>
      </header>

      {checkup && <div className="hide-sm"><ConditionCard woId={wo.id} c={cond.data} main /></div>}
      <div className="grid-main-side">
        <div className="stack">
          <Tabs label="أقسام أمر الشغل" value={tab} onChange={setTab} items={[
            { value: "work", label: checkup ? "الفحص" : "المصنعيات وقطع الغيار", icon: checkup ? <Stethoscope size={17} /> : <Wrench size={17} />, count: checkup ? undefined : wo.lines.length },
            { value: "intake", label: "الاستلام", icon: <ClipboardCheck size={17} /> },
            { value: "approvals", label: "موافقات التكلفة", icon: <FileSignature size={17} />, count: wo.approvals.length },
            { value: "notes", label: "الملاحظات", icon: <Hammer size={17} /> },
          ]} />

          {tab === "work" && (
            <>
              {!checkup && (wo.type === "condition" || cond.data?.saved) && <ConditionCard woId={wo.id} c={cond.data} main={wo.type === "condition"} />}
              {wo.type === "condition" && !wo.lines.length && !addWork && editable && (
                <button type="button" className="dx-addwork hide-sm" onClick={() => setAddWork(true)}><Plus aria-hidden /><span><b>العميل وافق على إصلاح؟</b><br />أضف مصنعيات وقطع غيار على نفس الأمر.</span></button>
              )}
              {hidden && <div className="lock-note"><EyeOff /><div>الأسعار القديمة مخفية لحسابك.</div></div>}
              {(wo.type !== "condition" || wo.lines.length > 0 || addWork || !editable) && <Panel title="العمليات" icon={<Wrench />} flush className={`wo-jobs${jobs.length ? "" : " wo-jobs--empty"}`}
                hint={editable ? "صرف القطعة يخصم من المخزن فورًا، وحذف البند يرجع الكمية للمخزن." : undefined}
                actions={laborJobs > 0 && <span className="wo-jobs__done">انتهى <b className="num">{f.n(doneJobs)}</b> من <b className="num">{f.n(laborJobs)}</b></span>}>
                <div className="jobs">
                  {/* An empty order still shows one job's shape (sections, header rows, totals foot), so the advisor sees where lines will land. */}
                  {(jobs.length ? jobs : [{ labor: null, parts: [] }]).map((j, i, all) => (
                    <JobCard key={j.labor?.id ?? "loose"} job={j} n={i + 1} editable={editable} technicians={technicians} vat={vat} priceEditable={canPrice} hidePrices={hidden} onChange={changeLine} onRemove={removeLine}
                      picker={editable && jobs.length > 0 && i === all.length - 1 && <ItemPicker kind="parts" issueMode onPick={addLine} onCustomer={addCustomerPart} />} />
                  ))}
                </div>
                {editable && (
                  <div className={`job-add${jobs.length ? "" : " job-add--first"}`}>
                    <div className="job-add__row">
                      {jobs.length
                        ? <div className="job-add__title"><Plus aria-hidden />عملية جديدة</div>
                        : <Segmented size="sm" label="أول بند على أمر الشغل" value={firstAdd} onChange={setFirstAdd} options={[{ value: "labor", label: "عملية" }, { value: "parts", label: "صرف قطعة" }]} />}
                      {jobs.length || firstAdd === "labor" ? <ItemPicker key="labor" kind="labor" onPick={addLine} onFree={freeLabor} /> : <ItemPicker key="parts" kind="parts" issueMode onPick={addLine} onCustomer={addCustomerPart} />}
                    </div>
                    {(!!quick.data?.length || !!pkgs.data?.length) && (
                      <div className="quick wo-quick">
                        {!!quick.data?.length && <span className="quick__label">سريعة:</span>}
                        {quick.data?.slice(0, 5).map((it) => <Button key={it.variantId} size="sm" icon={<Wrench />} onClick={() => addLine(it, 1000)}>{it.name}</Button>)}
                        {!!pkgs.data?.length && <span className="quick__label">أدراج جاهزة:</span>}
                        {pkgs.data?.map((pk) => <Button key={pk.id} size="sm" icon={<PackagePlus />} onClick={() => run(() => api(`/work-orders/${id}/packages/${pk.id}`, { method: "POST" }), <>أُضيف «{pk.name}».</>)}>{pk.name}</Button>)}
                      </div>)}
                  </div>)}
              </Panel>}
              {!editable && (wo.status === "delivered" && !wo.statement
                ? <div className="lock-note" style={{ background: "var(--warn-bg)", color: "var(--warn)", borderColor: "transparent" }}><b>البيان محفوظ على هذا الجهاز وبانتظار الرفع ليأخذ رقمه.</b></div>
                : <p className="hint-line">أمر الشغل مقفول. أي تعديل بعد التسليم يكون على البيان من الإدارة.</p>)}
              {canCash && <OutsideCosts wo={wo} />}
            </>
          )}

          {tab === "intake" && (
            <div className="stack">
              <CarPhotos workOrderId={wo.id} canAdd={editable} />
              <Panel title="حالة الجسم عند الاستلام" sub={`${f.n(wo.marks.length)} علامات`}>
                <div className="stack" style={{ gap: 16 }}>
                  <CarDiagram marks={toDiagramMarks(wo.marks)} readOnly />
                  {wo.marks.length > 0 ? (
                    <ul className="marks">
                      {wo.marks.map((m, i) => <li key={m.id}><span className={`pin ${MARK_KIND[m.kind].cls}`}>{i + 1}</span><span><b>{MARK_KIND[m.kind].label}</b> · {m.note}</span><span /></li>)}
                    </ul>
                  ) : <p className="hint-line">لا توجد خدوش أو دقات مسجلة عند الاستلام.</p>}
                </div>
              </Panel>
              <div className="grid-2">
                <Panel title="البنزين والمتعلقات" icon={<Fuel />}>
                  <DL cols={1} items={[
                    { label: "مستوى البنزين", value: wo.fuelLevel ? ["¼", "½", "¾", "ممتلئ"][wo.fuelLevel - 1] : "—" },
                    { label: "المتعلقات بالسيارة", value: wo.belongings?.join("، ") || "لا شيء" },
                  ]} />
                </Panel>
                <Panel title="الشكوى"><p>{wo.complaint ?? "—"}</p></Panel>
              </div>
            </div>
          )}

          {tab === "approvals" && (
            <Panel title="سجل موافقات التكلفة" flush actions={editable && <Button size="sm" onClick={() => setApproveOpen(true)}>تسجيل موافقة</Button>}>
              <table className="table">
                <thead><tr><th>الوقت</th><th className="num">التقدير السابق</th><th className="num">التقدير الجديد</th><th>وافق</th><th>الطريقة</th></tr></thead>
                <tbody>
                  {wo.approvals.map((a) => (
                    <tr key={a.id}><td><When iso={a.approvedAt} /></td><td className="num">{a.oldPt != null ? <Money pt={a.oldPt} cur={false} /> : "—"}</td><td className="num">{a.newPt != null ? <Money pt={a.newPt} cur={false} /> : "—"}</td><td>{a.approvedByName}</td><td>{{ phone: "تليفون", whatsapp: "واتساب", in_person: "حضوريًا" }[a.method] ?? a.method}</td></tr>
                  ))}
                  {!wo.approvals.length && <tr><td colSpan={5} className="hint-line" style={{ textAlign: "center" }}>لا توجد تكلفة تقديرية مسجلة.</td></tr>}
                </tbody>
              </table>
            </Panel>
          )}

          {tab === "notes" && <NotesPanel wo={wo} editable={editable} onSave={patchNotes} />}
        </div>

        <aside className="sticky-side stack">
          {!hidden && !checkup && <div className={`totals wo-sum${t.amountDuePt ? "" : " wo-sum--zero"}${sumOpen ? " wo-sum--open" : ""}`}>
            <div className="totals__due">
              <div className="totals__due-label"><span>الإجمالي حتى الآن</span><span>قبل الخصم</span>
                <button type="button" className="link phone-only wo-sum__toggle" aria-expanded={sumOpen} onClick={() => setSumOpen(!sumOpen)}>{sumOpen ? "إخفاء التفاصيل" : "التفاصيل"}</button></div>
              <div className="totals__due-value"><Money pt={t.amountDuePt} /></div>
              <dl className="wo-sum__rows">
                {([["المصنعيات", t.gross.labor], ["قطع الغيار", t.gross.part], ["الزيوت والخامات", t.gross.oil + t.gross.material + t.gross.paint], ["الخدمات", t.gross.service], ...(vat.enabled ? [["الضريبة", t.taxPt] as const] : [])] as const).map(([label, pt]) => (
                  <div key={label} className={pt ? undefined : "is-zero"}><dt>{label}</dt><dd><Money pt={pt} cur={false} /></dd></div>
                ))}
              </dl>
            </div>
            {wo.estimatePt != null && (
              <div className={`pay__sum ${over ? "debt" : "done"}`} style={{ fontWeight: 600 }}>
                <span>{over ? "تجاوز التقدير" : "داخل التقدير"} (<Money pt={wo.estimatePt} cur={false} />)</span>
                {over && editable && <Button size="sm" onClick={() => setApproveOpen(true)}>تسجيل موافقة</Button>}
              </div>
            )}
          </div>}
          <div className={`wo-facts${factsOpen ? " wo-facts--open" : ""}`}>
            <h2 className="wo-facts__title">بيانات الزيارة</h2>
            <dl className="wo-meta">
              {v?.chassis && <div><dt>الشاسيه</dt><dd className="num wo-meta__vin">{v.chassis}<CopyButton text={v.chassis} label="الشاسيه" /></dd></div>}
              <div className="wo-meta__key"><dt>مهندس الاستقبال</dt><dd>{wo.engineer ?? "—"}{editable && <button type="button" className="link" aria-label="تغيير مهندس الاستقبال والفنيين" onClick={() => setStaff({ engineer: wo.receptionUserId ?? "", techs: wo.technicians.map((x) => x.id) })}>تغيير</button>}</dd></div>
              <div><dt>الفنيين</dt><dd>{wo.technicians.map((x) => x.name).join("، ") || <span className="subtle">لم يُحدد</span>}</dd></div>
              <div><dt>الدخول</dt><dd><When iso={wo.enteredAt} /></dd></div>
              <div className="wo-meta__key"><dt>التسليم المتوقع</dt><dd>{wo.expectedAt ? <When iso={wo.expectedAt} /> : <span className="subtle">—</span>}</dd></div>
              <div className="wo-meta__key"><dt>عداد الدخول</dt><dd><span className="num">{wo.odometerIn != null ? `${f.n(wo.odometerIn)} كم` : "—"}</span>{canFixOdo && <button type="button" className="link" onClick={() => setOdoFix({ km: wo.odometerIn != null ? String(wo.odometerIn) : "", reason: "" })}>تصحيح</button>}</dd></div>
              <div><dt>منذ آخر زيارة</dt><dd>{wo.previousOdometer && wo.odometerIn != null ? <span className="num" style={{ color: "var(--ok)" }}>+{f.n(wo.odometerIn - wo.previousOdometer.km)} كم</span> : "أول زيارة"}</dd></div>
            </dl>
            <button type="button" className="link phone-only wo-facts__toggle" aria-expanded={factsOpen} onClick={() => setFactsOpen(!factsOpen)}>{factsOpen ? "أقل" : "كل بيانات الزيارة"}</button>
            <WhatsAppButton phone={c.whatsapp ?? c.mobile} label={`محادثة واتساب مع ${firstName(c.name)}`} size="md" />
            {c.internalNotes && <p className="hint-line">ملاحظة داخلية: {c.internalNotes}</p>}
          </div>
        </aside>
      </div>

      {checkup && !addWork && (
        <div className="wo-paybar phone-only">
          <Button variant="primary" icon={<Stethoscope />} onClick={() => go(`/condition/${wo.id}`)}>{cond.data?.saved ? "افتح تقرير الحالة" : "ابدأ الفحص"}</Button>
        </div>
      )}
      {(wo.statement || (wo.type !== "inquiry" && editable && canBill && wo.lines.length > 0)) && (
        <div className="wo-paybar phone-only">
          {!hidden && !wo.statement && <span className="wo-paybar__sum"><span>الإجمالي</span><Money pt={t.amountDuePt} /></span>}
          {wo.statement
            ? <Button variant="primary" icon={<ReceiptText />} onClick={() => go(`/statements/${wo.statement!.id}`)}>فتح البيان {f.s(wo.statement.number)}</Button>
            : <Button variant="primary" icon={<ReceiptText />} onClick={() => go(`/statements/new?wo=${wo.id}`)}>تحويل إلى بيان</Button>}
        </div>
      )}
      <Dialog open={!!odoFix} onClose={() => setOdoFix(null)} title="تصحيح قراءة العداد"
        footer={<><Button onClick={() => setOdoFix(null)}>رجوع</Button><Button variant="primary" disabled={!odoFix?.km || (odoFix?.reason.trim().length ?? 0) < 3} onClick={async () => {
          const r = await run(() => api(`/work-orders/${id}/odometer`, { method: "PATCH", body: { km: Number(westernDigits(odoFix!.km).replace(/\D/g, "")), reason: odoFix!.reason.trim() } }), "اتصحح العداد.");
          if (r) setOdoFix(null);
        }}>حفظ</Button></>}>
        {odoFix && <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          <Field label="القراءة الصحيحة (كم)" required><Input num inputMode="numeric" value={odoFix.km} onChange={(e) => setOdoFix({ ...odoFix, km: e.target.value })} /></Field>
          <Field label="سبب التصحيح" required><Input value={odoFix.reason} onChange={(e) => setOdoFix({ ...odoFix, reason: e.target.value })} placeholder="مثال: غلطة في الكتابة" /></Field>
        </div>}
      </Dialog>
      <Dialog open={del !== null} onClose={() => setDel(null)} title={`مسح أمر الشغل ${f.s(wo.number)}`}
        footer={<><Button onClick={() => setDel(null)}>رجوع</Button><Button variant="danger" icon={<Trash2 />} disabled={(del ?? "").trim().length < 3} onClick={async () => {
          const r = await run(() => api(`/work-orders/${id}`, { method: "DELETE", body: { reason: del!.trim() } }), "اتمسح أمر الشغل ورجعت القطع للمخزن.");
          if (r) { setDel(null); go("/reception"); }
        }}>مسح نهائي</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          <p>أمر الشغل هيختفي من كل القوايم، و<b>كل القطع اللي اتصرفت عليه هترجع المخزن</b>. المسح بيتسجل في سجل العمليات باسمك والسبب.</p>
          <Field label="سبب المسح"><Input value={del ?? ""} onChange={(e) => setDel(e.target.value)} placeholder="مثال: اتفتح بالغلط" autoFocus /></Field>
        </div>
      </Dialog>
      <Dialog open={approveOpen} onClose={() => setApproveOpen(false)} title="تسجيل موافقة على تكلفة جديدة"
        footer={<><Button onClick={() => setApproveOpen(false)}>رجوع</Button><Button variant="primary" disabled={!approval.newPt || !approval.by.trim() || !!ptError(toPt(approval.newPt))} onClick={async () => {
          const r = await run(() => api(`/work-orders/${id}/approvals`, { method: "POST", body: { newPt: toPt(approval.newPt), approvedByName: approval.by, method: approval.method } }), "سُجلت الموافقة.");
          if (r) setApproveOpen(false);
        }}>حفظ الموافقة</Button></>}>
        <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          <Field label="التقدير السابق"><Input num readOnly value={wo.estimatePt != null ? f.pt(wo.estimatePt) : "—"} /></Field>
          <Field label="التكلفة الجديدة" required error={approval.newPt ? ptError(toPt(approval.newPt)) : null}><Input num type="number" min={0} value={approval.newPt} placeholder={String(Math.ceil(t.statementGrossPt / 100 / 500) * 500)} onChange={(e) => setApproval({ ...approval, newPt: e.target.value })} /></Field>
          <Field label="وافق" required><Input value={approval.by} placeholder={c.name} onChange={(e) => setApproval({ ...approval, by: e.target.value })} /></Field>
          <Field label="طريقة الموافقة" required>
            <Select value={approval.method} onChange={(e) => setApproval({ ...approval, method: e.target.value as typeof approval.method })}><option value="phone">تليفون</option><option value="whatsapp">واتساب</option><option value="in_person">حضوريًا</option></Select>
          </Field>
        </div>
      </Dialog>

      <Dialog open={!!staff} onClose={() => setStaff(null)} title="مهندس الاستقبال والفنيين"
        footer={<><Button onClick={() => setStaff(null)}>رجوع</Button><Button variant="primary" onClick={async () => {
          const r = await run(() => api(`/work-orders/${wo.id}`, { method: "PATCH", body: { receptionUserId: staff!.engineer || undefined, technicianIds: staff!.techs } }), "تم حفظ المهندس والفنيين.");
          if (r) setStaff(null);
        }}>حفظ</Button></>}>
        {staff && <div className="stack" style={{ gap: 14 }}>
          <Field label="مهندس الاستقبال"><Select value={staff.engineer} onChange={(e) => setStaff({ ...staff, engineer: e.target.value })}>
            {(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
          </Select></Field>
          <div className="field"><span className="field__label">الفنيين على العربية</span>
            <div className="chips">{(techs.data ?? []).filter((x) => x.active || staff.techs.includes(x.id)).map((x) => (
              <Chip key={x.id} pressed={staff.techs.includes(x.id)} onToggle={() => setStaff({ ...staff, techs: staff.techs.includes(x.id) ? staff.techs.filter((y) => y !== x.id) : [...staff.techs, x.id] })}>{x.name}</Chip>
            ))}</div>
          </div>
          <p className="hint-line">الأسماء دي للاستخدام الداخلي وتقرير الأداء بس، ومش بتظهر في أي ورقة بتتطبع للعميل.</p>
        </div>}
      </Dialog>
      <Dialog open={sigOpen} onClose={() => setSigOpen(false)} title={`توقيع ${c.name}`}
        footer={<><Button onClick={() => setSigOpen(false)}>رجوع</Button><Button variant="primary" disabled={!sig} onClick={async () => {
          const r = await run(() => api(`/work-orders/${wo.id}/signature`, { method: "POST", body: { dataUrl: sig } }), "تم حفظ التوقيع. يظهر على كارت الإصلاح.");
          if (r) setSigOpen(false);
        }}>حفظ التوقيع</Button></>}>
        {sigOpen && <SignaturePad onSigned={setSig} />}
      </Dialog>

      <Dialog open={remOpen} onClose={() => setRemOpen(false)} title="تذكير بالصيانة القادمة"
        footer={<><Button onClick={() => setRemOpen(false)}>رجوع</Button><Button variant="primary" disabled={!rem.dueDate && !rem.dueKm} onClick={async () => {
          const r = await run(() => api("/reminders", { method: "POST", body: { kind: "service", vehicleId: wo.vehicle!.id, customerId: c.id, dueDate: rem.dueDate || null, dueKm: rem.dueKm ? Number(rem.dueKm) : null, note: rem.note || null } }), "تم حفظ التذكير. يظهر في المذكرات والتنبيهات عند موعده.");
          if (r) { setRemOpen(false); setRem({ dueDate: "", dueKm: "", note: "" }); }
        }}>حفظ التذكير</Button></>}>
        <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
          <Field label="بتاريخ"><Input type="date" value={rem.dueDate} onChange={(e) => setRem({ ...rem, dueDate: e.target.value })} /></Field>
          <Field label="أو عند قراءة العداد (كم)" hint={wo.odometerIn ? `القراءة الآن ${f.n(wo.odometerIn)} كم` : undefined}><Input num value={rem.dueKm} onChange={(e) => setRem({ ...rem, dueKm: e.target.value.replace(/\D/g, "") })} placeholder={wo.odometerIn ? String(wo.odometerIn + 10000) : ""} /></Field>
          <Field label="الصيانة المطلوبة" className="span-all"><Input value={rem.note} onChange={(e) => setRem({ ...rem, note: e.target.value })} placeholder="مثال: تغيير زيت وفلتر" /></Field>
        </div>
      </Dialog>

      <Dialog open={waOpen} onClose={() => setWaOpen(false)} title={`رسالة واتساب إلى ${c.name}`}>
        <div className="stack" style={{ gap: 10 }}>
          <p className="hint-line">تفتح واتساب برسالة جاهزة. النصوص تتعدل من الإعدادات.</p>
          {templates.map((tp) => {
            const text = fillTemplate(tp.text, { "الاسم": firstName(c.name), "السيارة": car, "رقم_الأمر": f.s(wo.number) });
            const href = whatsappLink(c.whatsapp ?? c.mobile ?? "", text);
            return (
              <a key={tp.id} href={href ?? undefined} target="_blank" rel="noreferrer" className="pop__item" style={{ height: "auto", padding: "12px 14px", border: "1px solid var(--line)", textDecoration: "none", display: "grid", gap: 4 }}>
                <b>{tp.label}</b><span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{href ? text : "رقم الواتساب غير صحيح أو غير مسجل."}</span>
              </a>
            );
          })}
        </div>
      </Dialog>
    </div>
  );
}

function NotesPanel({ wo, editable, onSave }: { wo: WorkOrder; editable: boolean; onSave: (p: object) => void }) {
  const [n, setN] = useState({ engineerNotes: wo.engineerNotes ?? "", customerNotes: wo.customerNotes ?? "", internalNotes: wo.internalNotes ?? "" });
  return (
    <Panel title="الملاحظات" footer={editable && <Button variant="secondary" onClick={() => onSave(n)}>حفظ الملاحظات</Button>}>
      <div className="form-grid" style={{ ["--cols" as string]: 1 }}>
        <Field label="ملاحظات المهندس"><Textarea readOnly={!editable} value={n.engineerNotes} onChange={(e) => setN({ ...n, engineerNotes: e.target.value })} /></Field>
        <Field label="ملاحظات العميل" hint="تُطبع على كارت الإصلاح."><Textarea readOnly={!editable} value={n.customerNotes} onChange={(e) => setN({ ...n, customerNotes: e.target.value })} /></Field>
        <Field label="ملاحظات داخلية" hint="لا تُطبع أبدًا ولا تظهر للعميل."><Textarea readOnly={!editable} value={n.internalNotes} onChange={(e) => setN({ ...n, internalNotes: e.target.value })} /></Field>
      </div>
    </Panel>
  );
}

/** «مصاريف برا على العربية» (phase K): outside costs spent on this car, and which of them were billed to the customer. */
function OutsideCosts({ wo }: { wo: WorkOrder }) {
  const f = useFmt();
  const list = useApi<CostRow[]>(`/expenses?workOrderId=${wo.id}`);
  const [adding, setAdding] = useState(false);
  const rows = list.data ?? [];
  if (!rows.length && !wo.editable) return null;
  const totalPt = rows.reduce((a, r) => a + r.e.amountPt, 0);
  return (
    <Panel title="مصاريف برا على العربية" icon={<ReceiptText />} flush
      sub={rows.length ? <>الإجمالي <Money pt={totalPt} /></> : undefined} hint={rows.length ? undefined : "خراطة أو مواصلات أو أي حاجة اتدفعت برا على العربية دي."}
      actions={wo.editable && <Button size="sm" icon={<Plus />} onClick={() => setAdding(true)}>مصروف برا</Button>}>
      {rows.length > 0 && <div className="table-wrap"><table className="table">
        <thead><tr><th>التاريخ</th><th>البند</th><th>الورشة أو المحل</th><th>اتدفع</th><th className="num">المبلغ</th><th>على العميل</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.e.id}>
              <td className="num">{f.date(r.e.spentAt)}</td>
              <td style={{ fontWeight: 700 }}>{r.category}</td>
              <td>{r.e.supplier || r.e.notes || "—"}</td>
              <td>{paidWay(r)}</td>
              <td className="num" style={{ fontWeight: 700 }}><Money pt={r.e.amountPt} cur={false} /></td>
              <td>{r.billedPt != null ? <span className="row" style={{ gap: 8, flexWrap: "nowrap", whiteSpace: "nowrap" }}><Badge tone="ok">اتحسبت على العميل</Badge><Money pt={r.billedPt} cur={false} /></span> : <span className="subtle">لا</span>}</td>
            </tr>
          ))}
        </tbody>
      </table></div>}
      {adding && <CostDialog outside workOrder={{ id: wo.id, number: wo.number }} onClose={() => setAdding(false)} />}
    </Panel>
  );
}

/** The condition report on the job: how far the check is and what it found, one tap to open it. */
function ConditionCard({ woId, c, main }: { woId: string; c: Condition | null | undefined; main: boolean }) {
  const f = useFmt();
  const items = c?.items ?? [];
  const done = items.filter((x) => x.status !== "unchecked").length;
  const n = (s: string) => items.filter((x) => x.status === s).length;
  const top = items.filter((x) => x.status === "urgent" || x.status === "watch" || x.status === "attention").sort((a, b) => (a.status === "urgent" ? -1 : 0) - (b.status === "urgent" ? -1 : 0)).slice(0, 3);
  return (
    <button type="button" className={`dx-card${main ? " is-main" : ""}`} onClick={() => go(`/condition/${woId}`)}>
      <span className="dx-card__icon"><Stethoscope aria-hidden /></span>
      <span className="dx-card__body">
        <b>تقرير الحالة</b>
        <span className="dx-card__meta">
          {!c ? "…" : !c.saved ? "لسه ما اتفحصتش. افتح التقرير وابدأ الفحص." : <>اتفحص <span className="num">{f.n(done)}</span> من <span className="num">{f.n(items.length)}</span>
            {n("urgent") > 0 && <> · <span className="dx-card__bad">{f.n(n("urgent"))} عاجل</span></>}
            {n("watch") > 0 && <> · <span className="dx-card__warn">{f.n(n("watch"))} يلزم التغيير</span></>}
            {n("attention") > 0 && <> · <span className="dx-card__warn">{f.n(n("attention"))} يحتاج متابعة</span></>}</>}
        </span>
        {top.length > 0 && <span className="dx-card__top">{top.map((x) => x.item).join("، ")}</span>}
      </span>
      <span className="dx-card__go">{c?.saved ? "افتح" : "ابدأ الفحص"}<ChevronLeft aria-hidden /></span>
    </button>
  );
}
