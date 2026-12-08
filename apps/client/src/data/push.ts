/**
 * Web Push on this device: browsers and the iPhone home-screen app (iOS 16.4+, only when opened from the home screen).
 * The server keeps one subscription per device and moves it to whoever logs in (POST /push/subscribe).
 * The Windows and Android apps have no service worker; they get pings in the app only (sync.ts "ping" event).
 */
import { api } from "./api";

const fromB64Url = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

const registration = async () => ("serviceWorker" in navigator ? navigator.serviceWorker.getRegistration() : undefined);

/** "unsupported" also covers dev builds and the desktop and phone app shells, which register no service worker. */
export async function pushState(): Promise<"unsupported" | "default" | "denied" | "granted"> {
  if (!window.isSecureContext || !("PushManager" in window) || !("Notification" in window) || !(await registration())) return "unsupported";
  return Notification.permission;
}

/** Ask once, subscribe, and tell the server. iOS only shows the question when it is the first thing the tap does, so no await before it. */
export async function enablePush(): Promise<"on" | "denied" | "unsupported"> {
  if (!window.isSecureContext || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  const reg = await registration();
  if (!reg) return "unsupported";
  const { publicKey } = await api<{ publicKey: string }>("/push/key");
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64Url(publicKey) }));
  await api("/push/subscribe", { method: "POST", body: sub.toJSON() });
  return "on";
}

/** After a login on a device that already allowed push: its notifications now go to this user. */
export async function claimPush() {
  if ((await pushState()) !== "granted") return;
  const sub = await (await registration())?.pushManager.getSubscription();
  if (sub) await api("/push/subscribe", { method: "POST", body: sub.toJSON() }).catch(() => {});
}
