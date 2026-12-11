/**
 * Microphone and camera, on every platform the app runs on:
 * - Voice: the phone app uses the system speech recogniser (Android's Google dialog / iOS Speech); browsers and the
 *   desktop app use the Web Speech API where the engine provides it. Egyptian Arabic.
 * - Scanning: the phone app opens the system QR/barcode scanner (ML Kit). Desktops keep their USB scanner.
 */
import { Capacitor } from "@capacitor/core";
import { SpeechRecognition } from "@capacitor-community/speech-recognition";
import { BarcodeFormat, BarcodeScanner } from "@capacitor-mlkit/barcode-scanning";
import { spokenToSearch } from "@jc/core";

const native = Capacitor.isNativePlatform();
type WebRecognizer = {
  lang: string; interimResults: boolean; maxAlternatives: number; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null; start(): void; abort(): void;
};
const WebSpeech = (globalThis as unknown as { SpeechRecognition?: new () => WebRecognizer; webkitSpeechRecognition?: new () => WebRecognizer }).SpeechRecognition
  ?? (globalThis as unknown as { webkitSpeechRecognition?: new () => WebRecognizer }).webkitSpeechRecognition;

/** Can this device take a voice search? */
export const canListen = () => native || !!WebSpeech;
/** Can this device scan with its camera? (desktops scan with the USB scanner into any search box) */
export const canScan = () => native;

export class DeviceError extends Error {}

/** Listen once and return the search text (plate letters said by name become letters). */
export async function listen(): Promise<string> {
  return spokenToSearch(await dictate("قول رقم اللوحة وحروفها، أو اسم العميل"));
}

/** Listen once and return the words as said (a finding, a note). */
export async function dictate(prompt = "اتكلم دلوقتي"): Promise<string> {
  if (native) {
    const { available } = await SpeechRecognition.available();
    if (!available) throw new DeviceError("التعرف على الصوت مش متاح على الموبايل ده.");
    const perm = await SpeechRecognition.requestPermissions();
    if (perm.speechRecognition !== "granted") throw new DeviceError("اسمح للتطبيق باستخدام الميكروفون من إعدادات الموبايل.");
    if (Capacitor.getPlatform() === "ios") return listenIos();
    const r = await SpeechRecognition.start({ language: "ar-EG", maxResults: 3, partialResults: false, popup: true, prompt });
    const heard = r.matches?.[0] ?? "";
    if (!heard) throw new DeviceError("مسمعتش حاجة. جرّب تاني.");
    return heard;
  }
  if (!WebSpeech) throw new DeviceError("البحث بالصوت محتاج متصفح Chrome أو Edge.");
  return listenWeb(["ar-EG", "ar-SA", "ar"]);
}

const appleWeb = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) && "ontouchend" in document;
const homeScreen = () => (navigator as { standalone?: boolean }).standalone === true || matchMedia("(display-mode: standalone)").matches;

/**
 * Browser speech (Chrome, Edge, Safari on iPhone). Safari on iPhone often sends the words only as live results and may
 * never end by itself, so: take the live words, stop 1.5 s after the last one (8 s if nothing is said). A language the
 * engine lacks (Egyptian Arabic on many iPhones) falls back to the next Arabic. start() runs inside the tap: iPhones
 * refuse a microphone that wasn't asked for by a tap.
 */
