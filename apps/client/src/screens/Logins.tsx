import { useState } from "react";
import { Globe, LogOut, Monitor, ShieldCheck, Smartphone } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Panel, When } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { queryParam, useSession } from "../lib";
import { api } from "../data/api";
import { qs, useAction, useApi } from "../data/hooks";
import type { User } from "../data/types";

type Login = { id: string; deviceId: string | null; signedInAt: string; lastSeenAt: string; ip: string | null; userAgent: string | null; client: string | null; current: boolean };
type Attempt = { at: string; action: string; ip: string | null; deviceId: string | null; userAgent: string | null; client: string | null; by: string | null };

/** A device in words, from what the app said it is, else from the browser's signature. */
export function deviceLabel(client: string | null, ua: string | null): { name: string; kind: "pc" | "phone" | "web" } {
  if (client === "windows") return { name: "كمبيوتر ويندوز · البرنامج", kind: "pc" };
  if (client === "android") return { name: "موبايل أندرويد · التطبيق", kind: "phone" };
  if (client === "ios") return { name: "آيفون · التطبيق", kind: "phone" };
  if (!ua) return { name: "جهاز غير معروف", kind: "web" };
  const os = /iPhone/.test(ua) ? "آيفون" : /iPad/.test(ua) ? "آيباد" : /Android/.test(ua) ? "موبايل أندرويد" : /Windows/.test(ua) ? "ويندوز" : /Mac OS X|Macintosh/.test(ua) ? "ماك" : /Linux/.test(ua) ? "لينكس" : "";
  const phone = /iPhone|iPad|Android/.test(ua);
  // An app from before this screen sends no x-client: its web view still gives it away on phones.
  if (/Android/.test(ua) && /; wv\)/.test(ua)) return { name: "موبايل أندرويد · التطبيق", kind: "phone" };
  if (/iPhone|iPad/.test(ua) && !/Safari\//.test(ua)) return { name: `${os} · التطبيق`, kind: "phone" };
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return { name: [os, browser && `متصفح ${browser}`].filter(Boolean).join(" · ") || "متصفح", kind: phone ? "phone" : "web" };
}
const DeviceIcon = ({ kind }: { kind: "pc" | "phone" | "web" }) => (kind === "pc" ? <Monitor aria-hidden /> : kind === "phone" ? <Smartphone aria-hidden /> : <Globe aria-hidden />);

/** Logins listed before «عرض الكل»: newest first, so the devices in use come first. */
const SHOWN = 8;

const ATTEMPT: Record<string, { label: string; tone: "ok" | "bad" | "warn" | "neutral" }> = {
  "auth.login": { label: "دخول", tone: "ok" },
  "auth.login_failed": { label: "كلمة مرور غلط", tone: "bad" },
  "auth.refresh_reuse": { label: "جلسة قديمة اتقفلت", tone: "warn" },
  "auth.password_change": { label: "تغيير كلمة المرور", tone: "neutral" },
  "auth.session_end": { label: "خروج من جهاز", tone: "neutral" },
};

/**
 * Where an account is logged in and its recent login attempts. Your own from the name menu; someone else's from the users
 * screen (settings.manage). Ending a login sends that device back to the login page on its next request.
 */
