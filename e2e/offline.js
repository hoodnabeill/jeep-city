/**
 * Offline proof (phase F): work in the browser with the network cut, then check on the server that every write
 * landed exactly once. Run against the DEMO servers only (it writes demo data and puts it back as far as it can):
 *   NODE_PATH="<playwright-skill>/node_modules" node e2e/offline.js
 * Env: TARGET_URL (default http://localhost:5180), API_URL (default http://localhost:8787), E2E_PASSWORD (demo password),
 *      E2E_STATE (a saved browser session, default the gauntlet one; it spares the 5 logins per minute).
 * What it does:
 *   1. Online first (so the pages are cached): the cash drawer, a customer with a debt, an item, an open count, the users.
 *   2. context.setOffline(true): an expense (double-click on save), a cash withdrawal, a customer debt payment, a stock
 *      adjustment, a typed count number plus 2 scans, a user rename. The sync popover must list each with its amount.
 *   3. Back online: the waiting list empties; the API shows one expense, one cash movement per write, one payment,
 *      one stock movement and the count number. The user is renamed back.
 *   4. A response lost after commit (page.route: route.fetch() then route.abort()): still one expense, one cash movement.
 * It cleans up: the user gets the old name, the stock adjustment and the cash it moved are countered, the count is cancelled.
 * A cash drawer it had to open is closed again. The customer it makes (with a debt, paid off) and the old rows stay (ledgers are append-only).
 */
const fs = require("node:fs");
const { chromium } = require("playwright");

const APP = process.env.TARGET_URL || "http://localhost:5180";
const API = process.env.API_URL || "http://localhost:8787";
const PASS = process.env.E2E_PASSWORD || "demo-pass-2026";
const STATE = process.env.E2E_STATE || "C:/Users/Houd Nabeil/jeep-city-work/.wf/gauntlet/state.json";
const QUEUED = "اتحفظ على الجهاز، وهيترفع أول ما النت يرجع.";
// The demo item the count scans (its code and barcode come from the demo seed).
const ITEM = "01a19245-9152-7642-8d46-a907db681755", VARIANT = "01a19245-9154-7065-9173-9ee9ca6feb40", BARCODE = "JC000101", ITEM_NAME = "سائل مساحات";
const TAG = Date.now().toString(36);
const EXPENSE_PT = 3700, WITHDRAW_PT = 4100, LOST_PT = 2900, DEBT_PT = 30000 + (Date.now() % 50) * 100; // whole pounds, so the popover shows them plain

