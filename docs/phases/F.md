# Phase F: Offline (شغل من غير نت)

## Goal

Keep the shop working when the connection drops, and sync later, without ever doubling money:

- **Inventory offline:** typing and scanning in a stock count, receiving a purchase (and a purchase return), a manual stock adjustment, adding or editing an item.
- **Money offline:** a customer debt payment, a supplier payment, a cash drawer deposit or withdrawal, an expense, a staff entry (advance, debt, deduction, bonus entry), a salary payment, and renaming a user.
- **Idempotent server:** each of these writes carries an id made on the device once per form. The server applies an id once. Sending it again (a double tap, a lost response, a replay) returns the first answer and changes nothing.
- **Clear conflict rules:** the server wins on stock levels. A write that no longer makes sense (the debt is already paid, the count is closed, the stock is gone) is refused with an Arabic reason in the «تغيير مرفوض» list.
- **A visible list of what is waiting:** the sync popover lists every waiting change with what it is (kind, amount or quantity, who, when), not only a count.
- **Proof:** server idempotency tests for every money route, and a Playwright run with `context.setOffline(true)`.

## Where this phase starts (checked 2026-12-06)

- Client: `apps/client/src/data/local.ts` `QUEUEABLE` queues 8 routes only (customers, vehicles, work orders, lines, statements). Anything else offline throws «هذا التغيير يحتاج اتصالًا بالخادم.»
- Server: `apps/server/src/modules/sync.ts` `REPLAYABLE` allows `/work-orders`, `/statements`, `/customers`, `/vehicles`, `/direct-sales`. Anything else is refused as `not_replayable`.
- `/sync/push` claims each mutation id in `sync_mutations`, so the same queue entry never runs twice. Three holes remain:
  1. **A lost response online.** `api.ts` queues a write that failed with status 0. If the server had already committed it, the queued copy gets a fresh mutation id, and the write runs twice. Only an id inside the body can catch this.
  2. **A retry deletes the claim** (`sync.ts:127`), and the write runs again on the next push. A route that committed and then failed (for example `/cash/movements`, whose audit runs outside the insert) would run twice. A route with no body id (cash movements, staff entries, salaries, supplier payments, stock adjust) has nothing to dedupe on.
  3. **Push keeps going after a retry,** so a later write can run before an earlier one (a payment before the customer it belongs to).
- A claim with no stored result (the server died mid-write) answers «retry» forever, so the queue is stuck.
- Several money routes already take an optional body `id` (`/expenses`, `/customers/:id/payments`, `/purchases`, `/purchase-returns`, `/items`). A repeat of that id is a primary-key error, which is a 500. That means «retry» forever, not «already done».
- `docs/phases/D.md` (assumption 11) and `docs/phases/E.md` (assumption 9) say salaries and counts are online only. **This phase changes that** for the writes listed below. Starting, approving and cancelling a count stay online only.

## Assumptions (owner, please correct)

1. **What works offline:**

   | Area | Offline | Online only, and why |
   |---|---|---|
   | Count (الجرد) | typing a counted number, scanning (± or code) | starting, approving and cancelling a count, and removing a line: they need the server's stock at that moment |
   | Receiving | purchase invoice, purchase return | — |
   | Stock | manual adjustment (Admin), add or edit an item | — |
   | Money | customer debt payment, supplier payment, cash deposit or withdrawal, expense, staff entry, salary payment | opening and closing the cash drawer (the expected cash is computed at close); cancelling a salary payment; expense categories; bonuses screen; direct sale (unchanged) |
   | Users | rename (the display name only) | every other user change (role, permissions, password, active) |

