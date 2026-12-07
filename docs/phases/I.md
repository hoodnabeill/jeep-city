# Phase I: audit fixes

## Goal

Fix nine audit findings. They were verified on 2026-12-07. The server is live at the shop, so every fix stays small and gets the named test.

1. Live updates in the Windows and phone apps. The `/sync/events` stream drops the CORS headers, so the apps reconnect every 4 s forever.
2. The login rate limit can be bypassed by rotating `X-Forwarded-For`.
3. Byte statements are dated one day early. 884 live rows have a UTC date, not the Cairo date.
4. A password change does not end other sessions.
5. A lost refresh reply, or two tabs, logs the user out. Refresh reuse inside 30 s is treated as theft.
6. A race in debt collection: two payments can both pass the balance check.
7. Date filters on work orders, expenses and bonuses use UTC days.
8. One Cairo-date helper, `cairoDay()`, in `packages/core`, replaces ten copies.
9. The Byte replace mode (`IMPORT_REPLACE_HISTORY=1`) gets an automated test.

## Where this phase starts (checked 2026-12-07)

- `apps/server/src/modules/sync.ts` GET `/sync/events`:
  - calls `reply.hijack()`
  - then `res.writeHead(200, {...})` with only the stream headers, so the `@fastify/cors` headers set in `onRequest` are lost
  - `apps/server/src/app.ts` already allows `tauri://localhost`, `http://tauri.localhost` and `capacitor://localhost`
- `apps/server/src/auth/auth.ts`:
  - The login `keyGenerator` is `${req.ip}|username`. `app.ts` sets `trustProxy: true`.
  - `authenticate()` checks the JWT and the `users` row, never the `sessions` row. `req.actor` has no `sid`.
  - The refresh reuse branch revokes the whole family on any reuse.
- `apps/server/src/import/byte.ts`:
  - all code is top-level CLI code (argv, `process.exit`)
  - `statementDate` is `wo.at.toISOString().slice(0, 10)`
- `statements.created_at` is `timestamptz`. `statement_date` is `text`.
  - `statements` has no append-only trigger. Only `statement_revisions` and the other ledgers do.
  - Every UPDATE bumps `server_seq` (`bump_server_seq`, drizzle/0001_triggers.sql), so a data migration reaches every device on its next pull.
- Ten copies of `new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" })` exist in client screens and server modules.
- `packages/core` is used from source (`"main": "src/index.ts"`), so there is no build step.

## Assumptions (owner, please correct)

1. **Other devices drop out at their next token refresh, up to 15 minutes later.** A password change ends the other devices' sessions (their refresh tokens), and the server does not check sessions on every request. An access token already handed out keeps working until it expires (`ACCESS_TTL_SEC`, 15 minutes). The fix stays small and adds no database read to every request. The guide says "within 15 minutes", not "at once".
2. **"This device" means the caller's whole login family, not only its newest token.** With the 30 s grace (item 5), one login can briefly hold two live tokens, for example two tabs on one PC. The family keeps working.
   - `POST /auth/change-password`: keeps the caller's family and revokes every other session of the user.
   - Admin `PATCH /users/:id` with a password, on someone else: revokes all of that user's sessions.
   - Admin `PATCH /users/:id` with a password, on yourself: works like change-password and keeps your family.
3. **The 30 s grace applies only to a normal rotation.** A refresh token revoked under 30 s ago gets new tokens in the same family, but only if the family still has a live session (the token that replaced it). A token revoked by logout, a password change, an admin or theft detection has no live session left in its family. Using it revokes the family, as today, and returns 401. A thief who replays a just-rotated token within 30 s, while the real device's session is live, gets in. The brief accepts this trade-off.
4. **The login limit counts per username only**, 5 tries a minute (`LOGIN_ATTEMPTS_PER_MIN`), from any IP. Anyone who knows a username can lock it for a minute by typing wrong passwords. The brief accepts this, and the lock is short.
5. **Byte dates use the real Cairo time zone (`Africa/Cairo`, with summer time).** `byte-map.ts` `cairoTime()` still reads Byte's times as a fixed +02:00. So a Byte work order entered between 23:00 and 24:00 in summer could land one day late. Byte has no such rows in shop hours, and `cairoTime()` stays out of scope.
6. **The migration fixes only `kind = 'byte'` rows.** It sets `statement_date` from `created_at` in Cairo time. Other statements already use the Cairo date (`statements.ts`, `sales.ts`).
7. **The debt lock is a row lock only.** PGlite in the tests has one connection, so the tests cannot show the race. The existing debt payment tests must still pass.
8. **Date filters compare the Cairo calendar day:** `(col at time zone 'Africa/Cairo')::date between from and to`. A filter with only `from` or only `to` keeps working as a one-sided range.
9. **No screen changes.** The fixes are on the server, plus the shared helper in client screens, which gives the same results.

