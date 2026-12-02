/**
 * Phase B proof: every A4 print (statement, job card, condition report) must be exactly one page.
 * Prints demo documents with page.pdf({ format: "A4" }) and counts the pages two ways (root /Pages /Count, and the
 * number of /Type /Page objects), which must agree. Run against the DEMO servers only; it seeds its own work orders
 * (marker at the start of the complaint; statements also carry it in `notDone`) once and reuses them on later runs.
 *   NODE_PATH="C:/Users/Houd Nabeil/.claude/skills/playwright-skill/node_modules" node e2e/print-fit.js
 * Env: TARGET_URL (default http://localhost:5180), API_URL (default http://localhost:8787), E2E_PASSWORD,
 *      PW_HEADLESS=false for a window, PW_CHANNEL (default msedge). PDFs go to <tmp>/jc-print-fit.
 * The server limits logins per minute: this script logs in ONCE per run (by API); the browser reuses that session's refresh token.
 */
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const zlib = require("node:zlib");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

const URL = process.env.TARGET_URL || "http://localhost:5180";
const API = process.env.API_URL || "http://localhost:8787";
const PASS = process.env.E2E_PASSWORD || "demo-pass-2026";
const OUT = path.join(os.tmpdir(), "jc-print-fit");
fs.mkdirSync(OUT, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures.push(what); };

let token = null; // one login per run: the server limits logins per minute
let refresh = null; // handed to the browser instead of a second login
async function login(username) {
  const r = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: PASS }) });
  if (!r.ok) throw new Error(`login ${username}: ${r.status}`);
  const j = await r.json();
  refresh = j.refreshToken;
  return j.accessToken;
}
async function api(method, url, body, okStatus) {
  const r = await fetch(`${API}${url}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => null);
  if (!r.ok && r.status !== okStatus) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(json)}`);
  return { status: r.status, json };
}
const get = async (url) => (await api("GET", url)).json;
const uuid = () => crypto.randomUUID();

/* ---------- Seeding (admin, idempotent: looked up by the marker in notDone) ---------- */
const NOT_DONE = "يحتاج تغيير مساعدين خلفي قريبًا. العميل أجّل.\nيراجع مستوى زيت الفتيس عند الزيارة القادمة.";
const PARTS = ["فلتر زيت", "جوان غطاء بلوف", "طقم تيل فرامل", "طنبورة فرامل", "غطاء رادياتير", "خرطوم رادياتير", "فلتر تكييف", "شمعة إشعال", "حساس أكسجين", "سير كاملة", "طلمبة مياه", "بطارية"];

// Seed work orders are found by the marker at the start of their complaint, so a run that stopped half way is finished
// on the next run instead of leaving another open work order behind.
const byMarker = (wos, marker) => wos.filter((w) => (w.complaint ?? "").startsWith(`${marker}:`));

// Adding the same variant again inserts a new line (issueToWorkOrder never merges), so cycling the labor variants is fine.
async function ensureStatement(ctx, marker, nLines, vehicleId) {
  const mine = byMarker(ctx.wos, marker);
  const st = ctx.sts.find((s) => mine.some((w) => w.number === s.workOrderNumber));
  if (st) return get(`/statements/${st.id}`);
  const open = mine.find((w) => w.status === "open" || w.status === "ready");
  const woId = open?.id ?? (await api("POST", "/work-orders", { id: uuid(), vehicleId, odometerIn: 300000, odometerReason: "PRINT-FIT seed", complaint: `${marker}: بيان اختبار الطباعة`, repairType: "PM" })).json.id;
  const nLabor = Math.ceil(nLines * 0.6);
  for (let i = open ? (await get(`/work-orders/${woId}`)).lines.length : 0; i < nLines; i++) {
    if (i < nLabor) await api("POST", `/work-orders/${woId}/lines`, { variantId: ctx.labor[i % ctx.labor.length].variantId, qtyMilli: 1000 });
    else await api("POST", `/work-orders/${woId}/lines`, { category: "part", name: `${PARTS[i % PARTS.length]} ${i}`, qtyMilli: 1000 * (1 + (i % 3)), unitPricePt: 25000 + i * 500 });
  }
  const body = { id: uuid(), workOrderId: woId, notDone: `${marker}\n${NOT_DONE}`, payments: [] };
  // The server says what is due when the payments do not add up: pay it in cash.
  const probe = await api("POST", "/statements", body, 422);
  const duePt = probe.json?.error?.details?.duePt;
  if (probe.status === 422 && duePt === undefined) throw new Error(`finalize ${marker}: ${JSON.stringify(probe.json)}`);
  const res = probe.status === 422 ? await api("POST", "/statements", { ...body, payments: duePt ? [{ methodId: "cash", amountPt: duePt }] : [] }) : probe;
  return get(`/statements/${res.json.id}`);
}