2. **One id per form, made when the form opens.** It is reset only after a success. A double tap, a lost response or a second push sends the same id. The server answers the second one with the first answer (HTTP 200), and nothing new is written.
3. **The repeat check runs first.** For each of these routes, the server looks up the body id at the start of the transaction, before any business rule. So a replay of a payment that already went in returns «done». It does not return «المبلغ أكبر من مديونية العميل», «مرتب الشهر ده اتقبض قبل كده» or «الرصيد مش كفاية». An id owned by another user is refused (409 `foreign_id`).
4. **Every replayable write runs in one transaction,** including its audit row. A 5xx then means nothing was saved, so a retry is safe.
5. **Time of the write:** money writes take the server's time when they arrive, as today. A cash movement made offline lands in the drawer that is open when it syncs. Forms that already have a date field (expense, staff entry, salary «تاريخ القبض») keep the date the user picked.
6. **Stock: the server wins.** The device updates its own copy at once (purchase +, return −, adjustment ±, offline issue −, as today). The next pull replaces the device's number with the server's. An offline issue below zero is still accepted and flagged (D-42). A purchase return that needs more than the server has is refused with the server's message.
7. **Counts offline: last write wins for that item.** Offline, typing sends the number. A scan adds 1 to the number this device shows (the last loaded count sheet plus its own waiting scans) and sends the result as a typed number. So two phones counting the same item offline do not add up; the later one wins. Online, scans still add (E assumption 5). The count sheet must have been opened online once on this device. A count that was approved or cancelled meanwhile refuses the change: «الجرد ده اتقفل».
8. **Salary payment offline:** the device sends the net it showed. The server computes the net again from live bonuses, deductions and debts. If it differs, the payment is refused with both numbers («الصافي اتغير: كان X وبقى Y. افتح الشيت تاني»). Online, the same check guards a stale sheet. A second payment for the same month is refused as today («اتقبض قبل كده»), unless it is a repeat of the same id.
9. **Customer payment offline:** checked against the debt when it arrives. If the debt is smaller by then, the payment is refused and the money is not recorded. The device does not split it.
10. **Item edits: the last write wins** for the item's fields (name, price, location, minimum). Stock quantities are never edited through the item form. A new item made offline whose code is taken by then is refused («الكود مستخدم»).
11. **The waiting list:** the sync popover lists every waiting change on this device: what it is (for example «دفعة عميل · 500 ج», «مصروف · 120 ج», «جرد · 4 قطعة»), the time, and the user's name when it is not the person logged in. It shows the first 50 and «و N كمان». **A waiting change cannot be cancelled from the list** in this phase. A wrong one is fixed after sync by the usual reverse flow (a counter entry, a deduction, cancelling the salary payment).
12. **A change the server keeps failing (5xx) twenty times** moves to «تغيير مرفوض» with «الخادم مقدرش يحفظ التغيير ده». The changes after it then go on. A 401 or 429 does not count as a try.
13. **Screens offline show the last data this device loaded** (the cached page), plus the waiting list. Balances, the drawer total and the salary sheet update after sync. A screen never opened online on this device shows the usual offline message.
14. **No new permission.** The server checks every permission again when the queue arrives. A user without the permission gets the usual «مش مسموح» message in the rejected list. The smoke check stays at **32** switches.
15. **No migration.** Every new id is the primary key of a row that already exists in each write (see below).

## Data and API changes

### Ids, all without a migration

| Route | Body field | Stored as | A repeat returns |
|---|---|---|---|
| `POST /cash/movements` | `id` (new, optional) | `cash_movements.id` | `{ id }` |
| `POST /expenses` | `id` (exists) | `expenses.id` | `{ id }` |
| `POST /customers/:id/payments` | `id` (exists) | `payments.id` | `{ id, balancePt }` (balance now) |
| `POST /suppliers/:id/payments` | `id` (new, optional) | the `supplier_ledger.id` of the payment row (`payOut` gets an optional `ledgerId`) | `{ balancePt }` (balance now) |
| `POST /staff/entries` | `id` (new, optional) | `staff_entries.id` | `{ id }` |
| `POST /staff/salaries` | `id` (new, optional), `netPt` (new, optional: the net the screen showed) | `salary_payments.id` | `{ id, netPt }` from the stored row |
| `POST /stock/adjust` | `id` (new, optional) | `stock_movements.id` (`move()` gets an optional `id`) | the first result |
| `POST /purchases`, `POST /purchase-returns` | `id` (exists) | `purchases.id` / the return's id | `{ id, number }` of the stored row |
| `POST /items` | `id` (exists) | `items.id` | `{ id }` |
| `PATCH /items/:id`, `PATCH /users/:id`, `PUT /stock-counts/:id/lines` | none | absolute values: running twice gives the same result | — |

- **One small server helper** (for example `repeatOf(tx, table, id, actorId)` in a shared module): it returns the stored row when the id exists and the same user made it, and throws 409 `foreign_id` when another user did. Each route calls it first in its transaction.
- **A race between two identical requests:** the primary-key insert fails with 23505 for the second one. The route catches it and answers as a repeat (the pattern of `staff.ts:186`).
- `/cash/movements`: wrap the insert and its audit in one transaction.
- `/staff/salaries`: when `netPt` is sent and differs from the computed net, answer 409 `net_changed` with both numbers.

### `/sync/push` (`apps/server/src/modules/sync.ts`)

- `REPLAYABLE` matches `METHOD path` and adds:
  - `PUT /stock-counts/:id/lines` and `POST /stock-counts/:id/scan` (online ± only; the device sends PUT offline)
  - `POST /stock/adjust`, `POST /purchases`, `POST /purchase-returns`, `POST /items`, `PATCH /items/:id`
  - `POST /suppliers/:id/payments`, `POST /cash/movements`, `POST /expenses`, `POST /staff/entries`, `POST /staff/salaries`
  - `PATCH /users/:id`, only when the body has nothing but `displayName` (anything else stays `not_replayable`)
  - `/customers/:id/payments` is already covered by `/customers`.
- **Stop at the first «retry».** Return the rest of the batch as `retry` without claiming or running them. The client keeps them waiting, in order.
- **A stale claim** (no result after 2 minutes):
  - Run it again when the write is safe to repeat: it has a body id, or it is a PUT, PATCH or DELETE.
  - Otherwise refuse it with «مش معروف إذا كان التغيير ده اتسجّل. راجعه على الشاشة قبل ما تعمله تاني.» (only an online ± scan can reach this).

### Client data (`apps/client/src/data`)

