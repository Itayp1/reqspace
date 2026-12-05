# Security fixes, round 2 - one agent per topic

Run with `node scripts/ralph-security.js --plan=docs/plans/security-fixes-2.md`. Each agent owns exactly ONE `## ID` section, in its own worktree.

## Rules for every agent
1. Read `CLAUDE.md`, this section and your own section. Ignore the other sections.
2. **Do NOT create any new test file.** Add your test to the existing test file named in your section (the existing tests of that world). Reuse the helpers already in that file or folder. Put your ID (for example `SEC12`) in the test title.
3. Order for `SEC` sections (fail-to-pass):
   a. Write the test. b. Run the "Repro" command: it MUST fail on an assertion about the vulnerability (a syntax, import, setup or wrong-URL failure does not count).
   c. Apply the smallest fix. No refactoring, no unrelated files. d. Run every "Check" command: all must pass. e. Commit.
4. `FIX` sections change test files only: make the "Check" commands pass without deleting, skipping or weakening any assertion.
5. Commit: `git add` only your files, then `git commit -m "fix(<ID>): <short description>"`.
6. Never push, merge, switch branch, edit this plan, edit `package.json` versions, edit `playwright.config.ts`, or run `pnpm install`.
7. `PORT`, `CLIENT_PORT` and, where needed, `DISABLE_RATE_LIMIT` are already set in your environment: run the commands exactly as written. Never run the full suite. Never kill processes you did not start. Add `--retries=0 --reporter=line --trace off` is already part of the Playwright commands below.
8. End your answer with the exact output summary of your last "Check" runs.

## SEC12 - the token of a logged-out user still opens a socket
- Repro: `pnpm exec playwright test tests/e2e/realtime/realtime-workspace-access.spec.ts -g SEC12 --retries=0 --reporter=line --trace off`
- Check: `pnpm exec playwright test tests/e2e/realtime/realtime-workspace-access.spec.ts --retries=0 --reporter=line --trace off`
- Test file (existing, add inside it): `tests/e2e/realtime/realtime-workspace-access.spec.ts`
- Problem: `server/src/index.ts` `getSocketUserId` only does `jwt.verify`; it ignores `tokenVersion`, which logout and change-password bump. `server/src/middleware/auth.ts` shows the HTTP check: `(payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)`.
- Fix:
  1. In `server/src/index.ts`, make the check async: verify the JWT, load the user, require `status === 'active'` and a matching `tokenVersion`. Run it in an `io.use(async (socket, next) => ...)` middleware that sets `socket.data.userId` (null when invalid) and `socket.data.revoked = true` when a validly signed token was rejected, then always calls `next()`. A socket with NO cookie must still be allowed to connect (anonymous).
  2. In `io.on('connection')`: if `socket.data.revoked`, `socket.disconnect(true)` and return. The 60s interval uses the same async check and disconnects when it no longer returns the same user.
  3. In `server/src/routes/auth.ts`: after logout call `disconnectUserSockets(userId)` (from `server/src/socketUtils.ts`). After a successful change-password, once the response has finished (`res.on('finish', ...)`), close the transport of that user's sockets so a legitimate tab reconnects with its new cookie: add a helper in `socketUtils.ts` that does `for (const s of await io.in('user:' + userId).fetchSockets()) (s as any).conn?.close();`.
- Test: copy the setup of `[B6.6]`. Take `cookieFor(member.email)`, then log that session out (`fetch(API_URL + '/api/auth/logout', { method: 'POST', headers: { Cookie: cookie } })`, expect ok). Connect a socket with the OLD cookie, emit `join:workspace`, let the owner create a request: the socket must receive nothing and end up disconnected. Also assert a socket that was connected BEFORE the logout gets disconnected. Legit: a fresh login cookie connects and receives `request:created`.

## SEC13 - a viewer sees member emails in the activity log
- Repro: `pnpm exec playwright test tests/e2e/workspaces-rbac-share/workspace-activity.spec.ts -g SEC13 --retries=0 --reporter=line --trace off`
- Check: `pnpm exec playwright test tests/e2e/workspaces-rbac-share/workspace-activity.spec.ts --retries=0 --reporter=line --trace off`
- Test file (existing, add inside `test.describe('Workspace activity API', ...)`): `tests/e2e/workspaces-rbac-share/workspace-activity.spec.ts`
- Problem: `GET /api/workspaces/:id/activity` (`server/src/routes/workspaces.ts`) returns `userId.email` and `details.email` to every role.
- Fix: only a workspace owner or a super admin gets emails; for everyone else remove `userId.email` and `details.email` from each entry. Keep names.
- Test: owner invites a viewer (use `makeUser` / `makeWorkspace` from `./invite-helpers`), viewer makes one request so the invite becomes a membership, owner changes something that logs a member action. The viewer's activity response text must not contain the owner's or the viewer's email; it still contains entries with names. Legit: the owner's response still contains emails.

