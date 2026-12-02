# Phase B: Invoices (one-page A4 print)

## Goal

Every A4 document the shop prints fits on ONE single-sided A4 page: the statement (بيان), the job card (كارت إصلاح) and the condition report (تقرير الحالة). Real statements carry 15-25 lines (labor + parts). They print on one page with a compact header and footer, tighter rows and type that stays readable. Long ones shrink to fit. Only a truly huge statement continues on a second page, and that continuation is clean: the table header repeats, no row is cut, and the totals block stays whole.

The proof is a Playwright script that prints demo documents with `page.pdf({ format: "A4" })` and counts the pages.

## Assumptions (owner, please correct)

1. **Which prints are "A4 one page":** statement, job card, condition report.
   - The 80mm receipt stays a continuous thermal roll. The one-page rule does not apply to it. We only check that it still renders.
   - The landscape report (طباعة التقارير) is a list and may run to many pages. It already repeats its table header. Not changed.
   - QR labels print one label per label page. Not changed.
2. **Margins stay as in DESIGN.md:** 10mm for the statement and condition report, 9mm for the job card. We do not win space by shrinking margins. The usable area is 190 x 277mm (192 x 279mm for the job card).
3. **Readability floor:** table text never goes below 8pt and labels never below 7pt. Shrink-to-fit steps down to that floor and no further. Past the floor, the document continues on a second page.
4. **"Normal size" means:** a statement with up to 30 lines (labor + parts together, one-line names, a two-line «أعمال هامة لم تتم» note) prints on one page. A job card with up to 8 body marks and a 4-line complaint prints on one page. A condition report with the full default checklist and up to 10 recommendations prints on one page.
5. **"Truly huge" means:** more than about 30 statement lines (measured: 30 fit on one page, 31 continue). It continues on page 2 with the table header repeated and the notes + totals block kept whole. Every page of a continued statement carries the statement number and «صفحة 1 من 2» at the foot. The shop header is not repeated on page 2 (one header per document).
6. **Order and content stay the same.** The paper-form order of fields and totals (DESIGN.md) does not change. Nothing is dropped from the page to make it fit; only spacing, type size and the header and footer size shrink.
7. **Staff names stay off customer paper** (guide: «أسماء المهندس والفنيين للاستخدام الداخلي بس»). The condition report footer prints `الفاحص: {engineer}` today. That breaks the rule, so it is removed.
8. **Left as is:** the hardcoded `EL REHAB · NEW CAIRO` tagline and branch `الرحاب`, and the empty «ساعات العمل» cell on the job card (a hand-filled field on the old paper form).
9. **Desktop app (Tauri / WebView2) and phones print through the browser print dialog**, which honours the CSS `@page` size and margins. The fit is computed in the page, so it is the same on every device. If the user sets "Scale" or "Fit to page" in the dialog, that comes on top of ours.

## Data and API changes

None. No server change, no migration, no new endpoint, no new permission. The smoke switch count stays 31.

## Screens

Only the print routes change (`apps/client/src/print/Prints.tsx`, `apps/client/src/print/print.css`):

- **Screen geometry = paper geometry.** The screen `.sheet` gets the same content box as the printed page (padding equal to the `@page` margin), so the preview shows what prints, and the fit is measured on screen. The fit does not rely on `beforeprint` or `matchMedia("print")` (Playwright `page.pdf` does not fire them reliably).
- **Compact header:** smaller title, number box and logo; the shop block stays.
- **Compact footer:** one line; QR about 12mm instead of 16mm.
- **Tighter tables:** smaller row padding. The statement tfoot colSpan is fixed (labor and parts both have 6 columns; today the tfoot spans 7 and 8 and widens the table).
- **Shrink-to-fit:** after the document renders, a small hook measures the sheet's natural content height against the printable height (277mm, or 279mm for the job card) and steps through density levels (`data-fit="0".."3"`: font size, row padding, gaps) until it fits or reaches the readability floor. It re-measures after `document.fonts.ready`, after the async status QR arrives (it adds height to the footer) and after the signature image loads, then sets `data-fit-settled` on the sheet.
- **Continuation:** at the floor, if it still does not fit, the sheet switches to `data-fit="flow"`: the table header repeats on each page (`thead { display: table-header-group }`), rows never split, and the notes + totals block, signatures and footer never split.
- **Watermark** (معاينة / ملغي) never creates an extra page.
- **Condition report:** footer without the engineer name.

