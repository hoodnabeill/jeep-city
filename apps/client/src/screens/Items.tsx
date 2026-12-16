import { useId, useRef, useState, type FormEvent } from "react";
import { PackageSearch, Pencil, Plus, QrCode, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import {
  Badge, Button, Chip, DL, Dialog, EmptyState, Field, GradeBadge, GRADE_LABEL, IconButton, Input, Money, Panel, Segmented, Select, Switch, useFmt, When,
} from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { go, queryParam, useCan, useRemembered, useSession } from "../lib";
import { api } from "../data/api";
import { qs, useAction, useApi } from "../data/hooks";
import type { Grade, Item, Movement, Variant } from "../data/types";
import { QrLabel, useLabelSize } from "./Labels";
import { ptFieldError, qtyFieldError, seesShelfPrice, toPt, toMilli, uuidv7 } from "@jc/core";
import { SearchTools } from "./SearchTools";
import { PhoneFilters, usePhoneSlice } from "./common";

type ItemType = Item["type"];
/** One name per item type, in the items list and the supplier invoice's «صنف جديد». */
export const TYPE_LABEL: Record<ItemType, string> = { part: "قطع غيار", oil: "زيوت", material: "خامات", labor: "مصنعيات", paint: "بويات", service: "خدمات" };
const MOVE_LABEL: Record<string, string> = {
  opening: "رصيد افتتاحي", purchase_in: "شراء", purchase_return: "مرتجع مشتريات", issue_out: "صرف لأمر شغل", issue_return: "مرتجع من أمر شغل",
  sale_out: "بيع مباشر", sales_return: "مرتجع مبيعات", adjustment: "تسوية", count: "جرد", statement_edit: "تعديل بيان", statement_cancel: "إلغاء بيان",
};
const isLow = (v: Variant) => v.minQtyMilli > 0 && v.qtyMilli <= v.minQtyMilli;
/** A scanner ends its code with Enter: inside a dialog form that must not save the form. */
export const noEnter = (e: { key: string; preventDefault: () => void }) => { if (e.key === "Enter") e.preventDefault(); };

/**
 * A dialog form's submit: Enter in a field or the save button runs the save once. Nothing runs while the form is not
 * valid or while a save is in flight, so a double Enter or a double click writes one row (phase G).
 */
export function useSubmitOnce() {
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const submit = (ok: unknown, save: () => Promise<unknown>) => async (e: FormEvent) => {
    e.preventDefault();
    if (!ok || busy.current) return;
    busy.current = true; setSaving(true);
    try { await save(); } finally { busy.current = false; setSaving(false); }
  };
  return { saving, submit };
}

export function Items() {
  const f = useFmt();
  const canManage = useCan("item.manage");
  const seeCost = useCan("cost.view");
  const seePrice = seesShelfPrice(useSession().user);
  const [type, setType] = useRemembered<"all" | ItemType>("items.type", "all");
  const [q, setQ] = useState("");
  const [low, setLow] = useState(queryParam("low") === "1");
  const [newOpen, setNewOpen] = useState(false);
  const [shelf, setShelf] = useState(queryParam("location") ?? "");
  const shelves = useApi<string[]>("/items/locations").data ?? [];
  const list = useApi<Item[]>(`/items?${qs({ q: q.trim() || undefined, type: type === "all" ? undefined : type, low: low ? "1" : undefined, location: shelf || undefined })}`);
  const rows = list.data ?? [];
  const page = usePhoneSlice(rows, `${q}|${type}|${low}|${shelf}`);
  return (
    <div className="bo">
      <PageHead title="الأصناف والأرصدة" sub={list.data ? <>{f.n(rows.length)} صنف في هذه القائمة · مخزن رئيسي واحد</> : "مخزن رئيسي واحد"}
        actions={<><Button icon={<QrCode />} onClick={() => go("/labels")}>ملصقات الأصناف</Button>{canManage && <Button variant="primary" icon={<Plus />} onClick={() => setNewOpen(true)}>صنف جديد</Button>}</>} />
      <div className="toolbar">
        <div className="input-group grow"><Search /><Input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && rows.length === 1) go(`/items/${rows[0].id}`); }} placeholder="اسم الصنف، الكود، الاسم الإنجليزي أو امسح الباركود" aria-label="بحث في الأصناف" /><span className="input-group__end"><SearchTools onText={setQ} voice={false} /></span></div>
        <PhoneFilters active={(type !== "all" ? 1 : 0) + (shelf ? 1 : 0) + (low ? 1 : 0)}>
        <Segmented label="نوع الصنف" value={type} onChange={setType} options={[{ value: "all", label: "الكل" }, ...(["part", "oil", "material", "labor"] as const).map((t) => ({ value: t, label: TYPE_LABEL[t] }))]} />
        <Select value={shelf} onChange={(e) => setShelf(e.target.value)} aria-label="مكان التخزين" style={{ width: 170 }}>
          <option value="">كل الأماكن</option>
          {shelves.map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
        <Chip pressed={low} onToggle={() => setLow(!low)}>تحت الحد الأدنى فقط</Chip>
        </PhoneFilters>
      </div>
      <PageState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      {list.data && (rows.length === 0 ? (
        !q.trim() && type === "all" && !low && !shelf
          ? <EmptyState icon={<PackageSearch />} title="مفيش أصناف لسه" body="ضيف أول صنف برصيده الافتتاحي، أو استنى لما بيانات البرنامج القديم تتنقل." action={canManage ? <Button icon={<Plus />} onClick={() => setNewOpen(true)}>صنف جديد</Button> : undefined} />
          : <EmptyState icon={<PackageSearch />} title="لا يوجد صنف بهذا البحث" body="لو الصنف جديد على المخزن، الإدارة تضيفه من «صنف جديد». الباركود الممسوح يجب أن يطابق الكود كاملًا." />
      ) : (
      <div className="panel">
        <div className="table-wrap">
          <table className="table item-list">
            <thead><tr><th>الصنف</th><th>النوع</th><th>الجودات والرصيد</th>{seePrice && <th className="num">سعر البيع</th>}{seeCost && <th className="num">التكلفة (متوسط)</th>}<th>المكان</th></tr></thead>
            <tbody>
              {page.rows.map((i) => (
                <tr key={i.id} className="is-clickable" tabIndex={0} onClick={() => go(`/items/${i.id}`)} onKeyDown={(e) => e.key === "Enter" && go(`/items/${i.id}`)}>
                  <td className="item-name"><span className="cell-main">{i.nameAr}</span><span className="cell-sub"><span className="lat">{i.code}</span>{i.nameEn && <> · <span className="lat">{i.nameEn}</span></>}</span></td>
                  <td className="item-type">{TYPE_LABEL[i.isService ? "service" : i.type]}</td>
                  <td className="item-stock">
                    {!i.trackStock ? <span className="subtle">خدمة</span> : (
                      <span className="row" style={{ gap: 8 }}>
                        {i.variants.map((v) => (
                          <span key={v.id} className="row" style={{ gap: 6 }}>
                            {v.grade && <GradeBadge grade={v.grade} />}
                            <span className="num" style={{ fontWeight: 600, color: v.qtyMilli <= 0 ? "var(--bad)" : isLow(v) ? "var(--warn)" : undefined }}>{f.n(v.qtyMilli / 1000)}</span>
                            {v.qtyMilli <= 0 ? <Badge tone="bad">نفد</Badge> : isLow(v) && <Badge tone="warn">منخفض</Badge>}
                          </span>
                        ))}
                      </span>
                    )}
                  </td>
                  {seePrice && <td className="num item-price">{i.variants.map((v) => <span key={v.id} style={{ display: "block" }}><Money pt={v.sellPricePt ?? 0} cur={false} />{i.type === "oil" && <span className="money__cur">/لتر</span>}</span>)}</td>}
                  {seeCost && <td className="num muted item-cost">{i.trackStock ? i.variants.map((v) => <span key={v.id} style={{ display: "block" }}><Money pt={v.avgCostPt ?? 0} cur={false} /></span>) : "—"}</td>}
                  <td className={i.location ? "lat muted item-loc" : "lat muted item-loc is-empty"}>{i.location ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      ))}
      {page.more}
      {newOpen && <ItemDialog onClose={() => setNewOpen(false)} />}
    </div>
  );
}

type VariantDraft = { id?: string; grade: Grade | ""; price: string; min: string; barcode: string; opening: string; cost: string };
function ItemDialog({ item, onClose }: { item?: Item; onClose: () => void }) {
  const run = useAction();
  const [d, setD] = useState({ code: item?.code ?? "", nameAr: item?.nameAr ?? "", nameEn: item?.nameEn ?? "", type: item?.type ?? "part" as ItemType, unit: item?.unit ?? "قطعة", location: item?.location ?? "", isService: !!item?.isService });
  const [vs, setVs] = useState<VariantDraft[]>(item?.variants.map((v) => ({ id: v.id, grade: v.grade ?? "", price: String((v.sellPricePt ?? 0) / 100), min: String(v.minQtyMilli / 1000), barcode: v.barcode ?? "", opening: "", cost: "" })) ?? [{ grade: "original", price: "", min: "0", barcode: "", opening: "", cost: "" }]);
  const [formId] = useState(uuidv7); // a new item's id, made when the dialog opens: a retry adds it once (phase F)
  const setV = (i: number, p: Partial<VariantDraft>) => setVs(vs.map((v, k) => (k === i ? { ...v, ...p } : v)));
  const fid = useId();
  const { saving, submit } = useSubmitOnce();
  const save = async () => {
    const body = {
      ...(item ? {} : { id: formId }), ...d, code: d.code.trim() || undefined, nameEn: d.nameEn || null, location: d.location || null, isService: d.type === "labor" && d.isService,
      variants: vs.map((v) => ({
        id: v.id, grade: v.grade || null, sellPricePt: toPt(v.price), minQtyMilli: toMilli(v.min || 0), barcode: v.barcode || null,
        ...(!item && v.opening ? { openingQtyMilli: toMilli(v.opening), openingCostPt: toPt(v.cost || 0) } : {}),
      })),
    };
    const r = await run(() => api(item ? `/items/${item.id}` : "/items", { method: item ? "PATCH" : "POST", body }), item ? "تم حفظ الصنف." : "تمت إضافة الصنف.");
    if (r) onClose();
  };
  const valid = (item ? d.code.trim() : true) && d.nameAr.trim().length >= 2 && vs.every((v) => v.price !== "" && toPt(v.price) >= 0 && !ptFieldError(v.price) && !qtyFieldError(v.min) && !qtyFieldError(v.opening) && !ptFieldError(v.cost));
  return (
    <Dialog open onClose={onClose} title={item ? `تعديل ${item.nameAr}` : "صنف جديد"} wide
      footer={<><Button onClick={onClose}>رجوع</Button><Button type="submit" form={fid} variant="primary" disabled={!valid || saving}>{saving ? "جاري الحفظ…" : "حفظ"}</Button></>}>
      <form id={fid} className="stack" style={{ gap: 16 }} onSubmit={submit(valid, save)}>
        <div className="form-grid" style={{ ["--cols" as string]: 3 }}>
          <Field label="الكود" required={!!item} hint={item ? undefined : "يتعمل لوحده لو سبته فاضي"}><Input className="lat" dir="ltr" value={d.code} onChange={(e) => setD({ ...d, code: e.target.value })} placeholder="P-2201" /></Field>
          <Field label="الاسم بالعربي" required><Input value={d.nameAr} onChange={(e) => setD({ ...d, nameAr: e.target.value })} /></Field>
          <Field label="الاسم بالإنجليزي"><Input className="lat" dir="ltr" value={d.nameEn} onChange={(e) => setD({ ...d, nameEn: e.target.value })} /></Field>
          <Field label="النوع"><Select value={d.type} onChange={(e) => setD({ ...d, type: e.target.value as ItemType, unit: e.target.value === "oil" ? "لتر" : e.target.value === "labor" ? "عملية" : d.unit })}>{(["part", "oil", "material", "labor"] as const).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</Select></Field>
          <Field label="الوحدة"><Input value={d.unit} onChange={(e) => setD({ ...d, unit: e.target.value })} /></Field>
          <Field label="مكان التخزين"><Input className="lat" value={d.location} onChange={(e) => setD({ ...d, location: e.target.value })} /></Field>
          {d.type === "labor" && (
            <div className="span-all stack" style={{ gap: 4 }}>
              <Switch checked={d.isService} onChange={(v) => setD({ ...d, isService: v })}>خدمة (زي الغسيل)</Switch>
              <span className="hint-line">البنود الجديدة منها تظهر في «الخدمات» على البيان والطباعة، مش في المصنعيات. البنود القديمة زي ما هي.</span>
            </div>
          )}
        </div>
        <table className="table table--compact">
          <thead><tr><th>الجودة</th><th className="num">سعر البيع</th><th className="num">الحد الأدنى</th><th>الباركود</th>{!item && <th className="num">رصيد افتتاحي</th>}{!item && <th className="num">تكلفة الوحدة</th>}<th /></tr></thead>
          <tbody>
            {vs.map((v, i) => (
              <tr key={i}>
                <td><Select size="sm" value={v.grade} onChange={(e) => setV(i, { grade: e.target.value as Grade | "" })}><option value="">—</option>{(["original", "copy", "used"] as const).map((g) => <option key={g} value={g}>{GRADE_LABEL[g]}</option>)}</Select></td>
                <td><Input size="sm" num type="number" min={0} value={v.price} className={ptFieldError(v.price) ? "is-invalid" : undefined} aria-invalid={!!ptFieldError(v.price)} onChange={(e) => setV(i, { price: e.target.value })} />{ptFieldError(v.price) && <span className="field__error" role="alert">{ptFieldError(v.price)}</span>}</td>
                <td><Input size="sm" num type="number" min={0} value={v.min} className={qtyFieldError(v.min) ? "is-invalid" : undefined} aria-invalid={!!qtyFieldError(v.min)} onChange={(e) => setV(i, { min: e.target.value })} />{qtyFieldError(v.min) && <span className="field__error" role="alert">{qtyFieldError(v.min)}</span>}</td>
                <td><Input size="sm" className="lat" dir="ltr" value={v.barcode} onKeyDown={noEnter} onChange={(e) => setV(i, { barcode: e.target.value })} /></td>
                {!item && <td><Input size="sm" num type="number" min={0} value={v.opening} className={qtyFieldError(v.opening) ? "is-invalid" : undefined} aria-invalid={!!qtyFieldError(v.opening)} onChange={(e) => setV(i, { opening: e.target.value })} />{qtyFieldError(v.opening) && <span className="field__error" role="alert">{qtyFieldError(v.opening)}</span>}</td>}
                {!item && <td><Input size="sm" num type="number" min={0} value={v.cost} className={ptFieldError(v.cost) ? "is-invalid" : undefined} aria-invalid={!!ptFieldError(v.cost)} onChange={(e) => setV(i, { cost: e.target.value })} />{ptFieldError(v.cost) && <span className="field__error" role="alert">{ptFieldError(v.cost)}</span>}</td>}
                <td>{!v.id && vs.length > 1 && <IconButton size="sm" label="حذف الجودة" onClick={() => setVs(vs.filter((_, k) => k !== i))}><Trash2 /></IconButton>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {vs.length < 3 && <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => setVs([...vs, { grade: "copy", price: "", min: "0", barcode: "", opening: "", cost: "" }])}>إضافة جودة</Button>}
      </form>
    </Dialog>
  );
}

export function ItemDetail({ id }: { id: string }) {
  const f = useFmt();
  const canManage = useCan("item.manage");
  const canAdjust = useCan("stock.adjust");
  const seeCost = useCan("cost.view");
  const seePrice = seesShelfPrice(useSession().user);
  const run = useAction();
  const q = useApi<Item & { movements: Movement[]; stats: { variantId: string; used30Milli: number; used90Milli: number; lastUsedAt: string | null }[] }>(`/items/${id}`);
  const labelSize = useLabelSize();
  const [g, setG] = useState(0);
  const [edit, setEdit] = useState(false);
  const [adj, setAdj] = useState<{ id: string; qty: string; reason: string } | null>(null); // id: the form id (phase F), kept until a save succeeds
  const adjForm = useId();
  const { saving, submit } = useSubmitOnce();
  const it = q.data;
  if (!it) return <PageState loading={q.loading} error={q.error} onRetry={q.reload} />;
  const v = it.variants[Math.min(g, it.variants.length - 1)];
  const moves = it.movements.filter((m) => m.variantId === v.id);
  // Balance after each movement, walking back from today's balance (the list is newest first).
  const after = moves.reduce<number[]>((acc, m, k) => [...acc, k === 0 ? v.qtyMilli : acc[k - 1] - moves[k - 1].qtyMilli], []);
  const st = it.stats.find((s) => s.variantId === v.id);
  const perDay = (st?.used90Milli ?? 0) / 90;
  const coverDays = perDay > 0 ? Math.floor(v.qtyMilli / perDay) : null;
  const adjOk = !!adj?.qty && toMilli(adj.qty) !== 0 && Number.isFinite(toMilli(adj.qty)) && !qtyFieldError(adj.qty) && adj.reason.trim().length >= 3;
  return (
    <div className="stack bo">
      <PageHead back={{ to: "/items", label: "الأصناف والأرصدة" }}
        title={<>{it.nameAr}<span className="lat muted" style={{ fontSize: 18, fontWeight: 600 }}>{it.code}</span></>}
        sub={<>{TYPE_LABEL[it.isService ? "service" : it.type]}{it.nameEn && <> · <span className="lat">{it.nameEn}</span></>}</>}
        actions={<>
          {canAdjust && it.trackStock && <Button icon={<SlidersHorizontal />} onClick={() => setAdj({ id: uuidv7(), qty: "", reason: "" })}>تسوية رصيد</Button>}
          {canManage && <Button variant="primary" icon={<Pencil />} onClick={() => setEdit(true)}>تعديل</Button>}
        </>} />
      <div className="grid-main-side">
        <div className="stack">
          <Panel title={seePrice ? "الجودات والأسعار" : "الجودات"} sub={seePrice ? "كل جودة لها سعرها ورصيدها." : "كل جودة لها رصيدها."} flush>
            <table className="table">
              <thead><tr><th>الجودة</th><th className="num">الرصيد</th><th className="num">الحد الأدنى</th>{seePrice && <th className="num">سعر البيع</th>}{seeCost && <th className="num">متوسط التكلفة</th>}{seeCost && seePrice && <th className="num">هامش الربح</th>}<th>الباركود</th></tr></thead>
              <tbody>
                {it.variants.map((x, k) => (
                  <tr key={x.id} className={`is-clickable${x.id === v.id ? " is-selected" : ""}`} onClick={() => setG(k)}>
                    <td>{x.grade ? <GradeBadge grade={x.grade} size="lg" /> : "—"}</td>
                    <td className="num" style={{ color: x.qtyMilli <= 0 ? "var(--bad)" : isLow(x) ? "var(--warn)" : undefined, fontWeight: 700 }}>{it.trackStock ? f.n(x.qtyMilli / 1000) : "—"} <span style={{ fontFamily: "var(--font-ar)", fontSize: 12 }}>{it.unit}</span></td>
                    <td className="num">{f.n(x.minQtyMilli / 1000)}</td>
                    {seePrice && <td className="num"><Money pt={x.sellPricePt ?? 0} cur={false} /></td>}
                    {seeCost && <td className="num muted"><Money pt={x.avgCostPt ?? 0} cur={false} /></td>}
                    {seeCost && seePrice && <td className="num" style={{ color: "var(--ok)" }}>{x.sellPricePt && x.avgCostPt ? `${f.n(Math.round(((x.sellPricePt - x.avgCostPt) / x.sellPricePt) * 100))}%` : "—"}</td>}
                    <td className="lat muted">{x.barcode ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
          {it.trackStock && (
            <Panel title={<>حركة المخزن · {v.grade ? GRADE_LABEL[v.grade] : it.nameAr}</>} sub="الرصيد = مجموع الحركات. لا تُحذف حركة أبدًا." flush>
              <table className="table">
                <thead><tr><th>الوقت</th><th>الحركة</th><th>السبب</th><th className="num">الكمية</th><th className="num">الرصيد بعدها</th>{seeCost && <th className="num">التكلفة</th>}<th>بواسطة</th></tr></thead>
                <tbody>
                  {moves.map((m, k) => (
                    <tr key={m.id}>
                      <td><When iso={m.at} /></td>
                      <td className="cell-main">{MOVE_LABEL[m.kind] ?? m.kind}</td>
                      <td className="muted">{m.reason ?? ""}</td>
                      <td className="num" style={{ color: m.qtyMilli < 0 ? "var(--bad)" : "var(--ok)", fontWeight: 700 }}>{m.qtyMilli > 0 ? "+" : "−"}{f.n(Math.abs(m.qtyMilli) / 1000)}</td>
                      <td className="num">{f.n(after[k] / 1000)}</td>
                      {seeCost && <td className="num muted">{m.unitCostPt !== undefined ? <Money pt={m.unitCostPt} cur={false} /> : "—"}</td>}
                      <td>{m.by ?? "—"}</td>
                    </tr>
                  ))}
                  {!moves.length && <tr><td colSpan={7} className="hint-line" style={{ textAlign: "center" }}>لا توجد حركات بعد.</td></tr>}
                </tbody>
              </table>
            </Panel>
          )}
        </div>
        <aside className="stack sticky-side">
          {it.trackStock && (
            <Panel title="تحليل الصنف" sub={v.grade ? GRADE_LABEL[v.grade] : undefined}>
              <DL items={[
                { label: "اتصرف آخر 30 يوم", value: f.n((st?.used30Milli ?? 0) / 1000) },
                { label: "اتصرف آخر 90 يوم", value: f.n((st?.used90Milli ?? 0) / 1000) },
                { label: "آخر صرف", value: st?.lastUsedAt ? <When iso={st.lastUsedAt} /> : "لم يُصرف بعد" },
                { label: "الرصيد يكفي", value: coverDays === null ? "—" : `حوالي ${f.n(coverDays)} يوم` },
                ...(seeCost ? [{ label: "قيمة الرصيد بالتكلفة", value: <Money pt={Math.round((v.qtyMilli * (v.avgCostPt ?? 0)) / 1000)} /> }] : []),
              ]} cols={2} />
            </Panel>
          )}
          <Panel title="الملصق" icon={<QrCode />} sub="معاينة 40 × 30 مم. الطباعة على الطابعة الحرارية في المرحلة القادمة.">
            <div className="stack" style={{ gap: 14, justifyItems: "center" }}>
              <QrLabel r={{ qr: v.barcode ?? it.code, name: it.nameAr, sub: `${it.code}${v.grade ? ` · ${GRADE_LABEL[v.grade]}` : ""}`, pricePt: v.sellPricePt ?? 0 }} size={labelSize} price={seePrice} />
            </div>
          </Panel>
          <Panel title="بيانات الصنف" raised>
            <DL cols={1} items={[
              { label: "الوحدة", value: it.unit },
              { label: "مكان التخزين", value: <span className="lat">{it.location ?? "—"}</span> },
              { label: "طريقة التكلفة", value: "متوسط مرجح (يتحدث مع كل شراء)" },
            ]} />
          </Panel>
        </aside>
      </div>
      {edit && <ItemDialog item={it} onClose={() => setEdit(false)} />}
      <Dialog open={!!adj} onClose={() => setAdj(null)} title={`تسوية رصيد · ${it.nameAr}${v.grade ? ` (${GRADE_LABEL[v.grade]})` : ""}`}
        footer={<><Button onClick={() => setAdj(null)}>رجوع</Button><Button type="submit" form={adjForm} variant="primary" disabled={!adjOk || saving}>{saving ? "جاري الحفظ…" : "حفظ التسوية"}</Button></>}>
        <form id={adjForm} className="form-grid" style={{ ["--cols" as string]: 2 }} onSubmit={submit(adjOk, async () => {
          const r = await run(() => api("/stock/adjust", { method: "POST", body: { id: adj!.id, variantId: v.id, qtyMilli: toMilli(adj!.qty), reason: adj!.reason } }), "تمت التسوية وسُجلت في سجل المراجعة.");
          if (r) setAdj(null);
        })}>
          <Field label="الرصيد الحالي"><Input num readOnly value={f.n(v.qtyMilli / 1000)} /></Field>
          <Field label="الكمية (+ زيادة / − عجز)" required error={qtyFieldError(adj?.qty ?? "")}><Input num value={adj?.qty ?? ""} onChange={(e) => setAdj({ ...adj!, qty: e.target.value })} placeholder="-1" /></Field>
          <Field label="السبب" required className="span-all"><Input value={adj?.reason ?? ""} onChange={(e) => setAdj({ ...adj!, reason: e.target.value })} placeholder="مثال: عجز جرد" /></Field>
        </form>
      </Dialog>
    </div>
  );
}

