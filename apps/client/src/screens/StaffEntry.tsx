/** One dialog for every staff money entry (سلفة، مديونية، سداد، مصروف، خصم، حافز): used by السلف والمصروفات and by the employee file. */
import { useCallback, useId, useRef, useState } from "react";
import { Button, Dialog, Field, Input, Select, Switch } from "@jc/ui";
import { toPt, uuidv7 } from "@jc/core";
import { api } from "../data/api";
import { useAction } from "../data/hooks";
import { useCan } from "../lib";

export type Kind = "advance" | "debt" | "repayment" | "expense" | "deduction" | "bonus";
export const KIND: Record<Kind, string> = { advance: "سلفة / مسحوبات", debt: "مديونية", repayment: "سداد", expense: "مصروف", deduction: "خصم", bonus: "حافز" };
const KIND_HINT: Record<Kind, string> = {
  advance: "فلوس أخدها الموظف وهيرجّعها أو تتخصم منه. بتزوّد اللي عليه.",
  debt: "حاجة على الموظف من غير فلوس من الخزنة (قطعة أخدها مثلًا). بتزوّد اللي عليه.",
  repayment: "الموظف رجّع فلوس أو اتخصمت منه. بتقلّل اللي عليه.",
  expense: "فلوس اتصرفت على الموظف ومش هترجع (مواصلات، أكل). بتتخصم من الربح.",
  deduction: "خصم أو جزاء من مرتب الشهر. مش بيطلع من الخزنة ومش بيغيّر اللي عليه.",
  bonus: "مكافأة للموظف. بتتخصم من الربح وتظهر في تقرير الأداء.",
};
/** How to undo a wrong entry of each kind (the ledgers are append-only): the opposite kind, same amount. */
const KIND_FIX: Record<Kind, string> = {
  advance: "لو سجّلت سلفة غلط، سجّل سداد بنفس المبلغ.",
  debt: "لو سجّلت مديونية غلط، سجّل سداد بنفس المبلغ.",
  repayment: "لو سجّلت سداد غلط، سجّل مديونية بنفس المبلغ.",
  // shortcut: an expense has no opposite entry, so say so; upgrade when a refund kind exists.
  expense: "المصروف مالوش حركة عكسية، فراجع المبلغ قبل الحفظ.",
  deduction: "لو سجّلت خصم غلط، سجّل حافز بنفس المبلغ في نفس الشهر.",
  bonus: "لو سجّلت حافز غلط، سجّل خصم بنفس المبلغ في نفس الشهر.",
};
/** An empty cell: one dash in the Arabic font, also inside Barlow number cells. */
export const NONE = <span className="muted" style={{ fontFamily: "var(--font-ar)" }}>—</span>;
export type Who = { employeeId: string; name: string; role: string; active: boolean };

export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
/** A month inside a note («خصم من مرتب 2026-11») stays left to right: after Arabic text the bidi algorithm flips it into 11-2026. */
export const ltrMonths = (note: string) => note.split(/(\d{4}[-/]\d{2})/).map((p, i) => (i % 2 ? <bdi key={i} dir="ltr">{p}</bdi> : p));
const takesCash = (k: Kind) => k === "advance" || k === "repayment" || k === "expense";

/**
 * One save at a time (phase G): `busy` greys the save button while a save runs, and a second click or Enter in that time does nothing.
 * A dialog's save button is `type="submit" form={id}` and its fields sit in `<form id={id} onSubmit>`: Enter submits only while the button is enabled.
 */
export function useBusy() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const once = useCallback(async (fn: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true; setBusy(true);
    try { await fn(); } finally { running.current = false; setBusy(false); }
  }, []);
  return [busy, once] as const;
}
/** The submit handler of a dialog form: no page reload, one save at a time. */
export const submitWith = (once: (fn: () => Promise<unknown>) => Promise<void>, save: () => Promise<unknown>) =>
  (e: React.FormEvent) => { e.preventDefault(); void once(save); };

export function EntryDialog({ people, who, kind = "advance", onClose, onSaved }: { people: Who[]; who?: string; kind?: Kind; onClose: () => void; onSaved: (at: string) => void }) {
  const canBonus = useCan("bonus.manage");
  const run = useAction();
  const [formId] = useState(uuidv7); // made when the dialog opens: a retry after a lost answer is saved once (phase F)
  const [busy, once] = useBusy();
  const htmlId = useId();
  const [d, setD] = useState({ who: who ?? (people.find((p) => p.active) ?? people[0])?.employeeId ?? "", kind, amount: "", date: today(), fromCash: takesCash(kind), note: "" });

  async function save() {
    const amountPt = toPt(d.amount);
    const r = d.kind === "bonus"
      ? await run(() => api("/bonuses", { method: "POST", body: { employeeId: d.who, amountPt, givenAt: d.date, reason: d.note.trim() || "حافز" } }), "تم تسجيل الحافز.")
      : await run(() => api("/staff/entries", { method: "POST", body: { id: formId, employeeId: d.who, kind: d.kind, amountPt, at: d.date, fromCash: takesCash(d.kind) && d.fromCash, note: d.note.trim() || undefined } }), `تم تسجيل ${KIND[d.kind]}.`);
    if (r) onSaved(d.date);
  }

  return (
    <Dialog open onClose={onClose} title="تسجيل حركة موظف"
      footer={<><Button onClick={onClose}>رجوع</Button><Button variant="primary" type="submit" form={htmlId} disabled={busy || !d.who || !(toPt(d.amount) > 0)}>حفظ</Button></>}>
      <form id={htmlId} onSubmit={submitWith(once, save)} className="form-grid" style={{ ["--cols" as string]: 2, alignItems: "start" }}>
        {/* Opened from one file: the person is fixed, so no one-option picker. */}
        {people.length === 1 ? <Field label="الموظف"><span className="cell-main" style={{ lineHeight: "40px" }}>{people[0].name}</span></Field> : <Field label="الموظف"><Select value={d.who} onChange={(e) => setD({ ...d, who: e.target.value })}>{people.map((p) => <option key={p.employeeId} value={p.employeeId}>{p.name}{p.role ? ` · ${p.role}` : ""}</option>)}</Select></Field>}
        <Field label="النوع" hint={KIND_HINT[d.kind]}>
          <Select value={d.kind} onChange={(e) => { const kind = e.target.value as Kind; setD({ ...d, kind, fromCash: takesCash(kind) }); }}>
            {(Object.keys(KIND) as Kind[]).filter((k) => k !== "bonus" || canBonus).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
          </Select>
        </Field>
        <Field label="المبلغ"><Input num value={d.amount} onChange={(e) => setD({ ...d, amount: e.target.value })} /></Field>
        <Field label="التاريخ"><Input type="date" value={d.date} onChange={(e) => setD({ ...d, date: e.target.value })} /></Field>
        <div style={{ gridColumn: "1 / -1" }}><Field label={d.kind === "bonus" ? "السبب" : "ملاحظة"}><Input value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} /></Field></div>
        {takesCash(d.kind) && <div style={{ gridColumn: "1 / -1" }}><Switch checked={d.fromCash} onChange={(v) => setD({ ...d, fromCash: v })}>{d.kind === "repayment" ? "دخل خزنة المحل (يظهر في صندوق الكاش)" : "خرج من خزنة المحل (يظهر في صندوق الكاش)"}</Switch></div>}
        <p className="hint-line" style={{ gridColumn: "1 / -1" }}>الحركة مش بتتعدل ولا تتمسح بعد الحفظ. {KIND_FIX[d.kind]}</p>
      </form>
    </Dialog>
  );
}