## Permissions

No change. The print routes keep their existing access (report print needs `report.view`; the data endpoints enforce their own permissions on the server).

## Proof script

`e2e/print-fit.js` (plain Node + Playwright, same style as `e2e/smoke.js`), run against the DEMO servers only:

```
NODE_PATH="C:/Users/Houd Nabeil/.claude/skills/playwright-skill/node_modules" node e2e/print-fit.js
```

- Logs in by API once as `ahmed` (the server limits logins per minute) and reuses the token; the browser logs in once too.
- Seeds what it needs on the demo server, idempotently: it looks for its own statements by a marker in `notDone` (for example `PRINT-FIT 26`, `PRINT-FIT 60`) before creating new ones. Seeding runs as admin and uses mostly labor lines, so stock does not block it. The builder checks whether adding the same variant twice adds a new line or merges the quantity, and uses distinct variants or custom labor lines as needed.
- Prints each document with `page.pdf({ format: "A4", preferCSSPageSize: true })` after waiting for `[data-fit-settled]`, saves the PDFs to the scratch folder, and counts pages two ways: the `/Count` of the root `/Pages`, and the number of `/Type /Page` objects (not `/Pages`). Both must agree.
- Prints one `PASS` / `FAIL` line per check and exits non-zero on any failure.

## Acceptance checks

1. `e2e/print-fit.js` exists, runs against the demo servers, prints one PASS/FAIL line per document with its page count, and exits non-zero on any failure. Two runs in a row do not create duplicate seed documents and do not trip the login limit.
2. Demo statement 9309 (original mode) prints as exactly 1 A4 page.
3. A demo statement with 26 lines (labor + parts) prints as exactly 1 A4 page in original mode, in preview mode (معاينة watermark), and when cancelled (ملغي watermark).
4. A demo statement with 60 lines prints as 2 or more pages. Page 2 starts with the repeated table header row, no table row is split across pages, and the notes + totals block (`.p-bottom`) is whole on one page.
5. In the 26-line statement, table body text is at least 8pt (`getComputedStyle(".p-table td").fontSize` >= 10.6px), and the amount due and the amount in words are on the page.
6. The demo job card with the most marks prints as exactly 1 A4 page at 9mm margins, with the customer signature when one exists.
7. A saved demo condition report with the full checklist prints as exactly 1 A4 page, and its text contains no engineer or technician name and no «الفاحص».
8. Every A4 PDF page is 595 x 842pt, and the `@page` margins are honoured (10mm statement and condition, 9mm job card).
9. Each statement table's tfoot row spans exactly the header's column count (labor 6, parts 6).
10. The on-screen `.sheet` content width equals the printed content width (190mm statement and condition, 192mm job card).
11. The 80mm receipt route still renders its lines and the amount due (no A4 page count).
12. The print checks in `e2e/smoke.js` still pass (no engineer or technician names on the job card or statement prints).
13. `npx tsc --noEmit -p apps/client` passes with no new errors, and `npm test` still passes.
14. `دليل_الاستخدام.md` explains the one-page print in Egyptian Arabic in the بيان العميل, كارت الإصلاح and تقرير الحالة parts, and has a dated line under «آخر التحديثات».

## Phase notes

- `apps/client/src/lib.tsx` `useHashPath` was also edited (outside the print routes): it now swallows the view-transition `ready`/`finished` rejections on every navigation. Harmless, needed for the "no page errors" check; no visual change.
- Gauntlet result for print-fit: the direct `e2e/print-fit.js` run is the proof (26/26 PASS). `B-print-fit-proof.js` shares the login limit (5/min) with earlier phases, so run it alone.
