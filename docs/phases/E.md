# Phase E: Stock counts (الجرد)

## Goal

Make a stock count fast, clear and safe, on a PC or a phone:

- **Start a count by scope:** the whole store, one category (مجموعة), one shelf (مكان التخزين), or a free list of items.
- **Count by scanning or by typing.** Inputs are big and work with one hand on a phone. Each scan adds one piece. Typing replaces the number.
- **See expected, counted and difference live** for every line, plus a summary strip.
- **Save partially and continue.** Every scan and every typed number is saved on the server at once. Open counts are easy to find and resume from the list.
- **Approve** (`stockCount.approve`) posts the differences as `count` movements, once.
- **Print or export the count sheet:** A4 (with numbers, or blank for paper counting) and Excel (CSV).

## Status: where this phase starts

The first pass of this phase is **already built in the working tree (not committed yet)**. It covers scopes (migration `0014_count_scope`), scan and type, ± by delta, grade buttons, zeroing uncounted items, the double-post guard, print, CSV, the guide and the smoke edit. Checked on 2026-12-06:

- `npx vitest run test/counts.test.ts`: 8 of 8 pass.
- `npx tsc --noEmit -p apps/client`: clean.
- `/health` is ok and 0014 is applied (scope labels render on the demo).
- `e2e/smoke.js`: only the «فيها فرق» strip assertion changed. The switch count is still 32.
- `drizzle/0008_count_lines_unique.sql` is an empty file. It was committed long ago (c91364b) and is in the journal. **Leave it alone**; no unit touches it.

This **refactor pass** fixes what the screenshots of that build showed (desktop and phone, `.wf/gauntlet/ours/e-*.png`, `.wf/gauntlet/phone/e-*.png`):

1. **The list is a wall.** It shows the last 100 counts with no filter. Open counts are mixed with dozens of closed ones. On a phone it is 100 tall cards (a 42,000 px page). Nothing on the list says how far an open count got, so "continue a count" means hunting for it.
2. **Two inputs for one job.** The detail screen has the big scan bar, and under it a second panel, «أو دوّر بالاسم واكتب العدد», with another search box. Users must pick the right box. A 404 from the scan bar already falls back to a name search, so the two can be one.
3. **The scan bar sits below the summary strip.** On a phone, the strip takes about 450 px before the first input (four tall cells, 2 by 2).
4. **A scan gives weak feedback.** Success only changes the «آخر صنف اتعدّ» card. A failed scan is a toast that is easy to miss when the user is looking at the shelf.
5. **A closed count does not say who approved it or when,** and the header does not say who started it.
6. **An all-store or category count has no way to walk shelf by shelf,** except by typing the shelf name into the filter box.
7. `Counts.tsx` is one 373-line file. The detail screen is about 250 lines in one component.

**References:** the target is Shopify POS stocktakes and Lightspeed Retail inventory counts:
- one search-or-scan field.
- counted against expected, live.
- a "missed" or uncounted list.
- review the differences before approving.
- resume an unfinished count from the list.

No real screenshots of either product were taken. Both are behind sign-in, and their public help pages were not fetched in this planning pass. The design uses their documented flows. The units do not spend time fetching them.

## Assumptions (owner, please correct)

Assumptions 1 to 13 from the first pass still hold (see «First pass: assumptions» below). This pass adds:

14. **The list opens on «مفتوح» (open counts)** when at least one count is open, and on «الكل» otherwise. A Segmented control switches between مفتوح / اتقفل / الكل, each with its count. The 100-row cap stays.
15. **Progress on the list:** an open scoped count shows «اتعدّ X من Y» with a thin bar. Y is the live number of items in scope. X is the counted lines that are in scope, so out-of-scope scans do not push it past 100%. Free counts show only X. Approved counts show who approved them. Cancelled counts show only «اتلغى»: cancel records no actor, and this pass adds no column for it.
16. **One field for scan and search.** Enter sends the text to `/scan` as today. While the user types (two characters or more, after a 300 ms pause), matching items appear under the field, each with an «العدد» box, as the second panel does today. A scanner types the whole code and presses Enter within that pause, so it never sees the list. The second panel is removed.
17. **The scan field comes first** on open counts, right under the header. Only the input row is sticky (as `.cnt-scan` is today). The results, grade buttons and last-scanned card scroll with the page, and the results list has a max height with its own scroll. The summary strip moves under it. On a phone, the strip is one compact row of small cells (no 2 by 2 tall cards).
18. **Scan feedback:**
    - Success: a short vibration (as today), and the last-scanned card flashes yellow for a moment. A polite live region also announces «اتعدّ <name>: <n>».
    - Failure (not found, the count got closed, or no connection): a longer vibration (`[80, 60, 80]`), and the field shows a red outline with the message under it until the next keystroke. The toast is no longer used for scan errors. This replaces the error toast that assumption 9 mentions for scans; nothing is queued offline, as before.
    - The field is cleared only after a successful scan. On a failure, the text goes back into the field, and the live name results for it show under the field. This replaces today's move of the text into the second panel on a 404.
    - Sounds are not added, because the shop floor is loud and a phone's sound is often off.
19. **Shelf picker in the lines toolbar** for `all` and `category` counts: a Select «الرف» built from the locations in this count's lines (plus «من غير مكان»). It narrows the table, together with the tabs and the filter. A shelf count does not show it.
20. **The approve dialog lets the approver review before approving.** It lists up to 5 lines with the largest difference value (or the largest difference quantity, for anyone without `cost.view`). It also has a «راجع كل الفروق» button, which closes the dialog and switches the table to «فيها فرق». Shopify and Lightspeed both put this review step before the adjustment.
21. **A closed count's header** shows «بدأه <name> · <date>», and for an approved count «اعتمده <name> · <date>». The server returns the names. There is no new column: the approver id is already stored, and `cancel` sets nothing new. A cancelled count shows only who started it.
22. **No change to the counting rules,** the approve transaction, the permissions or the smoke switch count (32).


## Refactor pass: data and API changes

There is no migration. These are read-only additions in `apps/server/src/modules/counts.ts`:

- **`GET /stock-counts`** also returns, per row:
  - `scopeTotal: number | null` and `scopeCounted: number | null`. Both are filled only for **open, non-free** counts, and null otherwise.
    - `scopeTotal` is the length of `scopeVariants(db, count)`.
    - `scopeCounted` is the number of this count's lines whose variant is in that set.
    - It is computed in the handler for the open scoped rows only, which is a handful.
    - Add this code comment: `shortcut: one scope query per open count, fine for a few open counts; move to one SQL if dozens stay open`.
  - `closedBy: string | null`, the display name of `approvedBy` (null for open and cancelled counts).
- **`GET /stock-counts/:id`** also returns `createdByName` and `approvedByName` (display names, null when absent). Use a left join on `users` twice (aliased), or two small lookups.
- Nothing else changes. Scan, PUT, DELETE, approve and cancel are untouched.

## Refactor pass: screens

Follow DESIGN.md and reuse the same `@jc/ui` pieces as the first pass (`PageHead`, `Panel`, `Segmented`, `Select`, `Input size="lg"`, `Badge`, `Money`, `Dialog`, `Switch`, `SearchTools`, `useApi`, `useAction`).

**Files:**
- `apps/client/src/screens/Counts.tsx` keeps the list, the start dialog, the types, `STATUS`, `scopeText` and `countReport`. `Prints.tsx` still imports `countReport`, `scopeText` and `Count` from it.
- The detail screen moves to a new `apps/client/src/screens/CountDetail.tsx`. Split it into small components in that file:
  - `ScanBox`: the field, the results under it, the grade buttons and the last-scanned card.
  - `CountStrip`
  - `CountLines`: the toolbar and the table.
  - `ApproveDialog`
- `App.tsx` imports `StockCountDetail` from the new file.
- **Code you move keeps its comments and its logic:**
  - `bump` sends a delta, never a computed number.
  - `saveRow` keeps its dedupe.
  - Enter picks the next row before saving.
  - `pick_grade` and the 404 fallback stay.

