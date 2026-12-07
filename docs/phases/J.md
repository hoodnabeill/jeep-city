# Phase J: owner requests

## Goal

Five requests from the shop owner:

1. **Shop running costs «مصاريف المحل».** This is its own menu item under المالية. It records rent, electricity, water, food, drinks and the custom categories, with a month view.
2. **Draft statement print «بيان مبدئي».** A customer can review the work and the prices on an open work order before paying. The print saves nothing and uses no number.
3. **Stock count save.** A typed count gets an obvious save action, and each row shows whether it is saved.
4. **No «انتهاء العمل» column** on the invoice print.
5. **Dark and light mode.** The choice is kept per device, and the default follows the system. Prints always stay light.

## Where this phase starts (checked 2026-12-07)

- **Expenses:**
  - The tables `expenses` and `expense_categories` exist (`apps/server/src/db/schema.ts`).
  - The routes `GET/POST /expense-categories` and `GET/POST /expenses` exist (`apps/server/src/modules/money.ts`), all guarded by `cash.manage`.
  - `POST /expenses` is idempotent (`once()`), queues offline (`apps/client/src/data/local.ts`), and with `fromCash` writes a `cash_movements` row with `movedAt = spentAt`.
  - The income statement already sums `expenses.amount_pt` by `spent_at` (`apps/server/src/modules/reports.ts`).
  - No categories are seeded in production. The demo has two: «بنزين ونقل قطع» and «وجبات العمال».
- **The drawer's expected cash** sums movements with `movedAt >= session.openedAt`. A cash expense back-dated before the session opened would leave the drawer total, so it would never be counted.
- **Work orders:**
  - `GET /work-orders/:id` needs `workOrder.edit`, and `seesBillPrice` includes `workOrder.edit`. So anyone who can load the work order may see its prices.
  - Work orders carry no discounts. The work order screen shows `totalsOf(wo.lines, {}, vat)`.
  - Discounts are added on the statement only.
- **`PTable` in `apps/client/src/print/Prints.tsx`.** For labor it adds «انتهاء العمل» as a 6th column. The empty row uses `colSpan={6}`, and the footer ends with a trailing `<td />`.
- **`CountDetail.tsx`:**
  - A typed count saves only on blur or Enter.
  - The row has no save button and no saved or waiting state.
  - The input uses `enterKeyHint="next"`.
  - The scan box's pick-item count input saves only on Enter.
- **The tokens in `packages/ui/src/tokens.css`** are light only (`color-scheme: light`). `DESIGN.md` says "Light mode only".
- **Hard-coded colours:**
  - about 29 in `apps/client/src/app.css`
  - about 15 in `packages/ui/src/components.css`, e.g. `btn--dark` #262624
  - `index.html` `theme-color` #ffffff
  - the status bar in `native.ts`
- **Prints render inside `.print-stage`** (the `Stage` component in `Prints.tsx`).

## Assumptions (owner, please correct)

1. **Fixed categories.** A migration seeds five categories: «إيجار»، «كهربا»، «مياه»، «أكل»، «مشروبات». It skips any name that already exists and is not archived. Custom categories stay, and you can still add a new one from the screen.
2. **"How it was paid" is two choices, with no new payment-method table:**
   - «من الصندوق»: `fromCash = true`. The money leaves the cash drawer exactly as today.
   - «من برا الصندوق»: `fromCash = false`. Paid by transfer, card, or from the owner's pocket. Nothing leaves the drawer.
   - An optional «دفعها مين» name (`paidBy`) and a note go with both choices. Tell us if you want named methods (InstaPay, card, transfer) as a list.
3. **Back-dating.**
   - An entry «من برا الصندوق» can carry any past date. It counts in that month's profit.
   - An entry «من الصندوق» is always dated now, because the cash leaves the drawer today.
   - The server refuses a cash entry dated before the open drawer session started, with a clear Arabic message.
4. **The month view counts only these expenses**, not salaries, bonuses or purchases, which have their own screens. The cash drawer's own «مصروف» form stays as it is. Both screens write to the same table, so an entry from either shows in both places.
5. **The draft statement shows the work order's lines, VAT (if on) and the total.** There are no discounts, because discounts are added only on the final statement. It has no statement number and no QR. It carries a clear «بيان مبدئي - غير مدفوع» watermark and title.
6. **Who sees the draft print.** Only users who can open the work order with prices see «بيان مبدئي», which is `seesBillPrice`. The server already enforces this, so no new server code is needed.
7. **No new permission.** Shop costs use `cash.manage`. The e2e permission switch count stays 32.
8. **The theme setting** has three choices, «تلقائي / فاتح / غامق», and «تلقائي» is the default. The setting is kept in this device's storage (`jc.theme`). The toggle sits in the top bar's user menu, next to the existing screen-size (UI scale) choice.

## Data and API changes

- **Migration `0016_fixed_expense_categories`.** It is made with `npx drizzle-kit generate --custom --name=fixed_expense_categories` in `apps/server`. Each name is inserted with `INSERT INTO expense_categories (id, name) SELECT gen_random_uuid(), '<name>' WHERE NOT EXISTS (SELECT 1 FROM expense_categories WHERE name = '<name>' AND archived_at IS NULL);`. `server_seq` takes its default, so devices pull the new rows.
- **`POST /expenses`.** If `fromCash` is true and `spentAt` is before the open cash session's `openedAt`, the server returns 400 with an Arabic message. The guard does not touch existing offline replays: the cash drawer form never sends `spentAt`.
- **The client sends `spentAt` like this:**
  - Today: it omits `spentAt`.
  - A past day: it sends `${day}T10:00:00.000Z`, which is the same Cairo day.
