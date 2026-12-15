import { useEffect, useRef, useState } from "react";
import { firstName, seesBillPrice, toPt } from "@jc/core";
import { Camera, ChevronDown, CircleAlert, CircleCheck, CircleX, Eye, ImageOff, Info, Mic, Plus, Printer, ReceiptText, Save, Stethoscope, Trash2, Wrench, X } from "lucide-react";
import { Badge, Button, Dialog, Input, Money, Panel, Textarea, useFmt, useToast } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import { go, useCan, useSession } from "../lib";
import type { WorkOrder } from "../data/types";
import { carName, CarPlate, useIsPhone, WhatsAppButton } from "./common";
import { shrink, usePhoto } from "./CarPhotos";
import { canListen, DeviceError, dictate } from "../device";
import "../diagnosis.css";

/** From information only to «fix it now». A note is just written down; attention means look again soon. */
export const CHECK_LABEL = { unchecked: "لم يُفحص", good: "سليم", note: "ملاحظة", attention: "يحتاج متابعة", watch: "يلزم التغيير", urgent: "عاجل" } as const;
/** the short label on a narrow phone button */
const SHORT_LABEL = { unchecked: "لم يُفحص", good: "سليم", note: "ملاحظة", attention: "متابعة", watch: "تغيير", urgent: "عاجل" } as const;
export const statusLabel = (status: keyof typeof CHECK_LABEL) => CHECK_LABEL[status];
export type CheckStatus = keyof typeof CHECK_LABEL;
/** the order a status is picked in, and the badge tone it shows with */
const PICK = ["good", "note", "attention", "watch", "urgent"] as const;
export const STATUS_TONE = { good: "ok", note: "neutral", attention: "work", watch: "warn", urgent: "bad", unchecked: "neutral" } as const;
export type CheckItem = {
  id?: string; system: string; item: string; status: CheckStatus; note: string | null;
  recommendedText: string | null; recommendedPricePt: number | null; photoId?: string | null;
  /** a check the engineer added under a section himself (not on the Settings checklist): he can rename or remove it */
  custom?: boolean;
  /** client-only key, so a finding being typed keeps its box */
  _k?: string;
};
export type Condition = { saved: boolean; updatedAt: string | null; summary: string | null; by: string | null; items: CheckItem[] };

/** Findings the engineer wrote himself, outside the checklist. */
export const EXTRA = "ملاحظات إضافية";
/** a problem: it can carry a repair and an estimate */
const ISSUE = (s: CheckStatus) => s === "attention" || s === "watch" || s === "urgent";
/** anything but «good» and «not checked» asks what was found */
const WRITES = (s: CheckStatus) => s !== "good" && s !== "unchecked";

/** One-tap findings for the common checks: the engineer taps instead of typing. */
const QUICK: [RegExp, string[]][] = [
  [/تيل/, ["التيل خلصان", "التيل قرب يخلص", "صوت صفير"]],
  [/طنابير|ديسك/, ["محتاجة خراطة", "مشروخة", "رجّة في الفرامل"]],
  [/زيت الفرامل/, ["الزيت ناقص", "الزيت محتاج تغيير"]],
  [/تهريب زيت/, ["تهريب من غطاء البلوف", "تهريب من الكارتير", "تهريب من الصليبة"]],
  [/مستوى الزيت/, ["الزيت ناقص", "الزيت أسود", "معاد تغييره"]],
  [/سيور/, ["السير مشرّخ", "السير بيزيّق", "محتاج تغيير"]],
  [/قواعد/, ["قاعدة مقطوعة", "رجّة في المحرك"]],
  [/مساعدين/, ["مهرّب زيت", "ضعيف", "صوت خبط"]],
  [/جلب/, ["جلب مقطّعة", "صوت طقطقة"]],
  [/بلي/, ["صوت زنّة", "بلي مسيّب"]],
  [/علبة الدريكسيون/, ["العلبة مهرّبة", "الدريكسيون تقيل", "بوش في الدريكسيون"]],
  [/أطراف/, ["طرف مسيّب", "جلدة مقطوعة"]],
  [/الإطارات/, ["الكاوتش قديم (سنة الإنتاج)", "تآكل غير منتظم", "محتاج ترصيص وزوايا", "الضغط ناقص"]],
  [/الاستبن/, ["ناقص هوا", "مفيش استبن"]],
  [/الرادياتير/, ["المياه ناقصة", "تهريب مياه", "المياه محتاجة تغيير"]],
  [/الفتيس/, ["الزيت ناقص", "الزيت محروق", "نتعة في النقل"]],
  [/الباور/, ["الزيت ناقص", "تهريب باور"]],
  [/البطارية/, ["البطارية ضعيفة", "الأقطاب مأكسدة", "محتاجة تغيير"]],
  [/الإضاءة/, ["لمبة محروقة", "فانوس مكسور"]],
  [/المساحات/, ["المساحات مشرّخة", "الموتور ضعيف"]],
  [/كفاءة التكييف/, ["مش بيساقع", "محتاج شحن فريون", "صوت في الكمبروسر"]],
  [/فلتر/, ["الفلتر مسدود", "محتاج تغيير"]],
  [/السقف|الكابوت|الرفارف|الأبواب|الشنطة/, ["آثار دهان", "آثار سمكرة", "معجون", "غير أصلي", "خدوش"]],
  [/زجاج/, ["غير أصلي", "مشروخ", "مخدوش"]],
  [/الكيلومتر/, ["العداد مش مطابق", "العداد متغيّر"]],
  [/الشاسيه/, ["الرقم مش واضح", "مش مطابق للرخصة"]],
];
const quickFor = (item: string) => QUICK.find(([re]) => re.test(item))?.[1] ?? ["محتاج تغيير", "محتاج متابعة"];