function listenWeb(langs: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const rec = new WebSpeech!();
    rec.lang = langs[0]!; rec.interimResults = true; rec.maxAlternatives = 3; rec.continuous = false;
    let heard = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); fn(); try { rec.abort(); } catch { /* already stopped */ } };
    const finish = () => end(() => (heard ? resolve(heard) : reject(new DeviceError("مسمعتش حاجة. جرّب تاني."))));
    const wait = (ms: number) => { clearTimeout(timer); timer = setTimeout(finish, ms); };
    rec.onresult = (e) => {
      const all = Array.from(e.results as ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>);
      heard = all.map((r) => r[0]?.transcript ?? "").join(" ").trim() || heard;
      if (all.length && all.every((r) => r.isFinal) && !appleWeb) finish();
      else wait(1500);
    };
    rec.onerror = (e) => {
      if (e.error === "language-not-supported" && langs.length > 1) return end(() => resolve(listenWeb(langs.slice(1))));
      if (e.error === "aborted" && heard) return finish();
      end(() => reject(new DeviceError(
        e.error === "not-allowed" ? (appleWeb ? "اسمح لـ Safari بالميكروفون: الإعدادات ← Safari ← الميكروفون." : "اسمح للبرنامج باستخدام الميكروفون.")
        : e.error === "service-not-allowed" ? (appleWeb ? (homeScreen() ? "الآيفون مش بيسمح بالصوت في التطبيق المثبّت على الشاشة. استخدم ميكروفون الكيبورد، أو افتح البرنامج من Safari." : "شغّل «الإملاء» من الإعدادات ← عام ← لوحة المفاتيح، وجرّب تاني.") : "البحث بالصوت مش مسموح على الجهاز ده.")
        : e.error === "no-speech" ? "مسمعتش حاجة. جرّب تاني."
        : e.error === "network" ? "البحث بالصوت محتاج إنترنت."
        : e.error === "audio-capture" ? "مفيش ميكروفون شغال على الجهاز ده."
        : "البحث بالصوت مش شغال على الجهاز ده.")));
    };
    rec.onend = () => { if (!settled) finish(); };
    wait(8000);
    rec.start();
  });
}

/**
 * iOS has no system dialog and only sends the final words after stop(), so: take the live words and stop
 * 1.5 s after the last one (or 7 s if nothing is said). iOS may not have Egyptian Arabic; fall back to another Arabic.
 */
async function listenIos(): Promise<string> {
  const { languages } = await SpeechRecognition.getSupportedLanguages().catch(() => ({ languages: [] as string[] }));
  const norm = (l: string) => l.replace("_", "-");
  const language = ["ar-EG", "ar-SA"].find((l) => languages.some((x) => norm(x) === l)) ?? languages.map(norm).find((l) => l.startsWith("ar")) ?? "ar-SA";
  let heard = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settle: (words: string) => void = () => {};
  const done = new Promise<string>((resolve) => { settle = resolve; });
  const finish = () => { clearTimeout(timer); settle(heard); };
  const wait = (ms: number) => { clearTimeout(timer); timer = setTimeout(finish, ms); };
  const sub = await SpeechRecognition.addListener("partialResults", (d) => { heard = d.matches?.[0] ?? heard; wait(1500); });
  try {
    wait(7000);
    await SpeechRecognition.start({ language, maxResults: 3, partialResults: true });
    await done;
  } catch {
    clearTimeout(timer);
    throw new DeviceError("البحث بالصوت مش شغال على الموبايل ده.");
  } finally {
    await SpeechRecognition.stop().catch(() => {});
    await sub.remove();
  }
  if (!heard) throw new DeviceError("مسمعتش حاجة. جرّب تاني.");
  return heard;
}

/** Open the camera scanner and return the code read (a QR label, a barcode, or a chassis barcode). */
export async function scanCode(): Promise<string> {
  if (!native) throw new DeviceError("المسح بالكاميرا من تطبيق الموبايل. على الكمبيوتر استخدم الماسح.");
  if (Capacitor.getPlatform() === "android") {
    const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
    if (!available) {
      await BarcodeScanner.installGoogleBarcodeScannerModule().catch(() => {});
      throw new DeviceError("الماسح بيتحمّل لأول مرة على الموبايل ده. جرّب تاني بعد دقيقة.");
    }
  } else {
    const { camera } = await BarcodeScanner.requestPermissions();
    if (camera !== "granted" && camera !== "limited") throw new DeviceError("اسمح للتطبيق باستخدام الكاميرا من إعدادات الموبايل.");
  }
  const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode, BarcodeFormat.Code128, BarcodeFormat.Code39, BarcodeFormat.Ean13, BarcodeFormat.DataMatrix] });
  const code = barcodes[0]?.rawValue?.trim();
  if (!code) throw new DeviceError("ماقريتش أي كود.");
  return code;
}
