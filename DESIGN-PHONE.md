# Design System: Jeep City on the phone

The phone layout of the same app: the Capacitor Android and iPhone apps and the installable web app, at a screen width of 760px or less. DESIGN.md (Paper theme) stays the identity: black, white work surface, yellow `#F5C518` as a fill only, Cairo and Barlow, square corners with one 45° cut. This file adds only what a touch screen needs. Tablet (761-1100px) and desktop do not change.

**North star: the counter tool in one hand.** The engineer holds the phone in one hand, often outdoors, between cars. Navigation sits at the bottom within thumb reach. The one yellow action floats above it. Floating chrome is frosted glass so the page stays in view under it. Everything a finger hits is at least 48px.

## Where it lives

- `apps/client/src/phone/index.css` is imported once from `main.tsx`, after `app.css` and `print/print.css`. It only `@import`s `foundation.css` (this file's tokens and the shell), `reception.css` and `backoffice.css` (the two screen units).
- Every rule sits inside `@media screen and (max-width: 760px) { ... }`. `@supports` and `@media (prefers-*)` blocks nest inside that block. "screen" keeps every A4 print and the 80mm receipt unchanged, including a print started from a phone.
- Phone files override `app.css` from later in the cascade. Use the same selector as the rule you override (equal specificity, later order wins). Do not move or delete `app.css` rules, and do not add `!important` unless the rule you override has it.
- JSX changes are allowed only if desktop renders the same. Example: an element hidden above 760px. Logic, API calls, permissions and labels do not change.

## Tokens

Set on `:root` inside the phone query (`foundation.css`). Use the token, not the number.

### Touch and size

| Token | Value | Use |
|---|---|---|
| `--touch` | `48px` | minimum width and height of every tappable control |
| `--control-h` | `48px` (desktop 44px) | `.btn`, `.input`, `.select`, `.menu__btn` |
| `--control-h-sm` | `48px` (desktop 34px) | `.btn--sm`, `.input--sm`, `.seg--sm`: small is a desktop density, not a phone one |
| `--appbar-h` | `56px` | top app bar, plus `env(safe-area-inset-top)` |
| `--tabbar-h` | `64px` | bottom tab bar, plus `env(safe-area-inset-bottom)` |
| `--fab-h` | `56px` | the floating yellow action |

`.btn--lg` stays 52px. Inputs keep a 16px font, so Android and iOS never zoom into a field.

### Glass materials

Glass is used only on floating chrome: the top bar, the sub-tabs, the tab bar, the sheet head and the top-sheet title. Each glass surface has a solid fallback.

| Token | Light | Dark | Solid fallback |
|---|---|---|---|
| `--glass-bar` (paper) | `rgb(255 255 255 / 0.88)` | `rgb(26 25 21 / 0.88)` | `var(--surface)` (#FFFFFF / #1A1915) |
| `--glass-nav` (Brand Black) | `rgb(11 11 11 / 0.9)` | same | `var(--jc-black)` #0B0B0B |
| `--glass-blur` | `blur(20px) saturate(160%)` | same | `none` |

- Each glass rule sets both `-webkit-backdrop-filter` and `backdrop-filter`.
- The solid fallback applies in three cases:
  - under `@supports not (backdrop-filter: blur(1px))`
  - under `@media (prefers-reduced-transparency: reduce)`
  - under `@media (prefers-contrast: more)`
- Some Windows machines report reduced transparency from the OS ("Transparency effects" off), so the solid bars are a normal state, not an error.
- Alpha is 0.85 or more, so text on glass passes AA over any content, from pure white to pure black.
- **Never blur** lists, cards, table rows, panels, the sheet body or any scrolling container. Low-end Android WebViews stutter when they blur while scrolling.
- The sheet backdrop is the existing scrim (`--scrim`) with no blur.

### Spacing

The DESIGN.md 4px scale applies (`--s-1` 4px to `--s-8` 64px).

| Where | Value |
|---|---|
| Page side padding | 16px, or the side safe-area inset when larger |
| Page top padding | 16px |
| Page bottom padding | `--tabbar-h` + `env(safe-area-inset-bottom)` + 96px. It clears the floating action (56px + 16px) with 24px to spare. |
| Between stacked panels | 16px |
| Inside a card | 14px 16px |
| Sheet head | 22px 16px 12px. The extra 10px on top holds the handle. |
| Sheet body | 16px |
| Sheet foot | 12px 16px, plus `env(safe-area-inset-bottom)` at the bottom |
| Gap between buttons in a row | 8px |

### Type scale (phone)

| Role | Size / weight / line height |
|---|---|
| App bar title | Cairo 800, 1.125rem (18px), 1 line, ellipsis |
| Page title (h1) | Cairo 800, 1.35rem (21.6px), 1.3 |
| Sheet title | Cairo 700, 1.125rem (18px) |
| Card title (first cell) | Cairo 600-700, 1rem |
| Body, inputs | Cairo 400, 16px, 1.6 |
| Card field label | Cairo 600, 0.74rem, 1.3, `--text-muted` |
| Tab bar label | Cairo 600, 0.68rem (11px); 700 when active |
| Sub-tab | Cairo 600, 0.94rem; 700 when active |
| Figures | Barlow tabular, as on desktop |

### Elevation

| Layer | z-index | Shadow |
|---|---|---|
| Page content, cards | auto | none (flat, hairlines) |
| Sub-tabs (sticky) | 19 | none, 1px `--line` bottom |
| Top app bar (sticky) | 20 | none, 1px `--line` bottom |
| Floating action | 35, inside the page | `0 10px 28px -8px rgb(11 11 11 / 0.35), 0 2px 6px rgb(11 11 11 / 0.12)` |
| Tab bar (fixed) | 40 | none, 1px `--rail-line` top |
| Top-bar sheets (`.topbar .pop`) | inside the top bar | `--shadow-dialog` |
| Bottom sheets (`<dialog>`) | top layer | `0 -12px 32px -12px rgb(11 11 11 / 0.35)` over `--scrim` |
| Toasts | 100 | `--shadow-pop` |

### Shape

- Radii stay 0 everywhere: bars, sheets, cards, inputs, the floating action. The only exception is the 3px plate chip.
- The 45° cut stays the only shape gesture: 10px on the floating action and the active tab block, 6px on grade chips. Liquid-glass rounding does not apply here (DESIGN.md One Cut Rule).

### Motion

| Token | Value | Use |
|---|---|---|
| `--t-press` | `120ms` | press feedback: `transform: scale(0.96)` on `:active`; it starts on touch-down |
| `--t-fast` | `120ms` | colour and border changes |
| `--t-sheet` | `280ms` | bottom sheet rises from `translateY(100%)`; top sheet drops 16px |
| `--t-page` | `220ms` | page change: the new page rises 12px and fades in; the old one fades out in 120ms |
| `--ease-sheet` | `cubic-bezier(0.32, 0.72, 0, 1)` | sheets (iOS sheet curve, no overshoot) |
| `--ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | everything else |

- Sheets animate only `transform`. Opacity below 1 would make the sheet a backdrop root and cut its glass head off while it rises.
- The page transition uses the View Transitions call in `lib.tsx`. On the phone, `.page` carries `view-transition-name: page`, so only the page moves and the bars stay put.
- Under `prefers-reduced-motion: reduce`:
  - Sheets appear in place.
  - Press feedback does not scale, and its transition list has no `transform`.
  - `lib.tsx` skips the view transition, and the CSS also sets `animation: none` on every `::view-transition-*`.
- There are no spring overshoots and no looping motion. The existing listening pulse on the mic stops under reduced motion.

### Safe areas

`index.html` sets `viewport-fit=cover`.

| Edge | Who clears it |
|---|---|
| `env(safe-area-inset-top)` | top bar (padding-top), top sheets (start under the bar), full-screen search (padding-top) |
| `env(safe-area-inset-bottom)` | tab bar (padding-bottom), floating action (bottom offset), sheet foot (padding-bottom), toasts, page bottom padding |
| `env(safe-area-inset-left/right)` | top bar, tab bar and page side padding (`max(16px, inset)`) |

`html { scroll-padding-block }` keeps a focused field clear of both bars.

## Components

### Top app bar (`.topbar`)

- **Height:** 56px plus the top inset.
- **Material:** paper glass. Charcoal glass in dark. 1px `--line` under it.
- **Order** (RTL, from the right):
  1. back (detail pages only)
  2. title (section page name)
  3. search
  4. voice search, where the device can listen
  5. sync state
  6. alerts bell with its count
  7. user (avatar)
- Every control is 48 x 48.
- **The title is the only part that shrinks.** At 412px it has about 116px: «الاستقبال» fits, and longer names end in an ellipsis. The page h1 below repeats the full name.
- **Settings** leaves the bar on the phone and moves into the user sheet.
- **Back** is `history.back()`, falling back to the section page, and has `aria-label="رجوع"`.
  - The desktop back link `.page-head__back` is hidden on the phone.
  - The Android back button also closes sheets (`native.ts`).

### Sub-tabs (`.subtabs`)

- They show a section's pages under the app bar, only on a section page (not on detail pages).
- **Position:** sticky at `--appbar-h` + top inset.
- **Material:** paper glass, same as the bar.
- Each tab is 48px tall, with 14px side padding.
- **Overflow:** they scroll sideways with no visible scrollbar.
- **Active tab:** ink text at 700 with a 3px ink underline. Inactive tabs use `--text-muted`.

### Bottom tab bar (`.tabbar`)

- **Height:** 64px plus the bottom inset.
- **Material:** Brand Black glass in light and dark, with a 1px `--rail-line` top.
- **Items:** Home first, then the sections the user may see. That is up to 6 items; each is at least 68px wide on a 412px screen and 64px tall.
- **Each item:** a 22px icon in a 48 x 30 block, with the label under it. Labels are `--rail-muted` (#A6A6A6, 6.4:1 or more over any content).
- **Active item:**
  - a yellow block with black icon and the 8px cut
  - a white 700 label
  - `aria-current="page"`
- **Count chip** (cars in the shop): white chip, black figures, top-end of the icon.
- **Focus:** 2px yellow outline, inset 4px.

### Back

See the top app bar. A detail page always has a visible back button. Gestures (Android edge-swipe, iOS swipe-back in the web app) only add to it.

### Floating action (the one yellow primary)

- **Source:** the page head's `.btn--primary`. It becomes fixed at the thumb end:
  - `inset-inline-end: 16px`
  - `bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom) + 16px)`
  - 56px tall, 22px side padding
  - icon and label, the 10px cut
- **Disabled:** solid `--surface-sunken` with `--text-subtle` text, never a faded ghost over content.
- Its Kbd hint is hidden.
- **Toasts** move up while it is on screen: `body:has(.page-head__actions .btn--primary) .toasts`.
- **One per screen.** A screen with two candidate primaries keeps one floating. The other becomes secondary in the page-head row, or moves into the overflow «…» menu.

### Bottom sheets (every `Dialog`)

- **Width and height:** full width, at most 92dvh, on the bottom edge, square corners.
- **Head:**
  - paper glass with a 1px `--line` under it
  - a 36 x 4px `--line-strong` grab handle centred 8px from the top (square)
  - title Cairo 700 18px
  - close button 48 x 48 with `aria-label="إغلاق"`
- **Body:** solid `--surface`; it scrolls on its own.
- **Foot:**
  - solid `--surface-raised`
  - 12px 16px padding, plus the bottom inset
  - buttons share the width (`flex: 1 1 0`); the yellow primary stays at the start (right)
- **Enter:** 280ms rise. **Exit:** instant (native `<dialog>` close).
- **Ways to close:** the backdrop tap, Esc, Android back and the close button. Swipe-down is not built (H.md assumption 6).

### Top-bar sheets (`.topbar .pop`: sync, alerts, user)

- **Where:** they drop from under the app bar (they belong to its buttons), full width.
- **Height:** at most `min(70dvh, the space above the tab bar)`.
- **Title:** sticky, paper glass, so the list scrolls under it.
- **Body:** solid.
- **Foot:** a 20px foot with the 36 x 4px handle.
- **Items:**
  - every row and button is at least 48px: `.pop__item`, `.pop__more`, the «تم» dismiss button
  - each screen-size and theme option is 48px tall
- **Enter:** 280ms, 16px drop.
- **Close:** the same button again, or a tap outside.

### List cards (tables on the phone)

- **Source:** `app.css` already turns every `.table` into cards. `Shell.tsx` copies each column header into `data-label`.
- **Card layout:**
  - the first cell is the title, full width, 1rem
  - the other cells are label/value pairs, 2 per row, label at 0.74rem muted
  - 14px 16px padding, 1px `--line` rule between cards
  - flat, no shadow, no blur
- **States:**
  - pressed: the whole card goes `--surface-hover` (on `.is-clickable`)
  - selected: `--jc-yellow-tint`
- **Row actions:** they go in the card's last row, full width (as the reception list does), or into the row's «…» menu. Never show a row of small icon buttons.
- **Ledgers** (`.table--ledger`) keep date | type and amount | balance in fixed slots. The note comes last, full width.

### Sub-tabs inside a page, segmented filters, chips

- **`.tabs`:** each button is 48px tall; they scroll sideways.
- **`.seg` (single choice filter):**
  - each cell is 48px tall
  - the whole control scrolls sideways inside its row, never the page
  - the selected cell is ink with on-ink text
  - counts sit inside the cell (`.rcp-count`)
- **`.chip` (multi choice):** at least 48px, wraps.
- **Filters on a list:** search first (full width), then one row of segmented filters. More than 2 filter rows → move the rest into a «تصفية» sheet with a visible button.

### Inputs

- **Size:** 48px tall, 16px text, 12px side padding, square, 1px `--line-input`.
- **Focus:** ink border plus the 3px yellow halo, as on desktop.
- **Mic and camera:** `.search-tools` icons are 48 x 48 inside the field's end; the field keeps 112px end padding for them.
- **Form layout:** one column (`.form-grid`). Labels sit above fields, and errors sit under the field with an icon.
- **Plate letters keypad:** 48 x 48 keys.
- **Switches:** the whole label row is the 48px target.

### Toasts

- **Size and colour:** full width with 12px side margins, black (red for errors), 14px 16px padding.
- **Position:**
  - above the tab bar: `--tabbar-h` + bottom inset + 12px
  - when a floating action is present: above it too, at + 56px + 28px
- **Action button** (Undo): at least 48px tall.
- **Feel:** a 12ms vibration on touch phones (existing).

### Empty and loading states

- **Empty** (`EmptyState`): 32px 16px padding, the 56px icon well with the 12px cut, title, one line of help, and the action as a secondary button. The yellow primary stays the floating one.
- **Loading** (`PageState`): the skeleton bars in the page shape. They shimmer, and stop under reduced motion. Never show a spinner over a blank page.
- **Error:** the `lock-note` with a «حاول مرة أخرى» button.

### Page transition

- **Animation:** `.page` has `view-transition-name: page` on the phone. The old page fades out in 120ms, and the new one rises 12px and fades in over 220ms (`--ease-out`).
- **Bars:** they belong to the root snapshot and do not move.
- **Scroll:** restoration stays as in `lib.tsx`.

## Interaction rules

1. **Thumb zone first.** The bottom 40% of the screen holds navigation (tab bar), the main action (floating action) and sheet actions (sheet foot). The top bar holds status and rare actions: search, sync, alerts, user.
2. **One yellow primary per screen.** On a page it is the floating action; inside a sheet it is the foot's first button. A second yellow on the same screen is a bug.
3. **Gestures never replace a visible button.** There are no swipe-only actions. Swipe-to-close sheets and swipe-to-delete rows are not built in this phase. Android back closes the top sheet first, then goes back.
4. **48 x 48 minimum** for every button, link, input, select, tab, tab-bar item and icon button. Exception: an inline link inside a sentence. The check is `node .wf/gauntlet/touch.js <routes>`; shell controls must report zero.
5. **Feedback on touch-down** (scale 0.96 in 120ms, or the card's hover fill), and continuous during a drag. A saved action shows a toast and a light vibration.
6. **No sideways page scroll.** Only these may scroll sideways, inside their own box: sub-tabs, segmented filters, the page-head row and the quick-labor strip.
7. **Nothing hides under the bars.** Pages pad for the tab bar and the floating action. Sheets end above the home indicator. A focused field scrolls clear of both bars.
8. **Same actions, same permissions.** Every action that exists on desktop is reachable on the phone within one or two taps of where it was: the page head, the «…» menu or a sheet. The server enforces permissions; the phone only hides what the desktop hides.

## Accessibility rules

- **Contrast:** AA on glass, measured over the worst content that can scroll under it (pure white and pure black):
  - top bar title: 15.0:1 light, 10.8:1 dark
  - muted text and icons: at least 5.2:1
  - sync green: 4.7:1 light, 6.7:1 dark
  - tab bar labels: at least 6.4:1
  - sheet title: as the top bar
- **Text and controls:** text 4.5:1; icons and control edges 3:1.
- **Transparency:** `prefers-reduced-transparency: reduce` and `prefers-contrast: more` make every glass surface solid.
- **Motion:** `prefers-reduced-motion: reduce` stops sheet motion, press scale and page transitions.
- **Labels:** every icon-only button has an Arabic `aria-label`: back «رجوع», search «بحث», close «إغلاق», the alerts count «التنبيهات (n)».
  - Tab bar items carry their visible label and `aria-current="page"`.
  - Sub-tabs are a `nav` with `aria-label="صفحات <section>"`.
- **Focus:** keyboard focus (a Bluetooth keyboard or a scanner on the tablet) always shows a ring: 2px ink (yellow on the black tab bar). Focus order follows the RTL reading order.
- **Text zoom:** the user's screen-size setting (100-140%) and the system font size scale the layout. Sizes are in rem where text is involved, and the bars grow with their content.
- **Live regions:** toasts are `role="status"` and `aria-live="polite"`. Voice-search state is announced («بسمعك»).

## Screen briefs

These briefs are the contract for the reception unit (`phone/reception.css`) and the backoffice unit (`phone/backoffice.css`), and the guide unit documents them.

**What every screen inherits from foundation:**
- the bars, sheets and 48px controls
- cards for tables
- the floating action, toasts, and empty and loading states

**What a screen unit adds:** only what is specific to its screen.

**How to verify each brief:**
- `PHONE=1 shoot.js` prints «no sideways scroll».
- `touch.js` reports no control under 48px on that route, except inline text links.
- The H0 phone shot still shows every action.

### Reception unit

- **`/` Home**
  - **Order:** the greeting, then the «النهارده» counts (2 per row, each a 48px+ tappable cell), then the section tiles.
  - **Tiles:** one per row, at most 120px tall: icon well, title and one line, with the arrow at the end.
  - **No floating action** (Home has no primary).
  - **Counts:** tapping one opens its list.
- **`/board` (لوحة الورشة)**
  - **Columns:** the three columns stack. Each column head is sticky under the sub-tabs, with its count.
  - **Car tiles:** full width.
  - **Links:** «كل أوامر الشغل» and «كل البيانات» become 48px secondary buttons (they are 22px text links today).
  - **Floating action:** «استقبال سيارة».
- **`/reception`**
  - **Filters:** the status segmented filter with counts scrolls inside its row; search sits above it, full width.
  - **Cards:** each work order is a card with the status edge (4px), the plate chip and model as title, customer, engineer and time in pairs, and the row action as a full-width button at the foot.
  - **Floating action:** «استقبال سيارة».
- **`/intake`**
  - **Form:** one column.
  - **Plate:** type, then the letters keypad (48px keys), then the digits.
  - **Diagram:** the car diagram fits the width.
  - **Signature:** the pad is full width and at least 180px tall.
  - **Draft note:** buttons on one row.
  - **Floating action:** «استلام» (save), disabled until valid.
  - **Thumb reach:** no second yellow; the «كمّل الاستلام» draft restore is secondary on the phone.
- **`/work-orders/:id`**
  - **Head:** the work-order head card (`.wo-bar`) keeps number, type, plate, model and customer.
    - It must not scroll sideways at 360px and 320px with the screen-size setting at 140% (a bar about 230-257 CSS px wide). Today the number line and the «…» menu push the page 36-77px wide there: let the number wrap or shrink.
  - **Status:** a 3-cell segmented row, each cell 48px.
  - **Primary:** «تحويل إلى بيان عميل» is the one yellow. The «…» menu sits beside it, 48 x 48.
  - **Tabs:** «المصنعيات وقطع الغيار | الاستلام» are 48px.
  - **Jobs and lines:**
    - Each job is a card.
    - Lines are cards with qty | price | total.
    - The delete stays visible (48px).
    - The quick-labor strip scrolls sideways with 48px chips.
  - **Totals** come after the jobs, and the visit facts last.
  - **WhatsApp:** full width.
  - **Last row:** no row hides under the tab bar.
- **`/condition/:id`**
  - **Layout:** one column.
  - **Diagram:** full width, with 48px pin targets.
  - **Checklist:** the tri-state rows use 48px segmented cells.
  - **Floating action:** «حفظ».
  - **Print / send:** a secondary button in the page head.
- **`/direct-sale`**
  - **Customer:** the picker first.
  - **Lines:** cards with qty steppers of 48px.
  - **Totals:** a band above the floating action.
  - **Floating action:** «حفظ», disabled until valid.
- **`/statements`**
  - **Filters:** search plus the kind/state segmented filter.
  - **Cards:** number and customer as title; date, total and paid in pairs.
  - **Floating action:** «بيان جديد».
- **`/statements/new`, `/statements/:id`**
  - **Order:** the document head (car block, then the definition grid at 2 per row), then line cards, then the totals block in the paper form's order, with the amount due as the black and yellow band.
  - **Payments:** split-payment rows, one column.
  - **Floating action:**
    - «حفظ» (Ctrl S) while editing
    - «طباعة» when saved
    - the other is secondary in the head
  - **Back:** the arrow stays 48px even with a long title (the bar title is the only thing that shrinks).
- **`/customers`**
  - **Search:** full width with mic and camera.
  - **Debt filter:** a chip.
  - **Cards:** name as title; mobile (a call link on the phone), cars and balance in pairs.
  - **Floating action:** «عميل جديد», which opens the sheet.
- **`/customers/:id`**
  - **Head:** name, call and WhatsApp buttons (48px, in one row), balance.
  - **Below:** cars as cards with plate chips, then visits and statements as cards.
  - **Floating action:** «استقبال سيارة».
  - **Other head actions** (edit, debt collection where shown): secondary buttons or the «…» menu.
- **`/cars/:id`**
  - **Head:** plate chip (large), model, VIN in Barlow with a 48px copy button.
  - **Visits:** a dated card list, newest first.
  - **Floating action:** «استقبال سيارة» for this car.
- **`/alerts`**
  - **Groups:** reminders due, debts, low stock, long stays, each a titled card list.
  - **Row actions:** a full-width 48px button per card.
  - **Floating action:** «مذكرة جديدة», which opens the sheet.

### Backoffice unit

- **`/items`**
  - **Filters:** search with the scanner camera, the low-stock chip, then the grade segmented filter.
  - **Cards:** name as title; code, stock (with grade chips) and price in pairs. Cost shows only with the permission, as today.
  - **Floating action:** «صنف جديد».
- **`/items/:id`**
  - **Head:** name, code, then stock per grade as a 2-per-row strip.
  - **Movements:** a ledger card list.
  - **Floating action:** «تعديل».
  - **Other actions** (adjust, print label): secondary in the head or the «…» menu.
- **`/labels`**
  - **Picker:** a list of cards with a 48px quantity stepper.
  - **Preview:** fits the width.
  - **Floating action:** «طباعة», disabled until at least one label is picked.
- **`/stock-counts`**
  - **List:** count cards (scope, date, state).
  - **Floating action:** «جرد جديد», which opens the sheet with the scope segmented filter.
- **`/stock-counts/:id`**
  - **Scan field:** sticky under the bar (`.cnt-scan`).
  - **Line cards:** item on top; expected | counted | difference below; the counted input is 48px.
  - **Save:** stays visible per line.
  - **Floating action:** «اعتماد الجرد».
  - This is layout only; no quantity logic changes.
- **`/suppliers`**
  - **Cards:** name as title; phone (a call link) and balance in pairs.
  - **Floating action:** «مورد جديد» or «فاتورة شراء», whichever the page shows as primary today.
  - **Purchase and payment sheets:** the line rows become cards, and their foot holds the yellow «حفظ».
- **`/cash`**
  - **Before the day:** a single panel with the opening amount input (48px, numeric keypad) and «فتح اليومية».
  - **Open day:** the balance strip at 2 per row, then movements as ledger cards.
  - **Floating action:** «إقفال اليومية».
  - **Expense and movement:** secondary buttons that open sheets.
  - This is layout only.
- **`/shop-costs`**
  - **Filters:** the month and category segmented filter scrolls.
  - **Cards:** category, date and amount.
  - **Floating action:** «مصروف جديد», which opens the sheet.
- **`/reports`**
  - **Picker:** report kind and period as a segmented filter or a select (48px).
  - **KPIs:** 2 per row; the lead KPI is full width.
  - **Tables:** become cards; charts fit the width.
  - **Floating action:** «طباعة».
- **`/finance/daily`, `/finance/income`**
  - **Date and period picker:** at the top.
  - **Figures:** one column (`.fin-cols`). Each figure is a label/value row in Barlow; child rows are indented 26px; totals are bold on raised paper.
  - **Floating action:** none (read-only) unless print exists, which stays secondary.
- **`/partners`**
  - **Cards:** shares as cards (name, %).
  - **Profit split:** 2 per row.
  - **Floating action:** «توزيع الأرباح».
  - **Edit shares:** a sheet.
- **`/staff`**
  - **Cards:** employee cards (name, job as the muted line under the title, salary and balance in pairs).
  - **Floating action:** «إضافة موظف».
  - **Employee file:** 3 figures on one row, facts 2 per row.
- **`/staff/salaries`**
  - **Month picker:** full width on top.
  - **Actions:** the two page-head actions as a 2-column grid.
  - **Cards:** one per employee, with a 48px «قبض» button.
  - **Floating action:** none; «قبض» per card is the action, and only one yellow per sheet.
  - **Employee names** become 48px-tall rows or buttons, not 30px links.
- **`/staff/performance`**
  - **Period:** a segmented filter.
  - **Cards:** engineer and technician cards with labor, jobs and average in pairs.
  - **No floating action.**
- **`/staff/money`**
  - **Filter:** a segmented filter by kind.
  - **Ledger cards:** employee names are 48px tappable rows (30px links today).
  - **Floating action:** «حركة جديدة», which opens the sheet.
- **`/staff/attendance`**
  - **Day picker:** on top.
  - **Rows:** one row per employee with in and out as 48px time buttons.
  - **No floating action.**
- **`/users`**
  - **Cards:** user cards (name, role, owner mark, last login).
  - **Permissions:** the editor is a sheet of 48px switch rows grouped by section.
  - **Floating action:** «مستخدم جديد».
  - Owners stay set only by the server tool.
- **`/settings`**
  - **Section nav:** a sideways row of 48px buttons above the form.
  - **Form:** one column.
  - **Save:** each section's «حفظ» is the floating action; the others are secondary.
  - **Settings** is reached from the user sheet on the phone.
- **`/activity`**
  - **Filters:** user and kind segmented filters scroll.
  - **Entries:** cards (who, what, when).
  - **Links:** each «أمر شغل» link becomes a 48px secondary button at the card foot, not a 29px text link.
  - **No floating action.**
- **`/login`**
  - **Layout:** a brand panel (black, 28px 24px, logo) above the form.
  - **Fields:** 48px.
  - **«دخول»:** a full-width primary at the end of the form, not floating; no tab bar.
  - The keyboard must not cover the button: the form scrolls.
- **`/change-password`**
  - **Layout:** one column, with 48px fields; any icon button in a field is 48 x 48.
  - **«حفظ»:** a full-width primary under the fields.
  - When the change is forced, there is no tab bar and no back.