let seq = 0;
const keyed = (items: CheckItem[]) => items.map((x) => ({ ...x, _k: x.id ?? `k${++seq}` }));

export function ConditionReport({ id }: { id: string }) {
  const f = useFmt();
  const run = useAction();
  const canPrice = useCan("item.manage");
  const canFee = useCan("labor.free") || canPrice;
  const canBill = useCan("statement.create");
  const money = useMoney();
  const canReport = useCan("conditionReport.manage");
  const woq = useApi<WorkOrder>(`/work-orders/${id}`);
  const cq = useApi<Condition>(`/work-orders/${id}/condition`);
  const [checks, setChecks] = useState<CheckItem[] | null>(null);
  const [summary, setSummary] = useState("");
  const [dirty, setDirty] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const phone = useIsPhone();
  const [noteOpen, setNoteOpen] = useState(false);
  const [focus, setFocus] = useState<{ s: string; n: number } | null>(null);
  const [startFresh, setStartFresh] = useState<boolean | null>(null);
  useEffect(() => {
    if (cq.data && !dirty) { setChecks(keyed(cq.data.items)); setSummary(cq.data.summary ?? ""); }
    if (cq.data && startFresh === null) setStartFresh(!cq.data.items.some((x) => x.status !== "unchecked") && !cq.data.summary);
  }, [cq.data, dirty, startFresh]);
  const wo = woq.data;
  if (!wo || !checks) return <PageState loading={woq.loading || cq.loading} error={woq.error ?? cq.error} onRetry={() => { woq.reload(); cq.reload(); }} />;
  const c = wo.customer, v = wo.vehicle;
  const set = (k: string, p: Partial<CheckItem>) => { setDirty(true); setChecks(checks.map((x) => (x._k === k ? { ...x, ...p } : x))); };
  const setMany = (next: CheckItem[]) => { setDirty(true); setChecks(next); };
  const listed = checks.filter((x) => x.system !== EXTRA);
  const extras = checks.filter((x) => x.system === EXTRA);
  const systems = [...new Set(listed.map((x) => x.system))];
  const done = checks.filter((x) => x.status !== "unchecked").length;
  /** on a phone the first system with checks left starts open, so inspecting starts with one tap */
  const firstOpen = [...new Set(checks.filter((x) => x.system !== EXTRA && x.status === "unchecked").map((x) => x.system))][0];
  const count = (s: CheckStatus) => checks.filter((x) => x.status === s).length;
  const recs = checks.filter((x) => ISSUE(x.status) && (x.recommendedText || x.recommendedPricePt != null));
  const estimate = checks.filter((x) => ISSUE(x.status)).reduce((a, x) => a + (x.recommendedPricePt ?? 0), 0);
  const sum = recs.filter((r) => r.id && picked.includes(r.id)).reduce((a, r) => a + (r.recommendedPricePt ?? 0), 0);
  const addExtra = (item: string) => setMany([...checks, { system: EXTRA, item, status: "watch", note: null, recommendedText: null, recommendedPricePt: null, photoId: null, _k: `k${++seq}` }]);
  /** a check of his own under a section (or a new section): it goes after that section's last check */
  const addCheck = (system: string) => {
    const at = checks.map((x) => x.system).lastIndexOf(system);
    const row: CheckItem = { system, item: "", status: "unchecked", note: null, recommendedText: null, recommendedPricePt: null, photoId: null, custom: true, _k: `k${++seq}` };
    setMany(at < 0 ? [...checks.filter((x) => x.system !== EXTRA), row, ...checks.filter((x) => x.system === EXTRA)] : [...checks.slice(0, at + 1), row, ...checks.slice(at + 1)]);
  };
  // «تقارير الحالة» writes the report, and only while the job is open (the server refuses the rest).
  const canSave = canReport && wo.editable;
  const save = async () => {
    if (!canSave) return run(async () => { throw new Error(canReport ? "أمر الشغل اتقفل، وتقرير الحالة بتاعه مايتغيرش." : "تقارير الحالة مش من صلاحياتك. اطلب من الإدارة تفعيلها."); });
    if (!checks.some((x) => x.status !== "unchecked") && !summary.trim()) return run(async () => { throw new Error("اكتب التشخيص أو افحص بند واحد على الأقل قبل الحفظ."); });
    setBusy(true);
    // a check of his own left without a name is dropped
    const items = checks.filter((x) => (x.system !== EXTRA && !x.custom) || x.item.trim()).map(({ _k, custom: _c, ...x }) => ({ ...x, item: x.item.trim() }));
    const r = await run(() => api(`/work-orders/${id}/condition`, { method: "PUT", body: { items, summary: summary.trim() || null } }), "اتحفظ تقرير الحالة.");
    setBusy(false);
    if (r) { setDirty(false); cq.reload(); }
    return r;
  };
  const nextSystem = (s: string) => {
    const i = systems.indexOf(s);
    const next = [...systems.slice(i + 1), ...systems.slice(0, i)].find((y) => listed.some((x) => x.system === y && x.status === "unchecked"));
    if (next) setFocus({ s: next, n: Date.now() });
  };
  const pct = Math.round((done / Math.max(1, checks.length)) * 100);
  // A fresh report on a phone opens on the checklist; the free findings wait in one row under it.
  // The order is fixed when the page opens, so nothing jumps while the engineer works.
  const fresh = phone && !!startFresh;

  return (
    <div className={`stack dx${fresh ? " dx--fresh" : ""}`}>
      <PageHead back={{ to: `/work-orders/${wo.id}?job=1`, label: `أمر شغل ${f.s(wo.number)}` }}
        title={phone ? <span className="lat">{carName(v)} {v?.year ?? ""}</span> : "تقرير حالة السيارة"}
        sub={phone
          ? <>تقرير حالة · {c.name}{wo.odometerIn ? <> · <span className="num">{f.n(wo.odometerIn)}</span> كم</> : null}{fresh && wo.complaint ? <span className="dx-headcomplaint">شكوى العميل: {wo.complaint}</span> : null}</>
          : <><span className="lat">{carName(v)} {v?.year ?? ""}</span> · {c.name}{wo.odometerIn ? <> · <span className="num">{f.n(wo.odometerIn)}</span> كم</> : null}{cq.data?.saved ? "" : " · لم يُحفظ بعد"}</>}
        actions={(!phone || cq.data?.saved) && <>
          <WhatsAppButton phone={c.whatsapp ?? c.mobile} size="md" label="إرسال للعميل" text={`أهلًا ${firstName(c.name)}، تقرير حالة سيارتك من Jeep City جاهز.`} />
          <Button icon={<Printer />} disabled={dirty || !cq.data?.saved} onClick={() => go(`/print/condition/${wo.id}`)}>طباعة / PDF</Button>
          <Button variant="primary" className="hide-sm" icon={<Save />} disabled={!dirty || busy || !canSave} onClick={save}>حفظ التقرير</Button>
        </>} />

      {!(fresh && done === 0) && <div className="dx-progress" aria-label="تقدّم الفحص">
        <div className="dx-progress__text">اتفحص <b className="num">{f.n(done)}</b> من <b className="num">{f.n(checks.length)}</b></div>
        <div className="dx-progress__bar" role="progressbar" aria-valuemin={0} aria-valuemax={checks.length} aria-valuenow={done}><i style={{ width: `${pct}%` }} /></div>
        <div className="dx-progress__counts">
          {count("urgent") > 0 && <Badge tone="bad">{f.n(count("urgent"))} عاجل</Badge>}
          {count("watch") > 0 && <Badge tone="warn">{f.n(count("watch"))} يلزم التغيير</Badge>}
          {count("attention") > 0 && <Badge tone="work">{f.n(count("attention"))} يحتاج متابعة</Badge>}
          {count("note") > 0 && <Badge>{f.n(count("note"))} ملاحظة</Badge>}
          {count("good") > 0 && <Badge tone="ok">{f.n(count("good"))} سليم</Badge>}
          {money && estimate > 0 && <span className="dx-estimate">تقدير الإصلاح <Money pt={estimate} /></span>}
        </div>
      </div>}

      <div className="grid-main-side">
        <div className="stack">
{fresh ? <>          <Panel title="الفحص" flush className={`dx-checks${fresh ? " dx-checks--bare" : ""}`} sub={phone ? undefined : "اضغط الحالة مرة تانية عشان تلغيها."}>
            {systems.map((s) => (
              <SystemGroup key={s} system={s} first={s === firstOpen} items={listed.filter((x) => x.system === s)} phone={phone} woId={wo.id}
                focus={focus?.s === s ? focus.n : 0} onDone={() => nextSystem(s)} onAdd={() => addCheck(s)}
                onRemove={(k) => setMany(checks.filter((y) => y._k !== k))}
                onChange={set} onAllGood={() => setMany(checks.map((x) => (x.system === s && x.status === "unchecked" && !x.custom ? { ...x, status: "good" } : x)))} />
            ))}
            <NewSection taken={systems} onAdd={(name) => { addCheck(name); setFocus({ s: name, n: Date.now() }); }} />
          </Panel>
          {fresh && !noteOpen && !extras.length ? (
            <button type="button" className="dx-addnote" onClick={() => setNoteOpen(true)}><Plus aria-hidden />ملاحظة من عندك <span>(اكتبها أو قولها)</span></button>
          ) : <Panel title="اللي لقيناه في العربية" icon={<Stethoscope />} className="dx-diag" sub={extras.length ? `${f.n(extras.length)} ملاحظات` : undefined}>
            <div className="stack" style={{ gap: 10 }}>
              {wo.complaint && <p className="dx-complaint"><span>شكوى العميل:</span> {wo.complaint}</p>}
              <LineComposer onAdd={addExtra} first={!extras.length} />
              {extras.length > 0 && (
                <ol className="dx-lines">
                  {extras.map((x) => (
                    <li key={x._k}><CheckCard x={x} woId={wo.id} custom onChange={(p) => set(x._k!, p)} onRemove={() => setMany(checks.filter((y) => y._k !== x._k))} /></li>
                  ))}
                </ol>
              )}
              {(!phone || done > 0 || summary) && <label className="dx-summary">
                <span>الخلاصة للعميل <em>(اختياري)</em></span>
                <Textarea rows={2} value={summary} placeholder="مثلًا: العربية محتاجة فرامل كاملة وكاوتش أمامي، والدهان أصلي ما عدا السقف وطرف الكابوت."
                  onChange={(e) => { setDirty(true); setSummary(e.target.value); }} />
              </label>}
            </div>
          </Panel>}
</> : <>          <Panel title="اللي لقيناه في العربية" icon={<Stethoscope />} className="dx-diag" sub={extras.length ? `${f.n(extras.length)} ملاحظات` : undefined}>
            <div className="stack" style={{ gap: 10 }}>
              {wo.complaint && <p className="dx-complaint"><span>شكوى العميل:</span> {wo.complaint}</p>}
              <LineComposer onAdd={addExtra} first={!extras.length} />
              {extras.length > 0 && (
                <ol className="dx-lines">
                  {extras.map((x) => (
                    <li key={x._k}><CheckCard x={x} woId={wo.id} custom onChange={(p) => set(x._k!, p)} onRemove={() => setMany(checks.filter((y) => y._k !== x._k))} /></li>
                  ))}
                </ol>
              )}
              {(!phone || done > 0 || summary) && <label className="dx-summary">
                <span>الخلاصة للعميل <em>(اختياري)</em></span>
                <Textarea rows={2} value={summary} placeholder="مثلًا: العربية محتاجة فرامل كاملة وكاوتش أمامي، والدهان أصلي ما عدا السقف وطرف الكابوت."
                  onChange={(e) => { setDirty(true); setSummary(e.target.value); }} />
              </label>}
            </div>
          </Panel>

          <Panel title="الفحص" flush className="dx-checks" sub={phone ? undefined : "اضغط الحالة مرة تانية عشان تلغيها."}>
            {systems.map((s) => (
              <SystemGroup key={s} system={s} first={s === firstOpen} items={listed.filter((x) => x.system === s)} phone={phone} woId={wo.id}
                focus={focus?.s === s ? focus.n : 0} onDone={() => nextSystem(s)} onAdd={() => addCheck(s)}
                onRemove={(k) => setMany(checks.filter((y) => y._k !== k))}
                onChange={set} onAllGood={() => setMany(checks.map((x) => (x.system === s && x.status === "unchecked" && !x.custom ? { ...x, status: "good" } : x)))} />
            ))}
            <NewSection taken={systems} onAdd={(name) => { addCheck(name); setFocus({ s: name, n: Date.now() }); }} />
          </Panel>
</>}
        </div>

        <aside className="sticky-side stack cond-side">
          <div className="doc-head__car" style={{ border: "1px solid var(--line)" }}>
            <CarPlate v={v} size="lg" />
            <span className="model lat">{carName(v)}</span>
            <span className="vin">{v?.chassis}</span>
          </div>
          {canFee && <CheckupFee wo={wo} onDone={() => woq.reload()} />}
          {canBill && wo.editable && <BillReport wo={wo} ready={!!cq.data?.saved && !dirty} />}
          {money && <div className="totals">
            <div className="totals__title"><span>الإصلاحات المقترحة</span><span className="muted" style={{ fontSize: 13, fontWeight: 600 }}>علّم اللي العميل وافق عليه</span></div>
            <div className="pay" style={{ gap: 4 }}>
              {recs.map((r) => (
                <label key={r._k} className="row dx-rec-pick">
                  <span className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                    <input type="checkbox" disabled={!r.id} checked={!!r.id && picked.includes(r.id)} onChange={() => r.id && setPicked(picked.includes(r.id) ? picked.filter((x) => x !== r.id) : [...picked, r.id])} />
                    <span><b style={{ fontSize: 14 }}>{r.recommendedText || r.item}</b><br /><Badge tone={STATUS_TONE[r.status]}>{statusLabel(r.status)}</Badge> <span className="muted" style={{ fontSize: 12 }}>{r.item}</span></span>
                  </span>
                  <Money pt={r.recommendedPricePt ?? 0} cur={false} />
                </label>
              ))}
              {!recs.length && <p className="hint-line">اكتب تقدير الإصلاح جنب أي بند «يحتاج متابعة» أو «يلزم التغيير» أو «عاجل»، ويظهر هنا.</p>}
            </div>
            <div className="pay__sum"><span>إجمالي المختار (تقديري)</span><Money pt={sum} /></div>
            {recs.length > 0 && !picked.length && <p className="hint-line">علّم بس الإصلاحات اللي العميل وافق يعملها، فتتضاف لأمر الشغل. لو هتحاسبه على الفحص بس، مش لازم تعلّم حاجة.</p>}
            <Button variant={picked.length ? "primary" : "secondary"} block icon={<Wrench />} disabled={!picked.length || dirty || !canPrice} onClick={async () => {
              const r = await run(() => api(`/work-orders/${wo.id}/condition/convert`, { method: "POST", body: { itemIds: picked } }), <>أُضيف {f.n(picked.length)} بنود لأمر الشغل {f.s(wo.number)}.</>);
              if (r) go(`/work-orders/${wo.id}`);
            }}>تحويل المختار لأمر شغل</Button>
            {!canPrice && <p className="hint-line">التحويل بأسعار مقترحة من صلاحية الإدارة.</p>}
            {dirty && canPrice && recs.length > 0 && <p className="hint-line">احفظ التقرير الأول.</p>}
          </div>}
        </aside>
      </div>

      <div className="wo-paybar phone-only">
        {picked.length > 0 && !dirty ? <>
          <div className="wo-paybar__sum"><span>{f.n(picked.length)} إصلاحات مختارة</span><Money pt={sum} /></div>
          <Button variant="primary" icon={<Wrench />} disabled={!canPrice} onClick={async () => {
            const r = await run(() => api(`/work-orders/${wo.id}/condition/convert`, { method: "POST", body: { itemIds: picked } }), <>أُضيف {f.n(picked.length)} بنود لأمر الشغل {f.s(wo.number)}.</>);
            if (r) go(`/work-orders/${wo.id}`);
          }}>ضيفهم لأمر الشغل</Button>
        </> : <>
          <div className="wo-paybar__sum"><span>اتفحص</span><span className="num">{f.n(done)} / {f.n(checks.length)}</span></div>
          {!dirty && cq.data?.saved && canBill && wo.editable && wo.lines.length > 0
            ? <Button variant="primary" icon={<ReceiptText />} onClick={() => go(`/statements/new?wo=${wo.id}`)}>عمل بيان للعميل</Button>
            : <Button variant="primary" icon={<Save />} disabled={!dirty || busy || !canSave} onClick={save}>{busy ? "جاري الحفظ…" : dirty ? "حفظ التقرير" : "محفوظ"}</Button>}
        </>}
      </div>
    </div>
  );
}

