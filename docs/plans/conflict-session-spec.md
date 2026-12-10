# Conflict only across client sessions: design spec (conflict-session-spec.md)

## 0. Recommendation (one option)
- **Option A.** Each browser profile or Electron app gets a random client-session id, kept in `localStorage`.
- The axios client sends it on every write as the `X-Client-Session` header.
- The server stores it next to the authenticated user id as `updatedBy` + `updatedBySession`, using the same `UPDATE` (no extra query).
- The server sends both fields in the REST responses and socket payloads.
- The client decides locally: a version is "own" only when `updatedBy === me.id && updatedBySession === mySession`.
- An own version never raises a conflict. Anything else (another user, my Electron app, my other device, an unknown or null session) behaves exactly as today.
- A server-side 409 with a version check is an optional follow-up (phase 4), not part of this change.

## 1. Inventory (origin/dev)

| # | Entity / path | Where | How versions are compared | Origin stored | Origin in the socket event |
|---|---|---|---|---|---|
| 1 | Request save (also covers connections, which are requests) | `client/src/components/request/UrlBar.tsx:710-735` | Client GETs `/requests/:id` and compares `updatedAt` with the tab's `updatedAt`. Newer means a dialog; autosave aborts silently. The GET-then-PUT is not atomic (race window). | `requests.updatedBy` (migration 021). GET adds `updatedByName` (`server/src/routes/collections.ts:436`). | `request:updated` carries the full row including `updatedBy`, but no session. |
| 1b | Connection save | `ConnectionEditor.tsx:450-458` | No check at all: PUT, then adopt `updatedAt`. | as 1 | as 1 |
| 2 | Live request update | `client/src/components/common/SocketSync.tsx:213-249` | remote > tab and clean: `takeServerVersion`. remote > tab, dirty, `_wsdlRefresh`: banner. remote > tab and dirty: `isConflicted`. | n/a | no session |
| 3 | Reconnect refresh | `SocketSync.tsx:52-73` | Clean tabs only: one GET per open tab, take it if newer. Never conflicts. | n/a | n/a |
| 4 | Environments / globals live update | `SocketSync.tsx:192-209` | Dead code: it looks for `tabId === env._id`, but env tabs have a random tabId and no `updatedAt` (`requestStore.ts` `openEnvironmentTab`). | Neither `environments` nor `global_environments` has `updatedBy`; `global_environments` has `updatedAt` only. | `environment:updated`, secrets blanked, no origin |
| 4b | Environment save | `EnvironmentTabEditor.tsx:100-128`, `TopBar.tsx:87-100`, `utils/saveVariable.ts:19-23`, `MissingVariablesModal.tsx:150-160`, `EnvironmentSidebar.tsx:72` | No version check: whole-array PUT, last write wins. **Extra bug:** `EnvironmentTabEditor.tsx:42-50` resets `localVars` whenever `env.variables` changes, so a remote save silently wipes unsaved env edits. | none | none |
| 5 | WSDL "Keep my edits" | `RequestEditor.tsx:333-334` | Sets `isConflicted` even when the refresh was mine (`_wsdlRefresh.byUserId` is known). | n/a | `_wsdlRefresh: {byUserId, by}` |
| 6 | Own rename echo | `client/src/store/collectionStore.ts:761-767` | Adopts the `updatedAt` from the PUT response unless already conflicted. | n/a | n/a |
| 7 | PUT request (server) | `server/src/routes/collections.ts:925-967` | No 409, last write wins. `updatedBy` is set for content edits (`:949`); moves are `silent` (no `updatedAt` bump). Comments are silent (`:988-1010`). | `updatedBy` | the row |
| 8 | WSDL refresh apply 409 | `collections.ts:686-848` | `SCHEMA_CHANGED` on a sha256 mismatch (`:695`, `:750`, inside a transaction with a row lock). `REQUESTS_CHANGED` when a request's `updatedAt` differs from the preview (`:752-759`); the client sends them at `WsdlRefreshDialog.tsx:151`. `PREVIEW_EXPIRED`. | not stamped | `request:updated` + `_wsdlRefresh` tag, `schema:updated` with `byUserId` |
| 9 | Writes that bump `updatedAt` without setting `updatedBy` | WSDL apply `RequestRepository.update` at `collections.ts:~782`, `~810`, `~827`; fork sync `server/src/routes/forks.ts:~603` | The stale `updatedBy` remains, so the change is attributed to the previous editor. | wrong | fork sync emits only `collection:fork-synced`; open fork tabs are not updated live |
| — | No detection | collections, folders, collection variables (`GroupEditModal.tsx:81-84`), profile variables, snapshots, comments (silent), fork sync (hash compare), system import (`onConflict` keep/overwrite is a separate concept) | last write wins | — | — |

