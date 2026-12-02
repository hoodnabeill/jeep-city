import { useState } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import { Button, Field, Input } from "@jc/ui";
import { api, ApiError } from "../data/api";
import { go, useSession } from "../lib";

/** Change your own password. forced: shown instead of the app until a password typed by someone else is replaced. */
export function ChangePassword({ forced }: { forced?: boolean }) {
  const { user, reload, signOut } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ c?: string; n?: string; a?: string }>({});
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const err: typeof error = {};
    if (!current) err.c = "اكتب كلمة المرور الحالية.";
    if (next.length < 8) err.n = "كلمة المرور الجديدة 8 حروف على الأقل.";
    else if (next === current) err.n = "اختار كلمة مرور جديدة غير القديمة.";
    if (!err.n && again !== next) err.a = "الكلمتين مش زي بعض.";
    setError(err);
    if (err.c || err.n || err.a) return;
    setBusy(true);
    try {
      await api("/auth/change-password", { method: "POST", body: { currentPassword: current, newPassword: next } });
      await reload();
      if (forced) go("/"); else setDone(true);
    } catch (x) {
      const msg = x instanceof ApiError ? x.message : "تعذر تغيير كلمة المرور. حاول مرة أخرى.";
      setError(x instanceof ApiError && x.code === "bad_password" ? { c: msg } : { n: msg });
    } finally {
      setBusy(false);
    }
  };

  const eye = <button type="button" className="icon-btn icon-btn--sm" aria-label={show ? "إخفاء كلمات المرور" : "إظهار كلمات المرور"} onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</button>;
  const form = (
    <form className="login__form" onSubmit={submit} noValidate>
      <div>
        <h1>تغيير كلمة المرور</h1>
        <p className="hint-line" style={{ marginTop: 6 }}>
          {forced ? <>أهلًا {user?.name}. لأمان الحساب لازم تختار كلمة مرور جديدة قبل ما تكمل. محدش غيرك يعرفها.</> : <>كلمة مرور جديدة لحساب {user?.name}.</>}
        </p>
      </div>
      {done ? <p className="lock-note" role="status">اتغيرت كلمة المرور. استخدمها المرة الجاية وانت بتدخل.</p> : <>
        <Field label="كلمة المرور الحالية" htmlFor="cp-current" error={error.c}>
          <div className="input-group">
            <LockKeyhole />
            <Input id="cp-current" type={show ? "text" : "password"} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus />
            <span className="input-group__end">{eye}</span>
          </div>
        </Field>
        <Field label="كلمة المرور الجديدة" htmlFor="cp-new" hint="8 حروف على الأقل" error={error.n}>
          <Input id="cp-new" type={show ? "text" : "password"} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </Field>
        <Field label="اكتبها تاني" htmlFor="cp-again" error={error.a}>
          <Input id="cp-again" type={show ? "text" : "password"} value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
        </Field>
        <Button type="submit" variant="primary" size="lg" block disabled={busy}>{busy ? "جاري الحفظ…" : "حفظ كلمة المرور"}</Button>
      </>}
      {forced
        ? <Button variant="ghost" block onClick={() => signOut().then(() => go("/"))}>تسجيل الخروج</Button>
        : <Button variant="ghost" block onClick={() => history.back()}>رجوع</Button>}
    </form>
  );
  return (
    <div className="login">
      <section className="login__brand" aria-hidden>
        <img src="/brand/badge-colour.svg" alt="" width={300} height={300} />
        <div><h2>حسابك، كلمة مرورك.</h2><p>نظام إدارة ورشة Jeep City</p></div>
        <span className="login__place">EL REHAB · NEW CAIRO</span>
      </section>
      {form}
    </div>
  );
}