let failed = 0;
const check = (ok, what, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${!ok && detail ? " :: " + String(detail).slice(0, 500) : ""}`); };
const j = (x) => JSON.stringify(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => s.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[٬,]/g, "");

(async () => {
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const ctx = await browser.newContext({ ...(fs.existsSync(STATE) ? { storageState: STATE } : {}), viewport: { width: 1440, height: 900 }, locale: "ar-EG" });
  const page = await ctx.newPage();
  let auth = "";
  ctx.on("request", (r) => { const a = r.headers().authorization; if (a && (r.url().startsWith(API) || r.url().includes("/api/"))) auth = a; });
  const todo = []; // what to put back at the end
  try {
    await page.goto(APP);
    await page.locator(".home-tile").or(page.getByLabel("اسم المستخدم")).first().waitFor({ timeout: 30000 });
    if (!(await page.locator(".home-tile").first().isVisible())) {
      await page.getByLabel("اسم المستخدم").fill("ahmed");
      await page.getByRole("textbox", { name: "كلمة المرور" }).fill(PASS);
      await page.getByRole("button", { name: "دخول" }).click();
      await page.locator(".home-tile").first().waitFor();
    }
    try { fs.mkdirSync(require("node:path").dirname(STATE), { recursive: true }); await ctx.storageState({ path: STATE }); } catch { /* the session file is a convenience */ }
    for (let i = 0; i < 40 && !auth; i++) await sleep(250);
    // The token seen on the wire may be about to expire: on 401 wait for the app to refresh it and use the newest.
    const call = async (method, url, body) => {
      for (let i = 0; ; i++) {
        const r = await fetch(API + url, { method, headers: { authorization: auth, "x-device-id": "e2e-offline", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
        if (r.status !== 401 || i >= 8) return { status: r.status, json: await r.json().catch(() => null) };
        await page.reload().catch(() => {}); await sleep(2500);
      }
    };
    const get = async (url) => (await call("GET", url)).json;
    const idb = (key) => page.evaluate((k) => new Promise((res) => {
      const o = indexedDB.open("jc-local");
      o.onsuccess = () => { try { const q = o.result.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); } catch { res(null); } };
      o.onerror = () => res(null);
    }), key);
    const outbox = async () => (await idb("outbox")) || [];
    const waitEmpty = async (ms = 60000) => { for (let t = 0; t < ms; t += 500) { if (!(await outbox()).length) return true; await sleep(500); } return false; };

    // ---------- Setup, online: a drawer, a customer with a debt, a count with one line, the users ----------
    const cur = await get("/cash/current");
    if (!cur.open) { await call("POST", "/cash/open", { openingPt: 0 }); todo.push("close-drawer"); }
    const customerId = (await call("POST", "/customers", { name: `عميل فحص أوفلاين ${TAG}`, openingBalancePt: DEBT_PT })).json?.id;
    const countId = (await call("POST", "/stock-counts", { note: `جرد فحص أوفلاين ${TAG}`, scope: "free" })).json?.id;
    todo.push("cancel-count");
    await call("PUT", `/stock-counts/${countId}/lines`, { variantId: VARIANT, countedQtyMilli: 5000 });
    const usersR = await call("GET", "/users"); if (!Array.isArray(usersR.json)) throw new Error("GET /users " + usersR.status + " " + j(usersR.json)); const users = usersR.json; const karim = users.find((u) => u.username === "karim");
    const category = (await get("/expense-categories"))[0];
    check(!!customerId && !!countId && !!karim && !!category, "setup: drawer, customer with a debt, count with a line, a demo user", j({ customerId, countId, karim: !!karim }));
    const oldName = karim.displayName, newName = `${oldName} (فحص)`;
    const balance0 = (await get(`/customers/${customerId}`)).balancePt;
    const items0 = await get(`/items/${ITEM}`);
    check(balance0 === DEBT_PT, "setup: the customer owes the amount", j({ balance0 }));

    const go = async (route) => { await page.evaluate((r) => { location.hash = r; }, route); await page.waitForTimeout(900); };
    const dlg = () => page.locator("dialog[open]").last();
    const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true }).first();
    const toast = async (text, action) => {
      await page.locator(".toast", { hasText: text }).first().waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
      await action();
      return page.locator(".toast", { hasText: text }).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    };
    for (let i = 0; i < 90; i++) { const m = await idb("mirror"); if (m?.itemVariants?.some((v) => v.barcode === BARCODE) && m?.users?.length) break; await sleep(1000); }
    // Open each screen once online, so this device keeps a copy of the page.
    for (const r of ["/cash", `/customers/${customerId}`, `/items/${ITEM}`, `/stock-counts/${countId}`, "/users"]) { await go(r); await page.waitForTimeout(1300); }
    check((await outbox()).length === 0, "start: nothing is waiting on this device");

    // ---------- Offline ----------
    await ctx.setOffline(true);
    const queued = async (name, label, route, act, match, quiet = false) => {
      try {
        await go(route);
        const before = (await outbox()).length;
        const t = quiet ? (await act(), true) : await toast(QUEUED, act);
        await sleep(quiet ? 1200 : 500);
        const added = (await outbox()).slice(before);
        check(t && added.length === 1 && added[0].label === label && (!match || match(added[0])), `offline ${name}: queued («${label}»), not refused`, j({ t, added }));
      } catch (e) { check(false, `offline ${name}`, e.message); await page.keyboard.press("Escape").catch(() => {}); }
    };
    // Expense: a double-click on save must queue it once.
    try {
      await go("/cash"); const before = (await outbox()).length;
      await btn("مصروف").click(); await dlg().waitFor();
      await dlg().getByLabel("المبلغ").fill(String(EXPENSE_PT / 100)); await dlg().getByLabel("ملاحظات").fill(`فحص-${TAG}-م`);
      const t = await toast(QUEUED, () => btn("حفظ المصروف", dlg().locator(".dialog__foot")).dblclick());
      await sleep(600);
      const added = (await outbox()).slice(before);
      check(t && added.length === 1 && added[0].label === "مصروف" && added[0].body.amountPt === EXPENSE_PT, "offline expense: a double-click on save queues one change", j(added));
    } catch (e) { check(false, "offline expense", e.message); await page.keyboard.press("Escape").catch(() => {}); }
    await queued("cash withdrawal", "حركة خزنة", "/cash", async () => {
      await btn("إيداع / سحب").click(); await dlg().waitFor();
      await dlg().getByRole("radio", { name: "سحب من الدرج" }).click().catch(() => dlg().getByText("سحب من الدرج").click());
      await dlg().getByLabel("المبلغ").fill(String(WITHDRAW_PT / 100)); await dlg().getByLabel("السبب").fill(`فحص-${TAG}-س`); await btn("حفظ", dlg().locator(".dialog__foot")).click();
    }, (m) => m.body.kind === "withdrawal" && m.body.amountPt === WITHDRAW_PT);
    await queued("customer debt payment", "دفعة عميل", `/customers/${customerId}`, async () => {
      await btn("تحصيل مديونية").click(); await dlg().waitFor(); await dlg().getByLabel("المبلغ المحصل").fill(String(DEBT_PT / 100)); await btn("تسجيل التحصيل", dlg().locator(".dialog__foot")).click();
    }, (m) => m.body.amountPt === DEBT_PT);
    await queued("stock adjustment", "تسوية رصيد", `/items/${ITEM}`, async () => {
      await btn("تسوية رصيد").click(); await dlg().waitFor(); await dlg().getByLabel("الكمية").fill("1"); await dlg().getByLabel("السبب").fill(`فحص-${TAG}-ت`);
      await btn("حفظ التسوية", dlg().locator(".dialog__foot")).click();
    }, (m) => m.body.qtyMilli === 1000);
    const box = () => page.getByLabel(`المعدود من ${ITEM_NAME}`);
    await queued("count typed number 9", "إدخال جرد", `/stock-counts/${countId}`, async () => { await box().fill("9"); await box().press("Enter"); }, (m) => m.method === "PUT" && m.body.countedQtyMilli === 9000);
    for (const n of [10, 11]) {
      await queued(`count scan -> ${n}`, "إدخال جرد", `/stock-counts/${countId}`, async () => {
        const s = page.getByLabel("بحث عن صنف للجرد"); await s.fill(BARCODE); await s.press("Enter");
      }, (m) => m.method === "PUT" && m.body.countedQtyMilli === n * 1000, true);
    }
    await queued("user rename", "تغيير اسم مستخدم", "/users", async () => {
      todo.push("rename-back");
      await page.locator("tr", { hasText: oldName }).getByRole("button", { name: "الصلاحيات" }).click(); await dlg().waitFor();
      await dlg().getByLabel("الاسم").first().fill(newName); await btn("حفظ", dlg().locator(".dialog__foot")).click();
    }, (m) => m.method === "PATCH" && m.path === `/users/${karim.id}` && j(Object.keys(m.body)) === j(["displayName"]));

    // The sync popover lists each waiting change with its amount or quantity.
    await page.locator(".toast").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
    await page.locator("button.sync").click();
    const pop = page.locator(".pop[aria-label='المزامنة']"); await pop.waitFor(); await page.waitForTimeout(600);
    const rows = (await pop.locator(".alerts__row").allInnerTexts()).map(norm);
    const ob = await outbox();
    check(ob.length === 8 && rows.length === 8, "popover: lists all 8 waiting changes", j({ rows: rows.length, ob: ob.length }));
    for (const [label, bit] of [["مصروف", String(EXPENSE_PT / 100)], ["حركة خزنة", String(WITHDRAW_PT / 100)], ["دفعة عميل", String(DEBT_PT / 100)], ["تسوية رصيد", ITEM_NAME], ["تغيير اسم مستخدم", newName]])
      check(rows.some((r) => r.includes(label) && r.includes(bit)), `popover: «${label}» shows ${bit}`, j(rows.filter((r) => r.includes(label))));
    check(rows.filter((r) => r.includes("إدخال جرد")).length === 3 && rows.some((r) => r.includes("إدخال جرد") && r.includes("11")), "popover: the count entries show the number 11");
    await page.locator("button.sync").click(); // close the popover

    // ---------- Back online ----------
    await ctx.setOffline(false);
    await go("/cash"); // a read that answers tells the app the net is back, and the waiting changes go
    check(await waitEmpty(), "back online: the waiting list empties");
    check((await outbox()).length === 0, "nothing is left waiting on this device");
    await sleep(1000);

    // ---------- The server saw each write exactly once ----------
    const exps = ((await get("/expenses")) || []).filter((r) => r.e.notes === `فحص-${TAG}-م`);
    const cash = (await get("/cash/current")).movements || [];
    check(exps.length === 1 && exps[0].e.amountPt === EXPENSE_PT, "server: exactly one expense row", j(exps.map((r) => r.e)));
    check(exps.length === 1 && cash.filter((m) => m.refType === "expense" && m.refId === exps[0].e.id).length === 1, "server: exactly one cash movement for the expense");
    const wd = cash.filter((m) => m.note === `فحص-${TAG}-س`);
    check(wd.length === 1 && wd[0].amountPt === -WITHDRAW_PT && wd[0].kind === "withdrawal", "server: exactly one cash movement for the withdrawal", j(wd));
    const ledger = await get(`/customers/${customerId}/ledger`);
    const pays = ledger.filter((r) => r.kind === "debt_payment");
    check(pays.length === 1 && pays[0].amountPt === -DEBT_PT && (await get(`/customers/${customerId}`)).balancePt === 0, "server: exactly one customer payment, the debt is 0", j(pays));
    const payCash = cash.filter((m) => pays.length && m.refType === "payment" && m.refId === pays[0].refId);
    check(payCash.length === 1, "server: exactly one cash movement for the payment (cash method)", j(payCash));
    const items1 = await get(`/items/${ITEM}`);
    const adj = items1.movements.filter((m) => m.reason === `فحص-${TAG}-ت`);
    check(adj.length === 1 && adj[0].qtyMilli === 1000, "server: exactly one stock movement for the adjustment", j(adj));
    todo.push("counter-adjustment");
    const sheet = await get(`/stock-counts/${countId}`);
    const line = sheet.lines.find((l) => l.variantId === VARIANT);
    check(line?.countedQtyMilli === 11000, "server: the count line holds the number 11", j(line && { counted: line.countedQtyMilli }));
    const ids = (await outbox()).length;
    check(ids === 0, "no queued item is left");

    // ---------- Rename back (online) ----------
    const named = (await get("/users")).find((u) => u.id === karim.id).displayName;
    check(named === newName, "server: the offline rename arrived", named);
    const back = await call("PATCH", `/users/${karim.id}`, { displayName: oldName });
    todo.splice(todo.indexOf("rename-back"), 1);
    check(back.status === 200 && (await get("/users")).find((u) => u.id === karim.id).displayName === oldName, "the demo user is renamed back to the old name", j(back));

    // ---------- A response lost after the server committed ----------
    const NOTE = `فحص-${TAG}-ض`;
    let sent = null;
    const lost = async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      sent = route.request().postDataJSON();
      await route.fetch(); // the server gets it and commits ...
      await route.abort("connectionreset"); // ... but the answer never reaches the screen
    };
    await page.route(/\/expenses$/, lost);
    await go("/cash");
    await btn("مصروف").click(); await dlg().waitFor();
    await dlg().getByLabel("المبلغ").fill(String(LOST_PT / 100)); await dlg().getByLabel("ملاحظات").fill(NOTE);
    const t = await toast(QUEUED, () => btn("حفظ المصروف", dlg().locator(".dialog__foot")).click());
    check(t && !!sent?.id, "lost answer: the app keeps the expense on the device (queued)", j({ t, sent: sent?.id }));
    check(await waitEmpty(), "lost answer: the waiting list empties");
    await page.unroute(/\/expenses$/, lost);
    await sleep(800);
    const exps2 = ((await get("/expenses")) || []).filter((r) => r.e.notes === NOTE);
    const cash2 = (await get("/cash/current")).movements || [];
    check(exps2.length === 1 && exps2[0].e.amountPt === LOST_PT && exps2[0].e.id === sent?.id, "lost answer: exactly one expense row with that amount and note", j(exps2.map((r) => r.e)));
    check(exps2.length === 1 && cash2.filter((m) => m.refType === "expense" && m.refId === exps2[0].e.id).length === 1, "lost answer: exactly one cash movement");
    check((await outbox()).length === 0, "end: nothing is left waiting on this device");

    // ---------- Counter entries: the drawer and the stock end where they began ----------
    const mine = cash.concat(cash2).filter((m, i, a) => a.findIndex((x) => x.id === m.id) === i && (m.note === `فحص-${TAG}-س` || [exps[0]?.e.id, exps2[0]?.e.id, pays[0]?.refId].includes(m.refId)));
    const net = mine.reduce((s, m) => s + m.amountPt, 0);
    if (net) await call("POST", "/cash/movements", { id: undefined, kind: net < 0 ? "deposit" : "withdrawal", amountPt: Math.abs(net), note: `تسوية فحص أوفلاين ${TAG}` });
    await call("POST", "/stock/adjust", { variantId: VARIANT, qtyMilli: -1000, reason: `رد تسوية الفحص ${TAG}` });
    todo.splice(todo.indexOf("counter-adjustment"), 1);
    const after = (await get(`/items/${ITEM}`)).variants.find((v) => v.id === VARIANT)?.qtyMilli, before = items0.variants.find((v) => v.id === VARIANT)?.qtyMilli;
    check(after === before, "cleanup: the stock is back at the number it had", j({ before, after }));
  } catch (e) {
    check(false, "script ran to the end", e.stack);
  } finally {
    // Whatever happened, put the demo data back.
    try {
      await ctx.setOffline(false);
      // A fresh login: the token seen on the wire may have expired during a long run (one login, well inside the limit).
      const lr = await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "ahmed", password: PASS, deviceId: "e2e-offline" }) });
      if (lr.ok) auth = "Bearer " + (await lr.json()).accessToken;
      const call = async (method, url, body) => (await fetch(API + url, { method, headers: { authorization: auth, "x-device-id": "e2e-offline", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })).json().catch(() => null);
      const users = await call("GET", "/users"), karim = users?.find((u) => u.username === "karim");
      if (karim?.displayName?.endsWith(" (فحص)")) { await call("PATCH", `/users/${karim.id}`, { displayName: karim.displayName.replace(/ \(فحص\)$/, "") }); console.log("cleanup: renamed the demo user back"); }
      const left = (await call("GET", "/users"))?.find((u) => u.username === "karim");
      if (left?.displayName?.endsWith(" (فحص)")) check(false, "cleanup: the demo user could not be renamed back", left.displayName);
      const counts = await call("GET", "/stock-counts");
      for (const c of counts || []) if (c.status === "open" && c.note?.startsWith("جرد فحص أوفلاين")) await call("POST", `/stock-counts/${c.id}/cancel`, {});
      if (todo.includes("close-drawer")) {
        const c = await call("GET", "/cash/current");
        if (c?.open) await call("POST", "/cash/close", { countedPt: c.expectedPt, note: "إقفال فحص" });
      }
    } catch { /* best effort */ }
    await ctx.close(); await browser.close();
  }
  console.log(failed ? `${failed} FAILED` : "ALL PASSED");
  process.exit(failed ? 1 : 0);
})();