## SEC14 - Microsoft sign-in links accounts by an unverified email
- Repro: `pnpm --dir server exec jest authSchemas -t SEC14`
- Check: `pnpm --dir server exec jest authSchemas`
- Check: `pnpm --dir server exec tsc --noEmit -p .`
- Test file (existing, add inside it): `server/src/tests/authSchemas.test.ts`
- Problem: `server/src/utils/oauthProviders.ts`, Microsoft branch of `fetchIdentity`: with a multi-tenant app, any tenant admin can put any address in the `email` claim, and the caller links sign-ins to accounts by email.
- Fix: when the (safe) tenant is `common`, `organizations` or `consumers`, accept the email only if `claims.xms_edov` is `true`, `'true'` or `1`, OR `claims.tid === '9188040d-6c67-4c5b-b112-36a304b66dad'` (personal Microsoft accounts). Otherwise `throw new Error('email not verified (add the xms_edov optional claim, or set a specific tenant)')`. A specific tenant stays as it is.
- Test: call `fetchIdentity('microsoft', { enabled: true, clientId: 'cid', clientSecret: 's', tenantId }, 'code', 'http://x/cb')` with `global.fetch` mocked to resolve `{ json: async () => ({ id_token }) }`, where `id_token` is `'h.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.s'` and claims include `aud: 'cid'`. Restore `fetch` afterwards. Reject: tenant undefined / 'common' / 'organizations' with a foreign `tid` and no `xms_edov`. Accept: `xms_edov: true`; the personal-account `tid`; a specific tenant without `xms_edov`.

## SEC15 - self-registration claims a pending invite for someone else's email
- Repro: `pnpm exec playwright test tests/e2e/workspaces-rbac-share/members-invites.spec.ts -g SEC15 --retries=0 --reporter=line --trace off`
- Check: `pnpm exec playwright test tests/e2e/workspaces-rbac-share/members-invites.spec.ts --retries=0 --reporter=line --trace off`
- Check: `pnpm exec playwright test tests/e2e/workspaces-rbac-share/invite-links.spec.ts --retries=0 --reporter=line --trace off`
- Check: `pnpm --dir server exec tsc --noEmit -p .`
- Test file (existing, change inside it): `tests/e2e/workspaces-rbac-share/members-invites.spec.ts`
- Problem: self-registration does not prove ownership of the email, but the new account receives every invite already pending for it.
- Decided behaviour: a password account that registered itself does NOT receive invites that were pending before it was created; it joins through an invite link, or through an invite sent after it exists. SSO accounts, admin-created accounts and older accounts keep working as today.
- Fix:
  1. New column `selfRegistered` (BOOLEAN, default false, not null) on `users`: new migration `server/src/db/migrations/024-user-self-registered.ts` (copy the style of `016-user-token-version.ts`, ignore "duplicate column" errors), the model in `server/src/db/sql-models/index.ts`, and `server/src/repositories/UserRepository.ts` (optional field in the record, `sqlToRecord`, `create` data).
  2. `POST /api/auth/register` in `server/src/routes/auth.ts` passes `selfRegistered: true`.
  3. `server/src/repositories/WorkspaceRepository.ts`: in `redeemInvites`, load the user; if `selfRegistered` and `invite.createdAt <= user.createdAt`, skip that invite WITHOUT deleting it. In `upsertInvite`, replace an existing row (destroy, then create) so a re-sent invite counts as new.
- Test: in the existing test `search hides strangers, and an invite does not reveal whether the account exists` (add `SEC15` to its title), after the ghost registers and makes a request, assert the ghost is NOT a member and their invite is still pending. Then the owner invites the ghost's email again, the ghost makes a request, and is now a member. The stranger (registered before the invite) still joins as before.

