/**
 * Share a printed A4 sheet as a PDF, made on this device with no library:
 * the sheet is copied into an SVG <foreignObject> together with the page's CSS (fonts and images inlined as data URLs,
 * because an SVG drawn as an image may load nothing from outside), drawn on a canvas at 2x, cut into A4 pages,
 * and each page goes into a hand-written PDF as a JPEG. The browser lays the Arabic text out itself, so it shapes right.
 */

import { Capacitor } from "@capacitor/core";

const A4 = { w: 595.28, h: 841.89 }; // points
const enc = new TextEncoder();
const dataUrls = new Map<string, Promise<string>>();

function toDataUrl(url: string): Promise<string> {
  if (url.startsWith("data:")) return Promise.resolve(url);
  const abs = new URL(url, location.href).href;
  let p = dataUrls.get(abs);
  if (!p) {
    p = fetch(abs).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status))))).then((b) => new Promise<string>((ok, bad) => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result));
      fr.onerror = () => bad(fr.error);
      fr.readAsDataURL(b);
    }));
    p.catch(() => dataUrls.delete(abs));
    dataUrls.set(abs, p);
  }
  return p;
}

/** Every CSS rule of the page as text; url(...) of fonts and images become data URLs (relative to their own sheet). */
async function pageCss(): Promise<string> {
  const parts: string[] = [];
  for (const sheet of [...document.styleSheets]) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; } // a cross-origin sheet: skip
    const base = sheet.href ?? location.href;
    for (const rule of [...rules]) {
      let text = rule.cssText;
      const urls = [...text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map((m) => m[2]).filter((u) => !u.startsWith("data:") && !u.startsWith("#"));
      for (const u of new Set(urls)) {
        const data = await toDataUrl(new URL(u, base).href).catch(() => "");
        text = text.split(u).join(data);
      }
      parts.push(text);
    }
  }
  return parts.join("\n");
}

/** The sheet drawn on a canvas, `scale` device pixels per CSS pixel. */
async function sheetCanvas(sheet: HTMLElement, scale = 2): Promise<HTMLCanvasElement> {
  await document.fonts.ready;
  const w = sheet.offsetWidth, h = sheet.offsetHeight;
  const clone = sheet.cloneNode(true) as HTMLElement;
  clone.style.margin = "0";
  clone.style.boxShadow = "none";
  clone.style.width = `${w}px`;
  clone.style.minHeight = `${h}px`;
  await Promise.all([...clone.querySelectorAll("img")].map(async (img) => {
    const src = img.getAttribute("src");
    if (src) img.setAttribute("src", await toDataUrl(src).catch(() => src));
    img.removeAttribute("srcset");
    img.removeAttribute("loading");
  }));
  // A <canvas> in the sheet (none today) would come over blank: swap in its picture.
  const live = sheet.querySelectorAll("canvas");
  clone.querySelectorAll("canvas").forEach((c, i) => { const img = document.createElement("img"); img.src = live[i].toDataURL(); img.style.cssText = c.style.cssText; c.replaceWith(img); });

  const css = await pageCss();
  const wrap = document.createElement("div");
  wrap.className = "print-stage";
  wrap.setAttribute("dir", document.documentElement.dir || "rtl");
  wrap.setAttribute("lang", document.documentElement.lang || "ar");
  wrap.style.cssText = `padding:0;margin:0;min-height:0;background:#fff;width:${w}px`;
  const style = document.createElement("style");
  style.textContent = css;
  wrap.append(style, clone);
  const xhtml = new XMLSerializer().serializeToString(wrap);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="100%" height="100%">${xhtml}</foreignObject></svg>`;

  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const load = async () => {
    const img = new Image();
    const loaded = new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error("render")); });
    img.src = src;
    await loaded;
    await img.decode?.().catch(() => {});
    return img;
  };
  // iPhone canvases stop at about 16.7 million pixels: a long sheet draws at a lower scale.
  const s = Math.min(scale, Math.sqrt(16e6 / (w * h)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * s);
  canvas.height = Math.round(h * s);
  const ctx = canvas.getContext("2d")!;
  // Safari (iPhone) often paints an SVG image without its inlined fonts and images the first time: draw, wait, draw again.
  await load();
  await new Promise((r) => setTimeout(r, 120));
  const img = await load();
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const jpeg = (c: HTMLCanvasElement) => new Promise<Uint8Array>((ok, bad) =>
  c.toBlob((b) => (b ? b.arrayBuffer().then((a) => ok(new Uint8Array(a)), bad) : bad(new Error("jpeg"))), "image/jpeg", 0.9));

/** A PDF with one full-page JPEG per A4 page. */
export function jpegPdf(pages: { data: Uint8Array; w: number; h: number }[]): Blob {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const put = (x: string | Uint8Array) => { const b = typeof x === "string" ? enc.encode(x) : x; chunks.push(b); size += b.length; };
  const obj = (n: number, body: () => void) => { offsets[n] = size; put(`${n} 0 obj\n`); body(); put("\nendobj\n"); };
  const n = pages.length;
  const pageNo = (i: number) => 3 + i * 3; // page, its content stream, its image
  put("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  obj(1, () => put("<< /Type /Catalog /Pages 2 0 R >>"));
  obj(2, () => put(`<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${pageNo(i)} 0 R`).join(" ")}] >>`));
  pages.forEach((p, i) => {
    const P = pageNo(i);
    const draw = `q ${A4.w} 0 0 ${A4.h} 0 0 cm /Im0 Do Q`;
    obj(P, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im0 ${P + 2} 0 R >> >> /Contents ${P + 1} 0 R >>`));
    obj(P + 1, () => put(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    obj(P + 2, () => {
      put(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.data.length} >>\nstream\n`);
      put(p.data);
      put("\nendstream");
    });
  });
  const xref = size, count = 3 + n * 3;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) put(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}