No client or session identity exists today. `socket.data` holds only `userId` and `presenceUser` (`server/src/index.ts:125-140`), and the JWT carries `sub`, `tokenVersion`, `auth_time` but no session id.

## 2. Session identity

**Decision: one id per browser profile or app instance, kept in `localStorage`. It is shared by all tabs of that profile and survives reload.**
- `client/src/utils/clientSession.ts`: `getClientSession()` reads `localStorage['reqspace-client-session']` and creates it with `crypto.randomUUID()` if missing.
  - If `localStorage` throws (locked-down private mode), fall back to an id held in memory for that page load.
- The id is not scoped per user. The server always pairs it with the authenticated user, so it is harmless for two accounts in one browser to share it.
- **Electron:** the app loads the server URL in its own BrowserWindow (`main.js:389`), which uses Electron's own Chromium profile and so its own `localStorage`. It therefore gets a different session from the user's Chrome automatically, with no Electron code. Several Electron windows share one session, matching "one app".
- **Why not per tab (`sessionStorage`)?** The owner's line is "my browser vs my Electron / another device", not "tab vs tab". Two more reasons:
  - `sessionStorage` is copied when a tab is duplicated, so the "per tab" id is not even unique.
  - A reload or a reopened tab would turn my own earlier saves into "foreign" ones, which is the false-conflict class the owner wants gone.
- **Why not per socket?** It changes on every reconnect, so own echoes after a reconnect would look foreign. A socket id also cannot answer the save-time GET, and REST writes do not travel over the socket.
- **Why not the JWT or login session?** Today's JWT has no session id. Adding one (`sid`) would mean a token format change and rotation handling. The cookie is also shared by every tab and is reissued on refresh (`middleware/auth.ts:229`), so it would need extra plumbing for no gain over `localStorage`.
- **Tabs of the same browser** still sync live: socket events go to every socket, and a clean tab takes the version silently, as today.
- **Accepted trade-off:** if tab 1 and tab 2 of the same browser both edit the same request and tab 2 saves first, tab 1 is not warned and its later save wins. The owner's rule ("same session never conflicts") asks for exactly this. Only a per-tab id would avoid it.
- **Security:**
  - The header is validated with `/^[A-Za-z0-9_-]{8,64}$/`; anything else is stored as null.
  - The ownership test always includes the server-set `updatedBy` (from the auth middleware, never from the client). So a user who copies or forges another user's session id still cannot suppress that user's conflicts; at most they hurt themselves.
  - Exposure: the session id of the last editor becomes visible to workspace members. It is random and tied to no credential, so the risk is low. If wanted, emit a hash instead (`sha256(session).slice(0,16)`) and have the client compare hashes; storage cost is the same.

## 3. Transport and storage

- **Request:** an axios request interceptor in `client/src/api/axios.ts` adds `X-Client-Session` on POST, PUT, PATCH and DELETE. The API is same-origin, including Electron, so the `cors` setup needs no change. Cost is about 50 bytes per write.
- **Server:** a tiny middleware sets `req.clientSession` (validated, or null).
  - Every content write sets `updatedBy = req.user.id` and `updatedBySession = req.clientSession` in the same `UPDATE`, with no extra query.
  - Enforce it in the repository: `RequestRepository.update(id, patch, { origin: { userId, session } | null, silent })`.
    - When not silent, `origin` is required. `null` means "system" and writes `updatedBy = null, updatedBySession = null`, so stale attribution (point 9) cannot happen.
  - System writers pass `null`: fork sync and any background job.
  - WSDL apply passes the real origin.