/** A small grayscale PNG with a wavy stroke, as the signature pad would send. */
function signaturePng(w = 240, h = 60) {
  const chunk = (type, data) => {
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; // 8-bit grayscale
  const raw = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; for (let x = 0; x < w; x++) if (Math.abs(y - (h / 2 + 18 * Math.sin(x / 15))) < 2) raw[y * (w + 1) + 1 + x] = 0; }
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

// B.md: the job card must fit with a 4-line complaint, 8 body marks and the customer signature.
const CARD = "PRINT-FIT CARD";
const CARD_COMPLAINT = `${CARD}: صوت خبط من العفشة الأمامية على المطبات والسرعة البطيئة\nالتكييف بيفصل بعد ربع ساعة تشغيل في الزحمة\nلمبة المحرك بتنور وتطفي بعد التسخين\nالعميل عايز كشف كامل قبل السفر`;
const MARKS = [[180, 220, "scratch", "خدش باب أمامي يمين"], [420, 160, "dent", "طبعة رفرف أمامي"], [640, 300, "damage", "كسر كشاف"], [820, 520, "scratch", "خدش اكصدام خلفي"], [300, 700, "dent", "طبعة باب خلفي شمال"], [550, 820, "scratch", "خدش سقف"], [120, 480, "damage", "شرخ مراية"], [900, 120, "dent", "طبعة كبوت"]];
async function ensureJobCard(ctx, vehicleId) {
  const id = byMarker(ctx.wos, CARD)[0]?.id ?? (await api("POST", "/work-orders", { id: uuid(), vehicleId, odometerIn: 300000, odometerReason: "PRINT-FIT seed", complaint: CARD_COMPLAINT, repairType: "PM" })).json.id;
  const have = (await get(`/work-orders/${id}`)).marks.length;
  for (const [x, y, kind, note] of MARKS.slice(have)) await api("POST", `/work-orders/${id}/marks`, { x, y, kind, note });
  if (!(await get(`/work-orders/${id}/signature`)).dataUrl) await api("POST", `/work-orders/${id}/signature`, { dataUrl: signaturePng() });
  return get(`/work-orders/${id}`);
}

async function seed() {
  const ctx = { wos: await get("/work-orders?limit=500"), sts: await get("/statements?limit=2000"), labor: await get("/catalog?q=L-1&kind=labor") };
  const vehicles = [...new Set(ctx.wos.map((w) => w.vehicle?.id).filter(Boolean))];
  const out = {};
  for (const [key, marker, n] of [["s26", "PRINT-FIT 26", 26], ["s60", "PRINT-FIT 60", 60], ["cancel", "PRINT-FIT CANCEL", 26]]) {
    out[key] = await ensureStatement(ctx, marker, n, vehicles[Object.keys(out).length % vehicles.length]);
    if (key === "cancel" && out[key].status !== "cancelled") {
      await api("POST", `/statements/${out[key].id}/cancel`, { reason: "PRINT-FIT: بيان اختبار الإلغاء" });
      out[key] = await get(`/statements/${out[key].id}`);
    }
  }
  out.s9309 = await get(`/statements/${ctx.sts.find((s) => s.number === 9309).id}`);
  out.card = await ensureJobCard(ctx, vehicles[3 % vehicles.length]);
  // A work order with a saved condition report; otherwise save one with the whole default checklist and a few recommendations.
  out.cond = null;
  for (const w of ctx.wos) if ((await get(`/work-orders/${w.id}/condition`)).saved) { out.cond = await get(`/work-orders/${w.id}`); break; }
  if (!out.cond) {
    const items = (await get(`/work-orders/${out.card.id}/condition`)).items;
    [[3, "watch", "تغيير سير الدينامو", 350000], [7, "urgent", "تغيير تيل فرامل أمامي", 480000], [11, "watch", "تغيير فلتر تكييف", 110000], [15, "urgent", "تغيير مساعدين خلفي", 900000]].forEach(([i, status, text, price]) => {
      items[i % items.length] = { ...items[i % items.length], status, note: "يحتاج متابعة", recommendedText: text, recommendedPricePt: price };
    });
    await api("PUT", `/work-orders/${out.card.id}/condition`, { items });
    out.cond = out.card;
  }
  return out;
}

/* ---------- PDF page counting, two ways ---------- */
function pageCounts(buf) {
  const objs = buf.toString("latin1").split("endobj");
  const roots = objs.filter((o) => /\/Type\s*\/Pages(?![a-z])/.test(o) && !/\/Parent/.test(o));
  const count = roots.length === 1 ? Number((roots[0].match(/\/Count\s+(\d+)/) ?? [])[1]) : NaN;
  const pageObjs = (buf.toString("latin1").match(/\/Type\s*\/Page(?![s])/g) ?? []).length;
  return { count, pageObjs };
}

/** No second login: on start the app restores a session from the stored refresh token (jc.refresh). */
async function loginBrowser(browser) {
  const ctx = await browser.newContext({ locale: "ar-EG" });
  const page = await ctx.newPage();
  await page.goto(URL);
  await page.evaluate((t) => localStorage.setItem("jc.refresh", t), refresh);
  await page.reload();
  await page.locator(".home-tile").first().waitFor();
  return page;
}

/** Opens a print route and waits for the sheet to settle (falls back to a fixed wait until the page sets [data-fit-settled]). */
async function openPrint(page, route, { preview } = {}) {
  await page.goto("about:blank");
  await page.goto(`${URL}/#${route}`);
  await page.locator(".sheet, .receipt").first().waitFor({ timeout: 15000 });
  if (preview) await page.getByRole("radio", { name: "معاينة" }).click();
  const settled = await page.waitForSelector("[data-fit-settled]", { state: "attached", timeout: 3000 }).then(() => true, () => false);
  await page.evaluate(() => document.fonts.ready);
  if (!settled) await page.waitForTimeout(1000);
  return settled;
}

/** Prints the open page to PDF; checks the page count both ways. */
async function printPdf(page, name, settled, expect) {
  const buf = await page.pdf({ format: "A4", preferCSSPageSize: true });
  fs.writeFileSync(path.join(OUT, `${name}.pdf`), buf);
  const { count, pageObjs } = pageCounts(buf);
  const ok = expect.min ? count >= expect.min : count === expect.exact;
  check(ok, `${name}: ${expect.min ? `>= ${expect.min} pages` : `${expect.exact} page`}, got ${count} pages (${settled ? "settled" : "no data-fit-settled, fallback wait"})`);
  check(count === pageObjs, `${name}: page-count methods agree (/Count ${count}, /Type /Page objects ${pageObjs})`);
}

/** Text of one PDF page (poppler's pdftotext, if installed). Arabic comes out in visual order: see logical(). */
function pageText(file, n) {
  try { return execFileSync("pdftotext", ["-enc", "UTF-8", "-f", String(n), "-l", String(n), "-raw", file, "-"], { encoding: "utf8" }); } catch { return null; }
}
/** One extracted line back to reading order: words reversed, the letters of each Arabic word reversed again. */
const logical = (line) => line.split(" ").reverse().map((w) => (/\p{Script=Arabic}/u.test(w) ? [...w].reverse().join("") : w)).join(" ");

/** Acceptance 4 from the PDF text: page 2 opens with the repeated header, no part row is cut or doubled, the bottom block is whole on page 2, the footer counts pages. */
function checkContinuation(name, no, nPages) {
  const file = path.join(OUT, `${name}.pdf`);
  const texts = Array.from({ length: nPages }, (_, i) => pageText(file, i + 1));
  if (texts.some((t) => t === null)) return console.log(`SKIP  ${name}: page text checks need pdftotext (poppler) on PATH`);
  const lines = texts.map((t) => t.split("\n").map((l) => l.trim()).filter(Boolean).map(logical));
  const p2 = lines[1];
  const firstRow = p2.findIndex((l) => /^[^\d]+ \d{2}$/.test(l)); // part rows are named «<part> <index>»
  const head = p2.findIndex((l) => l === "القيمة");
  check(head >= 0 && firstRow > head, `${name}: page 2 starts with the repeated table header before its first row (header at line ${head}, first row at ${firstRow})`);
  const rows = lines.map((ls) => ls.flatMap((l, i) => { const m = /^[^\d]+ (\d{2})$/.exec(l); return m ? [{ n: +m[1], whole: ls.slice(i + 1, i + 5).join("|") }] : []; }));
  const all = rows.flat().map((r) => r.n);
  check(all.length > 0 && all.every((n, i) => n === all[0] + i) && rows.every((r) => r.length > 0), `${name}: part rows run once each, in order, ${all[0]}..${all.at(-1)} (${rows.map((r) => r.length).join(" + ")} rows per page)`);
  check(rows.flat().every((r) => /^—\|[\d.]+\|[\d,.]+\|[\d,.]+$/.test(r.whole)), `${name}: no row is cut (every part row has its four cells after its name)`);
  const bottom = ["المطلوب", "مساعدين"]; // amount due, and the notes written by the seed
  check(bottom.every((w) => lines[1].some((l) => l.includes(w))) && bottom.every((w) => !lines[0].some((l) => l.includes(w))), `${name}: notes and totals block is whole on the last page`);
  for (let i = 0; i < nPages; i++) check(lines[i].some((l) => l.startsWith(`بيان رقم ${no} · صفحة ${i + 1} من ${nPages}`)), `${name}: page ${i + 1} foot reads «بيان رقم ${no} · صفحة ${i + 1} من ${nPages}»`);
}

const tfootMatches = (page) => page.evaluate(() => [...document.querySelectorAll(".p-table")].filter((t) => t.tFoot).map((t) => ({
  head: t.tHead.rows[0].cells.length, foot: [...t.tFoot.rows[0].cells].reduce((a, c) => a + c.colSpan, 0),
})));
const bad = (m) => m.filter((x) => x.head !== x.foot);

(async () => {
  token = await login("ahmed");
  const d = await seed();
  console.log(`seed: 9309=${d.s9309.lines.length} lines, 26=${d.s26.number}/${d.s26.lines.length}, 60=${d.s60.number}/${d.s60.lines.length}, cancel=${d.cancel.number}/${d.cancel.status}, job card wo ${d.card.number} (${d.card.marks.length} marks, ${d.card.complaint.split("\n").length}-line complaint), condition wo ${d.cond.number}`);
  check(d.s26.lines.length === 26 && d.s60.lines.length === 60 && d.cancel.lines.length === 26, "seed statements have 26, 60 and 26 lines");

  // The downloaded Chromium fails to start on the shop PC (side-by-side error); installed Edge works.
  const browser = await chromium.launch({ headless: process.env.PW_HEADLESS !== "false", channel: process.env.PW_CHANNEL || "msedge" });
  try {
    const page = await loginBrowser(browser);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    for (const [name, st, preview] of [["statement 9309 original", d.s9309], ["statement 26 lines original", d.s26], ["statement 26 lines preview", d.s26, true], ["statement 26 lines cancelled", d.cancel]]) {
      const settled = await openPrint(page, `/print/statement/${st.id}`, { preview });
      if (preview || st.status === "cancelled") check((await page.locator(".p-watermark").count()) === 1, `${name}: watermark shown`);
      await printPdf(page, name.replaceAll(" ", "-"), settled, { exact: 1 });
      if (name === "statement 9309 original") check(bad(await tfootMatches(page)).length === 0, `statement 9309: tfoot colSpan equals thead column count (${JSON.stringify(await tfootMatches(page))})`);
      if (st === d.s26 && !preview) {
        const sizes = await page.$$eval(".p-table td", (tds) => tds.map((td) => parseFloat(getComputedStyle(td).fontSize)));
        check(sizes.length > 0 && Math.min(...sizes) >= 10.6, `statement 26 lines: .p-table td font-size >= 10.6px (min ${Math.min(...sizes).toFixed(2)}px)`);
        check(bad(await tfootMatches(page)).length === 0, `statement 26 lines: tfoot colSpan equals thead column count (${JSON.stringify(await tfootMatches(page))})`);
      }
    }

    const settled60 = await openPrint(page, `/print/statement/${d.s60.id}`);
    await printPdf(page, "statement-60-lines", settled60, { min: 2 });
    checkContinuation("statement-60-lines", d.s60.number, pageCounts(fs.readFileSync(path.join(OUT, "statement-60-lines.pdf"))).count);
    const displays = await page.$$eval(".p-table thead", (h) => h.map((x) => getComputedStyle(x).display));
    check(displays.length > 0 && displays.every((x) => x === "table-header-group"), `statement 60 lines: .p-table thead display is table-header-group (got ${displays.join(", ")})`);
    check(bad(await tfootMatches(page)).length === 0, `statement 60 lines: tfoot colSpan equals thead column count (${JSON.stringify(await tfootMatches(page))})`);

    const settledCard = await openPrint(page, `/print/job-card/${d.card.id}`);
    const sig = await page.locator(".sheet img.p-sig").first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    check(sig, "job card: customer signature printed");
    await printPdf(page, "job-card", settledCard, { exact: 1 });

    const settledCond = await openPrint(page, `/print/condition/${d.cond.id}`);
    await printPdf(page, "condition-report", settledCond, { exact: 1 });
    const text = await page.locator(".sheet").first().innerText();
    // "الفني" alone is the table heading «ملاحظات الفني», so staff names are checked by name.
    const names = ["الفاحص", "مهندس الاستقبال", "أحمد الطنطاوي", "محمود سمير", "كريم عادل", "حسن عبد الله", "مصطفى فتحي", "عمرو جمال", d.cond.engineer].filter(Boolean);
    const found = [...new Set(names)].filter((n) => text.includes(n));
    check(found.length === 0, `condition report: no «الفاحص» and no engineer or technician names${found.length ? ` (found ${found.join(", ")})` : ""}`);

    await openPrint(page, `/print/receipt/${d.s9309.id}`);
    const rLines = await page.locator(".r-line").count();
    // f.pt prints "13,000" or "1,250.50", in Arabic-Indic digits when the shop picks them.
    const dueText = await page.locator(".r-due b").innerText();
    const duePt = Math.round(Number(dueText.replace(/[\u0660-\u0669]/g, (c) => c.charCodeAt(0) - 0x660).replace(/[,\s\u066c]/g, "").replace("\u066b", ".")) * 100);
    check(rLines === d.s9309.lines.length && duePt === d.s9309.amountDuePt, `receipt 9309: renders ${rLines}/${d.s9309.lines.length} lines and the amount due (${dueText} = ${duePt} pt, expected ${d.s9309.amountDuePt} pt)`);

    check(errors.length === 0, `no page errors${errors.length ? " -> " + errors.slice(0, 3).join(" | ") : ""}`);
  } finally {
    await browser.close();
  }
  console.log(`PDFs in ${OUT}`);
  console.log(failures.length ? `${failures.length} FAILED` : "ALL PASSED");
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