export function Logins() {
  const run = useAction();
  const me = useSession().user;
  const userId = queryParam("user") || undefined;
  const other = !!userId && userId !== me?.id;
  const users = useApi<User[]>(other ? "/users" : null);
  const who = other ? users.data?.find((u) => u.id === userId)?.displayName : undefined;
  const q = qs({ userId: other ? userId : undefined });
  const list = useApi<Login[]>(`/auth/sessions?${q}`);
  const history = useApi<Attempt[]>(`/auth/logins?${q}`);
  const [ending, setEnding] = useState<{ id?: string; name: string } | null>(null);
  const [all, setAll] = useState(false);
  const reload = () => { list.reload(); history.reload(); };
  const others = (list.data ?? []).filter((l) => !l.current);

  async function end() {
    const e = ending!;
    const r = await run(
      () => (e.id ? api(`/auth/sessions/${e.id}/end`, { method: "POST" }) : api("/auth/sessions/end-others", { method: "POST", body: other ? { userId } : {} })),
      e.id ? "تم تسجيل الخروج من الجهاز ده." : other ? "تم تسجيل الخروج من كل أجهزته." : "تم تسجيل الخروج من كل الأجهزة التانية.",
    );
    if (r) { setEnding(null); reload(); }
  }

  return (
    <div className="bo">
      <PageHead
        title={other ? `الأجهزة وتسجيلات الدخول · ${who ?? ""}` : "أجهزتي وتسجيلات الدخول"}
        hint={other ? "الأجهزة اللي الحساب ده داخل منها دلوقتي، وآخر محاولات الدخول. تسجيل الخروج بيقفل الجهاز فورًا." : "الأجهزة اللي حسابك داخل منها دلوقتي، وآخر محاولات الدخول. لو فيه جهاز مش بتاعك، اعمله خروج وغيّر كلمة المرور."}
        back={other ? { to: "/users", label: "المستخدمين" } : undefined}
        actions={(other ? (list.data?.length ?? 0) > 0 : others.length > 0) && (
          <Button icon={<LogOut />} onClick={() => setEnding({ name: other ? "كل أجهزته" : "كل الأجهزة التانية" })}>{other ? "خروج من كل الأجهزة" : "خروج من كل الأجهزة التانية"}</Button>
        )}
      />
      <Panel title="داخل دلوقتي من" flush>
        {!list.data ? <PageState loading={list.loading} error={list.error} onRetry={list.reload} /> : !list.data.length ? (
          <EmptyState icon={<ShieldCheck />} title="مش داخل من أي جهاز" body="أول ما يسجّل دخول هيظهر هنا." />
        ) : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>الجهاز</th><th>آخر نشاط</th><th>دخل من</th><th>العنوان</th><th /></tr></thead>
            <tbody>{(all ? list.data : list.data.slice(0, SHOWN)).map((l) => {
              const d = deviceLabel(l.client, l.userAgent);
              return (
                <tr key={l.id}>
                  <td className="cell-main"><span className="row" style={{ gap: 8 }}><DeviceIcon kind={d.kind} />{d.name}{l.current && <Badge tone="ok">الجهاز ده</Badge>}</span></td>
                  <td style={{ whiteSpace: "nowrap" }}><When iso={l.lastSeenAt} /></td>
                  <td style={{ whiteSpace: "nowrap" }}><When iso={l.signedInAt} /></td>
                  <td className="lat muted">{l.ip ?? "—"}</td>
                  <td>{!l.current && <Button size="sm" variant="ghost" icon={<LogOut />} onClick={() => setEnding({ id: l.id, name: d.name })}>تسجيل خروج</Button>}</td>
                </tr>
              );
            })}</tbody>
          </table>{!all && list.data.length > SHOWN && <div className="row" style={{ justifyContent: "center", padding: 12 }}><Button onClick={() => setAll(true)}>عرض الكل ({list.data.length})</Button></div>}</div>
        )}
      </Panel>
      <Panel title="آخر محاولات الدخول" sub="آخر 100: الدخول الصح والغلط، وتسجيل الخروج من الشاشة دي." flush>
        {!history.data ? <PageState loading={history.loading} error={history.error} onRetry={history.reload} /> : !history.data.length ? (
          <EmptyState icon={<ShieldCheck />} title="مفيش محاولات مسجلة" />
        ) : (
          <div className="table-wrap"><table className="table table--compact">
            <thead><tr><th>الوقت</th><th>إيه اللي حصل</th><th>الجهاز</th><th>العنوان</th></tr></thead>
            <tbody>{history.data.map((h, i) => {
              const a = ATTEMPT[h.action] ?? { label: h.action, tone: "neutral" as const };
              return (
                <tr key={`${h.at}-${i}`}>
                  <td style={{ whiteSpace: "nowrap" }}><When iso={h.at} /></td>
                  <td><Badge tone={a.tone}>{a.label}</Badge>{h.by && <span className="subtle"> · بإيد {h.by}</span>}</td>
                  <td>{h.action === "auth.session_end" || h.action === "auth.password_change" ? "—" : deviceLabel(h.client, h.userAgent).name}</td>
                  <td className="lat muted">{h.ip ?? "—"}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </Panel>
      <Dialog open={!!ending} onClose={() => setEnding(null)} title="تسجيل خروج"
        footer={<><Button onClick={() => setEnding(null)}>رجوع</Button><Button variant="primary" onClick={end}>أيوه، اعمل خروج</Button></>}>
        {ending && <p>هيتعمل خروج من <b>{ending.name}</b> فورًا، وهيحتاج يدخل بكلمة المرور تاني. أي تغيير على الجهاز لسه مترفعش هيترفع أول ما يدخل تاني.</p>}
      </Dialog>
    </div>
  );
}