## SEC16 - anyone can lock another user out with failed logins
- Repro: `pnpm exec playwright test tests/e2e/auth/auth-api-security.spec.ts -g SEC16 --retries=0 --reporter=line --trace off`
- Check: `pnpm exec playwright test tests/e2e/auth/auth-api-security.spec.ts --retries=0 --reporter=line --trace off`
- Check: `pnpm --dir server exec tsc --noEmit -p .`
- Test file (existing, add inside it): `tests/e2e/auth/auth-api-security.spec.ts`
- Problem: `failedLogins` in `server/src/routes/auth.ts` is keyed only by email, so 20 wrong passwords from a stranger block the real owner for 15 minutes.
- Fix (OWASP "device cookie"), in `server/src/routes/auth.ts`:
  - after a successful login set an httpOnly, sameSite=lax cookie `rs_device`, path `/api/auth`, 90 days, `secure` decided the same way as the session cookie (see `setCookieToken` / `cookieSecure` in `middleware/auth.ts`). Value: HMAC-SHA256 with the JWT secret over `'device:' + loginKey(email)`.
  - on login, if the request carries a cookie equal to that HMAC for this email (compare with `crypto.timingSafeEqual`, equal lengths first), use the failure-counter key `'device:' + email` instead of `email`; everything else (max, window, IP limiter) is unchanged. So a stranger's failures no longer block a known device, and a known device is still limited.
  - logout does not clear `rs_device`.
- Do not weaken the existing `[R5.5]` test: without the device cookie, 20 failures still give 429.
- Test: a user logs in successfully from context A (gets the cookie). Context B (no cookie) sends 20 wrong passwords, then gets 429 even with the right password. Context A logs in with the right password: 200. A forged `rs_device` value still gets 429.

## SEC17 - the extension download builds and signs a package per request with no rate limit
- Repro: `pnpm exec playwright test tests/e2e/platform/extension-package.spec.ts -g SEC17 --retries=0 --reporter=line --trace off`
- Check: `pnpm exec playwright test tests/e2e/platform/extension-package.spec.ts -g "SEC17|crx download" --retries=0 --reporter=line --trace off`
- Env: `DISABLE_RATE_LIMIT=false`
- Test file (existing, add inside `test.describe('extension crx download', ...)`): `tests/e2e/platform/extension-package.spec.ts`
- Problem: the public routes `/extension/reqspace-transport.crx`, `/extension/reqspace-transport-crx.zip` and `/extension/reqspace-transport.zip` in `server/src/index.ts` zip (and sign) on every request, unlimited.
- Fix: one limiter from `server/src/middleware/rateLimit.ts` (read how it is used elsewhere), 20 requests per minute per IP, applied to those three routes only.
- Test: title must contain `SEC17` and `@ratelimit`; first line `test.skip(process.env.DISABLE_RATE_LIMIT === 'true', 'needs the limiters on');`. With one random `X-Forwarded-For` (as the neighbouring test does): the first `.crx` request is 200, and within 25 requests one is 429. A different `X-Forwarded-For` still gets 200.

## FIX01 - systemTransfer jest test fails when CERT_ENCRYPTION_KEY is set
- Check: `pnpm --dir server exec jest systemTransfer`
- Check: `env CERT_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef pnpm --dir server exec jest systemTransfer`
- File to change (test only): `server/src/tests/systemTransfer.test.ts`
- Cause: the assertion expects the plaintext passphrase `'PASS'`; with the key set, the import stores it sealed. Compare `open(value)` from `../utils/cryptoBox` (`open` returns plaintext unchanged).

## FIX02 - three client vitest tests fail
- Check: `pnpm --dir client exec vitest run EnvironmentSidebar.globals SaveRequestModal.folderSave transport/httpRequest`
- Files to change (tests only):
  1. `client/src/components/environment/EnvironmentSidebar.globals.test.tsx`: the `useEnvironmentStore` mock lacks `getState`, which `EnvironmentSidebar.tsx` calls.
  2. `client/src/components/request/SaveRequestModal.folderSave.test.tsx`: it looks for a `div` with text 'Inner Folder'; folder rows are now `<button>`.
  3. `client/src/transport/httpRequest.test.ts`, "stops buffering past the cap...": `electron/httpRequest.js` leaves the stream explicitly paused (on purpose), so adding a `data` listener does not resume it; the test must call `r.oversized.res.resume()` after attaching the listeners.