/** Writing findings like on the paper sheet: type a line, Enter, the next line. Each line becomes a finding. */
function LineComposer({ onAdd, first }: { onAdd: (text: string) => void; first: boolean }) {
  const [text, setText] = useState("");
  const [hearing, setHearing] = useState(false);
  const toast = useToast();
  const add = () => {
    const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    lines.forEach(onAdd);
    setText("");
  };
  return (
    <div className="dx-compose">
      <Input value={text} aria-label="ملاحظة جديدة" enterKeyHint="next"
        placeholder={first ? "اكتب أول ملاحظة واضغط Enter (مثلًا: تيل وطنابير أمامي)" : "الملاحظة اللي بعدها…"}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { const t = e.clipboardData.getData("text"); if (t.includes("\n")) { e.preventDefault(); t.split(/\n+/).map((l) => l.trim()).filter(Boolean).forEach(onAdd); } }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
      {canListen() && <Button icon={<Mic />} aria-label="قول الملاحظة بصوتك" disabled={hearing} className={hearing ? "is-listening" : undefined} onClick={async () => {
        setHearing(true);
        try { const t = (await dictate("قول الملاحظة")).trim(); if (t) onAdd(t); }
        catch (e) { toast(e instanceof DeviceError ? e.message : "الصوت مش شغال دلوقتي. اكتبها.", "warn"); }
        finally { setHearing(false); }
      }}>{hearing ? "بسمعك…" : ""}</Button>}
      <Button icon={<Plus />} disabled={!text.trim()} onClick={add}>إضافة</Button>
    </div>
  );
}

