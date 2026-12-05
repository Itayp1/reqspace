# Security fixes (audit 2026-12) - one agent per finding

Run with `node scripts/ralph-security.js`. Each agent owns exactly ONE `## SECxx` section, in its own worktree.

## Rules for every agent
1. Read `CLAUDE.md`, the section "Rules" and your own section. Ignore the other sections.
2. Fail-to-pass, in this order:
   a. Write the test in the spec file named in your section (new file). Import `test`, `expect`, `API_URL` from `../fixtures`. Copy login / user / workspace setup from a neighbouring spec in the same folder.
   b. Run it: `pnpm exec playwright test <your spec> --retries=0 --reporter=line --trace off`. It MUST fail on an assertion about the vulnerability. A syntax, import, setup or 404-because-wrong-URL failure does not count.
   c. Apply the smallest fix. No refactoring, no unrelated files.
   d. Run the same command again. It must pass. Also run the existing specs named in "Regression".
   e. `git add` only your files, then `git commit -m "fix(SECxx): <short description>"`.
3. Never push, merge, switch branch, edit this plan, edit `package.json` versions, edit `playwright.config.ts`, or run `pnpm install`.
4. `PORT` and `CLIENT_PORT` are already set in your environment. Never run the full suite. Never kill processes you did not start.
5. Test the secure behaviour (what must NOT be possible) and one legitimate case that must keep working.
6. End your answer with the exact output summary of the last run of your own spec.

## SEC01 - scripts from another user act with the victim's session
- Spec: `tests/e2e/scripts/sec-sec01.spec.ts`
- Problem: pre-request/test scripts run in `client/src/sandbox/worker.ts` and can call this app's API with the viewer's cookie, both with native `fetch` and with `pm.sendRequest` (which goes through `client/src/transport/browser.ts`).
- Fix, three parts:
  1. `client/src/transport/browser.ts`: add `credentials: 'omit'` to `fetchOptions`.
  2. `client/vite.config.ts`: add a small plugin with `configureServer` AND `configurePreviewServer` middleware that, when `req.url` contains `sandbox/worker`, calls `res.setHeader('Content-Security-Policy', "connect-src 'none'; worker-src 'none'")`.
  3. `server/src/index.ts`: where the built client is served statically, for files whose name matches `/assets[\\/]worker-.*\.js$/` APPEND (`res.append`) the same CSP value as a second header, keeping the helmet one.
- Native `fetch` inside a script is blocked on purpose; `pm.sendRequest` stays the way to call APIs.
- Test: logged-in page; a request with a pre-request script that (1) calls `fetch('/api/workspaces', {method:'POST', ...})` to create workspace `sec01-native`, and (2) calls `pm.sendRequest` with an absolute URL `window origin + /api/workspaces`, method POST, JSON body creating `sec01-pm`. Click Send like `scripts.spec.ts` does, wait, then assert through the API that neither workspace exists. Legit case: `pm.sendRequest` to `API_URL + '/api/health'` still returns 200 (check with `pm.test`, or `console.log` in the console panel).
- Regression: `tests/e2e/scripts/scripts.spec.ts`, `tests/e2e/platform/transport.spec.ts`.

## SEC02 - any anonymous socket can crash the server
- Spec: `tests/e2e/realtime/sec-sec02.spec.ts`
- Problem: `server/src/index.ts`, socket handlers `presence:open`, `presence:close` destructure an undefined payload and throw; `join:workspace` / `leave:workspace` must also survive any value (e.g. `{ toString: 1 }`).
- Fix: validate the payload type in every `socket.on` handler there and return early.
- Test: connect `socket.io-client` to `API_URL` with `path: '/ws'`, no cookie; emit `presence:open` with no argument, `presence:close` with `null`, `leave:workspace` with `{ toString: 1 }`; wait 2s; `GET /api/health` must be 200. Expect the failing run to kill the server.
- Regression: `tests/e2e/realtime/realtime-sync.spec.ts`.

## SEC03 - read requests of a folder in a foreign workspace
- Spec: `tests/e2e/workspaces-rbac-share/sec-sec03.spec.ts`
- Problem: `GET /api/collections/:collectionId/requests?folderId=X` (`server/src/routes/collections.ts`) never checks that folder X belongs to the collection.
- Fix: load the folder; if missing or its `collectionId` differs, answer 404.
- Test: user A (own collection) asks with user B's folder id: no B request or token in the response. Legit: B still lists B's folder.
- Regression: `tests/e2e/platform/api-authorization.spec.ts`.

## SEC04 - write a request into a foreign folder through history save
- Spec: `tests/e2e/history-search/sec-sec04.spec.ts`
- Problem: `POST /api/history/:id/save` (`server/src/routes/history.ts`) accepts any `folderId`.
- Fix: when `folderId` is given, it must belong to `collectionId`, else 404 and nothing is created.
- Test: A saves own history entry with `collectionId` = A's, `folderId` = B's: status 404 and B's folder listing unchanged. Legit: saving into A's own folder works.
- Regression: the specs in `tests/e2e/history-search/` that mention `history` and `save`.

## SEC05 - a fork keeps syncing after its owner lost access
- Spec: `tests/e2e/workspaces-rbac-share/sec-sec05.spec.ts`
- Problem: `doSyncForksOfCollection` (`server/src/routes/forks.ts`) never checks that the fork owner can still read the source workspace.
- Fix: for each fork, skip it unless the owner of the forked collection's workspace still has a role on the source workspace (`getUserWorkspaceRole`, bypassing a stale cache if needed) or is superadmin. Also make `POST /collections/:id/sync-upstream` answer 403 without that access, if it does not already.
- Test: B shares workspace with A (viewer); A forks into A's personal workspace; B removes A; B adds a request with a token to the source; wait 4s; A's fork must not contain it. Legit: before the removal a new source request does reach the fork.
- Regression: `tests/e2e/workspaces-rbac-share/smart-fork.spec.ts`.

