import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import QRCode from "qrcode";
import { ArrowRight, FileDown, Printer, Share2 } from "lucide-react";
import { Button, GRADE_LABEL, Segmented, useFmt, useToast } from "@jc/ui";
import { CarPlate } from "../screens/common";
import { useApi, useSetting } from "../data/hooks";
import { api } from "../data/api";
import { STATEMENT_KIND, type Customer, type Line, type PaymentMethod, type Statement, type WorkOrder } from "../data/types";
import { PageState } from "../shell/Shell";
import { netByMethod, seesBillPrice, seesShelfPrice } from "@jc/core";
import { queryParam, useSession } from "../lib";
import { lineAmount, NO_VAT, totalsOf, wordsOf, type Vat } from "../screens/lines";
import { CarDiagram, MARK_KIND, toDiagramMarks } from "../screens/CarDiagram";
import { EXTRA, statusLabel, type Condition } from "../screens/ConditionReport";
import { usePhoto } from "../screens/CarPhotos";
import { ReportTable, useCell, type ReportData } from "../screens/Reports";
import { countReport, scopeText, type Count } from "../screens/Counts";
import { QrLabel, savedLabels, useLabelSize } from "../screens/Labels";
import { Capacitor } from "@capacitor/core";
import { canSharePdf, nativeShare, shareOrSave, sheetsToPdf } from "./pdf";

/** Shop name, address, phones and printed texts come from Settings. */
type Shop = { nameAr: string; address: string; phones: string; ack: string; terms: string };
function useShop(): Shop | null {
  const s = useApi<Record<string, unknown>>("/settings").data;
  if (!s) return null;
  const phones = Array.isArray(s["shop.phones"]) ? (s["shop.phones"] as string[]).join(" · ") : String(s["shop.phones"] ?? "");
  return { nameAr: String(s["shop.nameAr"] ?? ""), address: String(s["shop.address"] ?? ""), phones, ack: String(s["print.ack"] ?? ""), terms: String(s["print.jobCardTerms"] ?? "") };
}

/**
 * «PDF»: the sheet(s) on this page as a PDF file, shared (phones, the iPhone home-screen app: WhatsApp, mail…) or saved.
 * A share must start from a fresh tap: when making the file took too long, the button asks for one more tap.
 */