/** A system's checks. On a phone each system folds to one row with its progress; «كله سليم» marks the rest good. */
function SystemGroup({ system, items, phone, woId, onChange, onAllGood, onAdd, onRemove, first, focus, onDone }: {
  system: string; items: CheckItem[]; phone: boolean; woId: string; onChange: (k: string, p: Partial<CheckItem>) => void; onAllGood: () => void; first?: boolean;
  onAdd: () => void; onRemove: (k: string) => void; focus?: number; onDone?: () => void;
}) {
  const f = useFmt();
  const [open, setOpen] = useState(!!first);
  const ref = useRef<HTMLElement>(null);
  const n = (st: CheckStatus) => items.filter((x) => x.status === st).length;
  const left = n("unchecked");
  const shown = !phone || open;
  // On a phone, finishing a system folds it and opens the next one: at once when all is good,
  // or when «تم» closes the last problem (so typing what is wrong is never cut off).
  const settled = left === 0 && !items.some((x) => ISSUE(x.status));
  const wasSettled = useRef(settled);
  const advance = () => { if (phone && open) { setOpen(false); onDone?.(); } };
  useEffect(() => {
    if (settled && !wasSettled.current) advance();
    wasSettled.current = settled;
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!focus) return;
    setOpen(true);
    requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [focus]);
  return (
    <section ref={ref} className={`dx-sys${left ? "" : " is-done"}`}>
      <div className="dx-sys__head">
        <button type="button" className="dx-sys__toggle" aria-expanded={shown} disabled={!phone} onClick={() => setOpen(!open)}>
          <span className="dx-sys__name">{system}</span>
          <span className="dx-sys__count num">{f.n(items.length - left)}/{f.n(items.length)}</span>
          <span className="dx-sys__sum">
            {n("urgent") > 0 && <Badge tone="bad">{f.n(n("urgent"))} عاجل</Badge>}
            {n("watch") > 0 && <Badge tone="warn">{f.n(n("watch"))} يلزم التغيير</Badge>}
            {n("attention") > 0 && <Badge tone="work">{f.n(n("attention"))} متابعة</Badge>}
          </span>
          {phone && <ChevronDown aria-hidden className="dx-sys__chev" />}
        </button>
        {left > 0 && shown && items.some((x) => !x.custom && x.status === "unchecked") && <button type="button" className="dx-allgood" onClick={() => { onAllGood(); if (!items.some((x) => ISSUE(x.status))) wasSettled.current = true; advance(); }}><CircleCheck aria-hidden />{left === items.length ? "كله سليم" : "الباقي سليم"}</button>}
      </div>
      {shown && <div className="dx-sys__list">
        {items.map((x) => <CheckCard key={x._k} x={x} woId={woId} custom={x.custom} onChange={(p) => onChange(x._k!, p)} onRemove={x.custom ? () => onRemove(x._k!) : undefined} onFinish={() => { if (left === 0) advance(); }} />)}
        <button type="button" className="dx-addcheck" onClick={onAdd}><Plus aria-hidden />بند من عندك في «{system}»</button>
      </div>}
    </section>
  );
}