/** The sheets as one PDF file; a sheet longer than A4 continues on the next page. */
export async function sheetsToPdf(sheets: HTMLElement[], name: string): Promise<File> {
  const pages: { data: Uint8Array; w: number; h: number }[] = [];
  for (const sheet of sheets) {
    const c = await sheetCanvas(sheet);
    const pageH = Math.round((c.width * A4.h) / A4.w);
    const count = Math.max(1, Math.ceil((c.height - 4) / pageH)); // a few pixels over one page is rounding, not page 2
    for (let i = 0; i < count; i++) {
      const part = document.createElement("canvas");
      part.width = c.width;
      part.height = pageH;
      const ctx = part.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, part.width, part.height);
      ctx.drawImage(c, 0, -i * pageH);
      pages.push({ data: await jpeg(part), w: part.width, h: part.height });
    }
  }
  return new File([jpegPdf(pages)], name.endsWith(".pdf") ? name : `${name}.pdf`, { type: "application/pdf" });
}

/** The phone app (Android/iOS): the WebView can neither download a file nor share one, so the file goes to the app's
 * cache and the phone's own share sheet sends it (WhatsApp, Drive, «Save to Files»…). */
export const nativeShare = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Share") && Capacitor.isPluginAvailable("Filesystem");
/** Can this device hand the file to a share sheet? (the button says «مشاركة» instead of «حفظ») */
export const canSharePdf = () => nativeShare() || (typeof navigator !== "undefined" && !!navigator.share);

async function base64Of(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function shareNative(file: File): Promise<"shared" | "cancelled"> {
  const { Filesystem, Directory } = await import("@capacitor/filesystem");
  const { Share } = await import("@capacitor/share");
  const { uri } = await Filesystem.writeFile({ path: `pdf/${file.name}`, data: await base64Of(file), directory: Directory.Cache, recursive: true });
  try {
    await Share.share({ title: file.name, files: [uri], dialogTitle: "مشاركة PDF" });
    return "shared";
  } catch (e) {
    if (/cancel/i.test(String((e as Error)?.message ?? e))) return "cancelled";
    throw new Error("native-share-failed");
  }
}

/** Share sheet where the device has one (phones: WhatsApp, mail…), else save the file (computers). */
export async function shareOrSave(file: File): Promise<"shared" | "saved" | "cancelled"> {
  if (nativeShare()) return shareNative(file);
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return "shared";
    } catch (e) {
      if ((e as DOMException)?.name === "AbortError") return "cancelled";
      if ((e as DOMException)?.name === "NotAllowedError") throw e; // the click is too old: the caller asks for one more tap
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "saved";
}
