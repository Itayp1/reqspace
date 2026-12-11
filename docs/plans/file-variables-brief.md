# File variables: requirement brief for the architect

Source: `docs/plans/file-variables-spec.md` (owner decisions 2026-12-11), prototype `docs/plans/file-variables-prototype.html`.
This brief has no UI detail: it says what the system must store, move and show, the numbers, and the hot paths.

## What it is
A variable in the Global scope or in one environment whose value is a **file** (bytes + name + content type), not text.
It is used in two ways:
- in a **text** (REST JSON/XML, SOAP envelope, URL, header): `{{name}}` becomes the file's **base64** text, or its
  content unchanged when the variable is set to "as is";
- as a **form-data File part** or the **binary body**: the raw bytes are sent.

Scope precedence stays as for text variables (environment overrides Global). Switching the active environment
switches the file.

## What is stored
- **Variable metadata** inside the scope's existing `variables` JSON (`environments.variables`,
  `global_environments.variables`): `{ key, type: 'file', enabled, file: { sha256, name, size, contentType,
  mode: 'base64' | 'asis' } }`. No bytes in that JSON, ever. `mode` (owner, round 2) only decides what `{{name}}`
  gives **inside a text body**: base64, or the content unchanged ("as is", for XML/JSON/text files and for a long text
  value moved into a file). Form-data parts and the binary body always send the file as is.
- **Bytes**: the existing content-addressed store, once per workspace per sha256 (`file_blobs` metadata,
  `file_blob_data` bytes). Not sealed (owner, round 2; client certificates stay in the sealed Certificates screen). base64 input is decoded first, so a pasted base64 and a
  dropped binary of the same file share one blob.
- **References**: `file_refs` gets owner types `environment` and `global` so GC keeps the blobs. A form-data row or
  binary body that uses a file variable stores the **reference** `{ var: name }`, not the sha.
- **Quota counter**: `workspaces.filesUsedBytes`, shared by request files and file variables, counted once per sha.
- **Per-browser setting**: "Don't ask me again" for the pick prompt, in localStorage only.

## Numbers and limits
| What | Value |
|---|---|
| One file variable | ≤ 6 MB (env `FILES_MAX_VARIABLE_KB`, default 6144) |
| Workspace file storage | ≤ 200 MB (`FILES_MAX_WORKSPACE_MB` default 100 → 200), request files + file variables, once per sha |
| Files per request | ≤ 5; file variables used in form-data / binary count |
| File saved with a request | ≤ 1 MB (unchanged) |
| Text value | ≤ 256 KB; longer: the row offers "Save as a file variable" (nothing moved by itself, round 5) |
| Environment export with files | about 50 MB of files; bigger: use the workspace export (round 5) |
| Resolved text body | ≤ 32 MB; URL / header value ≤ 64 KB (architecture §7.2) |
| Files attached to a request, not stored | any size (400 MB, 1 GB and more); held only by the open window, as `{{temp.x}}` |
| Scale target | tens of thousands of workspaces, hundreds of thousands of requests, **hundreds of 1–5 MB files per workspace** (so up to the 200 MB quota per workspace; total storage in the TB range) |

All limits are enforced on the server (the client checks only to show the message early).

## Hot paths (what must stay cheap)
- **Page load / workspace open**: loads Global + environments as today. Metadata only; payload grows by ~200 bytes per
  file variable, never by file size. No blob reads.
- **Environment switch**: pure client-side re-resolution of metadata. No network for bytes. Bytes already cached by
  sha are reused.
- **Opening the Global / environment editor**: metadata only. `Used by N requests` needs a count of requests that use
  `{{name}}` (text bodies, URLs, headers) or `{ var: name }` (file parts); this must not scan every request body on
  each open at the target scale. Decide: a maintained index (e.g. `file_refs`-like rows for variable usage) or a lazy,
  on-click query.
- **Opening a request / the body editor**: metadata only. The "same file as a variable" hints compare a saved file's
  sha with the scopes' file-variable shas (in memory). The base64-run hint in text bodies needs the sha of the run:
  compute it in the client lazily (on idle) and only for runs above a size threshold, never on each keystroke.
- **Send**: fetch the bytes of each referenced file variable by sha (`GET /workspaces/:id/files/:sha256`), cache them
  in the client by sha (memory + IndexedDB), never refetch while the sha is unchanged. For text bodies, base64-encode
  at send time. Max per request: 5 file parts + any number of `{{name}}` in text (each ≤ 6 MB, ~8 MB as base64).
- **Realtime updates** (`environment:updated` / `environment:created` via `emitToWorkspace`): carry metadata only.
  A replaced file = a new sha in the metadata; clients drop nothing until they next send.
- **Export**: JSON export embeds the bytes as base64 when "Include files" is on (default on), so an export of a
  scope with 200 MB of files is ~270 MB of JSON: must be streamed, not built in memory. Import re-creates blobs and
  charges the quota (refusal must not leave half an import).
- **Share link**: files do **not** travel in v1 (owner, round 2). The link carries name and size only and shows
  `Not shared`.
- **Workspace export / import**: now includes the **Global** variables with their files (owner, round 2).
- **Fork / copy to workspace / duplicate workspace**: files travel with their content via
  `FileRepository.carry()` (already used for request bodies in `routes/forks.ts`, `routes/workspaces.ts`,
  `routes/collections.ts`, `SnapshotRepository`). Extend to environment and Global variables; quota of the target
  workspace applies.