const STATUS_ICON = { good: CircleCheck, note: Info, attention: Eye, watch: CircleAlert, urgent: CircleX, unchecked: CircleCheck } as const;

/** One check: its status in one tap (tap again to clear), then what is wrong, the fix and a photo when it needs work. */
function CheckCard({ x, woId, custom, onChange, onRemove, onFinish }: { x: CheckItem; woId: string; custom?: boolean; onChange: (p: Partial<CheckItem>) => void; onRemove?: () => void; onFinish?: () => void }) {
  const money = useMoney();
  const issue = ISSUE(x.status);
  // the findings under «ملاحظات إضافية» are always a problem; a check of his own under a section can be anything
  const extra = x.system === EXTRA;
  const quick = custom || extra ? [] : quickFor(x.item);
  const note = x.note ?? "";
  // A check that is done folds to one line (status, name, what was found), like a line on the paper sheet. Tap to change it.
  const [open, setOpen] = useState(false);
  // repair, cost and photo stay one tap away, so marking a problem stays quick
  const [more, setMore] = useState(!!(x.recommendedText || x.photoId));
  const pickStatus = (s: CheckStatus) => {
    const next = x.status === s && !custom && !extra ? "unchecked" : s;
    onChange({ status: next });
    setOpen(WRITES(next) && !extra && !note);
  };
  if (x.status !== "unchecked" && !open && (custom || extra ? !!x.item.trim() : true)) {
    const Icon = STATUS_ICON[x.status];
    return (
      // a div, not a button: the amount inside carries its own show/hide button
      <div role="button" tabIndex={0} className={`dx-line is-${x.status}`} onClick={() => setOpen(true)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(true); } }} aria-label={`${x.item}: ${statusLabel(x.status)}. اضغط للتعديل`}>
        <Icon aria-hidden className="dx-line__icon" />
        <span className="dx-line__text"><b>{x.item}</b>{note && <span>{note}</span>}{!note && x.recommendedText && <span>{x.recommendedText}</span>}</span>
        {x.photoId && <Camera aria-hidden className="dx-line__cam" />}
        {money && ISSUE(x.status) && x.recommendedPricePt != null && <span onClick={(e) => e.stopPropagation()}><Money pt={x.recommendedPricePt} cur={false} className="dx-line__price" /></span>}
        <span className={`dx-line__st ${x.status}`}>{statusLabel(x.status)}</span>
      </div>
    );
  }
  const toggleQuick = (q: string) => {
    const parts = note.split("، ").map((s) => s.trim()).filter(Boolean);
    const next = parts.includes(q) ? parts.filter((s) => s !== q) : [...parts, q];
    onChange({ note: next.join("، ") || null });
  };
  return (
    <div className={`dx-check is-${x.status}${custom || extra ? " is-custom" : ""}`}>
      <div className="dx-check__head">
        {custom || extra
          ? <Input className="dx-check__title" value={x.item} autoFocus={custom && !x.item}
              placeholder={extra ? "اكتب الملاحظة (مثلًا: صوت خبط من الأمام)" : `اكتب البند (مثلًا: ${x.system === "المحرك" ? "طقم تيش ميزان" : "صدأ في الشاسيه"})`}
              aria-label={extra ? "الملاحظة" : "اسم البند"} onChange={(e) => onChange({ item: e.target.value })} />
          : <span className="dx-check__name">{x.item}</span>}
        <div className="dx-status" role="radiogroup" aria-label={x.item || "الملاحظة"}>
          {(extra ? PICK.filter((s) => s !== "good") : PICK).map((s) => {
            const Icon = STATUS_ICON[s];
            return (
              <button key={s} type="button" role="radio" className={`dx-status__btn ${s}`} aria-checked={x.status === s}
                onClick={() => pickStatus(s)}>
                <Icon aria-hidden /><span className="dx-status__long">{statusLabel(s)}</span><span className="dx-status__short" aria-hidden>{SHORT_LABEL[s]}</span>
              </button>
            );
          })}
          {onRemove && <button type="button" className="dx-status__btn dx-remove" aria-label="امسح البند" onClick={onRemove}><Trash2 aria-hidden /></button>}
        </div>
      </div>
      {(WRITES(x.status) || note) && (
        <div className="dx-find">
          <div className="dx-fix">
            <Input size="sm" value={note} placeholder={issue ? "إيه المشكلة بالظبط؟" : x.status === "note" ? "اكتب الملاحظة (مثلًا: بطارية عادية مش AGM)" : "ملاحظة"} aria-label={`المشكلة في ${x.item}`} onChange={(e) => onChange({ note: e.target.value || null })} />
            {money && issue && <Input size="sm" num className="dx-fix__price" value={x.recommendedPricePt != null ? String(x.recommendedPricePt / 100) : ""} placeholder="تقدير ج.م" aria-label={`تقدير إصلاح ${x.item}`}
              onChange={(e) => { const n = e.target.value.replace(/[^\d.]/g, ""); onChange({ recommendedPricePt: n ? toPt(n) : null }); }} />}
          </div>
          {issue && quick.length > 0 && (
            <div className="dx-quick">
              {quick.map((q) => <button key={q} type="button" className="dx-chip" aria-pressed={note.split("، ").includes(q)} onClick={() => toggleQuick(q)}>{q}</button>)}
            </div>
          )}
          {issue && !more && <button type="button" className="dx-more" onClick={() => setMore(true)}><Plus aria-hidden />الإصلاح المقترح والصورة</button>}
          {issue && more && (
            <div className="dx-fix">
              <Input size="sm" value={x.recommendedText ?? ""} placeholder="الإصلاح المقترح" aria-label={`الإصلاح المقترح ${x.item}`} onChange={(e) => onChange({ recommendedText: e.target.value || null })} />
            </div>
          )}
          {issue && more && <PhotoSlot woId={woId} label={x.item} photoId={x.photoId ?? null} onChange={(photoId) => onChange({ photoId })} />}
        </div>
      )}
      {open && x.status !== "unchecked" && <button type="button" className="dx-done" onClick={() => { setOpen(false); onFinish?.(); }}><CircleCheck aria-hidden />تم</button>}
    </div>
  );
}