- **Migration `035-client-session.ts`** (idempotent, same pattern as 021):
  - `requests.updatedBySession STRING(64) NULL`
  - `environments.updatedBy STRING(36) NULL`, `environments.updatedBySession STRING(64) NULL`
  - `global_environments.updatedBy`, `global_environments.updatedBySession`
  - Add the matching attributes in `server/src/db/sql-models/index.ts`.
  - Add `updatedBySession` to the hand-built JSON at `RequestRepository.ts:113` and to `sqlToRecord`.
  - Add both columns to `systemTransfer.ts:35`; the user-id remap covers `updatedBy` only.
  - Collections and folders: not now, since they have no conflict detection.
- **Indexes:** none. The columns are only read together with their row and never filtered on.
- **DB engines:** a nullable `ADD COLUMN` with no default is metadata-only on Postgres. It is instant on MySQL 8 (InnoDB instant add column) and cheap on SQLite. There is no backfill; null means "foreign".
- **Payload:** about 40 bytes added to `request:updated` / `environment:updated` and to GET. Socket fan-out is unchanged (still one `emitToWorkspace`). The client decides from the payload, so there are no extra GETs per event.
- **Alternatives considered:**
  - **B. No storage, match the socket echo by socket id or a transient session.** This fixes only the live event. The save-time GET, the reconnect refresh, and an event missed while offline cannot tell who wrote the latest version. Rejected.
  - **B2. Client remembers the `updatedAt` values its own PUTs returned (in localStorage).** Zero server change, but fragile:
    - MySQL `DATETIME` has second precision here (no `DATE(3)`), so two sessions saving in the same second collide.
    - The list grows without bound.
    - It does not work after the cache is cleared.
    - Rejected.
  - **C. Integer `version` column with optimistic concurrency.** It fixes the GET-then-PUT race and MySQL's second-precision timestamps. But it is orthogonal to "who": it still needs A to know whether a newer version is own. It becomes the phase 4 option below.

## 4. Client rules

Shared definitions:
- `isOwn(v) = !!mySession && !!v.updatedBy && v.updatedBy === me.id && v.updatedBySession === mySession`
- `newer(v, tab) = tab.updatedAt && t(v.updatedAt) > t(tab.updatedAt)`

1. **Save check** (UrlBar ~710): `if (newer(remote) && !isOwn(remote))`, then show the dialog as today (autosave aborts). An own newer version means PUT directly. Connections (`ConnectionEditor.saveConnection`) stay without a check, unchanged.
2. **SocketSync `request:updated`:**
   - newer and clean: `takeServerVersion` (as today, for own and foreign alike).
   - newer, dirty, `_wsdlRefresh`: banner. The label is "You" only when `isOwn`.
   - newer, dirty, `isOwn`: do nothing (no flag). The tab keeps its edits and its base. The next save passes the check because the latest version is own.
   - newer, dirty, foreign: `isConflicted` (as today).
3. **WSDL "Keep my edits"** (`RequestEditor.tsx:333`): set `isConflicted` only when the refresh version is not own. The banner stores the full request, so `isOwn(hit.request)` is available.
4. **Reconnect refresh:** unchanged (clean tabs only, no conflict path). Optional saving: skip it entirely when no tab is clean.
5. **Server 409:** none for requests in phases 1-3. The WSDL apply 409s stay as they are: they are about the review going stale, not about authorship. This was decided on purpose, and the apply now stamps the origin.
6. **Environments (phase 3):**
   - The env tab stores `updatedAt` on open and on save.
   - SocketSync matches by `tabType==='environment' && environmentId === (env.isGlobal ? 'global' : env._id)`.
   - Clean tab: take the new version (current behaviour).
   - Dirty and foreign: `isConflicted` and keep `localVars`. This fixes the wipe at `EnvironmentTabEditor.tsx:42-50` by not resetting while dirty.
   - Dirty and own: keep the edits.
   - Env save check: send the base version and compare against the store's latest version and its origin. The store is fed by socket events, so no extra GET.

## 5. Edge cases

