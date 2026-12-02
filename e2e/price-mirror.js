/**
 * Offline copy on a shared PC follows the bill price (Phase C, assumption 8):
 * ahmed syncs prices into the browser's local copy, a user without the bill price logs in on the same browser and the
 * prices leave the copy, then ahmed logs in again and the full pull brings them back.
 * Run against the DEMO servers only (it creates or reactivates the demo user "pricecheck" and deactivates it at the end):
 *   NODE_PATH=~/.claude/skills/playwright-skill/node_modules node e2e/price-mirror.js
 * Env: TARGET_URL (default http://localhost:5180), API_URL (default http://localhost:8787), E2E_PASSWORD (demo password).
 * Logs in 3 times as ahmed (API + 2 in the page) and once as pricecheck. The server's login limit (5 a minute) is waited
 * out once per login.
 */
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const URL = process.env.TARGET_URL || "http://localhost:5180";
const API = process.env.API_URL || "http://localhost:8787";
const PASS = process.env.E2E_PASSWORD || "demo-pass-2026";
const MARK = "pricecheck";

// Engineer defaults, read from the one permission matrix so this never drifts from packages/core.
const ENGINEER = [...fs.readFileSync(path.join(__dirname, "../packages/core/src/permissions.ts"), "utf8").matchAll(/^\s*"([\w.]+)":\s*BOTH,/gm)].map((m) => m[1]);
const without = (...keys) => ENGINEER.filter((a) => !keys.includes(a));
const NO_BILL = without("price.view", "statement.create", "workOrder.edit", "stock.issue");

const waitLimit = (username) => { console.log(`(login ${username}: login limit, waiting 61 s)`); return new Promise((r) => setTimeout(r, 61000)); };

async function apiLogin(username, retry = true) {
  const r = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: PASS }) });
  if (r.status === 429 && retry) { await waitLimit(username); return apiLogin(username, false); }
  if (!r.ok) throw new Error(`login ${username}: ${r.status}`);
  return (await r.json()).accessToken;
}
const apiCall = (token, method, url, body) => fetch(`${API}${url}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });

/** Create the marker user once, or reset its switches and password on a rerun. Returns its id. */
async function ensureUser(adminToken, permissions) {
  const u = (await (await apiCall(adminToken, "GET", "/users")).json()).find((x) => x.username === MARK);
  const r = u
    ? await apiCall(adminToken, "PATCH", `/users/${u.id}`, { permissions, active: true, password: PASS })
    : await apiCall(adminToken, "POST", "/users", { username: MARK, displayName: "فحص الأسعار", role: "engineer", password: PASS, permissions });
  if (!r.ok) throw new Error(`user ${MARK}: ${r.status} ${await r.text()}`);
  return u ? u.id : (await r.json()).id;
}

async function uiLogin(page, username, retry = true) {
  await page.goto(URL);
  await page.getByLabel("اسم المستخدم").fill(username);
  await page.getByRole("textbox", { name: "كلمة المرور" }).fill(PASS);
  await page.getByRole("button", { name: "دخول" }).click();
  const limited = page.getByText("محاولات كثيرة");
  await page.locator(".user-btn").or(limited).first().waitFor({ timeout: 20000 })
    .catch(async () => { throw new Error(`login ${username} did not finish: «${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 160)}»`); });
  if (await limited.count()) {
    if (!retry) throw new Error(`login ${username}: login limit again after waiting`);
    await waitLimit(username);
    return uiLogin(page, username, false);
  }
}
async function uiLogout(page) {
  await page.locator(".user-btn").click();
  await page.getByRole("button", { name: "تسجيل الخروج" }).click();
  await page.getByLabel("اسم المستخدم").waitFor({ timeout: 10000 });
}

/** Item variants in this browser's local copy: how many, and how many still carry a selling price. */
const readMirror = (page) => page.evaluate(() => new Promise((resolve) => {
  const r = indexedDB.open("jc-local");
  r.onerror = () => resolve({ n: 0, priced: 0 });
  r.onsuccess = () => {
    const db = r.result;
    if (!db.objectStoreNames.contains("kv")) { db.close(); return resolve({ n: 0, priced: 0 }); }
    const q = db.transaction("kv").objectStore("kv").get("mirror");
    q.onsuccess = () => { const vs = q.result?.itemVariants ?? []; db.close(); resolve({ n: vs.length, priced: vs.filter((v) => "sellPricePt" in v).length }); };
    q.onerror = () => { db.close(); resolve({ n: 0, priced: 0 }); };
  };
}));
async function waitMirror(page, ok, ms = 30000) {
  let m = { n: 0, priced: 0 };
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(500)) if (ok((m = await readMirror(page)))) break;
  return m;
}

/**
 * The browser part, shared with the phase check. `check(ok, what)` prints one PASS/FAIL line.
 * `adminPage`: a page already logged in as ahmed in a fresh browser profile, to save a login (closed at the end).
 */
async function runMirror({ browser, adminToken, check, adminPage }) {
  const markId = await ensureUser(adminToken, NO_BILL);
  const page = adminPage ?? (await (await browser.newContext({ locale: "ar-EG" })).newPage());
  try {
    if (!adminPage) await uiLogin(page, "ahmed");
    let m = await waitMirror(page, (x) => x.priced > 0);
    check(m.priced > 0, `admin login fills the local copy with prices (${m.priced}/${m.n} variants priced)`);
    await uiLogout(page);
    const login = page.waitForResponse((r) => r.url().endsWith("/auth/login") && r.status() === 200, { timeout: 90000 });
    await uiLogin(page, MARK);
    // The line picker's no-price branch: a user without the bill price gets catalog hits with no sellPricePt.
    const code = (await (await apiCall(adminToken, "GET", "/items")).json()).find((i) => i.type !== "labor" && i.variants.length).code;
    const hits = await (await apiCall((await (await login).json()).accessToken, "GET", `/catalog?q=${encodeURIComponent(code)}`)).json();
    check(Array.isArray(hits) && hits.length > 0 && hits.every((h) => !("sellPricePt" in h)), `no-bill-price user: catalog hits for ${code} carry no price (${Array.isArray(hits) ? hits.length : "error"} hits)`);
    m = await waitMirror(page, (x) => x.n > 0 && x.priced === 0);
    check(m.n > 0 && m.priced === 0, `no-bill-price login removes every price from the local copy (${m.priced}/${m.n} priced)`);
    await uiLogout(page);
    await uiLogin(page, "ahmed");
    m = await waitMirror(page, (x) => x.n > 0 && x.priced === x.n);
    check(m.n > 0 && m.priced === m.n, `admin login again pulls the prices back (${m.priced}/${m.n} priced)`);
  } finally {
    await page.context().close();
    // Leave no active demo login with odd switches behind; the next run reactivates it.
    const r = await apiCall(adminToken, "PATCH", `/users/${markId}`, { active: false });
    check(r.ok, `demo user ${MARK} is deactivated again`);
  }
}

module.exports = { runMirror, ensureUser, apiLogin, apiCall, without, NO_BILL, MARK, PASS, API };

if (require.main === module) (async () => {
  const failures = [];
  const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures.push(what); };
  const browser = await chromium.launch({ headless: true, channel: process.env.PW_CHANNEL || "msedge" });
  try {
    await runMirror({ browser, adminToken: await apiLogin("ahmed"), check });
  } catch (e) {
    check(false, `run stopped: ${e.message}`);
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `${failures.length} FAILED` : "ALL PASSED");
  process.exit(failures.length ? 1 : 0);
})();