**List (`/stock-counts`):**
- A Segmented filter (assumption 14) above the table, done client-side on the 100 rows.
- Columns: الجرد, النطاق, الحالة, التقدّم, بدأه, التاريخ.
  - التقدّم shows «X من Y» with a thin bar for open scoped counts, X for free counts, and «اعتمده <name>» for approved counts. Use the `.cnt-bar` style.
- The open rows' name cell links to the detail page as today (the row stays clickable and keyboard-reachable).
- Phone: rows stay `.table-wrap` cards, but compact: the name and status on one line, then scope and progress. The page with the default «مفتوح» filter is short.
- Empty state for «مفتوح» with no open counts: «مفيش جرد مفتوح. ابدأ جرد جديد.».

**Detail (`/stock-counts/:id`):**
- **Header:** as now, plus the names from assumption 21 in the sub-line.
- **ScanBox** (open counts only; the first block under the header; only its input row is sticky):
  - One `Input size="lg"`. Keep `aria-label` «بحث عن صنف للجرد», because smoke fills it with a name and waits for `عدد ${name}`. Keep the placeholder «امسح الباركود أو اكتب الكود أو الاسم», `inputMode="search"`, `enterKeyHint="go"`, autoFocus on fine pointers, and the camera button.
  - Results list: tracked items only, up to 8 items. Each grade gets a row: name · grade · shelf, then a `size="sm" num` input labelled `عدد ${nameAr}`. Enter saves through PUT, as today, then clears and returns the focus to the scan field.
  - Below that is one result area: grade buttons (on `pick_grade`), or the last-scanned card with its big number and − / +, or the hint line.
  - The error line sits under the field (assumption 18). Use the class `.cnt-scan--bad` for the red outline.
- **CountStrip:** the same figures as today. On ≤760px it is one row of 3 or 4 small cells: value 1.25rem, label `--fs-xs`, no notes, and the progress bar under the row.
- **CountLines:**
  - The toolbar holds the tabs, the shelf Select (assumption 19, only for `all` and `category`) and the filter.
  - Everything else is as today: the counted input, «مش موجود», the remove icon, 200 rows per page, and the phone cards.
- **ApproveDialog:** as today, plus the top-5 review list (name, في السيستم → المعدود, الفرق, and the value for admins) and «راجع كل الفروق» (assumption 20).
- **Accessible names smoke relies on (do not rename):** «جرد جديد», «اسم الجرد», «ابدأ الجرد», «بحث عن صنف للجرد», `عدد ${name}`, `المعدود من ${name}`, the `.strip__cell` with «فيها فرق» and its `.strip__value`, «اعتماد الفروق», and «اعتماد» (the dialog button). The list rows keep `tr.is-clickable`.

## Permissions

There is no new key:
- `stockCount.enter` (both roles) covers the list, start, count, print and Excel.
- `stockCount.approve` (Admin) covers approve and cancel.
- `cost.view` gates every value, on the server.

`e2e/smoke.js` stays at **32** switches.

## First pass: checked facts and assumptions (still true)

### Checked facts (not bugs)

1. **Sales and receipts during a count are already handled correctly.** A line stores the system quantity at the moment it was counted (`systemQtyMilli`). Approve posts `counted − snapshot` on top of the **current** level. So anything sold or received after that line was counted stays in the stock:
   - counted 10, snapshot 10, then 1 sold: approve posts 0, level 9. This case is already tested.
   - counted 4, snapshot 5, then 3 received: approve posts −1, level 5 + 3 − 1 = 7 (4 on the shelf + the 3 that came in). This phase adds a test for it.
   - Approve keeps this rule. It does **not** switch to a live-stock difference.
2. **Live updates between devices already exist.** Every successful write announces itself on `/sync/events` (`modules/sync.ts`, `announce`). Each client pulls and calls `invalidateAll()`, and every `useApi` on screen reloads. Count lines bump `server_seq` through `base()`. No polling is added. An acceptance check proves it with two sessions.

