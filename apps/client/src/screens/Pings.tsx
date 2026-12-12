/**
 * التنبيهات (pings). PingsScreen: whoever has ping.send picks a person and a job; the server repeats the notification every
 * few minutes until the person taps «تمام» or the job is seen done. PingAlert: on the person's own screen, a full-screen
 * alert with a sound that stays until they answer, plus the one-time offer to turn on phone notifications.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, BellOff, Smartphone, MonitorSmartphone, Send } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Field, Panel, Segmented, Select, Textarea, When } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import { claimPush, enablePush, pushState } from "../data/push";
import { go, useSession } from "../lib";

type PingRow = { id: string; toUserId: string; toName: string; fromName: string; kind: string; message: string; everyMin: number; sentCount: number; maxSends: number; createdAt: string; endedAt: string | null; endReason: string | null };
type PingList = { pings: PingRow[]; pushDevices: Record<string, number>; people: { id: string; name: string; role: string }[] };
type Mine = { id: string; kind: string; message: string; createdAt: string; sentCount: number; fromName: string };

const REASON: Record<string, string> = { acked: "رد بـ«تمام»", stopped: "اتوقف", done: "سجّل العربية", expired: "خلص عدد المرات" };
const CAR_TEXT = "سجّل العربية اللي استلمتها على السيستم دلوقتي.";

export function PingsScreen() {
  const q = useApi<PingList>("/pings");
  const act = useAction();
  const me = useSession().user?.id;
  const [to, setTo] = useState<{ id: string; name: string } | null>(null);
  const [form, setForm] = useState({ kind: "register_car" as "register_car" | "custom", message: "", everyMin: "2" });
  const active = (q.data?.pings ?? []).filter((p) => !p.endedAt);
  const ended = (q.data?.pings ?? []).filter((p) => p.endedAt);
  useEffect(() => { const t = setInterval(q.reload, 15_000); return () => clearInterval(t); }, [q.reload]);

  const send = async () => {
    if (!to) return;
    const r = await act(() => api<{ pushDevices: number }>("/pings", { method: "POST", body: { toUserId: to.id, kind: form.kind, message: form.kind === "custom" ? form.message : undefined, everyMin: Number(form.everyMin) } }),
      `التنبيه وصل لـ${to.name}، وهيتكرر لحد ما يرد.`);
    if (r) setTo(null);
  };

  return (
    <>
      <PageHead title="تنبيه الشغالين" hint="ابعت لحد من الشغالين تنبيه يتكرر على موبايله أو جهازه لحد ما يعمل المطلوب، من غير ما تروح تقوله قدام الناس." />
      {!q.data ? <PageState loading={q.loading} error={q.error} onRetry={q.reload} /> : <div className="stack">
        <Panel title="ابعت تنبيه" hint="اختار الشخص. التنبيه بيوصل جوه البرنامج على أي جهاز فاتح عليه، وعلى الموبايل كإشعار لو فعّل الإشعارات.">
          <div className="ping-people">
            {(q.data?.people ?? []).filter((p) => p.id !== me).map((p) => {
              const devices = q.data?.pushDevices[p.id] ?? 0;
              const running = active.filter((x) => x.toUserId === p.id).length;
              return (
                <div key={p.id} className="ping-person">
                  <div>
                    <b>{p.name}</b>
                    <div className="muted ping-person__how">
                      {devices ? <><Smartphone aria-hidden /> إشعارات الموبايل شغالة</> : <><MonitorSmartphone aria-hidden /> جوه البرنامج بس (لسه مفعّلش إشعارات الموبايل)</>}
                    </div>
                  </div>
                  {running > 0 && <Badge tone="warn" dot>{running} شغال</Badge>}
                  <Button variant="primary" icon={<BellRing />} onClick={() => { setForm({ kind: "register_car", message: "", everyMin: "2" }); setTo({ id: p.id, name: p.name }); }}>نبّه</Button>
                </div>
              );
            })}
          </div>
        </Panel>

        <Panel title="التنبيهات الشغالة" flush>
          {active.length ? (
            <table className="table">
              <thead><tr><th>لمين</th><th>الرسالة</th><th>بيتكرر</th><th>اتبعت</th><th>من</th><th /></tr></thead>
              <tbody>{active.map((p) => (
                <tr key={p.id}><td><b>{p.toName}</b></td><td>{p.message}</td><td>كل {p.everyMin} دقيقة</td><td><span className="num">{p.sentCount}</span> من <span className="num">{p.maxSends}</span></td><td><When iso={p.createdAt} /> · {p.fromName}</td>
                  <td><Button size="sm" variant="ghost" icon={<BellOff />} onClick={() => act(() => api(`/pings/${p.id}/stop`, { method: "POST" }), "التنبيه اتوقف.")}>وقّف</Button></td></tr>
              ))}</tbody>
            </table>
          ) : <EmptyState icon={<BellRing />} title="مفيش تنبيهات شغالة" />}
        </Panel>

        {ended.length > 0 && (
          <Panel title="خلصت النهارده" flush>
            <table className="table">
              <thead><tr><th>لمين</th><th>الرسالة</th><th>اتبعت</th><th>النهاية</th></tr></thead>
              <tbody>{ended.map((p) => (
                <tr key={p.id}><td>{p.toName}</td><td>{p.message}</td><td className="num">{p.sentCount}</td><td><Badge tone={p.endReason === "acked" || p.endReason === "done" ? "ok" : "neutral"}>{REASON[p.endReason ?? ""] ?? p.endReason}</Badge> <When iso={p.endedAt!} /></td></tr>
              ))}</tbody>
            </table>
          </Panel>
        )}
      </div>}

      <Dialog open={!!to} onClose={() => setTo(null)} title={`تنبيه لـ${to?.name ?? ""}`}
        footer={<><Button onClick={() => setTo(null)}>إلغاء</Button><Button variant="primary" icon={<Send />} disabled={form.kind === "custom" && !form.message.trim()} onClick={send}>ابعت</Button></>}>
        <Field label="المطلوب">
          <Segmented label="المطلوب" value={form.kind} onChange={(k) => setForm({ ...form, kind: k })} options={[{ value: "register_car", label: "يسجّل عربية استلمها" }, { value: "custom", label: "رسالة تانية" }]} />
        </Field>
        {form.kind === "register_car"
          ? <p className="muted">هيوصله: «{CAR_TEXT}» والتنبيه بيقف لوحده أول ما يفتح أمر شغل.</p>
          : <Field label="الرسالة" required><Textarea value={form.message} maxLength={200} onChange={(e) => setForm({ ...form, message: e.target.value })} placeholder="مثال: كمّل بيانات أمر الشغل 13712" /></Field>}
        <Field label="يتكرر كل">
          <Select value={form.everyMin} onChange={(e) => setForm({ ...form, everyMin: e.target.value })}>
            {["1", "2", "3", "5", "10"].map((m) => <option key={m} value={m}>{m} دقيقة</option>)}
          </Select>
        </Field>
      </Dialog>
    </>
  );
}

/** Three short beeps (no sound file needed). Browsers allow it once the person has tapped anything on the page. */
function beep() {
  try {
    const C = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new C();
    [0, 0.3, 0.6].forEach((t) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.25, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.22);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.25);
    });
    setTimeout(() => void ctx.close(), 1500);
  } catch { /* no audio */ }
  navigator.vibrate?.([300, 100, 300, 100, 300]);
}