- **Same user, two tabs of one browser:** same session. No conflict, live sync works, and the last save wins (the accepted trade-off).
- **Browser + Electron:** different `localStorage`, so different sessions, so a warning as today.
- **Two devices, or two browsers or profiles, or incognito:** different sessions, so a warning.
- **Offline, then reconnect:** after a foreign save made while I was away, the save-check GET shows foreign, so a warning. Clean tabs refresh on reconnect.
- **Rollout:**
  - An old client sends no header, so `updatedBySession = null` and everyone treats it as foreign, which is today's behaviour.
  - A new client on an old server finds the field missing, so `isOwn` is false and behaviour is today's.
  - The `version` socket event already reloads stale bundles.
- **Logout / login as another user in the same browser:** same session id, different `updatedBy`, so foreign, which is correct.
- **Viewers:** they cannot write, so nothing changes. Their tabs follow the rules above.
- **Share-link forks and fork sync:** origin null, so the change is foreign in the fork (a source change under my edits gets a warning). Fork creation and imports create new rows, which need no check. Set `updatedBySession` on rows this session creates.
- **Imports / bulk writes / system import:** they create rows or stamp a null origin. System import copies the stored columns.
- **Scripts writing environments** (`saveVariable`, TopBar, MissingVariables): these go through axios, so they carry the header and count as own. A pre-request script's `pm.environment.set` does not conflict with my own open env tab.
- **Refresh WSDL apply:** stamped with the applier's user and session. The banner says "You". "Keep" does not mark a conflict for my own session but does for a teammate's. The `REQUESTS_CHANGED` 409 is unchanged.
- **Moves and comments:** silent (no `updatedAt` bump), unchanged.
- **MySQL second precision:** two saves in the same second can hide a conflict. This already exists today and is fixed only by phase 4.

## 6. Migration, tests, phases

Tests go into existing files only (per CLAUDE.md, no new files).
- `tests/e2e/realtime/realtime-sync.spec.ts`
  - Add: own second tab (`context.newPage()` in the same context, so it shares `localStorage`) saves while the first tab is dirty. Expect no `conflict-indicator`, and the first tab's save shows no dialog.
  - Add: a second context of the same user (models Electron or another device) saves. Expect a conflict, both live and on save.
  - Keep QA-26 (`page.request.put` sends no header, so it is foreign and still warns), D8.3, and "undo cannot step back".
  - Add: own WSDL refresh with "Keep" does not set `isConflicted`.
- `tests/e2e/collections-tree/request-save-flows.spec.ts`: save after an own-session save from another tab shows no dialog. Autosave behaviour is unchanged.
- `tests/e2e/variables-environments/environments-editor.spec.ts` (phase 3):
  - A teammate saves while my env tab is dirty. My edits are kept and the tab is marked conflicted.
  - A clean tab updates.
- Server jest `server/src/tests/db.repositories.test.ts`:
  - The migration adds the columns.
  - `RequestRepository.update` with an origin stamps both fields.
  - `origin: null` clears them.
  - `silent` leaves them untouched.
- Client vitest `client/src/store/requestStore.test.ts`: the `isOwn` helper (missing session, other user, same user with another session). There is no SocketSync unit-test file; cover it in e2e.

Phases (about 1 to 2 days each for one developer):
1. **Server plumbing.** Header middleware, migration 035, model and repository `origin`. Stamp every request writer: PUT, create, WSDL apply at its three update sites, fork sync with null. Return the fields in GET and in emits. Jest tests. No client behaviour change.
2. **Client request rules.** Session util and axios interceptor. `isOwn` in the UrlBar save check, SocketSync `request:updated`, and the WSDL banner and Keep. E2e in realtime-sync and request-save-flows.
3. **Environments.** Server stamps env and global writes and returns `updatedAt`, `updatedBy`, `updatedBySession`. Client: env tab base version, fix the dead lookup and the dirty-edit wipe, and add the save check. Environments-editor e2e.
4. **Optional: server-side version check.** The PUT carries `baseUpdatedAt` (or a new `version` int). Compare inside a transaction. Answer 409 `{code:'STALE', current}` only when the stored version is newer and its origin is not `(user, session)`. This removes the extra GET on every save (efficiency) and closes the GET-then-PUT race. With a `version` int it also fixes MySQL second precision.