## Data and API changes

- **Migration `0015_*` in `apps/server/drizzle`.** It is made with `npx drizzle-kit generate --custom --name=byte_statement_cairo_date`, run in `apps/server`. That writes the SQL file, the journal entry and the snapshot. The SQL:

  ```sql
  UPDATE statements SET statement_date = to_char(created_at at time zone 'Africa/Cairo', 'YYYY-MM-DD')
  WHERE kind = 'byte' AND statement_date <> to_char(created_at at time zone 'Africa/Cairo', 'YYYY-MM-DD');
  ```

- **No new route.** These routes change behaviour:
  - `GET /sync/events` sends the CORS headers.
  - `POST /auth/login` limits per lowercased username.
  - `POST /auth/refresh` adds the 30 s grace.
  - `POST /auth/change-password` and `PATCH /users/:id` revoke sessions.
  - `POST /customers/:id/payments` locks the customer row (`select ... for update`) before it reads the balance.
  - `GET /work-orders`, `GET /expenses` and `GET /bonuses` filter `from` and `to` by Cairo day.
- `Actor` (`apps/server/src/audit.ts`) gets an optional `sid`. `authenticate()` fills it from the JWT.
- `packages/core/src/dates.ts` adds `cairoDay(d = new Date()): string` (`YYYY-MM-DD`), exported from `index.ts`.
- `apps/server/src/import/byte.ts`:
  - the body moves into an exported `importByte(db, dir, opts)`
  - the CLI part runs only when the file is the main module, and still exits 1 on bad input
  - same output, same env vars

## Screens

None change. The guide gets one line under «آخر التحديثات», covering the three changes users notice:

- live updates now work in the PC and phone apps
- date filters in the lists follow Egypt's day
- a password change logs out the other devices within 15 minutes

## Permissions

No change. The smoke check switch count stays the same.

## Acceptance checks

1. `GET /sync/events` with `origin: http://tauri.localhost` and a valid token answers 200 with `access-control-allow-origin: http://tauri.localhost` and `content-type: text/event-stream`. The test ends the stream.
2. 6 wrong logins for one username, each with a different `X-Forwarded-For`: the 6th answers 429. Another username still logs in.
3. Refresh, then reuse the old refresh token within 30 s: the reuse answers 200 with new tokens, and the newer token still refreshes.
4. Reuse of a refresh token revoked more than 30 s ago answers 401 and ends the whole family. The test moves `revoked_at` back in the database.
5. After `POST /auth/change-password` from device A:
   - device B's refresh token answers 401, even within 30 s
   - device A's refresh token still works
6. After an admin `PATCH /users/:id` with a password, every refresh token of that user answers 401.
7. `POST /customers/:id/payments` runs `for update` on the customer row inside the transaction, before the balance read. The existing debt payment tests in `offline.test.ts` pass.
8. A work order, an expense and a bonus at 2026-03-10T23:30 Cairo (21:30Z):
   - appear with `from=to=2026-03-10`
   - do not appear with `from=to=2026-03-11`
9. In `packages/core`:
   - `cairoDay(new Date("2026-03-10T22:30:00Z"))` is `"2026-03-11"`
   - `cairoDay(new Date("2026-03-10T21:30:00Z"))` is `"2026-03-10"`
   - grep finds no `toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" })` left in the ten listed files
10. A Byte work order at 00:30 Cairo time is imported with the Cairo day as its `statementDate`, not the UTC day before.
11. The migration journal has idx 15 with a `when` greater than 1796253077033. After a fresh migrate, a byte statement with a wrong `statement_date` gets the Cairo date of its `created_at`.
12. The Byte replace test (`apps/server/test/byte-import.test.ts`): import a tiny fixture, add a user and an employee linked to a technician, put stock on an item, then run the replace with a bigger fixture. Afterwards:
    - the user, the employee and the employee-technician link remain
    - `stock_levels` and `stock_movements` are empty
    - customers, work orders and statements match the new fixture
    - every `*_append_only` trigger is enabled (`pg_trigger.tgenabled = 'O'`)
    - `system.dbId` is different from before
13. `npm test -w @jc/server` and `npm test -w @jc/core` pass in full. `npx tsc --noEmit` is clean for server and client.
14. The guide has one new line under «آخر التحديثات» for the three user-visible changes.
15. No check runs these against the live demo server: password PATCH, rate-limit probes or refresh reuse. They are tested in vitest only, so demo users stay unflagged.
