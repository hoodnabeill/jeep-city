/**
 * Signed phone updates (S7b). Every release carries web.zip (the built screens) and web.json
 * {version, sha256, sig}. CI signs "version + sha256" with the shop's Ed25519 key (a GitHub secret); the phone app
 * holds the public half (apps/client/src/web-update-key.txt) and checks the signature before it downloads anything.
 * The zip itself is then tied to the signature by the updater plugin, which refuses a download whose sha256 differs.
 * While the key file is empty, phones keep today's checksum-only check ("no-key").
 * Uses WebCrypto only, so the same code runs in the phone's WebView, in Node (tests) and in the CI script.
 * No imports and only erasable type annotations, so apps/mobile/scripts/web-bundle.mjs can load it with plain Node.
 */

export type WebBundleInfo = { version: string; sha256: string; sig?: string };
type SubtleKey = Parameters<typeof crypto.subtle.verify>[1];

/** The label keeps this signature from being reused for anything else the key might ever sign. */
export const WEB_BUNDLE_LABEL = "jeep-city web.zip v1";

export const webBundleMessage = (info: { version: string; sha256: string }) =>
  new TextEncoder().encode(`${WEB_BUNDLE_LABEL}\n${info.version}\n${info.sha256}`);

/** web.json as the phone reads it, or null when anything is off (the update is then skipped). */
export function readWebBundleInfo(data: unknown): WebBundleInfo | null {
  if (!data || typeof data !== "object") return null;
  const { version, sha256, sig } = data as Record<string, unknown>;
  if (typeof version !== "string" || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) return null;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (sig !== undefined && typeof sig !== "string") return null;
  return sig === undefined ? { version, sha256 } : { version, sha256, sig };
}

/** The public key from the key file: the first line that is not blank or a # comment ("" = no key yet). */
export const readUpdateKey = (text: string) =>
  text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";

const fromBase64 = (s: string) => {
  try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { return null; }
};
const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

export async function signWebBundle(info: { version: string; sha256: string }, privateKey: SubtleKey) {
  return toBase64(new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, webBundleMessage(info))));
}

/**
 * "no-key": the app holds no key yet, so only the checksum guards the zip (today's behaviour).
 * "ok": signed by the shop key. "bad": anything else, including a broken key or a WebView without Ed25519;
 * the phone then keeps the screens it has.
 */
export async function checkWebBundle(info: WebBundleInfo, publicKey: string): Promise<"no-key" | "ok" | "bad"> {
  if (!publicKey) return "no-key";
  const key = fromBase64(publicKey), sig = info.sig === undefined ? null : fromBase64(info.sig);
  if (key?.length !== 32 || sig?.length !== 64) return "bad";
  try {
    const k = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
    return (await crypto.subtle.verify("Ed25519", k, sig, webBundleMessage(info))) ? "ok" : "bad";
  } catch {
    return "bad";
  }
}