Risks:
- Any writer that bumps `updatedAt` without passing an origin would cause silent overwrites. Mitigate by making `origin` required in the repository's type signature.
- The same-browser two-tab overwrite is accepted by the owner's rule; tell the owner.
- An id exposed to teammates: hash it if that is a concern.
- Docs site: only the user-visible behaviour change, the "conflict warnings" wording, needs a note in reqspaceDocs.

### Critical Files for Implementation
- /Users/itayp/projects/reqspace/server/src/routes/collections.ts (PUT request at ~925, WSDL apply at ~686-860)
- /Users/itayp/projects/reqspace/server/src/repositories/RequestRepository.ts (`update`, record JSON ~113) plus `server/src/db/sql-models/index.ts` and new migration `server/src/db/migrations/035-client-session.ts`
- /Users/itayp/projects/reqspace/client/src/components/common/SocketSync.tsx
- /Users/itayp/projects/reqspace/client/src/components/request/UrlBar.tsx (save check ~710) and `client/src/api/axios.ts` (header interceptor)
- /Users/itayp/projects/reqspace/client/src/components/environment/EnvironmentTabEditor.tsx plus `server/src/routes/environments.ts` / `server/src/repositories/EnvironmentRepository.ts` (phase 3)
---

## 7. SQL efficiency review: required changes (APPROVED WITH CHANGES, 2026-12-10). These override sections 3, 4 and 6 above.
1. **`global_environments` has no `updatedAt`** (model `server/src/db/sql-models/index.ts:478-482` has `timestamps: false`; the rename is ignored). Migration 035 adds a version token to it.
2. **Conflict token = `version INTEGER NOT NULL DEFAULT 0`** on `requests`, `environments`, `global_environments` (plus `updatedBySession STRING(64) NULL`, and `updatedBy` on the env tables). `updatedAt` is for display only (MySQL DATETIME is second precision). Increment with `sequelize.literal('version + 1')`; do NOT use Sequelize `version: true` (a static `Model.update` does not bump it).
3. **Server-side check moves to phase 1**, as a single-statement compare-and-set, no transaction:
   `UPDATE requests SET ..., version = version + 1, updatedAt = :now, updatedBy = :uid, updatedBySession = :sid WHERE id = :id AND (version = :baseVersion OR (updatedBy = :uid AND updatedBySession = :sid))`.
   1 row = saved. 0 rows = SELECT current and answer 409 `{code:'STALE', current}`; the client dialog works from `current`; Overwrite resends with `baseVersion = current.version`. NULL session (old client, system write) counts as foreign through SQL NULL semantics. The client GET before every save in `UrlBar.tsx` is removed in phase 2. Covers connections and autosave too.
4. **Environments and globals** (phase 3) use the same CAS (`WHERE id=?` / `WHERE workspaceId=?`) instead of a socket-fed client check. Optionally a server-side per-key merge for script writes (`saveVariable`, TopBar, MissingVariables).
5. **Fork sync** (`forks.ts:~601-614`): `WHERE id=? AND version=<read version>`, skip on 0 rows. **WSDL apply** (`collections.ts:782/810/827`): version CAS per request update, throw `RequestsChanged` on 0 rows; the "Obsolete" move becomes `silent` with no origin stamp.
6. **Migration 035**: one `addColumn` per column in try/catch like 021/031/034, but one combined `ALTER TABLE ... ADD COLUMN ..., ADD COLUMN ...` on MySQL; `SET lock_timeout = '5s'` on Postgres; `down()` must not call Sequelize `removeColumn` on SQLite (it rebuilds the table and drops indexes): make it a no-op or native `ALTER TABLE ... DROP COLUMN`.
7. Also add `version` to `findJsonByCollections` (`RequestRepository.ts:109-114`) and `systemTransfer.ts:35`. Keep the post-UPDATE re-read for the socket emit. No new indexes.
8. **Jest cases**: CAS stale gives 0 rows and 409; own-session newer version passes; null-session row is foreign; same-second conflict caught by `version`.
9. Out of scope, noted: comment add/delete read-modify-write race (`collections.ts:978-1011`).
