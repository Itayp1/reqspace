# File variables: architecture

Status: revision 4, 2026-12-11. Architecture for `docs/plans/file-variables-brief.md` and
`docs/plans/file-variables-spec.md`, with the owner's decisions of rounds 2 to 4 and the simplification review
(goal: the simplest design with the least to maintain, plus a few foundations that remove whole classes of bugs).
Sections 19 to 21 list what each revision changed.
Read against the code at `f4713b8` (dev). No app source was changed. Nothing here was run: every claim about
today's behaviour comes from reading the cited lines.

## 1. Summary

- **No new table, no migration.** The blob store of migration 038 already does content addressing, quota and GC.
  File variables add two `file_refs` owner types and a row shape inside the existing `variables` JSON.
- **Rows are the truth, `file_refs` is a cache.** One function computes the refs of any owner; before GC deletes a
  file it rebuilds the refs of that workspace from its rows. A writer that forgets refs can delay a cleanup but can
  never lose a file.
- **Bytes never ride on a hot path.** Page load, environment switch, editor open, realtime and history carry about
  250 bytes per file variable. Bytes move on upload, on the first Send of a sha, and on export.
- **Resolution is unchanged.** A file variable is simply not resolved: the prepared request keeps `{{invoice}}` as
  written. One step, `fillFiles`, puts the content in just before the transport. History, the Console and scripts
  get the request as written, with no new mechanism.
- **A file row is never a draft.** Every change to it saves that one variable through a keyed `PATCH`; the user's
  other unsaved edits never leave the browser.
- **Temporary file variables `{{temp.x}}`** live in the window's memory as a `File` handle and are never uploaded.
- **Big files:** browser fetch and Electron stream from disk today; the extension is proven with a 2 GB file. No
  transport redesign.
- **"Used by N requests"** is a scan of the requests the client already holds.

## 2. What exists today (verified)

| Piece | Where | Note |
|---|---|---|
| Blob metadata, bytes, refs | `server/src/db/sql-models/index.ts:408-427` | `file_blobs` unique `(workspaceId, sha256)`; `file_blob_data.data` `BLOB('long')`; `file_refs.ownerType` `STRING(16)`, indexes `(ownerType, ownerId)` and `(workspaceId, sha256)` |
| Quota counter | `sql-models/index.ts:400`, `FileRepository.ts:50-62` | one conditional `UPDATE` (`charge`), so two uploads cannot both squeeze in |
| Upload | `server/src/routes/files.ts:41-53` | whole body in memory (`express.raw`, limit `maxFileBytes()`), 2 uploads at a time per process (`files.ts:12-25`) |
| Download | `files.ts:55-65` | `ETag: "<sha>"`, `Cache-Control: private, immutable, max-age=31536000`, `Content-Disposition: attachment` with no file name |
| GC | `FileRepository.ts:165-197`, started at boot and nightly `server/src/index.ts:607-612` | sweeps refs of dead `request` / `snapshot` owners, then deletes unreferenced blobs older than 24 h |
| Carry | `FileRepository.ts:123-147` | `INSERT ... SELECT` inside the DB: bytes do not pass through Node |
| Environment save | `EnvironmentRepository.ts:42-50, 72-80, 91-112` | compare-and-set on `version`, **no transaction** |
| Variables JSON | `sql-models/index.ts:514, 524` | `TEXT('long')`, sealed at rest by `secretJsonAttribute` (`server/src/utils/fieldSecrets.ts:231-236`); validated as `z.any()` (`server/src/schemas/environments.schemas.ts`) |
| Variable resolution | `client/src/utils/varScopes.ts:20-74`, `client/src/utils/dynamicVars.ts:11-33` | every variable becomes a string; resolution is synchronous; an unknown name stays written as `{{name}}` (`dynamicVars.ts:21`) |
| Send | `client/src/utils/prepareRequest.ts:86-174`, `client/src/components/request/UrlBar.tsx:327-332` | one path for Send, runner, load tester and CLI |
| Client file cache | `client/src/store/fileStore.ts:104-121` | a `Map` in memory, never evicted |
| JSON body limit | `server/src/index.ts:292-298` | `MAX_BODY_SIZE` default 5 MB for every JSON route |

## 3. Data model

### 3.1 The variable row
Inside `environments.variables` / `global_environments.variables` (unchanged columns):

```json
{ "key": "invoiceXml", "type": "file", "enabled": true,
  "file": { "sha256": "<64 hex>", "name": "invoice.xml", "size": 1234567, "contentType": "application/xml", "mode": "base64" } }
```

- `mode`: `base64 | asis` ("In a text body: base64 / as is"). It only decides what `{{name}}` gives inside a text:
  the base64 of the bytes, or the file's content exactly as it is. In form-data and the binary body the file is
  always sent as it is.
- The key may not start with `temp.` (reserved for temporary file variables, section 10A).
- A file row has no `value`, `initialValue` or `currentValue`.
- A row with `file` but no `sha256` is valid and means "not set" (import without files, or a file that did not fit
  the target quota). The UI shows the empty file cell.
- About 250 bytes per row. 300 file variables in a workspace add about 75 KB to the environment list payload.

### 3.2 One writer, one check
**Every write of an environment or Globals row goes through `EnvironmentRepository`.** Today three places write
the models directly (`server/src/routes/forks.ts:295-310`, `server/src/routes/workspaces.ts:214-215`,
`server/src/utils/workspaceImport.ts:184-186`); they move behind the repository, so the check and the refs below
cannot be bypassed.

The check, inside the repository:
1. Shape, by a schema for the file row (the rest of `variables` stays `z.any()`): `sha256` matches `SHA256_RE`
   (`FileRepository.ts:15`); `name` and `contentType` at most 255 chars, no control characters; `mode` in the enum;
   the key of a file row does not start with `temp.`.
2. `size` and existence come from the server, not the client: one query
   `SELECT sha256, sizeBytes FROM file_blobs WHERE workspaceId = ? AND sha256 IN (...)` (unique index). A sha the
   workspace does not hold is refused with 400 `An attached file is not stored in this workspace` (the wording of
   `FileRepository.ts:76`). A blob over `fileLimit('variable')` is refused.
3. Skipped when the list has no `type: 'file'` row: a text-only save costs one pass over the array, no query.

Text values get no new server rule (section 9).

### 3.3 Refs: one function, and the rows are the truth
- New owner types: `environment` (ownerId = environment id) and `global` (ownerId = `global_environments.id`). Both
  fit `STRING(16)` / `STRING(36)`.
- **One extractor**, `ownerHashes(ownerType, row)`: for `request` and `snapshot` it is today's `bodyHashes`
  (`FileRepository.ts:34-36`); for `environment` and `global` it is the `sha256` of the file rows.