### First pass: assumptions

1. **Four ways to start:**
   - كل المخزن (`all`).
   - مجموعة (`category`, one item category).
   - رف / مكان (`location`, one value of `items.location`).
   - أصناف بعينها (`free`). This is the old behaviour, and every existing count becomes `free`.
   - A scope includes every **active variant** of every **non-archived, stock-tracked** item that matches. Services (`trackStock = false`) are never in a count.
2. **The scope is live, not frozen.** The list of "items in this count" is computed when the screen opens. An item added to that shelf or category during the count shows up in it. Nothing is copied into the count when it starts. Only counted items have a line.
3. **Scanning an item outside the scope is allowed.** It is added as a line with the badge «مش من نطاق الجرد», because the item really is on that shelf. The approver sees it and can remove it.
4. **Uncounted items:**
   - In a scoped count, an item nobody counted is **left as is** by default when the count is approved. Its stock does not change.
   - The approve dialog has a switch, «اللي متعدّش اعتبره صفر» (off by default). It shows how many items that is, and their value for admins. When it is on, those items are set to 0, with a line saved for each so the count record is complete.
   - Each uncounted row also has a «مش موجود» button, which types 0 for that one item.
   - The guide warns: check the shelf and the back store before zeroing.
5. **Scans add, typing replaces, the last write wins.** Two people typing the same item: the later number stays. Two people scanning the same item: both scans count.
6. **Overlapping counts and manual adjustments are not posted twice.** On approve, a counted line is **skipped** when its variant got a `count` movement from another count, or an `adjustment` movement, after that line was last counted. An uncounted item to be zeroed is skipped when it got one of those after this count was opened. The approve result reports how many were skipped, and the toast names the reason. Without this, a shelf count and a category count that share an item would both post the same shortage.
7. **The count is not blind on screen.** Engineers already see stock through `item.view`, so the expected quantity stays visible. The **paper** sheet has a «من غير رصيد السيستم» option that hides the expected and difference columns, for honest hand counting.
8. **Costs:** the value of a difference is shown only to `cost.view` (Admin), as today. The server leaves `diffValuePt` out for anyone else, and the print and CSV follow what the server sent.
9. **Online only.** Counts are not in `/sync/pull`. With no connection, a scan shows the usual error toast and nothing is queued.
10. **No new permission.** `stockCount.enter` (both roles) starts, counts, prints and exports. `stockCount.approve` (Admin) approves and cancels. The smoke check stays at **32** switches.
11. **The list of counts stays capped at the last 100.** There is no pagination; older counts remain in the activity log and on each item card.
12. **Big lists:** an all-store count may hold a few thousand items. The detail screen renders at most 200 rows of the current tab, with «اعرض 200 كمان». The search box and the tabs narrow it.
13. **The name is still required,** but the start dialog fills it in from the scope (for example «جرد رف A 2026/12/03»), and the user can change it.

## First pass: data, API and screens (built, for reference)

### Data and API changes

#### Migration `0014_count_scope`

Edit `apps/server/src/db/schema.ts`, then run `npx drizzle-kit generate --name count_scope` in `apps/server` (this writes the SQL, `meta/0014_snapshot.json` and the journal entry). Then touch `apps/server/src/main.ts` and wait for `http://localhost:8787/health`. The SQL must run under PGlite.

- `stock_counts.scope` text not null default `'free'`, one of `free | all | category | location`. Existing rows become `free`.
- `stock_counts.scope_value` text, null for `free` and `all`. It holds the category id (uuid as text) or the location name.

#### Server: `apps/server/src/modules/counts.ts`

- **One scope helper**, `scopeVariants(db, count)`. It returns the in-scope variant ids with item fields and the live level, built from `items` + `itemVariants` + `stockLevels`:
  - `trackStock`, `items.archivedAt is null`, and `itemVariants.active`.
  - Plus `items.categoryId = scope_value` or `items.location = scope_value`.
  - It is used by GET and by approve.