const OFFER_KEY = "jc.pushOffer";

/** On every screen of a logged-in user: their running pings as a full-screen alert, and the offer to turn on push. */
export function PingAlert() {
  const user = useSession().user;
  const [mine, setMine] = useState<Mine[]>([]);
  const [offer, setOffer] = useState(false);
  const seen = useRef(new Map<string, number>());

  const load = useCallback(async () => {
    const r = await api<Mine[]>("/pings/mine").catch(() => null);
    if (!r) return;
    // A new ping or a repeat (sentCount went up): sound again.
    if (r.some((p) => (seen.current.get(p.id) ?? -1) < p.sentCount)) beep();
    seen.current = new Map(r.map((p) => [p.id, p.sentCount]));
    setMine(r);
  }, []);

  useEffect(() => {
    if (!user) return;
    void load();
    void claimPush();
    void pushState().then((s) => setOffer(s === "default" && localStorage.getItem(OFFER_KEY) !== "no"));
    const onVis = () => { if (document.visibilityState === "visible") void load(); };
    window.addEventListener("jc:ping", load);
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(load, 60_000);
    return () => { window.removeEventListener("jc:ping", load); document.removeEventListener("visibilitychange", onVis); clearInterval(t); };
  }, [user?.id, load]);

  const ack = async (p: Mine) => {
    await api(`/pings/${p.id}/ack`, { method: "POST" }).catch(() => {});
    await load();
    if (p.kind === "register_car") go("/intake");
  };

  const answer = async (p: Mine, a: "yes" | "no") => {
    await api(`/pings/${p.id}/answer`, { method: "POST", body: { answer: a } }).catch(() => {});
    await load();
  };

  const p = mine[0];
  const confirm = p?.kind === "payment_confirm";
  return (
    <>
      {offer && !p && (
        <div className="push-offer" role="region" aria-label="الإشعارات">
          <BellRing aria-hidden />
          <span>فعّل الإشعارات على الجهاز ده عشان التنبيهات توصلك حتى لو البرنامج مقفول.</span>
          <Button size="sm" variant="primary" onClick={async () => { const r = await enablePush().catch(() => "denied" as const); setOffer(false); if (r !== "on") localStorage.setItem(OFFER_KEY, "no"); }}>تفعيل</Button>
          <Button size="sm" variant="ghost" onClick={() => { localStorage.setItem(OFFER_KEY, "no"); setOffer(false); }}>مش دلوقتي</Button>
        </div>
      )}
      {p && (
        <div className="ping-alert" role="alertdialog" aria-modal="true" aria-labelledby="ping-alert-title" aria-describedby="ping-alert-msg">
          <div className="ping-alert__card">
            <BellRing className="ping-alert__icon" aria-hidden />
            <h2 id="ping-alert-title">{confirm ? `تأكيد استلام · من ${p.fromName}` : `تنبيه من ${p.fromName}`}</h2>
            <p id="ping-alert-msg" className="ping-alert__msg">{p.message}</p>
            <p className="muted">اتبعت <When iso={p.createdAt} />{p.sentCount > 1 ? ` · المرة رقم ${p.sentCount}` : ""}{mine.length > 1 ? ` · وفيه ${mine.length - 1} كمان` : ""}</p>
            {confirm ? (
              <div className="ping-alert__answers">
                <Button variant="primary" size="lg" block autoFocus onClick={() => void answer(p, "yes")}>أيوه، وصلت</Button>
                <Button variant="danger" size="lg" block onClick={() => void answer(p, "no")}>لأ، موصلتش</Button>
              </div>
            ) : <Button variant="primary" size="lg" block autoFocus onClick={() => void ack(p)}>{p.kind === "register_car" ? "تمام، هسجّلها دلوقتي" : "تمام"}</Button>}
          </div>
        </div>
      )}
    </>
  );
}