- `local.ts` `QUEUEABLE` adds the routes above, with labels: «إدخال جرد», «فاتورة مشتريات», «مرتجع مشتريات», «تسوية رصيد», «صنف جديد», «تعديل صنف», «دفعة عميل», «دفعة مورد», «حركة خزنة», «مصروف», «حركة موظف», «قبض مرتب», «تغيير اسم مستخدم».
- `localWrite` keeps the body id, applies what the device's copy holds, and returns `{ id, queued: true }` plus what the screen reads:
  - items and variants: purchase +, return −, adjustment ±
  - user display name
  - the cached count sheet (`cache:/stock-counts/:id`): the counted number
  - `POST /stock-counts/:id/scan` offline: resolve the code from the device's items (barcode first, then code). An item with several grades asks for the grade, as online does. Then queue a `PUT .../lines` with the new number.
- `api.ts` `queue()`: when the outbox already holds the same method, path and body id, return the local answer and do not queue it again.
- `Mutation` gets `tries` (5xx count, for assumption 12) and keeps `label`. The waiting list builds its detail line from the body (`amountPt`, `qtyMilli`, `countedQtyMilli`, `displayName`).
- `sync.ts` `flush()`: a results array shorter than the batch leaves the rest waiting. On `retry`, count a try; at 20, move the change to the failures with the assumption 12 message.

## Screens

- **Sync popover (`shell/Shell.tsx`):** under the status text, «مستني يترفع» with one row per waiting change: label, detail, time, and the user's name when it is another user. The rejected list stays as it is («تم» dismisses). The offline text lists the new areas. On a phone it is the same popover, full width.
- **Forms that get a form id** (made when the dialog or form opens, reset after a success; online too):
  - `CashDrawer.tsx`: expense, deposit and withdrawal
  - `Customers.tsx`: debt payment
  - `Suppliers.tsx`: supplier payment, purchase, return
  - `StaffEntry.tsx`
  - `Salaries.tsx` (pay, plus `netPt`)
  - `Items.tsx`: new item, adjustment
  - `CountDetail.tsx`: typed number and scan
  - `Settings.tsx`: rename
- **A queued answer** shows the warn toast «اتحفظ على الجهاز، وهيترفع أول ما النت يرجع.» The screen does not claim the balance changed.
- **Online-only buttons offline** (open or close the drawer, start, approve or cancel a count, cancel a salary payment) keep today's message «هذا التغيير يحتاج اتصالًا بالخادم.»
- **No new screen.** Follow `DESIGN.md` for the popover rows (the existing `.alerts` list).

## Permissions

No change. The server checks every permission again when the queue is replayed. The smoke switch count stays **32**.

## Acceptance checks

1. `POST /cash/movements`, `/expenses`, `/customers/:id/payments`, `/suppliers/:id/payments`, `/staff/entries`, `/staff/salaries`, `/stock/adjust`, `/purchases`, `/purchase-returns` and `/items`, each sent twice directly with the same body `id`, write exactly one row each. That covers the cash movement, payment, ledger, stock movement and audit rows. Both answers are 2xx with the same id.
2. The same body `id` under two different mutation ids through `/sync/push` writes one row. The second result is `ok`.
3. A replay after the state changed returns the first answer, not a refusal: a customer payment after the debt reached 0, a salary after the month is paid, a purchase return after the stock fell.
4. A body id that another user made is refused with 409 `foreign_id`.
5. Two identical requests sent at the same time write one row, and neither answers 500.
6. A push whose 2nd of 3 mutations answers `retry` does not run the 3rd. A later push runs both, in order.
7. A stale claim (no result, older than 2 minutes) with a body id runs again and writes nothing new. A stale online ± scan is refused with the Arabic message.
8. `PATCH /users/:id` with only `displayName` replays. With `role` or `permissions` it is `not_replayable`.
9. Conflicts are refused with Arabic messages:
   - a count line for an approved or cancelled count
   - a customer payment above the debt
   - a salary whose net changed (`net_changed`, both numbers)
   - a new item whose code is taken
10. After a replayed purchase, return or adjustment, `/sync/pull` gives the server's stock level, and the device shows it after the pull.
11. Offline in the browser (Playwright `context.setOffline(true)`), as `ahmed`:
    - add an expense (double-clicking save), a cash withdrawal, a customer debt payment, a stock adjustment, and a typed count number plus 2 scans
    - rename a user
    - the popover lists each one with its amount or quantity
    - back online, the list empties
    - the API then shows exactly one expense, one cash movement per write, one payment and the count number
    - the renamed user is renamed back
12. A response lost after commit is caught. In Playwright, `page.route` lets the request reach the server, then aborts the response: `await route.fetch(); await route.abort()`. The expense is queued. Back online, there is exactly one expense row and one cash movement.
13. An engineer offline cannot see the money forms. A queued write the user may not make is refused at replay with the permission message.
14. `npx vitest run` passes in `apps/server`. `npx tsc --noEmit -p apps/client` is clean. `e2e/smoke.js` still counts 32 switches.
15. `دليل_الاستخدام.md` «لو النت فصل» lists what works offline, what does not, the waiting list and the conflict rules. «آخر التحديثات» has a line for this phase.