- **`POST /stock-counts`**: body `{ note, scope = "free", scopeValue? }`.
  - `category` requires an existing, non-archived category id. Otherwise 422 «اختار المجموعة.».
  - `location` requires a non-empty name. Otherwise 422 «اختار الرف.».
  - `all` and `free` ignore `scopeValue`.
  - The audit `stock_count.open` carries the scope.
- **`GET /stock-counts`**: also returns `scope`, plus `scopeLabel`, which is the category name, the location, «كل المخزن» or null.
- **`GET /stock-counts/:id`**: also returns `scope`, `scopeValue` and `scopeLabel`. Each line gains:
  - `inScope` (boolean; always true for `free`).
  - `barcode`.
  - While the count is **open** and scoped, the in-scope variants with no line are appended as uncounted rows: `countedQtyMilli: null`, `diffMilli: null`, `systemQtyMilli` = the live level, and `stockValuePt` = live qty × avg cost (only with `cost.view`), for the zero preview.
  - Closed counts show only their saved lines.
  - The order stays location, then code.
- **`POST /stock-counts/:id/scan`** accepts `{ code }` (as today) **or** `{ variantId, delta: 1 | -1 }`. Both go through `setLine` with `(prev) => prev + delta`, which is atomic under the line lock. A `delta: -1` at 0 gives 422 `bad_qty`. The UI's − and + buttons and the grade buttons use this. They never PUT a number computed on the client, so quick taps and scans from another device are never lost.
- **`setLine` race fixes:**
  - The status check moves **inside** the transaction: select the header `FOR SHARE`, 404 if missing, 409 `count_closed` if not open.
  - Then `insert ... onConflictDoNothing()` a placeholder line (counted 0, system = level), then `select ... FOR UPDATE` the line, then apply `counted(prev)` and update counted, system and `updatedAt`. This is the same pattern as `lockLevel`.
  - `bad_qty` still rolls the whole transaction back, so no placeholder is left behind.
  - `DELETE /:id/lines/:variantId` does its header `FOR SHARE` check in the same transaction as the delete.
  - Approve already takes the header `FOR UPDATE`, so a scan and an approve can no longer interleave.
- **`POST /stock-counts/:id/approve`**: body `{ zeroUncounted?: boolean }` (default false; an empty body still works). In the existing transaction, after the header lock:
  1. If `zeroUncounted` and the scope is not `free`: for each in-scope variant with no line, `lockLevel` it, then insert a line (counted 0, system = the locked level).
  2. For every line with `diff != 0`: skip it (count it in `skipped`) when a `stock_movements` row exists for that variant with `kind in ('count','adjustment')`, `ref_id` distinct from this count, and `server_seq` > the line's `server_seq`. Both numbers come from `change_seq`, and a line's seq rises on every update, so the comparison is exact (no clock). Otherwise post the move as today.
  - Step 1 runs the same guard **before** it inserts a zero line: an uncounted variant is skipped (no line, no move) when such a movement has `created_at` > the count's `created_at`. Both of those come from the DB clock.
  3. Return `{ lines, posted, zeroed, skipped }`. The audit `stock_count.approve` gets the same object.
- `GET /items` is unchanged. The start dialog uses `/item-categories` and `/items/locations` (both `item.view`, both roles).

#### Client data

The CSV and the print are built client-side from `GET /stock-counts/:id`. There is no new server endpoint for them.

### Screens

Follow DESIGN.md:
- square corners and hairlines.
- one yellow primary per screen.
- Segmented control for the tabs and the scope.
- today-strip figures in Barlow.
- `.table-wrap` for tables.
- stack at 1100px, phone layout at 760px.

Reuse `PageHead`, `PageState`, `Panel`, `Dialog`, `Field`, `Input` (`size="lg"`, `num`), `Select`, `Segmented`, `Switch`, `Badge`, `Money`, `EmptyState`, `IconButton`, `SearchTools`, `useApi`, `useAction`, `api`, `toMilli`, `downloadCsv`, `ReportTable`, `DocHeader`.