/** A section the checklist doesn't have (e.g. «الشاسيه والهيكل»): name it, then write its checks. */
function NewSection({ taken, onAdd }: { taken: string[]; onAdd: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const clean = name.trim();
  const add = () => { if (!clean || clean === EXTRA) return; onAdd(clean); setName(""); setOpen(false); };
  if (!open) return <button type="button" className="dx-addcheck dx-addsection" onClick={() => setOpen(true)}><Plus aria-hidden />قسم جديد</button>;
  return (
    <div className="dx-compose dx-newsection">
      <Input autoFocus value={name} aria-label="اسم القسم" placeholder="اسم القسم (مثلًا: الشاسيه والهيكل)" maxLength={60}
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } if (e.key === "Escape") setOpen(false); }} />
      <Button icon={<Plus />} disabled={!clean} onClick={add}>{taken.includes(clean) ? "إضافة بند فيه" : "إضافة"}</Button>
      <Button variant="ghost" onClick={() => { setName(""); setOpen(false); }}>إلغاء</Button>
    </div>
  );
}

/** A photo for one finding: taken with the phone camera (or picked), saved with the car's photos. */
function PhotoSlot({ woId, label, photoId, onChange }: { woId: string; label: string; photoId: string | null; onChange: (id: string | null) => void }) {
  const run = useAction();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState(false);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    const r = await run(async () => api<{ id: string }>(`/work-orders/${woId}/photos`, { method: "POST", body: { dataUrl: await shrink(file), note: label || "ملاحظة الفحص" } }));
    setBusy(false);
    if (r?.id) { onChange(r.id); toast("اتحفظت الصورة. احفظ التقرير.", "ok"); }
  };
  return (
    <>
      <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
      {photoId
        ? <span className="dx-photo"><PhotoThumb id={photoId} onOpen={() => setView(true)} /><button type="button" className="dx-photo__x" aria-label="شيل الصورة" onClick={() => onChange(null)}><X aria-hidden /></button></span>
        : <button type="button" disabled={busy} onClick={() => input.current?.click()} className="dx-photo-btn"><Camera aria-hidden /><span>{busy ? "بترفع الصورة…" : "صوّر المشكلة"}</span></button>}
      {photoId && <Dialog open={view} onClose={() => setView(false)} title={label}><PhotoFull id={photoId} /></Dialog>}
    </>
  );
}