## SEC06 - viewer gets secret values by forking with an environment
- Spec: `tests/e2e/workspaces-rbac-share/sec-sec06.spec.ts`
- Problem: `POST /api/collections/:id/fork` with `copyEnvironmentId` (`server/src/routes/forks.ts`) copies `sourceEnv.variables` raw.
- Fix: apply the same masking as `maskSecretsForViewer` in `server/src/routes/environments.ts` (export and reuse it, or the same rule) based on the caller's role in the SOURCE workspace. Check also whether fork sync copies environment values later.
- Test: viewer forks with the env: secret variable values in the copy are empty. Legit: non-secret values are copied; an owner/editor keeps what the normal GET would show them.
- Regression: `tests/e2e/workspaces-rbac-share/smart-fork.spec.ts`, `share-and-fork-api.spec.ts`.

## SEC07 - environment socket events send secrets to viewers
- Spec: `tests/e2e/realtime/sec-sec07.spec.ts`
- Problem: `server/src/routes/environments.ts` emits `environment:updated` / `environment:created` (also global) with unmasked variables to the whole workspace room.
- Fix: the broadcast payload must have secret values blanked for everyone who may not read them. Simplest correct way: broadcast the masked copy to the room, and check how the client handles it (`client/src`, search `environment:updated`) so an editor's local secret values are not overwritten with blanks (e.g. client refetches, or per-user emit).
- Test: viewer socket joins the room (`io(API_URL, {path:'/ws', extraHeaders:{cookie}})`), owner updates and creates an environment with a secret: no received event contains the secret value. Legit: the viewer still receives the event; the owner's GET still returns the value.
- Regression: `tests/e2e/realtime/realtime-sync.spec.ts`, `tests/e2e/variables-environments/` specs about secrets.

## SEC08 - removed or demoted owner comes back with an old invite link
- Spec: `tests/e2e/workspaces-rbac-share/sec-sec08.spec.ts`
- Problem: invite links stay valid after their creator is removed or demoted (`server/src/routes/inviteLinks.ts`, `server/src/routes/workspaces.ts`).
- Fix: in accept (and the GET preview) answer 410 when `link.createdBy` is no longer an owner of the workspace (superadmin creators stay valid). The same rule for pending email invites in `WorkspaceRepository.redeemInvites`.
- Test: second owner creates an owner link and an email invite, first owner removes them: accept returns 410 and no access; the invited email gets no membership. Demotion to viewer behaves the same. Legit: a current owner's link works.
- Regression: `tests/e2e/workspaces-rbac-share/invite-links.spec.ts`, `members-invites.spec.ts`.

## SEC09 - unauthenticated 500MB body is buffered
- Spec: `tests/e2e/admin/sec-sec09.spec.ts`
- Problem: `server/src/index.ts` runs `express.raw` (500mb) for `/api/admin/system/import` before authentication; the NUL-check `hasNul` then walks every byte of the Buffer.
- Fix: run cookie parsing + `authenticate` + `requireSuperAdmin` before `express.raw` on that path (so the raw body is read only for a superadmin), and make `hasNul` skip Buffers (`Buffer.isBuffer`).
- Test: with node `http.request`, POST to that path without a cookie, header `Content-Length: 104857600`, write 10 bytes and do NOT end; a response with 401 must arrive within 5s. Destroy the request afterwards. Before the fix no response arrives. Legit: the existing system import specs still pass.
- Regression: the specs in `tests/e2e/admin/` that mention `system/import` or system transfer.

## SEC10 - WSDL import follows external imports (SSRF, local file read)
- Spec: `tests/e2e/import-export/sec-sec10.spec.ts`
- Problem: `POST /api/import/wsdl` (`server/src/routes/importExport.ts`) lets `soap` follow `import`/`include` locations to http URLs and local files.
- Fix: pass `soap.createClientAsync(source, { wsdl_options: { overrideImportLocation: () => { throw new Error('External WSDL/XSD imports are not allowed') } } })` and verify nothing else is fetched (xsd include inside `<types>` too). The error must reach the client as 400.
- Test: start a local `http` server inside the test on port 0; import a WSDL whose `<import location>` points to it, and one with an `xsd:include schemaLocation`; assert the server got zero hits and the status is 400. A WSDL importing a local temp file: 400 and no collection created. Legit: a self-contained WSDL imports.
- Regression: `tests/e2e/import-export/import-file.spec.ts`.

## SEC11 - quadratic regex in raw HTTP import freezes the server
- Spec: `tests/e2e/import-export/sec-sec11.spec.ts`
- Problem: chunked decoding in `POST /api/requests/import/raw-http` (`server/src/routes/importExport.ts`; also check `server/src/utils/curlParser.ts` for the same pattern) uses `/^\s*([0-9a-fA-F]+)[^\n]*\n/`, O(n^2) on a long hex line without a newline.
- Fix: make it linear, e.g. `/^\s*([0-9a-fA-F]{1,8})(?![0-9a-fA-F])[^\n]*\n/` or an `indexOf('\n')` based parse. Check that `\s*` cannot backtrack badly either. Same loop must not copy the whole rest per tiny chunk if that is also quadratic.
- Test: body of 400000 `a` characters after `Transfer-Encoding: chunked` must answer within 3000 ms. Legit: a valid two-chunk body decodes correctly.
- Regression: `tests/e2e/import-export/import-curl.spec.ts`.