- **الجرد (list, `/stock-counts`)**:
  - Columns: name, scope label («كل المخزن», «مجموعة: زيوت», «رف: A3», «أصناف بعينها»), status, counted items, who, date.
  - The primary «جرد جديد» opens the start dialog:
    - a Segmented scope control (كل المخزن / مجموعة / رف / أصناف بعينها).
    - a Select for the category or the shelf, shown only for those scopes.
    - the name, prefilled from the scope and the date.
    - the button «ابدأ الجرد».
- **Detail (`/stock-counts/:id`)**:
  - **Header:**
    - name, status badge, scope label, started date.
    - actions: «طباعة» and «Excel» (secondary, for everyone with enter), then, for the approver, «إلغاء الجرد» and the yellow «اعتماد الفروق».
  - **Summary strip** (today-strip cells):
    - «اتعدّ X من Y», with a thin progress bar on scoped counts; free counts show just X.
    - «لسه» (uncounted).
    - «فيها فرق N» (sub-line: ناقص a · زيادة b).
    - «قيمة الفرق» (admin only: net, with shortage and surplus under it).
    - The numbers update after every scan.
  - **Scan bar** (open counts only; sticky under the header on phone):
    - one big input (`size="lg"`, `inputMode="search"`, `enterKeyHint="go"`, autoFocus on desktop) with the camera button from `SearchTools`.
    - Enter sends the text to `/scan`.
    - On `pick_grade` (409), show the item's grades as big buttons instead of a toast. Look them up with `/items?q=<code>` and keep the exact code match. Tapping one calls `/scan` with `{ variantId, delta: 1 }`.
    - On 404, with 2 or more characters, show the item-name search results (as today) with a qty input each, so the user can type a count.
    - Keep the focus in the scan input after every scan. Vibrate briefly on phones (`navigator.vibrate?.(30)`) when a scan succeeds.
  - **Last scanned card:**
    - item name, code, grade, location, expected.
    - a big counted figure with − and + buttons (`/scan` with `delta: -1` / `1`; − is disabled at 0).
    - It stays until the next scan.
  - **Lines:**
    - Segmented tabs: الكل / لسه (scoped only) / فيها فرق / مطابق, each with its count, and a filter box (name, code or barcode).
    - Columns: المكان, الصنف (name link, code, grade, out-of-scope badge), في السيستم, المعدود, الفرق, قيمة الفرق (admin), and actions.
    - The counted cell is a numeric input on open counts. Enter or blur saves (PUT), then Enter moves the focus to the next row's input.
    - An uncounted row shows an empty input, «—» as the difference, and a «مش موجود» ghost button (PUT 0).
    - Counted rows keep the remove icon.
    - Diff colours stay: red is short, green is over.
    - At most 200 rows, then «اعرض 200 كمان».
  - **Phone (≤760px):** each line is a two-row card instead of a wide table:
    - top row: name, code, location.
    - bottom row: expected | a big counted input | diff.
    - no horizontal page scroll, with 44px touch targets.
  - **Approve dialog:**
    - the number of items whose stock will change and their value (admin).
    - on scoped counts, the switch «اللي متعدّش اعتبره صفر (N صنف)», with the value and the warning «اتأكد إنهم مش موجودين فعلًا».
    - the irreversibility note.
    - The success toast reads «اتعدّل رصيد X صنف». It adds «، واتصفّر Y» and «، و Z اتسابوا علشان اتعدّوا في جرد تاني أو اتعملهم تسوية بعد ما اتعدّوا هنا» when those are non-zero.