function PhotoThumb({ id, onOpen }: { id: string; onOpen: () => void }) {
  const { src, failed } = usePhoto(id);
  return <button type="button" className="dx-photo__thumb" onClick={onOpen} aria-label="افتح الصورة">{src ? <img src={src} alt="" /> : failed ? <ImageOff aria-hidden /> : <span className="photo-thumb__wait" aria-hidden />}</button>;
}

export function PhotoFull({ id }: { id: string }) {
  const { src } = usePhoto(id);
  return src ? <img src={src} alt="" style={{ width: "100%", height: "auto", display: "block" }} /> : <span className="photo-thumb__wait" aria-hidden />;
}

/** Billing the check-up: the report itself is what the customer pays for (its fee line, plus any repairs he agreed to).
 *  No repair has to be picked for that. */
function BillReport({ wo, ready }: { wo: WorkOrder; ready: boolean }) {
  const fee = wo.lines.some((l) => l.name === FEE_NAME);
  const why = !ready ? "احفظ التقرير الأول." : !wo.lines.length ? "سجّل رسوم الفحص فوق الأول، وبعدين اعمل البيان." : null;
  return (
    <div className="dx-bill">
      <Button variant="primary" block icon={<ReceiptText />} disabled={!!why} onClick={() => go(`/statements/new?wo=${wo.id}`)}>عمل بيان للعميل</Button>
      <p className="hint-line">{why ?? (fee ? "البيان فيه رسوم الفحص واللي اتضاف لأمر الشغل." : "البيان فيه بنود أمر الشغل.")}</p>
    </div>
  );
}