- **Two callers of it, nothing else writes `file_refs`:**
  - `setRefs(owner)` (today's `FileRepository.ts:108-112`): one owner, called by the repositories on their own
    save, inside the save's transaction. One indexed `DELETE` plus one `bulkCreate` when there are hashes.
  - `rebuildWorkspaceRefs(workspaceId)`: deletes the workspace's refs and writes them again from its requests,
    saved responses, environments and Globals. Called by the bulk paths: system restore, workspace import,
    duplicate workspace, fork, copy. Never by a normal save (it reads every request body of the workspace).
- **GC heals itself.** Before the nightly GC deletes orphan candidates, it runs `rebuildWorkspaceRefs` for each
  workspace that has candidates (once per workspace per run) and checks again. So a path that wrote rows without
  refs, now or in a future change, costs one late cleanup and never a file. Cost: only workspaces that have a blob
  older than 24 h with no ref, at night.
- `casUpdate` (`EnvironmentRepository.ts:42-50`) takes a `transaction`. `update`, `upsertGlobal` and `create` run
  `check -> casUpdate/create -> setRefs` in one transaction; a stale version rolls the refs back with it.
- `EnvironmentRepository.delete` (`:82-84`) deletes the refs of that owner too.

### 3A. Saving one file variable at once

**Confirmed: the scope can be patched by key without the client sending its other drafts.** Today both saves take
the whole list (`EnvironmentRepository.ts:72-80, 91-112`; the editor sends `localVars`,
`client/src/components/environment/EnvironmentTabEditor.tsx:157-158`). A file change must not go that way: it would
save the user's half-typed text edits with it.

**Endpoint** (editor role):
`PATCH /environments/:id/variables` and `PATCH /workspaces/:workspaceId/global-environment/variables`

```json
{ "key": "invoiceXml",
  "set": { "key": "invoiceXml", "enabled": true, "file": { "sha256": "...", "name": "...", "contentType": "...", "mode": "asis" } } }
```
`"remove": true` in place of `set` deletes the row. `set.key` different from `key` renames. Only file rows.

**Server, one transaction, no row lock** (portable on the three engines):
1. Read the row (`version` = v, unsealed `variables`).
2. Replace the row with that `key`, or append it, or remove it. A new or renamed key that already exists: 409.
   Check that one row (3.2: one query on `file_blobs`).
3. `UPDATE ... SET variables, version = version + 1, updatedBy = <user>, updatedBySession = NULL
   WHERE id = ? AND version = v`. Zero rows updated means someone saved in between: go to 1, at most 3 times,
   then 409.
4. `setRefs` for the scope, commit. Emit `environment:updated` with the whole row as the full save does
   (`server/src/routes/environments.ts:96, 128`): other clients need no new handler and the payload is metadata.

Cost: 1 read, 1 blob check, 1 update, 2 small statements on `file_refs`. Response: the saved row, the new `version`
and `usedBytes`, not the whole scope.

**Conflicts.** A patch of one key merges with any other change by construction, so a stale editor is not refused
for adding a file. Two people replacing the same file at the same moment: the last one wins, as everywhere else.

**Conflict-session rules stay true with one rule: a patch always stamps a NULL session.**
- The full save passes for "the base version, or a newer one by the same user + session"
  (`EnvironmentRepository.ts:47`); a NULL session never matches (`:40`). So a patch can never make somebody else's
  save look like the author's own. Case: A edits text on v5; B saves v6; A adds a file (v7, NULL session); A's
  full Save with base 5 gets the 409 dialog, as it should.
- The author's own editor, on the patch response: replaces that row in the buffer and the store, and moves its
  base version to the new one **only when the new version is old + 1** (nobody saved in between). Its later full
  Save then passes on the version itself.
- Other users with unsaved edits get the conflict banner as for any save (`SocketSync.tsx:204-219`).
- Accepted cost: the same user with unsaved edits in a second tab of the same browser sees the banner after their
  own patch.

**File rows are never drafts.** In `EnvironmentTabEditor.tsx` every change to a file row goes through the patch and
nothing else: add, replace, paste, mode, rename (on blur or Enter), enable / disable, delete. Text rows keep Save.
- Delete asks first (`Delete {{contract}}? 3 requests use it.`), then sends `remove: true`. No Undo.
- Whenever the store's copy of the scope changes (socket, patch response, reload), the editor takes the file rows
  from the store and keeps its text-row drafts: the effect at `:60-75` keeps a dirty buffer today, it gains this
  merge. `markDirty` (`:78-90`) then sees equal file rows on both sides, so a file change never lights the dirty
  dot, and a full Save always carries the current file rows.
- The client sends the patches of one scope one after another, not in parallel, so they do not race each other's
  version. Each is a small write and one `environment:updated` of metadata.

Upload first, then patch. If the patch fails the blob is unreferenced and is collected.

### 3.4 Limits in one function
`fileLimit(use)`, `use` = `'request'` (1 MB, `FILES_MAX_FILE_KB`) or `'variable'` (6 MB, new
`FILES_MAX_VARIABLE_KB`, default 6144). Read by the upload route, `checkBody`, the environment check, the
workspace import and `GET /workspaces/:id/files` (which feeds the client's messages). The MySQL cap of section 13
is applied inside it, so it holds everywhere at once.

### 3.5 Quota: counted once per sha
Already true and owner-agnostic: `file_blobs` is unique per `(workspaceId, sha256)`, `charge` runs only when a new
blob row is created (`FileRepository.ts:89-94`), and GC counts refs of any owner type (`:186`). A file used by a
request and by two variables is one blob, one charge, three refs.

Change: default quota 100 -> 200 MB (`FileRepository.ts:14`, client default `fileStore.ts:22`).

Accepted: replacing a file uploads the new one before the old one is collected, so at a full quota the replace is
refused until the nightly GC. The storage-full string already tells the user to delete files.

### 3.6 GC changes
- Add `['environment', SqlEnvironment]` and `['global', SqlGlobalEnvironment]` to the dead-owner sweep
  (`FileRepository.ts:167`).
- The blob pass does one `count` per blob (`:186`); at several million blobs that is millions of queries per
  night. Page with an anti-join so only orphans come back:
  `SELECT id ... FROM file_blobs b WHERE b.id > :after AND b.createdAt <= :cutoff AND NOT EXISTS (SELECT 1 FROM
  file_refs r WHERE r.workspaceId = b.workspaceId AND r.sha256 = b.sha256) ORDER BY b.id LIMIT 50`. Portable on the
  three engines.
- Rebuild before delete (3.3).

## 4. APIs

| Route | Change |
|---|---|
| `PUT /workspaces/:id/files/:sha256` | Body limit becomes the larger of the two limits (`files.ts:28-29`). Single request, not chunked: at 6 MB a chunk protocol buys nothing, and the DB driver needs the whole buffer for one BLOB parameter. Peak memory: 2 uploads x 6 MB per process (`files.ts:12`). |
| `GET /workspaces/:id/files` | Adds the variable limit. |
| `GET /workspaces/:id/files/:sha256` | No change. ETag and immutable caching are already there. |
| `PATCH .../variables` (new, editor) | Saves one file variable (3A). |
| Environment routes | Same URLs and payloads. |
| Request save | `checkBody` (`FileRepository.ts:72-77`) also checks the blob size against `fileLimit('request')`, so the 1 MB rule for request files holds now that the upload route takes 6 MB. |
| Metadata list | None: the metadata is the variables JSON the client already loads. |

Roles are unchanged: viewer downloads (`files.ts:55`), editor uploads (`files.ts:41`) and saves environments
(`environments.ts:86, 116`).

The client does not upload a file whose sha is already in a file variable of the loaded scopes; otherwise it just
uploads (a repeated upload of stored content costs the server nothing but the body, `FileRepository.ts:89-90`).

`compression()` (`index.ts:289`) does not gzip `application/octet-stream`; keep the content type (`files.ts:64`).

Operators: a reverse proxy in front must accept 7 MB bodies on the files route (nginx default is 1 MB). This goes
into reqspaceDocs with the two environment variables.

## 5. Hot paths and their cost

| Path | Server | Client | Bytes moved |
|---|---|---|---|
| Page load | as today: `findByWorkspace` + `findGlobal` (`EnvironmentRepository.ts:64-66, 86-88`), no `file_blobs` / `file_refs` read | parse | +~250 B per file variable |
| Environment switch | none | nothing to do: names are filled at Send | 0 |
| Open Global / environment editor | none | render rows; used-by from memory (section 6) | 0 |
| Open a request | none | compare shas in memory | 0 |
| Add / replace / delete one file variable | 3A: 1 read, 1 blob check, 1 update, 2 statements on `file_refs` | upload first | the file once; the patch is ~300 B |
| Save an environment (text rows) | +1 indexed `SELECT` on `file_blobs`, +1 `DELETE` and +1 `INSERT` on `file_refs`, only when the scope has file rows | none | metadata only |
| Send, no file variable in the request | none | nothing extra | 0 |
| Send, file cached | none | base64 (about 10-20 ms for 6 MB with native `toBase64`, `client/src/transport/browser.ts:11-16`), one replace | 0 |
| Send, first use of a sha | 1 `GET` per distinct sha, or 0 when the browser HTTP cache has it | same | file size, once |
| Send with a temporary file variable | none | reads the `File` (text body) or hands the handle to the transport | 0 to the reqSpace server |
| Realtime `environment:updated` | emit of the row | apply (`SocketSync.tsx:183-199`) | metadata only |
| History, Console, scripts | unchanged | get the request as written | no file content |
| Nightly GC | anti-join pages; a rebuild only for workspaces with orphan candidates | none | 0 |

Realtime note: an event for a scope that has a secret variable makes every client refetch the scope
(`SocketSync.tsx:184-198`). That is today's behaviour and still metadata only. A replaced file is a new sha in the
metadata; clients fetch the new bytes on their next Send.

## 6. "Used by N requests" (question 1)

**Neither a maintained index nor a server query. The client computes it.**

- The client loads the whole workspace with bodies: `client/src/store/collectionStore.ts:411` calls
  `/tree?full=1`, which returns the requests' JSON columns as stored (`server/src/routes/collections.ts:173-177`).
- One pass over the requests in memory builds `Map<name, requestId[]>`: `{{name}}` in URL, params, headers and
  body text (the pattern of `client/src/utils/missingVariables.ts:49`, names trimmed as `dynamicVars.ts:17` does),
  plus `{ var: name }` in form-data rows and the binary body.
- A plain memoised scan when the editor opens, keyed on the store's request list. A workspace of 5,000 requests of
  5 KB is a 25 MB scan, tens of milliseconds. Slice it only if it proves slow.
- The delete confirm, the temporary variables' save warning and their rename use the same map.

Why not an index: it would add writes to every request save (the hottest write path) for a number shown in one
editor, and variable names are shared with text variables, so it would index millions of name rows.

## 7. Resolution and filling

### 7.1 How it works (client, shared with the CLI)
1. **Resolution does not know file content.** A file variable is left out of the value map, so `resolveText`
   (`varScopes.ts:62-74`) leaves `{{name}}` as written, the way it leaves any name with no value
   (`dynamicVars.ts:21`). Tooltips, codegen and saved responses need no change.
2. **Shadowing.** A file row in the environment must hide a text row of the same name in Global. `varMap`
   (`varScopes.ts:34-51`) deletes from the map every name whose winning row is a file row, and returns those rows
   beside it (`files: Map<name, FileVar>`). Temporary variables join `files` as the lowest layer.
3. **`fillFiles`, inside the shared prepare path.** `prepareRequest` (`prepareRequest.ts:86`) returns
   `{ payload, baseUrl, wire }`. `payload` is the request as written. `wire()` (async) returns the payload for the
   transport: it replaces `{{name}}` for the names in `files` in the URL, header values, the text body and
   form-data text values, in one pass, and does not look inside what it inserted.
   - mode `base64`: the base64 of the bytes.
   - mode `asis`: the bytes decoded as UTF-8 (strict; a BOM is dropped), inserted exactly as they are: `{{x}}`
     inside the content is not replaced. Not valid UTF-8 -> `Not sent`:
     `{{name}} is not a text file. Switch it to base64.`
   - urlencoded body: the name arrives percent-encoded from `URLSearchParams` (`prepareRequest.ts:132-134`), so
     `wire` also matches `%7B%7Bname%7D%7D` and inserts the value through `encodeURIComponent`.
   - No file name in the request: `wire()` returns `payload` itself. A request without file variables pays nothing.
   - Not filled: auth fields (a name inside Basic auth is already base64-encoded by then). Documented.
4. Send, the runner, the load tester and the CLI all call `prepareRequest`, so none can forget the fill, and
   whatever they log or store is `payload`, which never holds file content.
5. **Scripts get metadata only.** `client/src/utils/scriptHost.ts:191` passes the scope values to the sandbox
   worker; a file variable goes as a small frozen object `{ type: 'file', name, size, sha256, contentType }`
   (no `sha256` for a temporary one). `pm.environment.get('fileVar')` returns it; `pm.variables.replaceIn` leaves
   `{{fileVar}}` as written (the worker's replace skips non-strings). `writtenVariables` (`scriptHost.ts:85-90`):
   a `set` on a file row turns it into a text row in the store, as script writes do today.

### 7.2 Size of a file inside a text (question 2, second half)
- **Per variable: 6 MB of bytes** (8 MB of text as base64, 6 MB as is), stored or temporary. A bigger temporary
  file in a text is `Not sent`: `{{temp.x}} is {size}: too big for a text body (6 MB). Use it in a file field.`
- **Per request: 32 MB of text body after filling** (one client check). Reason: the extension sends the body in
  one JSON port message, capped at 64 MiB (`extension/background.js:63`, `extension/content.js:167`); Electron
  copies the string over IPC (`client/src/transport/electron.ts:36`). Over it: `Not sent`, with the size.
- **Built at once, not streamed, not memoised.** Encoding 6 MB takes 10-20 ms; a cache of strings is not worth
  its code.

### 7.3 History, Console, scripts, saved responses
They receive `payload`, the request as written, so there is nothing to strip:

| Consumer | Where | Change |
|---|---|---|
| History | `UrlBar.tsx:332` builds `sentSnapshot` from the prepared payload, posted at `:301` | None, as long as the transport gets `wire()` and history keeps `payload`. (If the filled body went there, a body over 5 MB would fail with 413, `index.ts:292`, and the list parses every row's request JSON, `server/src/routes/history.ts:62-66`.) |
| Console | `UrlBar.tsx:429` | None. |
| Test script | `UrlBar.tsx:378-391` | None. |
| Runner | `client/src/components/collection/CollectionRunnerModal.tsx:199-209` | Send `wire()`, keep `payload`. |
| Saved responses, text | `client/src/store/snapshotStore.ts:71` | None: the name stays written. |
| Saved responses, file parts | `server/src/repositories/SnapshotRepository.ts:150-156` refs any `sha256` on a file entry | The client writes a `{ var }` row as `{ var, sha256, size, value: name }` when it saves the response, so the saved response keeps the exact file alive. |

## 8. Client byte cache (question 3)

- **Memory, bounded at 64 MB**, key `workspaceId/sha256`, least recently used out. It replaces the unbounded `Map`
  at `fileStore.ts:104` (fine for 1 MB files, not for hundreds of 6 MB ones).
- **The browser HTTP cache, no code.** The download is already `private, immutable, max-age=1y` with an ETag
  (`files.ts:58`), so a reload or a second tab is served from disk without reaching the server. One check when
  building: the API client must not send `Cache-Control: no-cache` on this route.
- **IndexedDB: not built.** It would repeat what the HTTP cache gives, add an eviction policy to maintain, and
  leave file contents on shared machines after logout.

## 9. Upload paths in the client

- Pick / drop / paste base64 -> bytes in the tab -> `sha256Hex` -> `PUT` (skipped when the sha is already a file
  variable of the loaded scopes) -> `PATCH` of that one variable (3A).
- `sha256Hex` reads the whole blob into memory (`client/src/utils/sha256.ts:35-39`). **Hash only files at or under
  the variable limit.** For the "same file as a variable" hint on a picked file: compare `size` with the file
  variables first and hash only on a size match, so a 1 GB pick is never hashed.
- Paste base64: decode in the client, upload the bytes.
- **A text value over 256 KB is not moved by itself.** The row says `This value is too long for a variable. Save
  it as a file variable` with a button. The button uploads the effective value (`currentValue || initialValue`,
  the precedence of `varScopes.ts:23`) as a `text/plain` file, mode `asis`, and replaces the row through the patch.
  When the other value was set and differs, the toast says once that it was dropped; nothing about it is stored.
  The check is in the client, on rows changed in this edit only; the server has no new rule, so old scopes and
  API writers keep saving. As a file "as is", `{{x}}` inside the text is no longer replaced; the button's help
  line says so.
- Base64 runs in a text body (the blue bar): hash on idle, only for runs over 64 KB of text, and only when a file
  variable has the matching decoded size. Never on a keystroke.

## 10. Big files through each transport (question 2, first half)

"Big" = a `File` the window holds, any size, not stored: a temporary file variable (10A).
`client/src/utils/fileBody.ts:5-6` already defines parts as `Blob`s.

### Browser fetch: no change
`browser.ts:132-148` appends the `File` to a `FormData` or passes the `Blob` as the body; the browser reads it from
disk while sending and sets `Content-Length`. Nothing in our code reads the file.

### Electron: already streamed; one check added
- Renderer: a picked file goes by index, not bytes (`electron.ts:12`); the preload turns it into a path the page
  cannot forge (`preload.js:5-16`).
- Main: `fs.openAsBlob(path)` (`electron/httpRequest.js:83-85`), multipart as one `Blob` over the file blobs
  (`:88-104`), exact `Content-Length` (`:199`), piped into the socket with backpressure (`:209`). A 307/308
  redirect rebuilds the body from the path (`:217-226`).
- A blob with no path is read whole and copied over IPC (`electron.ts:13`). That is fine for stored files (at most
  5 x 6 MB per Send). For a big `File` without a path (dragged from another application) it would fill memory.
  Change: one check in `prepareBody`: a pathless blob over 64 MB is `Not sent`, `Choose the file from disk`.

### Extension: no change
- The `File` crosses to the content script by structured clone (`client/src/transport/extension.ts:234-248`), goes
  to the service worker in 1 MiB slices with 4 in flight (`content.js:89-90, 114-125`), and each chunk becomes a
  `Blob` at once (`background.js:63-87`), so the JS heap stays small and Chrome keeps the staged file on disk.
- The owner has sent a 2 GB file through it. Nothing to redesign.
- One message: a failed `Blob` write in the worker is reported as `Not enough disk space to send this file through
  the extension` instead of the generic text (`content.js:165`).
- The text body travels in the single `SEND` message (`content.js:167`); the 32 MB check of 7.2 keeps it under
  the 64 MiB port limit.

### Server proxy: does not exist
The relay was removed (commit `c53b2e2`, noted in `tests/e2e/platform/transport.spec.ts:23`); only an unused schema
is left (`server/src/schemas/proxy.schemas.ts`). Nothing to change.

### File variables as file parts (all transports)
A `{ var: name }` row resolves to the cached `Blob` (at most 6 MB) with the variable's `name` and `contentType`,
or to the `File` of a temporary variable, then follows the paths above. `filePart` / `binaryBody`
(`fileBody.ts:22-37`) get the lookup. `missingFileKey` (`fileBody.ts:16-20`) also reports a `{ var }` whose name
is not a file variable in the active scopes; Send is blocked in `UrlBar.tsx:256-260` with the spec's string.

Request rows: `{ type: 'file', key, value: '', var: 'name' }` and `binary: { var: 'name' }`, with no `sha256`
(the reference is by name). Server schema `server/src/schemas/collections.schemas.ts:59-73` gets the optional
`var`; `client/src/utils/requestPayload.ts:18-25, 49` keeps it. `ownerHashes` ignores such rows, so a request holds
no ref to a variable's blob. The 5-file rule (`FileRepository.ts:74`) counts `sha256` rows plus `var` rows, except
temporary ones.

## 10A. Temporary file variables `{{temp.<name>}}`

### What it is in the code
- A map in `fileStore.ts`, beside `local` (`fileStore.ts:25`): `temp: Record<name, { file: File | Blob, name, size,
  contentType, mode }>`. Memory of the browser window. Not persisted, not cached, not sent over the socket. No
  upload, no blob, no ref, no quota.
- It holds the picked `File` **object itself**, never a copy or a slice: the handle costs no memory whatever the
  size, and Electron needs the original object to get its path (`preload.js:8`; `fileStore.ts:117` slices a blob
  to set its type, which must not be done here). A pasted base64 has no file behind it: its decoded bytes (at
  most 6 MB) are held as a `Blob`.
- It replaces the request files that are "sent only from this tab" (states `toobig`, `limit`, `quota` of
  `fileStore.ts:18, 89`): such a pick now makes a temporary variable and the row holds `{ var: 'temp.x' }`.
  `fileId` and the `local` map remain only for a file that is being uploaded to be saved with the request.

### Lifetime
| Event | Result |
|---|---|
| Window reload or close, Electron window close or app restart | Gone. Nothing to clean up anywhere. |
| Switching request tabs, workspace or environment inside the window | Kept: every request of the window can use it. |
| Logout | Cleared. |
| The file is changed or deleted on disk | Kept in the list; the next Send fails to read it: `Not sent`, `The file for {{temp.x}} can no longer be read. Choose it again.` |
| "Keep it as a variable" | Upload + patch (3A, only up to 6 MB), then `{{temp.x}}` and `{ var: 'temp.x' }` are renamed in the open request tabs of this window, and the entry is removed. Requests that are not open are not touched. |

Another window of the same browser does not see it (`Temporary · this window`).

### Names and precedence
- New names may not start with `temp.`: the name fields refuse it, and the server refuses it for file rows (3.2).
  No other code: if an old text variable happens to be called `temp.something`, it simply wins, as any stored
  variable does.
- Temporary entries are the lowest layer of `files` (7.1). Iteration data and script locals still override, as
  for every variable.
- `{{temp.invoice}}` matches the existing pattern (`dynamicVars.ts:16`): no parser change.

### Send
| Use | What happens |
|---|---|
| Form-data File row / binary body | The part's `blob` is the `File`. Any size. Browser: streamed by `fetch`. Electron: by path from disk (`electron.ts:12`, `httpRequest.js:83-85, 209`); a pathless one goes as bytes, refused over 64 MB (section 10). Extension: as section 10. |
| Text body, URL, header | `wire()` reads the file at Send (`arrayBuffer`), base64 or as is. Cap 6 MB (7.2). Not hashed. |
| Collection runner and load tester in the window | Same context (`client/src/utils/appRequestContext.ts:10-24`), so they fill it; a big file is read from disk again for each request. |

### History, Console, scripts, saved responses
- As written everywhere: the text shows `{{temp.x}}`; a file part shows name and size
  (`client/src/utils/historySnapshot.ts:7-19` already drops the blob) plus `var: 'temp.x'`.
- Restoring from history in the same window works while the entry exists; later it is "not set".
- A saved response keeps name and size of a temporary file part and no ref.
- Scripts get `{ type: 'file', name, size, contentType }`.

### A saved request that holds `{{temp.x}}`
- Stored: the text `{{temp.x}}` inside the body, URL or header string, or a file row
  `{ type: 'file', key, value: '', var: 'temp.x' }` / `binary: { var: 'temp.x' }`. Nothing of the file.
- Temporary rows do not count toward the 5 files of a request (they are where the 6th file goes). The server
  counts `sha256` rows plus `var` rows whose name does not start with `temp.`.
- On save the client scans the request for `temp.` names (the scan of section 6) and shows the spec's warning with
  "keep it as a variable". The server stores the text as it is.
- **After a reload, in another window, or for another user:** the name has no file. The row shows the not-set
  state with the temporary wording; a text use is reported by the missing-variables check (`UrlBar.tsx:262-282`)
  with the same wording; Send is blocked with `Not sent`. The request is intact: picking the file again as a
  temporary variable of the same name makes it work at once.
- The file-name stem is visible to workspace members through the name (`temp.invoice`). Nothing else leaks.

### CLI runner and server side
- The CLI has no temporary files. A request that uses a `temp.` name fails with
  `"{{temp.invoice}}" is a temporary file: it exists only in the app window that added it`, for a text use and for
  a file field, and the run goes on (the error path of `client/src/cli/run.ts:129-131`). Without this a text body
  would be sent with the literal `{{temp.invoice}}` in it.
- Shared code: `wire()` throws for a `temp.` name that has no entry; the app turns it into `Not sent`.
- Export, fork, copy, share: the name travels as text, never a file.

## 11. Export, import, fork, copy, share link (question 4)

### Environment / Globals export and import: in the client, up to 50 MB of files
- Today `exportEnvironment` builds one string and a `data:` URL through `encodeURIComponent`
  (`client/src/utils/exportFiles.ts:22-45`). Change: a `Blob` and an object URL (as `exportCollection` does,
  `:8-14`). With `Include files` on, the JSON gets `"_reqSpace_files": { "<sha>": { "contentType", "data":
  "<base64>" } }`; each file is one Blob part made from the cached bytes. It stays one JSON document; Postman reads
  `values` and ignores the rest. Without files, a file variable is exported by name and metadata only.
- **Over 50 MB of files the export with files is refused:** `These files are {size}. Export without files, or ask
  an admin for a workspace export.` (About 70 MB of JSON is what a browser parses comfortably on import.)
- Import keeps today's client path (`client/src/components/collection/ImportModal.tsx:205, 260-279`): parse, then
  for each file in the section check its sha and upload it (`PUT /files`), then create the environment with the
  file rows. **A quota refusal stops before the environment is created**, so there is no half import; the files
  already uploaded have no ref and are collected. A variable whose bytes are not in the file becomes a "not set"
  file row (3.1).
- No new server route.
- Accepted cost: a scope with more than 50 MB of files travels only through the workspace export, which is for
  admins today.

### Workspace export / import (admin, streamed today)
- `workspaceDump` (`server/src/routes/admin.ts:628-678`) collects hashes from request and saved-response bodies
  only: add the file rows of environments and Globals (`ownerHashes`).
- **Globals travel with the workspace.** Today the dump has no Globals section (only `environments`,
  `admin.ts:666`).
  - Export: a `globals` section with the one `global_environments` row, emitted before `files`.
  - Import (`workspaceImport.ts:108`, the `MODELS` map): the target always has a Globals row
    (`workspaces.ts:72`), so this is a merge. Mode `overwrite`: the file's list replaces the target's. Mode
    `append`: keys the target does not have are added, existing keys stay. Through the repository; one
    `environment:updated` so open editors see it.
  - An export file from before this change has no `globals` section: the target's Globals are left alone.
- **Size by use.** `importWorkspaceFile` skips any file over the request limit (`workspaceImport.ts:123`), which
  would drop every 1-6 MB variable file without a word. One condition: the limit is `fileLimit('variable')` when
  the sha is used by a variable, else `fileLimit('request')`. It is known at that point because the `files`
  section is last in the dump (`admin.ts:668-677`), after all rows.
- Environment rows go through the repository; a sha that was not stored becomes "not set". The import ends with
  `rebuildWorkspaceRefs`.

### System backup
`applyImport` deletes all refs (`server/src/utils/systemTransfer.ts:422`) and rebuilds them for requests and saved
responses only (`:392, 523, 529`). It calls `rebuildWorkspaceRefs` per workspace instead, which knows every owner
type. Even if it did not, GC would rebuild before deleting (3.3).

### Fork, copy, duplicate
- `carry` (`FileRepository.ts:123-147`) over the variable hashes, then the `sha256` of whatever did not fit the
  target quota is removed from the row (the `withoutHashes` idea, `:39-47`). No bytes through Node.
- Call sites: `environments.ts:149-154` (only when the target workspace differs), `forks.ts:295-310`,
  `workspaces.ts:214-220` (add the hashes to the existing `carry` call at `:220`). All through the repository.
- A viewer's fork copies file variables: viewers may download them anyway.

### Share link: files do not travel (owner decision, v1)
- No public download route, no new owner type, no change to the rule in code ("Files are never shared",
  `server/src/routes/share.ts:61-65, 95-96`).
- When a link freezes an environment's variables (`share.ts:482-523`), a file variable is stored as
  `{ key, file: { name, size }, notShared: true }`: no sha, no content type. The public page lists it with name and
  size, marked `Not shared` (`share.ts:373` maps the list for the recipient).
- For the recipient `{{name}}` is not set.

## 12. CLI runner and Electron

- The CLI prepares with the same modules (`cli/run.ts:105-115`) and sends with the Electron request code
  (`client/src/cli/main.ts:7, 65`), so `wire()` and the streaming of section 10 apply as they are.
- Today a file field throws (`run.ts:55-57, 113-114`). Change: `filePart` / `binaryBody` resolve `{ var }` rows.
  Rows with a saved request file keep throwing (a collection file carries no files).
- Bytes: with `--server`, `GET /api/workspaces/:id/files/:sha` with the token (`main.ts:68-103` already reads the
  environments), written to `os.tmpdir()/reqspace-cli/<sha>` and passed as `filePath`, so the request code streams
  it from disk (`httpRequest.js:83-85`). With an environment file: from its `_reqSpace_files` section (at most
  50 MB by the export rule, so `readFileSync` + `JSON.parse`, `main.ts:47-50`, is enough).
- Text bodies: `Buffer.toString('base64')` or the UTF-8 text for `asis`, same checks.
- Temporary variables: never available; the request fails with a clear message (10A).
- Electron app: nothing beyond section 10. In offline mode the server is local, so a byte fetch is a local read.

## 13. Database specifics

| Engine | Concern | Action |
|---|---|---|
| SQLite (WAL) | A 6 MB insert writes 6 MB to the WAL and holds the single writer for tens of milliseconds. Bytes are in their own table, so metadata scans do not touch them. Bulk paths already checkpoint (`FileRepository.ts:200-202`, `systemTransfer.ts:561`). | None. SQLite is the desktop and small-team engine; the TB-scale target is not a SQLite deployment. |
| Postgres | Sequelize inlines the buffer as a hex literal: 12 MB of SQL text per 6 MB upload. Every byte is WAL-logged and replicated; `pg_dump` time grows with total bytes. | Keep Sequelize `logging: false` (`server/src/db/sequelize.ts:22, 70, 85`). Docs: do not run `log_statement = all`, it would write file contents into the server log. |
| MySQL / MariaDB | The statement must fit `max_allowed_packet`: about 2 x size as hex. MySQL 8 default 64 MB is fine; MySQL 5.7 default 4 MB is not, MariaDB default 16 MB barely. `carry` is server-side and not affected. | At boot read `@@max_allowed_packet` and cap the variable limit inside `fileLimit` at `(packet - 64 KB) / 2`; one log line when it lowers the limit. One docs line: set it to 64 MB or more. |

### Object storage later, and the seam
- Trigger: total blob bytes pass what the DB backup window or replication can carry (order of 50-100 GB on
  Postgres), well before the TB range of the scale target.
- **The seam, kept from day one: only `FileRepository` reads or writes `file_blob_data`.** Two reads elsewhere
  (`systemTransfer.ts:239, 377`) move behind it. Byte access then lives in five spots: `put` (`:94`), `get`
  (`:103`), `carry` (`:138-141`), `deleteByWorkspace` (`:156`), GC (`:187`).
- When the day comes: a `storage` column on `file_blobs`, keys `ws/<workspaceId>/<sha256>`, `carry` as a
  server-side object copy, download as a short-lived signed redirect. No interface and no column before a second
  backend exists.

## 14. Failure modes and limits

| Case | Behaviour |
|---|---|
| File over the variable limit | Client stops early; server 413 from `express.raw`. Spec string. It can still be a temporary variable. |
| Quota full | 413 `FILES_QUOTA` (`files.ts:49-50`). A replace at a full quota waits for the nightly GC. |
| Save names a sha the workspace does not hold | 400, nothing saved (3.2). |
| Stale environment version (full Save) | 409 as today (`environments.ts:80-83`); refs roll back with the transaction. |
| Patch loses the version race 3 times | 409; the uploaded blob is collected if unused. |
| Same file variable replaced by two people | Last one wins. |
| A writer forgot the refs (any path, now or later) | GC rebuilds the workspace's refs before deleting; nothing is lost (3.3). |
| Upload done, variable never saved | Blob unreferenced; collected after 24 h; quota returns then. |
| Blob missing at Send | `GET` 404 -> `Not sent`, row shown as not set, asks to choose the file again. |
| Variable not set in the active scope | Send blocked with the spec string (section 10). |
| `{{temp.x}}` after a reload, in another window, for another user, in the CLI | Not set: Send blocked / CLI request failed, with the temporary wording (10A). |
| Temporary file changed or deleted on disk | `Not sent`, choose it again (10A). |
| `asis` file that is not UTF-8 used in a text | `Not sent`, switch to base64 (7.1). |
| Text body over 32 MB after filling | `Not sent` with the size (7.2). |
| Variable replaced while a Send is preparing | The Send uses the sha it read; shas are immutable. |
| Electron: big file without a path | `Not sent`, choose it from disk (section 10). |
| Extension: disk too small | Clear message (section 10). |
| Environment import refused by quota | No environment created (section 11). |
| Environment export with more than 50 MB of files | Refused with the message of section 11. |
| MySQL packet too small | Variable limit lowered at boot, shown in the UI (section 13). |

| Limit | Value | Enforced |
|---|---|---|
| File variable | 6 MB (`FILES_MAX_VARIABLE_KB`) | server: `fileLimit('variable')` at upload and at save |
| Request file | 1 MB (`FILES_MAX_FILE_KB`) | server: `checkBody` by blob size |
| Workspace storage | 200 MB (`FILES_MAX_WORKSPACE_MB`) | server: `charge` |
| Files per request | 5, `sha256` rows + `var` rows; temporary rows not counted | server: `checkBody` |
| Temporary file variable | file field: no limit; text body: 6 MB | client |
| Text value | over 256 KB: the row asks to save it as a file variable | client |
| Text body after filling | 32 MB | client |
| Environment export with files | 50 MB of files | client |
| Memory byte cache | 64 MB | client |

## 15. Sealing and leaks (question 5)

- Variable metadata (name, content type, sha, size) lives only in the sealed `variables` JSON. Nothing else stores
  the file name.
- `file_blobs.contentType` is not sealed (`FileRepository.ts:93`); it comes from the `X-File-Type` header
  (`files.ts:47`). Rule for the client: send only the MIME type there, never the file name.
- Download sends `Content-Disposition: attachment` with no file name (`files.ts:64`); the client names the
  download from the metadata. Keep it so.
- Audit log: environment updates record id and name only (`environments.ts:95, 127`). The patch route records the
  same; no variable or file names in `details`.
- Realtime: the whole row with secret values blanked (`environments.ts:96, 128`), sent to the workspace room
  (`server/src/socketUtils.ts:32-36`). It carries file name, type, size and sha to all members including viewers,
  which matches the roles (viewers may download). No bytes.
- Server logs: the download URL contains the sha, a fingerprint of the content. Acceptable inside access logs; do
  not log it elsewhere.
- **Blobs are not sealed (owner decision, as request files).** Client certificates belong in the sealed
  Certificates screen. The docs page and the empty file cell say so.
- A share link shows only the name and size of a file variable, marked `Not shared`.
- Temporary file variables never reach the server; only their name does, inside a saved request.

## 16. Phased plan

Each phase ships alone. Tests go into the existing files named here; no new test files. E2E specs are written in
their phase and run once at the end, smallest slice first. Each phase with a visible change updates reqspaceDocs.

| Phase | Ships | Main files | Tests go into |
|---|---|---|---|
| **1. Server core** | `fileLimit(use)` with the MySQL cap; upload body limit; `checkBody` size rule; `ownerHashes`, `setRefs`, `rebuildWorkspaceRefs`; GC: two new owner types, anti-join, rebuild before delete; `EnvironmentRepository` as the only writer of environment rows (forks, duplicate workspace, copy move behind it, with `carry`), file-row schema, save + refs in one transaction; the single-variable `PATCH` (NULL session, version retry); system restore and workspace import call the rebuild; workspace import size by use; byte access only in `FileRepository`; quota default 200 | `FileRepository.ts`, `EnvironmentRepository.ts`, `schemas/environments.schemas.ts`, `routes/files.ts`, `routes/environments.ts`, `routes/forks.ts`, `routes/workspaces.ts`, `utils/systemTransfer.ts`, `utils/workspaceImport.ts` | `server/src/tests/db.repositories.test.ts`: in `FileRepository (attached files)`, **the owner-type test** (one row per owner type holding a file, wipe `file_refs`, run GC, every file survives) and the size rules; in `EnvironmentRepository (SQL)`, the patch (add, replace, rename, enable, remove, version race, NULL session then a full save with an old base gets STALE). `server/src/tests/systemTransfer.test.ts` (a variable file survives restore + GC; a 3 MB variable file survives a workspace import). `server/src/tests/fork.test.ts`. `tests/e2e/variables-environments/environments-editor.spec.ts` (`Environments API` block). `tests/e2e/platform/api-authorization.spec.ts` (viewer cannot patch) |
| **2. Editor + text bodies** | File row in the Global / environment editor, every change through the patch (choose, drop, paste base64, `base64 / as is`, replace, rename, enable / disable, download, delete with confirm); file rows taken from the store into a dirty buffer; base version moved on old + 1; bounded memory cache; `varMap` shadowing + `files`; `wire()` in `prepareRequest` with `asis`, the urlencoded form and the 32 MB check; callers send `wire()` and keep `payload`; script metadata object | `varScopes.ts`, `prepareRequest.ts`, `appRequestContext.ts`, `fileStore.ts`, `scriptHost.ts`, sandbox worker, `UrlBar.tsx`, `CollectionRunnerModal.tsx`, `LoadTestModal.tsx`, `EnvironmentTabEditor.tsx` | `client/src/utils/variables.test.ts` (shadowing, a file name stays written), `client/src/utils/requestPayload.test.ts` or the prepare tests in `client/src/utils/scripts.test.ts` (`wire()` fills, `payload` does not; urlencoded; not UTF-8), `client/src/sandbox/worker.test.ts` (metadata object, `replaceIn`), `client/src/components/environment/EnvironmentTabEditor.refresh.test.tsx` (file rows follow the store, text drafts stay), `tests/e2e/variables-environments/environments-editor.spec.ts` (incl. `environment conflicts across client sessions`: a file added on a stale buffer does not hide the other user's save), `tests/e2e/variables-environments/variable-scopes.spec.ts` (`Variable resolution on send`), `tests/e2e/history-search/history.spec.ts` (history shows `{{name}}`, no base64), `tests/e2e/realtime/realtime-sync.spec.ts` (event carries metadata only) |
| **3. File fields + temporary variables** | `{ var }` rows in form-data and the binary body, `Choose file` menu, 5-file count, not-set state, saved responses keep the sha. Temporary variables (10A): the `temp` map, one-off choice in every file entry point, replacement of the "sent only from this tab" files, Send in text and file fields, save warning, "keep it as a variable" with rename in open tabs, not-set wording after reload | `fileStore.ts`, `fileBody.ts`, `requestPayload.ts`, `varScopes.ts`, `collections.schemas.ts`, `FileRepository.checkBody`, `snapshotStore.ts`, `BodyEditor.tsx`, `UrlBar.tsx` | `client/src/utils/requestPayload.test.ts`, `client/src/utils/variables.test.ts` (temp layer, missing temp throws in `wire()`), `client/src/utils/missingVariables.test.ts`, `server/src/tests/db.repositories.test.ts` (5-file count with `var` and `temp.` rows), `tests/e2e/requests/request-url-headers-body.spec.ts`, `tests/e2e/requests/request-persistence.spec.ts` (a saved `{{temp.x}}` after reload), `tests/e2e/requests/request-errors.spec.ts` (`Not sent` cases) |
| **4. Entry points** | Too-long text row with `Save it as a file variable`, window drop dialog with the default scope rule, pick prompt + setting, `Insert variable`, same-file and base64-run hints, used-by count and list | `EnvironmentTabEditor.tsx`, `saveVariable.ts`, `BodyEditor.tsx`, settings | `tests/e2e/variables-environments/environments-editor.spec.ts`, `tests/e2e/requests/request-editor-ui.spec.ts`, `tests/e2e/ui/app-shell.spec.ts`, `tests/e2e/ui/global-settings.spec.ts`, `client/src/utils/missingVariables.test.ts` (name scan) |
| **5. Transports** | Extension disk-space message; Electron pathless-file check; a temporary variable of several hundred MB through each transport | `extension/background.js`, `extension/content.js`, `client/src/transport/electron.ts` | `client/src/transport/httpRequest.test.ts` (`file bodies (FILE-ATTACH)`), `tests/e2e/platform/transport.spec.ts` (`form-data in the desktop and extension transports`), `tests/e2e/platform/extension.spec.ts` (`[FILE-ATTACH]`) |
| **6. Export, import, share page, CLI** | Environment export as a Blob with `Include files` and the 50 MB rule; environment import of files in the client (stop on quota before creating); workspace dump / import of variable files and of Globals; share link lists file variables as `Not shared`; CLI file variables and the temporary-file error | `exportFiles.ts`, `ImportModal.tsx`, `utils/workspaceImport.ts`, `routes/admin.ts`, `routes/share.ts`, `cli/run.ts`, `cli/main.ts` | `tests/e2e/import-export/import-file.spec.ts`, `server/src/tests/systemTransfer.test.ts` (Globals merge: overwrite and append), `client/src/transport/httpRequest.test.ts` (the CLI tests are in this file), `tests/e2e/runner/runner-controls.spec.ts`, `tests/e2e/workspaces-rbac-share/share-and-fork-api.spec.ts`, `tests/e2e/workspaces-rbac-share/share-page.spec.ts` |

Phase 1 can be released with no UI: it changes nothing a user sees except the 200 MB default. Phase 3 depends on
phase 2 (`wire()`); phase 5 on phase 3 (temporary variables are how a big file is attached).

## 17. Answers to the brief's questions

1. **Used by N requests:** a memoised scan in the client of the requests it already holds; no index, no server
   query (section 6).
2. **Streaming and the size inside a text:** browser and Electron stream today; Electron refuses a big file that
   has no path; the extension works as it is (proven with 2 GB) and gets one clearer message; the server proxy is
   gone. Into a text: 6 MB per variable (stored or temporary), 32 MB per text body, built at once (7.2, 10).
3. **Client byte cache:** 64 MB in memory plus the browser HTTP cache that the immutable download header already
   feeds. No IndexedDB (section 8).
4. **Export / import:** environment files are built and read in the client, up to 50 MB of files, and a quota
   refusal creates nothing; the streamed workspace export carries everything, Globals included (section 11).
5. **Sealing:** not sealed, by decision. Names and types stay inside the sealed JSON; nothing leaks through audit,
   headers or logs given the two client rules of section 15.
6. **Can the scope save patch one variable without the user's other drafts? Yes** (3A): a keyed `PATCH` the server
   applies to its own current list, with a version retry. Every file-row change uses it.
7. **Temporary file variables:** section 10A.

## 18. Open points

None. Settled by the owner:
- Rounds 2 to 4: share links carry no files; no sealing; Globals join the workspace export; scripts get metadata;
  every file-row change saves at once; `as is` is never expanded; temporary rows do not count toward the 5 files;
  a temporary variable belongs to the browser window.
- Simplification review: no automatic move of long text (a button instead); delete with a confirm and no Undo;
  the "other value was dropped" note only in the toast; an old `temp.*` text variable simply wins; no IndexedDB;
  environment export with files capped at 50 MB; the conflict banner in the author's own second tab is accepted;
  a replace at a full quota waits for the nightly GC.

## 19. What revision 2 changed

Rounds 2 and 3: mode became `base64 | asis`; single-variable save (3A); temporary file variables (10A); scripts
get a metadata object; share links carry no files (the share phase was dropped); sealing recorded as a decision;
Globals in the workspace export.

## 20. What revision 3 changed

Round 4: every file-row change goes through the patch; `as is` is inserted unchanged. (Revision 3 also had Undo as
a second patch and an `expands` flag for rows made from long text; revision 4 removed both.)

## 21. What revision 4 changed

Owner goal: the simplest design with the least to maintain, and foundations that prevent whole classes of bugs.

**Added**
| What | Why it pays | Where |
|---|---|---|
| GC rebuilds a workspace's refs from its rows before deleting | A writer that forgets refs can no longer lose a file | 3.3, 3.6 |
| One extractor and two callers for `file_refs` (`setRefs`, `rebuildWorkspaceRefs`) | Restore, import, fork, copy and the repositories share one place | 3.3, 11 |
| `EnvironmentRepository` is the only writer of environment rows; schema for the file row | The check and the refs cannot be bypassed | 3.2 |
| `fileLimit(use)` | One place for 1 MB / 6 MB and the MySQL cap | 3.4, 13 |
| `wire()` inside `prepareRequest` | No caller can forget the fill or store the filled body | 7.1 |
| Only `FileRepository` touches `file_blob_data` | The object-storage seam | 13 |
| The owner-type test | Fails when a new owner type is added without the rebuild knowing it | 16, phase 1 |

**Removed**
| What | Replaced by |
|---|---|
| Placeholder tokens, `finishFiles` / `displayFiles`, the display form | Names stay as written; `wire()` fills them (7.1) |
| Automatic move of text over 256 KB, `file.expands`, the server refusal of long text, the dropped-value note | A row message with a button; toast only (section 9) |
| Undo of delete as a second patch, the `at` index, the name-taken case | Confirm dialog (3A) |
| `expectSha` and its 409 | Last one wins (3A) |
| Conditional session stamp, `baseVersion` in the patch, the guard in the full `PUT` | A patch always stamps a NULL session; the editor takes file rows from the store (3A) |
| `touch` endpoint | The client skips an upload when the sha is already a file variable (4) |
| Quota retry with a one-workspace GC | Accepted: wait for the nightly GC (3.5) |
| Download semaphore, single-join download, guarded GC delete, touching blobs on save, migration 039 | Nothing; add on measurement. GC rebuild covers the delete race |
| base64 memo, 64 KB URL / header cap, server cut of long history URLs and headers | Encode per Send; history never holds file content (7.2, 7.3) |
| IndexedDB design | HTTP cache + bounded memory (8) |
| Extension progress display, extension hand-off spike, Electron temp-file spool | One message; one size check (10) |
| Idle-sliced used-by scan | A memoised scan (6) |
| Streamed environment-import route with a quota reservation | Client import and export, 50 MB of files (11) |