- **No other server change.** The month view uses `GET /expenses?from&to` and sums on the client.
  - The route is capped at 500 rows. A month has far fewer.
  - The code carries a `shortcut:` comment for this limit.
- **There is no schema change and no new permission.**

## Screens

- **«مصاريف المحل» (`/shop-costs`, menu المالية after «صندوق الكاش», `cash.manage`):**
  - A month switcher (previous / next, current month by default).
  - One tile per category with that month's total. The five fixed categories come first, then the custom ones. The month total stands out.
  - A list of the month's entries: date, category, amount, how paid, who paid, note.
  - A «إضافة مصروف» dialog with these fields:
    - category (with «بند جديد»)
    - amount
    - how paid
    - date (only when «من برا الصندوق»)
    - who paid
    - note
  - A new dialog id per open, so an offline retry is not saved twice.
- **Work order › actions:** a «اطبع بيان مبدئي» item opens `/print/draft-statement/:id`. This is the A4 layout of the final statement: header, customer and car cells, labor and parts tables, totals, and the watermark «بيان مبدئي - غير مدفوع». There is no number, QR or أصل/معاينة toggle. It makes only GET requests.
- **Invoice print:** the labor table loses «انتهاء العمل». The widths are rebalanced so the table still fills the sheet.
- **Stock count:**
  - Each typed row shows «احفظ» while the number is not saved yet. Enter saves it too.
  - After saving, the row shows «اتحفظ», or «مستني النت» when the save is queued offline.
  - A toolbar button «احفظ الكل (N)» appears while unsaved rows exist.
  - «اعتمد الجرد» first saves (or asks to save) unsaved rows.
  - The scan box's typed count also gets a visible save button.
- **Theme:** the toggle in the top bar user menu, next to the UI scale. Dark tokens cover every screen. The light tokens are declared again on `.print-stage` and under `@media print`, so prints are light even in dark mode. `theme-color` and the native status bar follow the theme.

## Permissions

- Shop costs: `cash.manage`, checked on the server as today.
- Draft print: `workOrder.edit`, checked by the server on `GET /work-orders/:id`. The UI shows the action only when `seesBillPrice(user)`.
- Count save: `stockCount.enter`, unchanged.
- Theme: every user, per device.

## Acceptance checks

1. After the migration, `GET /expense-categories` lists «إيجار»، «كهربا»، «مياه»، «أكل»، «مشروبات» once each. Running the migration SQL again adds no duplicates. This has a vitest check.
2. The المالية menu shows «مصاريف المحل» to a `cash.manage` user and hides it from the engineers. `GET /expenses` as an engineer returns 403.
3. Add «كهربا» 1,250 EGP «من برا الصندوق» dated last month:
   - It shows in last month's view under كهربا and in that month's total.
   - It does not change the cash drawer expected amount.
   - It appears in `/finance/income` for last month as an expense.
4. Add «أكل» 200 EGP «من الصندوق»:
   - The drawer expected amount drops by 200 EGP.
   - The cash drawer list shows the «مصروف» row.
   - The month tile for أكل grows by 200 EGP.
5. `POST /expenses` with `fromCash: true` and a `spentAt` before the open session returns 400 with an Arabic message. This has a vitest check.
6. Offline, adding an expense on «مصاريف المحل» queues it (toast «اتحفظ على الجهاز...»). Back online, it is saved once.
7. On an open work order, «اطبع بيان مبدئي» shows:
   - the lines, the prices and a total equal to the work order screen's total
   - the watermark «بيان مبدئي - غير مدفوع»
   - no statement number and no QR
8. While the draft print loads and prints, the network log shows only GET requests. The statement count, the next statement number, the stock levels and the cash drawer are all unchanged.
9. The final statement print has no «انتهاء العمل» header or cell. The labor table has 5 columns: the empty row spans 5 and the footer total lines up. The parts table is unchanged (6 columns).
10. On a count:
    - Type a number in a row: «احفظ» appears.
    - Click it, or press Enter: the row shows «اتحفظ» and the diff updates.
    - Offline, the row shows «مستني النت».
    - «احفظ الكل» saves every typed row.
    - Approve with unsaved rows does not lose them.
11. `apps/server/test/counts.test.ts` and `offline.test.ts` still pass. Partial saves and approve work as before.
12. The theme toggle switches light and dark at once, survives a reload, and on «تلقائي» follows the system setting.
13. In dark mode these screens stay readable, with text contrast at least 4.5:1 on its surface: dashboard, work order, count, cash drawer, «مصاريف المحل», reports, settings and dialogs. Screenshots are taken in both modes.
14. The print pages (statement, draft statement, job card, receipt) look the same in dark mode as in light mode, on screen and on paper.
15. `دليل_الاستخدام.md` describes all five changes, with a line for each under «آخر التحديثات».
16. `npm run typecheck` (or `tsc -b`) and the server tests pass. `e2e/smoke.js` still counts 32 permission switches.