function PdfButton({ name }: { name: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState<File | null>(null);
  const send = async (file: File) => {
    try {
      const r = await shareOrSave(file);
      setReady(null);
      if (r === "saved") toast("اتحفظ ملف الـ PDF.");
    } catch {
      setReady(file);
    }
  };
  const make = async () => {
    // an app installed before sharing was added can't hand the file over: say so instead of a «save» that saves nothing
    if (Capacitor.isNativePlatform() && !nativeShare()) return toast("نزّل آخر نسخة من التطبيق عشان مشاركة الـ PDF تشتغل.", "warn");
    if (ready) return send(ready);
    const sheets = [...document.querySelectorAll<HTMLElement>(".print-scroll .sheet")];
    if (!sheets.length) return;
    setBusy(true);
    try {
      const file = await sheetsToPdf(sheets, name.replace(/[\\/:*?"<>|]+/g, "-"));
      await send(file);
    } catch {
      toast("مقدرناش نعمل الـ PDF على الجهاز ده. استخدم «طباعة» واختار حفظ PDF.", "bad");
    } finally {
      setBusy(false);
    }
  };
  const canShare = canSharePdf() || Capacitor.isNativePlatform();
  return (
    <Button icon={canShare ? <Share2 /> : <FileDown />} disabled={busy} onClick={() => void make()} className={`btn--pdf${ready ? " btn--pdf-ready" : ""}`}>
      {busy ? "جاري تجهيز الـ PDF…" : ready ? "اضغط للمشاركة" : canShare ? "مشاركة PDF" : "حفظ PDF"}
    </Button>
  );
}

function Stage({ page, back, children, receipt, mode, setMode, pdf }: {
  page: string; back: string; children: ReactNode; receipt?: boolean; mode?: "original" | "preview"; setMode?: (m: "original" | "preview") => void;
  /** file name: shows the «PDF» button */
  pdf?: string;
}) {
  return (
    <div className={`print-stage${receipt ? " print-stage--receipt" : ""}`}>
      <style>{page}</style>
      <div className="print-toolbar">
        <Button icon={<ArrowRight />} onClick={() => history.back()}>{back}</Button>
        {setMode && <Segmented label="نوع النسخة" value={mode!} onChange={setMode} options={[{ value: "original", label: "أصل" }, { value: "preview", label: "معاينة" }]} />}
        {pdf && <PdfButton name={pdf} />}
        <Button variant="primary" icon={<Printer />} onClick={() => print()}>طباعة</Button>
      </div>
      <div className="print-scroll">{children}</div>
    </div>
  );
}

/**
 * Shrink-to-fit for an A4 sheet. The screen sheet has the printed content box (padding = @page margin), so its natural
 * content height (min-height dropped) is what prints. Steps data-fit 0..3 (CSS vars lower type, row padding and gaps down
 * to the 8pt table / 7pt label floor) until it fits, else "flow" (clean continuation on page 2). Re-fits on any DOM change
 * (QR arrives, mode switch) and on image load; sets data-fit-settled once fonts, images and any [data-pending] are done.
 * Returns the level it settled on, so the page CSS can add what only a continued document needs.
 */
function useFitSheet(ref: RefObject<HTMLElement | null>, printableMm: number, deps: unknown[]) {
  const [level, setLevel] = useState<string>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let fontsDone = false;
    const naturalMm = () => {
      const cs = getComputedStyle(el);
      const prev = el.style.minHeight;
      el.style.minHeight = "0";
      const px = el.offsetHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      el.style.minHeight = prev;
      return (px * 25.4) / 96;
    };
    const setFit = (v: string) => { if (el.dataset.fit !== v) el.dataset.fit = v; };
    const fit = () => {
      // shortcut: 2mm under the printable height absorbs screen-vs-print rounding; measure in print media if it ever misses
      let lvl = "flow";
      for (const l of ["0", "1", "2", "3"]) { setFit(l); if (naturalMm() <= printableMm - 2) { lvl = l; break; } }
      setFit(lvl);
      setLevel(lvl);
    };
    const settle = () => {
      fit();
      const done = fontsDone && !el.querySelector("[data-pending]") && [...el.querySelectorAll("img")].every((i) => i.complete);
      if (done) el.setAttribute("data-fit-settled", ""); else el.removeAttribute("data-fit-settled");
    };
    settle();
    const mo = new MutationObserver(settle);
    mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-pending", "src"] });
    el.addEventListener("load", settle, true); // img load does not bubble; capture it
    el.addEventListener("error", settle, true);
    document.fonts.ready.then(() => { fontsDone = true; settle(); });
    return () => { mo.disconnect(); el.removeEventListener("load", settle, true); el.removeEventListener("error", settle, true); fontsDone = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return level;
}

function DocHeader({ shop, title, no, noLabel, en }: { shop: Shop; title: string; no: ReactNode; noLabel: string; en?: string }) {
  return (
    <header className="p-head">
      <div className="p-head__shop">
        <b>{shop.nameAr}</b>
        <span>{shop.address}</span>
        {shop.phones && <span>تليفون: {shop.phones}</span>}
      </div>
      <div className="p-head__title">
        <h1>{title}{en && <span className="lat">{en}</span>}</h1>
        <div className="p-head__no"><span>{noLabel}</span><b className="lat">{no}</b></div>
      </div>
      <img src="/brand/horizontal-black.svg" alt="Jeep City El Tantawy USA" className="p-head__logo" />
    </header>
  );
}

const Cell = ({ l, v, en, span }: { l: string; v: ReactNode; en?: string; span?: number }) => (
  <div className="p-cell" style={span ? { gridColumn: `span ${span}` } : undefined}>
    <span className="p-cell__l"><span className="p-ar">{l}</span>{en && <span className="p-en">{en}</span>}</span>
    <span className="p-cell__v">{v}</span>
  </div>
);
const PlateText = ({ v }: { v?: { plateType?: string | null; plateLetters: string | null; plateDigits: string | null } | null }) =>
  v?.plateLetters || v?.plateDigits ? <CarPlate v={v} /> : <>—</>;

/** Old prices (phase L): a statement whose prices are hidden from this user is not printed. */
const OLD_PRICES_HIDDEN = "الأسعار القديمة مخفية لحسابك، الطباعة مش متاحة.";

/** Statement + its work order (or customer for a direct sale) + payment method names. Staff names stay off customer prints. */
function useStatementPrint(id: string) {
  const st = useApi<Statement>(`/statements/${id}`);
  const wo = useApi<WorkOrder>(st.data?.workOrderId ? `/work-orders/${st.data.workOrderId}` : null);
  const cust = useApi<Customer>(st.data && !st.data.workOrderId ? `/customers/${st.data.customerId}` : null);
  const methods = useApi<PaymentMethod[]>("/payment-methods");
  const shop = useShop();
  const ready = st.data && methods.data && shop && (st.data.workOrderId ? wo.data : cust.data);
  const error = st.error ?? wo.error ?? cust.error;
  return { ready: !!ready, error, s: st.data!, wo: wo.data, customerName: wo.data?.customer.name ?? st.data?.buyerName ?? cust.data?.name ?? "", mobile: wo.data?.customer.mobile ?? (st.data?.buyerName ? st.data.buyerMobile : cust.data?.mobile) ?? "", methods: methods.data ?? [], shop: shop! };
}

const netPayments = (s: Statement) => netByMethod(s.payments);

export function PrintStatement({ id }: { id: string }) {
  const d = useStatementPrint(id);
  const f = useFmt();
  const [mode, setMode] = useState<"original" | "preview">("original");
  const sheet = useRef<HTMLElement>(null);
  const fit = useFitSheet(sheet, 277, [d.ready]);
  if (!d.ready) return <div className="print-stage"><PageState loading={!d.error} error={d.error} /></div>;
  if (d.s.pricesHidden) return <div className="print-stage"><PageState loading={false} error={{ message: OLD_PRICES_HIDDEN }} /></div>;
  const { s, wo, shop } = d;
  const v = wo?.vehicle;
  const t = s.totals;
  const T = ({ l, pt, b }: { l: string; pt: number; b?: boolean }) => <tr className={b ? "b" : ""}><th>{l}</th><td className="lat">{f.pt(pt)}</td></tr>;
  const label = (mid: string) => d.methods.find((m) => m.id === mid)?.label ?? mid;
  // A continued statement names itself on every page, so a loose page 2 (totals, amount due) still matches its statement.
  const counter = `@page { @bottom-center { content: "بيان رقم ${f.s(s.number)} · صفحة " counter(page) " من " counter(pages); font: 700 7pt "Cairo Variable", "Cairo", "Segoe UI", sans-serif; color: #5C5A55; direction: rtl; } }`;
  return (
    <Stage page={`@page { size: A4; margin: 10mm; }${fit === "flow" ? counter : ""}`} back="رجوع للبيان" mode={mode} setMode={setMode}
      pdf={`${STATEMENT_KIND[s.kind]} ${s.number}${d.customerName ? ` - ${d.customerName}` : ""}`}>
      <article className="sheet" ref={sheet}>
        {(mode === "preview" || s.status === "cancelled") && <div className="p-watermark" aria-hidden><span>{s.status === "cancelled" ? "ملغي" : "معاينة"}</span></div>}
        <DocHeader shop={shop} title={STATEMENT_KIND[s.kind]} no={f.s(s.number)} noLabel="رقم البيان" />
        <section className="p-grid p-grid--4">
          <Cell l="رقم أمر الشغل" v={<span className="lat">{wo ? f.s(wo.number) : "—"}</span>} />
          <Cell l="تاريخ البيان" v={<span className="lat">{f.date(s.statementDate)}</span>} />
          <Cell l="تاريخ الدخول" v={<span className="lat">{wo ? f.date(wo.enteredAt) : "—"}</span>} />
          <Cell l="وقت الدخول" v={wo ? f.time(wo.enteredAt) : "—"} />
          <Cell l="اسم العميل" v={d.customerName} span={2} />
          <Cell l="تاريخ الخروج" v={<span className="lat">{s.exitAt ? f.date(s.exitAt) : "—"}</span>} />
          <Cell l="وقت الخروج" v={s.exitAt ? f.time(s.exitAt) : "—"} />
          <Cell l="رقم اللوحة" v={<PlateText v={v} />} />
          <Cell l="رقم الشاسيه" v={<span className="lat">{v?.chassis ?? "—"}</span>} span={2} />
          <Cell l="طراز السيارة" v={<span className="lat">{v ? [v.make?.toUpperCase(), v.variant ?? v.model?.toUpperCase()].filter(Boolean).join(" ") : "—"}</span>} />
          <Cell l="عداد كم" v={<span className="lat">{wo?.odometerIn != null ? f.n(wo.odometerIn) : "—"}</span>} />
          <Cell l="الموبايل" v={<span className="lat">{f.s(d.mobile ?? "—")}</span>} span={3} />
        </section>

        <LineSections lines={s.lines} />

        <section className="p-bottom">
          <div className="p-notes">
            {wo?.customerNotes?.trim() && <div className="p-box"><span className="p-cell__l">ملاحظات</span><p style={{ whiteSpace: "pre-line" }}>{wo.customerNotes.trim()}</p></div>}
            <div className="p-box"><span className="p-cell__l">أعمال هامة لم تتم بالسيارة</span><p>{s.notDone || "—"}</p></div>
            <div className="p-box"><span className="p-cell__l">طرق الدفع</span>
              <p>{netPayments(s).map((p) => `${label(p.methodId)} ${f.pt(p.amountPt)}${p.reference ? ` (مرجع ${p.reference})` : ""}`).join(" · ") || "—"}</p>
            </div>
            <p className="p-ack">{shop.ack}</p>
            <div className="p-signs"><div>توقيع العميل</div><div>إدارة الحسابات</div></div>
          </div>
          <div className="p-totals">
            <table>
              <tbody>
                <T l="إجمالي المصنعيات" pt={t.laborGrossPt} />
                <T l="إجمالي قطع الغيار" pt={t.partsGrossPt} />
                {hasServices(s.lines) && <T l="إجمالي الخدمات" pt={t.servicesGrossPt ?? 0} />}
                <T l="إجمالي خصم" pt={t.discountPt} />
                <T l="صافي المصنعيات" pt={t.laborNetPt} />
                <T l="صافي قطع الغيار" pt={t.partsNetPt} />
                {hasServices(s.lines) && <T l="صافي الخدمات" pt={t.servicesNetPt ?? 0} />}
                <T l="صافي الزيوت" pt={t.oilsNetPt} />
                <T l="إجمالي خامات" pt={t.materialsPt} />
                <T l="إجمالي بيان" pt={t.statementGrossPt} b />
              </tbody>
            </table>
            <div className="p-due"><span>أجمالي المطلوب</span><b className="lat">{f.pt(t.amountDuePt)} <small>ج.م</small></b></div>
            <p className="p-words">{s.amountInWords}</p>
          </div>
        </section>
        <footer className="p-foot">
          <span className="lat">EL REHAB · NEW CAIRO</span>
          {wo && s.status === "final" && <StatusQr workOrderId={wo.id} />}
          <span className="p-foot__mode">{mode === "original" ? "أصل" : "معاينة"} · طُبع {f.date(new Date().toISOString())}</span>
        </footer>
      </article>
    </Stage>
  );
}

/** Services (washing, outside work) print only when the statement has them, so older statements print exactly as before. */
const hasServices = (lines: Line[]) => lines.some((l) => l.category === "service");
function LineSections({ lines }: { lines: Line[] }) {
  return (
    <>
      <h2 className="p-h2">المصنعيات</h2>
      <PTable rows={lines.filter((l) => l.category === "labor")} kind="labor" />
      <h2 className="p-h2">قطع الغيار</h2>
      <PTable rows={lines.filter((l) => l.category !== "labor" && l.category !== "service")} kind="parts" />
      {hasServices(lines) && <>
        <h2 className="p-h2">الخدمات</h2>
        <PTable rows={lines.filter((l) => l.category === "service")} kind="services" />
      </>}
    </>
  );
}

function PTable({ rows, kind }: { rows: Line[]; kind: "labor" | "parts" | "services" }) {
  const f = useFmt();
  const narrow = kind !== "parts"; // labor and services: no «الجودة» column
  const value = lineAmount;
  const sum = rows.reduce((a, l) => a + value(l), 0);
  return (
    <table className="p-table">
      <thead>
        <tr>
          <th style={{ width: narrow ? "14%" : "13%" }}>كود الصنف</th><th>اسم الصنف</th>
          {kind === "parts" && <th style={{ width: "9%" }}>الجودة</th>}
          <th style={{ width: narrow ? "14%" : "10%" }}>{kind === "labor" ? "الوقت / الكمية" : "الكمية"}</th>
          <th style={{ width: narrow ? "14%" : "11%" }}>السعر</th><th style={{ width: narrow ? "15%" : "12%" }}>القيمة</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((l) => (
          <tr key={l.id}>
            <td className="lat">{l.code}</td><td>{l.name}{l.customerSupplied && <> <span className="p-grade">قطعة العميل</span></>}</td>
            {kind === "parts" && <td>{l.grade ? <span className={`p-grade p-grade--${l.grade}`}>{GRADE_LABEL[l.grade]}</span> : "—"}</td>}
            <td className="lat c">{f.n(l.qtyMilli / 1000)}</td><td className="lat c">{f.pt(l.unitPricePt)}</td><td className="lat c">{f.pt(value(l))}</td>
          </tr>
        ))}
        {rows.length === 0 && <tr><td colSpan={kind === "parts" ? 6 : 5} className="c">—</td></tr>}
      </tbody>
      {/* labor has 5 columns, parts has 6 (the extra «الجودة» before the quantity) */}
      <tfoot><tr><td colSpan={kind === "parts" ? 5 : 4}>الإجمالي</td><td className="lat c">{f.pt(sum)}</td></tr></tfoot>
    </table>
  );
}

/** Draft statement «بيان مبدئي»: the open work order's lines and total for the customer to review. GET only; no number, no QR, nothing saved. */
export function PrintDraftStatement({ id }: { id: string }) {
  const { user } = useSession();
  const allowed = seesBillPrice(user);
  const q = useApi<WorkOrder>(allowed ? `/work-orders/${id}` : null);
  const vat = useSetting<Vat>("vat", NO_VAT);
  const shop = useShop();
  const f = useFmt();
  const sheet = useRef<HTMLElement>(null);
  useFitSheet(sheet, 277, [!!q.data && !!shop]);
  if (!allowed) return <div className="print-stage"><PageState loading={false} error={{ message: "ما عندكش صلاحية تشوف الأسعار." }} /></div>;
  if (!q.data || !shop) return <div className="print-stage"><PageState loading={!q.error} error={q.error} /></div>;
  if (q.data.pricesHidden) return <div className="print-stage"><PageState loading={false} error={{ message: OLD_PRICES_HIDDEN }} /></div>;
  const wo = q.data, v = wo.vehicle;
  const t = totalsOf(wo.lines, {}, vat);
  const T = ({ l, pt }: { l: string; pt: number }) => <tr><th>{l}</th><td className="lat">{f.pt(pt)}</td></tr>;
  return (
    <Stage page="@page { size: A4; margin: 10mm; } .p-watermark { font-size: 44pt; white-space: nowrap; }" back="رجوع لأمر الشغل"
      pdf={`بيان مبدئي - أمر ${wo.number}${wo.customer?.name ? ` - ${wo.customer.name}` : ""}`}>
      <article className="sheet" ref={sheet}>
        <div className="p-watermark" aria-hidden><span>بيان مبدئي - غير مدفوع</span></div>
        <DocHeader shop={shop} title="بيان مبدئي - غير مدفوع" no="—" noLabel="رقم البيان" />
        <section className="p-grid p-grid--4">
          <Cell l="رقم أمر الشغل" v={<span className="lat">{f.s(wo.number)}</span>} />
          <Cell l="تاريخ الدخول" v={<span className="lat">{f.date(wo.enteredAt)}</span>} />
          <Cell l="وقت الدخول" v={f.time(wo.enteredAt)} />
          <Cell l="رقم اللوحة" v={<PlateText v={v} />} />
          <Cell l="اسم العميل" v={wo.customer.name} span={2} />
          <Cell l="الموبايل" v={<span className="lat">{f.s(wo.customer.mobile ?? "—")}</span>} span={2} />
          <Cell l="رقم الشاسيه" v={<span className="lat">{v?.chassis ?? "—"}</span>} span={2} />
          <Cell l="طراز السيارة" v={<span className="lat">{v ? [v.make?.toUpperCase(), v.variant ?? v.model?.toUpperCase()].filter(Boolean).join(" ") : "—"}</span>} />
          <Cell l="عداد كم" v={<span className="lat">{wo.odometerIn != null ? f.n(wo.odometerIn) : "—"}</span>} />
        </section>

        <LineSections lines={wo.lines} />

        <section className="p-bottom">
          <div className="p-notes">
            {wo.customerNotes?.trim() && <div className="p-box"><span className="p-cell__l">ملاحظات</span><p style={{ whiteSpace: "pre-line" }}>{wo.customerNotes.trim()}</p></div>}
            <div className="p-box"><span className="p-cell__l">ملاحظة</span><p>هذا بيان مبدئي للمراجعة فقط، غير مدفوع ولا يُعتبر فاتورة. الأسعار والإجمالي قابلة للتغيير حتى إصدار البيان النهائي.</p></div>
          </div>
          <div className="p-totals">
            <table>
              <tbody>
                <T l="إجمالي المصنعيات" pt={t.gross.labor} />
                <T l="إجمالي قطع الغيار" pt={t.gross.part} />
                <T l="الزيوت والخامات" pt={t.gross.oil + t.gross.material + t.gross.paint} />
                {hasServices(wo.lines) && <T l="إجمالي الخدمات" pt={t.gross.service} />}
                {vat.enabled && <T l="الضريبة" pt={t.taxPt} />}
              </tbody>
            </table>
            <div className="p-due"><span>الإجمالي حتى الآن</span><b className="lat">{f.pt(t.amountDuePt)} <small>ج.م</small></b></div>
            <p className="p-words">{wordsOf(t.amountDuePt)}</p>
          </div>
        </section>
        <footer className="p-foot">
          <span className="lat">EL REHAB · NEW CAIRO</span>
          <span className="p-foot__mode">بيان مبدئي · طُبع {f.date(new Date().toISOString())}</span>
        </footer>
      </article>
    </Stage>
  );
}

export function PrintJobCard({ id }: { id: string }) {
  const q = useApi<WorkOrder>(`/work-orders/${id}`);
  const cust = useApi<Customer>(q.data ? `/customers/${q.data.customer.id}` : null);
  const sig = useApi<{ dataUrl: string | null }>(`/work-orders/${id}/signature`);
  const shop = useShop();
  const f = useFmt();
  const sheet = useRef<HTMLElement>(null);
  useFitSheet(sheet, 279, [!!q.data && !!shop]);
  if (!q.data || !shop) return <div className="print-stage"><PageState loading={!q.error} error={q.error} /></div>;
  const wo = q.data, v = wo.vehicle, c = cust.data;
  const box = (on: boolean) => <span className={`p-check${on ? " on" : ""}`} aria-hidden />;
  const lastApproval = wo.approvals.length > 1 ? wo.approvals[wo.approvals.length - 1] : null;
  return (
    <Stage page="@page { size: A4; margin: 9mm; }" back="رجوع لأمر الشغل">
      <article className="sheet sheet--dense" ref={sheet}>
        <DocHeader shop={shop} title="كارت إصلاح" en="JOB CARD" no={f.s(wo.number)} noLabel="رقم الكارت" />
        <section className="p-grid p-grid--4">
          <Cell l="التاريخ" en="Date" v={<span className="lat">{f.date(wo.enteredAt)}</span>} />
          <Cell l="وقت الدخول" en="Entry time" v={f.time(wo.enteredAt)} />
          <Cell l="الفرع" en="Branch" v="الرحاب" />
          <Cell l="ميعاد التسليم" en="Delivery" v={wo.expectedAt ? <><span className="lat">{f.date(wo.expectedAt)}</span> {f.time(wo.expectedAt)}</> : "—"} />
          <Cell l="اسم العميل" en="Customer" v={wo.customer.name} span={2} />
          <Cell l="الموبايل" en="Mobile" v={<span className="lat">{f.s(wo.customer.mobile ?? "—")}</span>} />
          <Cell l="تليفون" en="Phone" v={<span className="lat">{c?.officePhone ? f.s(c.officePhone) : "—"}</span>} />
          <Cell l="العنوان" en="Address" v={c?.address ?? "—"} span={4} />
          <Cell l="الماركة / الموديل / السنة" en="Make / Model / Year" v={<span className="lat">{v ? `${[v.make, v.model, v.variant].filter(Boolean).join(" ")}${v.year ? ` · ${v.year}` : ""}` : "—"}</span>} span={2} />
          <Cell l="رقم اللوحة" en="Plate" v={<PlateText v={v} />} />
          <Cell l="عداد الدخول" en="Odometer in" v={<span className="lat">{wo.odometerIn != null ? `${f.n(wo.odometerIn)} km` : "—"}</span>} />
          <Cell l="رقم الشاسيه" en="VIN" v={<span className="lat">{v?.chassis ?? "—"}</span>} span={2} />
          <Cell l="ساعات العمل" en="Work hours" v="" />
          <Cell l="نوع الأمر" en="Order type" v={wo.type === "repair" ? "إصلاح" : wo.type === "inquiry" ? "استعلام" : "تقرير حالة"} />
        </section>
        <div className="p-box p-box--tall"><span className="p-cell__l">الشكوى<span className="p-en">Complaint</span></span><p>{wo.complaint}</p></div>
        {wo.customerNotes?.trim() && <div className="p-box"><span className="p-cell__l">ملاحظات العميل<span className="p-en">Notes</span></span><p style={{ whiteSpace: "pre-line" }}>{wo.customerNotes.trim()}</p></div>}
        <section className="p-two">
          <div>
            <span className="p-cell__l">حالة السيارة عند الاستلام<span className="p-en">Vehicle condition</span></span>
            <div className="p-diagram"><CarDiagram marks={toDiagramMarks(wo.marks)} readOnly /></div>
            <ol className="p-marks">{wo.marks.map((m, i) => <li key={m.id}><b>{i + 1}</b> {MARK_KIND[m.kind].label}: {m.note}</li>)}{wo.marks.length === 0 && <li>لا توجد علامات</li>}</ol>
          </div>
          <div className="p-side">
            <span className="p-cell__l">المتعلقات<span className="p-en">Belongings</span></span>
            <ul className="p-checks">
              {[["موبايل", "Mobile"], ["عدة", "Tool kit"], ["إريال راديو", "Radio aerial"], ["استبن", "Spare wheel"], ["ولاعة سجاير", "Cigarette lighter"]].map(([a, e]) => (
                <li key={a}>{box(!!wo.belongings?.includes(a))}<span><span className="p-ar">{a}</span><span className="p-en">{e}</span></span></li>
              ))}
            </ul>
            <span className="p-cell__l">مستوى البنزين<span className="p-en">Fuel</span></span>
            <div className="p-fuel">{["¼", "½", "¾", "Full"].map((l, i) => <span key={l} className={i + 1 === wo.fuelLevel ? "on" : ""}>{l}</span>)}</div>
          </div>
        </section>
        <section className="p-grid p-grid--4">
          <Cell l="التكلفة التقديرية" en="Estimate" v={<span className="lat">{wo.approvals[0]?.newPt != null ? f.pt(wo.approvals[0].newPt) : wo.estimatePt ? f.pt(wo.estimatePt) : ""}</span>} />
          <Cell l="تقدير جديد" en="New estimate" v={<span className="lat">{lastApproval?.newPt != null ? f.pt(lastApproval.newPt) : ""}</span>} />
          <Cell l="وافق عليه" en="Approved by" v={lastApproval?.approvedByName ?? ""} />
          <Cell l="التاريخ" en="Date" v={<span className="lat">{lastApproval ? f.date(lastApproval.approvedAt) : ""}</span>} />
        </section>
        <p className="p-terms">{box(true)} أوافق على استكمال الإصلاح إذا زادت التكلفة عن التقدير، بحد أقصى ________<span className="p-en">Authority to continue if the estimate is exceeded</span></p>
        {shop.terms ? <p className="p-terms">{shop.terms}</p> : <p className="p-terms p-placeholder">[شروط كارت الإصلاح: يُكتب هنا النص المعتمد من الورشة في الإعدادات ← النصوص]</p>}
        {/* the customer details and the signature arrive after the card: the fit waits for them (and for the image to load) */}
        {cust.data === undefined && !cust.error && <span data-pending hidden />}
        {sig.data === undefined && !sig.error && <span data-pending hidden />}
        <div className="p-signs">
          <div><span><span className="p-ar">أعده</span><span className="p-en">Prepared by</span></span><b /></div>
          <div><span><span className="p-ar">توقيع العميل</span><span className="p-en">Customer signature</span></span>{sig.data?.dataUrl && <img src={sig.data.dataUrl} alt="توقيع العميل" className="p-sig" />}</div>
        </div>
        <footer className="p-foot"><span className="lat">EL REHAB · NEW CAIRO</span><StatusQr workOrderId={wo.id} /><span className="p-foot__mode">نسخة العميل</span></footer>
      </article>
    </Stage>
  );
}

export function PrintCondition({ id }: { id: string }) {
  const woq = useApi<WorkOrder>(`/work-orders/${id}`);
  const cq = useApi<Condition>(`/work-orders/${id}/condition`);
  const f = useFmt();
  const shop = useShop();
  const wo = woq.data;
  const sheet = useRef<HTMLElement>(null);
  useFitSheet(sheet, 277, [!!wo && !!cq.data?.saved && !!shop]);
  if (!wo || !cq.data || !shop) return <div className="print-stage"><PageState loading={!woq.error && !cq.error} error={woq.error ?? cq.error} /></div>;
  if (!cq.data.saved) return <div className="print-stage"><PageState loading={false} error={{ message: "احفظ تقرير الحالة أولًا ثم اطبعه." }} /></div>;
  const v = wo.vehicle, c = wo.customer;
  const report = cq.data.items;
  const rank = { urgent: 0, watch: 1, attention: 2, note: 3, good: 4, unchecked: 5 } as const;
  // what needs work first (urgent, then replace, then keep an eye on), the plain notes last; same status keeps its order
  const issues = report.map((x, i) => ({ x, i })).filter(({ x }) => rank[x.status] <= rank.note).sort((a, b) => rank[a.x.status] - rank[b.x.status] || a.i - b.i).map(({ x }) => x);
  const good = report.filter((x) => x.status === "good");
  const goodSystems = [...new Set(good.map((x) => x.system))];
  const priced = issues.some((x) => x.recommendedPricePt != null);
  const estimate = issues.reduce((a, x) => a + (x.recommendedPricePt ?? 0), 0);
  const n = (s: string) => report.filter((x) => x.status === s).length;
  const unchecked = n("unchecked");
  const odoOk = report.some((x) => /الكيلومتر مطابق/.test(x.item) && x.status === "good");
  return (
    <Stage page="@page { size: A4; margin: 10mm; }" back="رجوع لتقرير الحالة" pdf={`تقرير حالة ${f.s(wo.number)}`}>
      <article className="sheet" ref={sheet}>
        <DocHeader shop={shop} title="تقرير حالة السيارة" no={f.s(wo.number)} noLabel="أمر شغل" />
        <section className="p-grid p-grid--4">
          <Cell l="العميل" v={c.name} span={2} />
          <Cell l="السيارة" v={<span className="lat">{v?.make} {v?.model} {v?.year ?? ""}</span>} />
          <Cell l="رقم اللوحة" v={<PlateText v={v} />} />
          <Cell l="الشاسيه" v={<span className="lat">{v?.chassis ?? "—"}</span>} span={2} />
          <Cell l="العداد" v={<><span className="lat">{wo.odometerIn != null ? `${f.n(wo.odometerIn)} km` : "—"}</span>{odoOk && <span className="p-odo-ok"> · مطابق</span>}</>} />
          <Cell l="تاريخ الفحص" v={<span className="lat">{f.date(cq.data.updatedAt ?? wo.enteredAt)}</span>} />
        </section>
        <div className="p-summary">
          {n("urgent") > 0 && <span className="p-st p-st--urgent">{f.n(n("urgent"))} عاجل</span>}
          {n("watch") > 0 && <span className="p-st p-st--watch">{f.n(n("watch"))} يلزم التغيير</span>}
          {n("attention") > 0 && <span className="p-st p-st--attention">{f.n(n("attention"))} يحتاج متابعة</span>}
          {n("note") > 0 && <span className="p-st p-st--note">{f.n(n("note"))} ملاحظة</span>}
          {n("good") > 0 && <span className="p-st p-st--good">{f.n(n("good"))} سليم</span>}
          {unchecked > 0 && <span className="p-st p-st--unchecked">{f.n(unchecked)} لم يُفحص</span>}
        </div>
        {cq.data.summary && <><h2 className="p-h2">الخلاصة</h2><p className="p-diag">{cq.data.summary}</p></>}
        <h2 className="p-h2">اللي لقيناه في العربية</h2>
        {issues.length ? (
          <table className="p-table">
            <thead><tr><th style={{ width: "6%" }} className="c">#</th><th style={{ width: "32%" }}>الملاحظة</th><th style={{ width: "14%" }}>الحالة</th><th>التفاصيل</th>{priced && <th style={{ width: "14%" }} className="c">تقدير الإصلاح</th>}</tr></thead>
            <tbody>{issues.map((x, i) => (
              <tr key={x.id ?? i}><td className="c lat">{f.n(i + 1)}</td><td><b>{x.item}</b>{x.system !== EXTRA && <span className="p-muted"> · {x.system}</span>}</td>
                <td><span className={`p-st p-st--${x.status}`}>{statusLabel(x.status)}</span></td><td>{x.photoId ? <span className="p-find"><PrintPhoto id={x.photoId} /><span>{detail(x)}</span></span> : detail(x)}</td>
                {priced && <td className="lat c">{x.recommendedPricePt != null ? f.pt(x.recommendedPricePt) : "—"}</td>}</tr>
            ))}</tbody>
            {priced && <tfoot><tr><td colSpan={4}>إجمالي تقدير الإصلاح</td><td className="lat c">{f.pt(estimate)}</td></tr></tfoot>}
          </table>
        ) : <p className="p-diag">لم نجد أي مشكلة في البنود اللي اتفحصت.</p>}
        {goodSystems.length > 0 && (
          <>
            <h2 className="p-h2">اتفحص وسليم</h2>
            <ul className="p-good">{goodSystems.map((s) => <li key={s}><b>{s}:</b> {good.filter((x) => x.system === s).map((x) => x.item).join("، ")}</li>)}</ul>
          </>
        )}
        <div className="p-sign"><span>الفاحص: {cq.data.by ? <b>{cq.data.by}</b> : ".............................."}</span><span>التوقيع: ..............................</span></div>
        <footer className="p-foot"><span>هذا التقرير يعبر عن حالة السيارة وقت الفحص.{priced ? " الأسعار تقديرية." : ""}</span><StatusQr workOrderId={wo.id} /><span className="p-foot__mode lat">EL REHAB · NEW CAIRO</span></footer>
      </article>
    </Stage>
  );
}

/** what was found, then the repair the engineer suggests */
const detail = (x: { note: string | null; recommendedText: string | null }) => [x.note, x.recommendedText && `الإصلاح: ${x.recommendedText}`].filter(Boolean).join(" · ");

function PrintPhoto({ id }: { id: string }) {
  const { src, failed } = usePhoto(id);
  return src ? <img src={src} alt="" /> : failed ? <span className="p-photo-miss">الصورة مش متاحة</span> : <span data-pending className="p-photo-miss" />;
}

/* ---------- 80 mm thermal receipt ---------- */
export function PrintReceipt({ id }: { id: string }) {
  const d = useStatementPrint(id);
  const f = useFmt();
  if (!d.ready) return <div className="print-stage"><PageState loading={!d.error} error={d.error} /></div>;
  if (d.s.pricesHidden) return <div className="print-stage"><PageState loading={false} error={{ message: OLD_PRICES_HIDDEN }} /></div>;
  const { s, wo, shop } = d;
  const v = wo?.vehicle;
  const t = s.totals;
  return (
    <Stage page="@page { size: 80mm auto; margin: 3mm; }" back="رجوع للبيان" receipt>
      <article className="receipt">
        <img src="/brand/horizontal-black.svg" alt="Jeep City El Tantawy USA" />
        <p className="r-c">{shop.address}<br />{shop.phones}</p>
        <hr />
        <p className="r-row"><span>{s.kind === "direct_sale" ? "بيع مباشر" : s.kind === "byte" ? "بيان بايت" : "بيان"} رقم</span><b className="lat">{f.s(s.number)}</b></p>
        <p className="r-row"><span>التاريخ</span><span className="lat">{f.date(s.statementDate)} {s.exitAt ? f.time(s.exitAt) : ""}</span></p>
        <p className="r-row"><span>العميل</span><span>{d.customerName}</span></p>
        {v && <p className="r-row"><span>اللوحة</span><PlateText v={v} /></p>}
        <hr />
        {s.lines.map((l) => (
          <div key={l.id} className="r-line">
            <span>{l.name}{l.grade ? ` (${GRADE_LABEL[l.grade]})` : ""}{l.customerSupplied ? " (قطعة العميل)" : ""}</span>
            <span className="r-row"><span className="lat">{f.n(l.qtyMilli / 1000)} × {f.pt(l.unitPricePt)}</span><b className="lat">{f.pt(lineAmount(l))}</b></span>
          </div>
        ))}
        <hr />
        <p className="r-row"><span>إجمالي بيان</span><span className="lat">{f.pt(t.statementGrossPt)}</span></p>
        <p className="r-row"><span>إجمالي خصم</span><span className="lat">{f.pt(t.discountPt)}</span></p>
        <p className="r-row r-due"><span>المطلوب</span><b className="lat">{f.pt(t.amountDuePt)}</b></p>
        <p className="r-c r-words">{s.amountInWords}</p>
        <hr />
        {netPayments(s).map((p) => <p key={p.methodId} className="r-row"><span>{d.methods.find((m) => m.id === p.methodId)?.label ?? p.methodId}{p.reference ? ` · ${p.reference}` : ""}</span><span className="lat">{f.pt(p.amountPt)}</span></p>)}
        <hr />
        <p className="r-c">شكرًا لزيارتك Jeep City<br /><span className="lat">EL REHAB · NEW CAIRO</span></p>
      </article>
    </Stage>
  );
}


/** Any report of the general report, A4 landscape with the shop header (print or save as PDF). */
export function PrintReport({ id }: { id: string }) {
  const f = useFmt();
  const from = queryParam("from") ?? "", to = queryParam("to") ?? "";
  const q = useApi<ReportData>(`/reports/${id}?from=${from}&to=${to}`);
  const shop = useShop();
  if (!q.data || !shop) return <div className="print-stage"><PageState loading={!q.error} error={q.error} /></div>;
  const r = q.data;
  return (
    <Stage page="@page { size: A4 landscape; margin: 10mm; }" back={id === "payroll" ? "رجوع للمرتبات" : "رجوع للتقرير"}>
      <article className="sheet sheet--landscape">
        <DocHeader shop={shop} title={r.title} no={from === to ? f.date(from) : `${f.date(from)} – ${f.date(to)}`} noLabel="الفترة" />
        {r.summary?.profitPt !== undefined && (
          <p className="p-note">صافي الربح {f.pt(r.summary.profitPt)} = مبيعات النظام الجديد {f.pt(r.summary.newSalesPt)} − تكلفة القطع {f.pt(r.summary.cogsPt)} − المصروفات {f.pt(r.summary.expensesPt)}</p>
        )}
        <div className="p-report"><ReportTable r={r} /></div>
        {r.note && <p className="p-note">{r.note}</p>}
        <p className="p-note">طُبع في {f.date(new Date().toISOString())}</p>
      </article>
    </Stage>
  );
}

/** The count sheet (ورقة جرد), A4 portrait. ?blind=1 drops the system, difference and value columns for counting on paper. */
export function PrintStockCount({ id }: { id: string }) {
  const f = useFmt();
  const cell = useCell();
  const q = useApi<Count>(`/stock-counts/${id}`);
  const shop = useShop();
  if (!q.data || !shop) return <div className="print-stage"><PageState loading={!q.error} error={q.error} /></div>;
  const d = q.data, blind = queryParam("blind") === "1";
  const r = countReport(d, blind);
  const counted = d.lines.filter((l) => l.countedQtyMilli !== null).length;
  const num = (t: string) => t !== "text";
  return (
    <Stage page="@page { size: A4; margin: 10mm; }" back="رجوع للجرد">
      <article className="sheet">
        <DocHeader shop={shop} title="ورقة جرد" no={f.date(d.createdAt)} noLabel="التاريخ" />
        <div className="p-grid p-grid--4">
          <Cell l="الجرد" v={d.note} span={2} />
          <Cell l="النطاق" v={scopeText(d)} />
          <Cell l="اتعدّ" v={<>{f.n(counted)} من {f.n(d.lines.length)}</>} />
        </div>
        {/* Not ReportTable: it prints «—» for an empty cell, and an uncounted row needs a blank box to write in. */}
        <div className="p-report p-count">
          <table className="table table--compact">
            <thead><tr>{r.columns.map((c) => <th key={c.key} className={num(c.type) ? "num" : undefined}>{c.label}</th>)}</tr></thead>
            <tbody>{r.rows.map((row, i) => <tr key={i}>{r.columns.map((c) => c.key === "counted" && row.counted === null
              ? <td key={c.key} className="p-blank" aria-label="فاضي للكتابة" />
              : <td key={c.key} className={num(c.type) ? "num" : undefined}>{cell(c, row[c.key])}</td>)}</tr>)}
              {!r.rows.length && <tr><td colSpan={r.columns.length}>مفيش أصناف في الجرد ده لسه.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="p-signs"><div>عدّه</div><div>راجعه</div></div>
        <p className="p-note">طُبع في {f.date(new Date().toISOString())}</p>
      </article>
    </Stage>
  );
}

/** Small QR to the customer's status page. A new link per print; nothing shows when offline. */
function StatusQr({ workOrderId }: { workOrderId: string }) {
  const [svg, setSvg] = useState<string>(); // undefined while loading: the sheet waits for it before it settles
  useEffect(() => {
    let alive = true;
    api<{ token: string; baseUrl: string | null }>("/share", { method: "POST", body: { workOrderId } })
      .then(async (r) => {
        const base = (r.baseUrl || `${location.origin}${location.pathname}`).replace(/\/$/, "");
        const s = await QRCode.toString(`${base}#/s/${r.token}`, { type: "svg", margin: 0, errorCorrectionLevel: "M" });
        if (alive) setSvg(s);
      })
      .catch(() => { if (alive) setSvg(""); /* offline: the print goes out without the QR */ });
    return () => { alive = false; };
  }, [workOrderId]);
  if (svg === undefined) return <span data-pending hidden />;
  if (!svg) return null;
  return <span className="p-qr"><span className="p-qr__code" dangerouslySetInnerHTML={{ __html: svg }} /><span>امسح لمتابعة حالة سيارتك</span></span>;
}

/** QR labels chosen in the label maker: one label per page at the label size (thermal label printer). */
export function PrintLabels() {
  const size = useLabelSize();
  const { rows, price: saved } = savedLabels();
  const { user } = useSession();
  const price = saved && seesShelfPrice(user); // a stale saved flag must not print a price for a user who cannot see it
  const all = rows.flatMap((r) => Array.from({ length: r.copies }, (_, i) => ({ r, key: `${r.variantId}-${i}` })));
  return (
    <Stage page={`@page { size: ${size.w}mm ${size.h}mm; margin: 0; }`} back="رجوع لصانع الملصقات" receipt>
      <div className="label-run">
        {all.map(({ r, key }) => <div key={key} className="label-run__page"><QrLabel r={r} size={size} price={price} /></div>)}
        {!all.length && <p className="hint-line">لم تختر ملصقات. ارجع لصانع الملصقات.</p>}
      </div>
    </Stage>
  );
}