- **Print (`/print/stock-count/:id`, new bare route; the server's `stockCount.enter` still guards the data):**
  - A4 portrait, `DocHeader` titled «ورقة جرد», with the count's name, scope and date.
  - A `ReportTable` with: المكان, الكود, الصنف, الجودة, في السيستم, المعدود, الفرق, plus قيمة الفرق when present.
  - Uncounted rows print an empty boxed cell under المعدود for handwriting.
  - `?blind=1` drops the في السيستم, الفرق and قيمة الفرق columns. The «طباعة» button opens a small choice: «ورقة بالأرقام» / «ورقة للعدّ على الورق (من غير رصيد السيستم)».
- **Excel:** `downloadCsv` with a `ReportData` built from the lines, using the same columns as the print. Qty columns use `type: "qty"`, and the value column uses `type: "money"`. The file is named after the count's name and date.
- **ActivityLog.tsx:** no new actions. Check that `stock_count.approve` still renders its detail with the new keys.

## Acceptance checks (this pass)

1. Server test (new case in `apps/server/test/counts.test.ts`):
   - Open a shelf count with 3 in-scope items. Count one, and scan one item from another shelf.
   - `GET /stock-counts` gives that row `scopeTotal: 3, scopeCounted: 1`. A free count's row has both null.
   - After approve, the row has `scopeTotal: null` and `closedBy` = the admin's display name.
   - `GET /stock-counts/:id` returns `createdByName`, and `approvedByName` after approve (null before).
2. All 8 existing count tests still pass, unchanged. `npx vitest run` passes in `apps/server` and `packages/core`.
3. `npx tsc --noEmit -p apps/client` is clean.
4. `StockCountDetail` lives in `apps/client/src/screens/CountDetail.tsx`, and `App.tsx` imports it from there. `Counts.tsx` no longer has the detail code. `Prints.tsx` still compiles against `Counts.tsx`.
5. **List, as `ahmed`, desktop and `PHONE=1`:**
   - With an open count, it opens on «مفتوح» and shows only open counts. The Segmented shows the counts for مفتوح / اتقفل / الكل.
   - An open shelf count shows «اتعدّ X من Y» with a bar.
   - An approved count (under «الكل») shows «اعتمده أحمد الطنطاوي».
   - The phone page height with the «مفتوح» filter is under 2,500 px.
6. **Detail, open shelf count:**
   - The scan field is the first block under the header, and there is no second search panel.
   - Typing a name (without Enter) lists matching items with `عدد ${name}` inputs within about 1 second.
   - Typing a barcode and pressing Enter adds 1 and flashes the last-scanned card.
   - A made-up code like `ZZZ999` + Enter shows the red outline and the message under the field, with no toast. `ZZZ999` stays in the field. A successful scan clears the field.
   - On a phone, the scan field is visible in the first screen without scrolling, and the strip is one row.
7. **Shelf picker:** in an all-store count, choosing a shelf in «الرف» shows only that shelf's rows, and the tab counts are unchanged. A shelf count has no «الرف» select.
8. **Approve dialog:** with differences, it lists up to 5 rows, largest value first. «راجع كل الفروق» closes it and selects the «فيها فرق» tab. Approve still works and gives the same toast as before.
9. **Closed count header:** an approved count shows «بدأه …» and «اعتمده …» with dates.
10. **Unchanged behaviour (regression):**
    - ± still sends `{ variantId, delta }`, and three fast taps on + add 3.
    - Typing a number in a row and pressing Enter saves it and moves the focus to the next row.
    - «مش موجود» saves 0.
    - Grade buttons appear for a code with two grades.
    - Print (with numbers and blind) and Excel work as before.
    - `mahmoud` sees no «اعتماد الفروق», no «إلغاء الجرد» and no value column.
11. **Live:** two sessions on the same open count (`ahmed` and `mahmoud`). A scan on one shows on the other within about 5 seconds.
12. `node e2e/smoke.js` passes, with 32 switches. The count flow still works through «بحث عن صنف للجرد» and `عدد ${name}`.
13. **Phone:**
    - No horizontal scroll on `/stock-counts` or on the detail page.
    - The scan field and the counted inputs are at least 44 px tall.
    - No "NaN" or "undefined" anywhere, and one yellow button per screen.
14. `دليل_الاستخدام.md`:
    - The الجرد steps describe the list filter and progress, and the single scan-or-search field (the old step 3, «أو دوّر واكتب العدد», is merged into step 2).
    - They also describe the shelf picker, the review list in the approve dialog, and who started or approved a count.
    - A line dated 2026/12/06 is added under «آخر التحديثات». The 2026/12/03 entries stay.