/** The check-up fee: the shop decides it per car; it goes on the job as a labor line, so it is billed like any job. */
const FEE_NAME = "رسوم فحص وتقرير حالة";
function CheckupFee({ wo, onDone }: { wo: WorkOrder; onDone: () => void }) {
  const f = useFmt();
  const run = useAction();
  const [val, setVal] = useState("");
  const fee = wo.lines.find((l) => l.name === FEE_NAME);
  if (fee) return <div className="dx-fee"><span>رسوم الفحص</span><Money pt={fee.unitPricePt} /></div>;
  if (!wo.editable) return null;
  return (
    <div className="dx-fee">
      <label htmlFor="dx-fee-in">رسوم الفحص <em>(حسب العربية)</em></label>
      <div className="dx-compose">
        <Input id="dx-fee-in" num value={val} placeholder="مثلًا 750" onChange={(e) => setVal(e.target.value.replace(/[^\d.]/g, ""))} />
        <Button disabled={!val} onClick={async () => {
          const r = await run(() => api(`/work-orders/${wo.id}/lines`, { method: "POST", body: { category: "labor", name: FEE_NAME, unitPricePt: toPt(val), qtyMilli: 1000 } }), <>اتسجلت رسوم الفحص {f.pt(toPt(val))}.</>);
          if (r !== null) { setVal(""); onDone(); }
        }}>تسجيل</Button>
      </div>
    </div>
  );
}

/** Estimated repair costs show only to who sees bill prices (reception only sees the findings). */
function useMoney() { return seesBillPrice(useSession().user); }