- **CLI runner**: resolves variables with the same code (`client/src/utils/varScopes.ts`), so it needs the same
  "fetch bytes by sha, base64 for text" step.
- **Nightly GC**: blobs with no `file_refs` row (any owner type) after the grace period are deleted; deleting a file
  variable or an environment removes its refs.

## Big files: sent, never stored
- A form-data File part or binary body can be any size (400 MB, 1.2 GB…). Above the limits it is stored nowhere (no
  DB, no IndexedDB); only the open window holds the `File` handle, as a temporary file variable `{{temp.x}}` (round 3).
- On Send such bodies **must be streamed through every transport: browser fetch, the browser extension, the server
  proxy, and Electron**. Never read whole into memory, never turned into a string or a base64 text, never buffered
  whole by the proxy. Please check each path and say which need changes (e.g. multipart built as a stream, proxy
  piping the request body, extension messaging limits).
- base64 of a big file is not offered for text bodies (1 GB → ~1.4 GB of base64, beyond what a browser string can
  hold). Answered in `file-variables-architecture.md` §7.2: base64 only from file variables (≤ 6 MB each), a resolved
  text body ≤ 32 MB, built at once and memoised.

## Temporary file variables (owner, round 3)
- A one-off file is a **temporary file variable** `{{temp.<name>}}` (name from the file, editable). It lives in the
  **browser window's memory only** (owner, round 4: every request of that window can use it): the picked `File` handle (big files) or its bytes in memory (small files, for base64).
  It is **never uploaded**: no `PUT /files`, no blob, no `file_refs`, no quota charge, no IndexedDB, no realtime event.
  Closing or reloading the window drops it; logout clears it; another window does not see it (architecture 10A).
- It resolves on Send like any file variable, after the active environment and Global (`temp.` names cannot collide:
  real variables may not start with `temp.`; the server should refuse such names too). Text bodies: base64 / as is,
  ≤ 6 MB as for file variables; form-data and binary: any size, streamed from the `File` handle (see Big files).
- A saved request keeps only the text `{{temp.name}}` (a body string or a File part `{ var: "temp.name" }`); nothing
  of the file. After the window closes or reloads it resolves as not set; the client tells the user it was a temporary file.
- Files the request cannot keep (over 1 MB, the 6th file, storage full) become temporary variables, replacing the
  "sent only from this tab" request files. "Keep it as a variable" uploads the bytes then (normal file-variable save)
  and renames `{{temp.x}}` in the open requests.
- The CLI runner and server-side runs never see temporary variables; a collection run in the window does.

## Saving file variables at once (rounds 3 and 4)
- **Every change to a file row saves at once** (owner, round 4): add, replace, paste, mode, rename (on blur),
  enable / disable, delete; rename / enable offer Undo (Undo is another patch); delete is confirmed first, no Undo (round 5). File rows are never part of
  the editor's draft. Answered by architecture 3A: single-variable `PATCH` with `expectSha`; text rows keep the full Save.

## "As is" is not expanded (owner, round 4)
- A file stored `as is` is always inserted exactly as it is: `{{x}}` inside its content is never replaced (rounds 4–5).
  This changes architecture §7.1 step 4 (`asis` "expanded once") and closes §18.3. No `expands` flag: long text is no
  longer moved into files by the app (round 5), so §9's auto-externalise goes away.
- History and Console show `{{name}}` as written, never file content or base64.
- A text body using a file variable that is not set in the active scope blocks Send (as file fields do), and an
  `as is` file that is not valid UTF-8 blocks Send with `{{name}} is not a text file. Switch it to base64.`

## Roles
- Viewers: read metadata and download bytes. Editors: add, replace, delete, change mode.
- Uploads (`PUT /workspaces/:id/files/:sha256`) already require editor.

## Existing code to start from
- `server/src/repositories/FileRepository.ts`: `put`, `get`, `existing`, `setRefs`, `refHashes`, `carry`, `carryBody`,
  `collectGarbage`, quota `charge` / `refund`, `MAX_FILES_PER_REQUEST`, `maxFileBytes`, `workspaceFileQuota`.
- `server/src/db/sql-models/index.ts`: `file_blobs`, `file_blob_data`, `file_refs` (`ownerType` is `STRING(16)`),
  `workspaces.filesUsedBytes`, `environments`, `global_environments` (`variables` is a sealed JSON text column).
- `server/src/repositories/EnvironmentRepository.ts`: save with version compare-and-set (`EnvStaleVersionError`);
  file refs must be updated in the same transaction as the variables JSON.
- `server/src/routes/environments.ts`, `server/src/routes/files.ts`.
- `client/src/utils/varScopes.ts`: `scopeValues` / `varMap` today map every variable to a string; file variables need a
  resolved form that can yield bytes for file parts and base64 for text.

## Questions for the architecture review
1. Where does "used by N requests" come from at scale (index vs. on-demand query)?
2. Streaming of big bodies per transport (browser, extension, server proxy, Electron), and the base64-into-text cap.
3. Client byte cache: IndexedDB size budget and eviction (hundreds of 1–5 MB files per workspace).
4. Export / import of up to 200 MB of files as base64 JSON: streaming and atomic quota.
5. Sealing: no sealing for file variables (owner, round 2). Confirm no secret leaks through file names or content
   types in logs or realtime payloads.

Answers: `docs/plans/file-variables-architecture.md`. UI follow-ups from it are in the spec's strings table (32 MB
`Not sent`, `no longer stored`, effective limit on MySQL).
