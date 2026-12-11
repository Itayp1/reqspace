# File variables (Global / Environment): spec

Status: **ready for implementation** (2026-12-11; round 6 added the same day, see `## Round 6`). Decisions closed (rounds 1–4); usability rounds 1–3 done, round-3 findings fixed and verified by the designer; aligned with `file-variables-architecture.md` revision 2. Prototype: `docs/plans/file-variables-prototype.html`. Usability tasks: `docs/plans/file-variables-usability-tasks.md`. Architect brief: `docs/plans/file-variables-brief.md`.

## Goal
A user keeps a file once (Global by default, or in one environment) and uses it in many requests:
- inside a text body (REST JSON/XML, SOAP envelope) as **base64** text: `{{invoiceXml}}`;
- as a **form-data File row** or the **binary body**: pick the file variable instead of a local file.

Switching environment switches the file, the same way text variables work.

## What exists today (reuse, do not rebuild)
- `file_blobs` / `file_blob_data` / `file_refs` (migration 038): bytes stored once per workspace by `sha256`, bytes in their own table, quota counter `workspaces.filesUsedBytes`, nightly GC of unreferenced blobs, `carry()` for copy/fork.
- Request files: form-data File rows and binary body, ≤ 1 MB saved, up to 5 per request (`form-data-files-spec.md`).
- Variables: JSON column `variables` in `environments` / `global_environments`, sealed at rest; resolved by `client/src/utils/varScopes.ts` (shared with the CLI runner).

## Data model (proposal)
- A file variable is a normal row in the scope's `variables` JSON, with `type: 'file'` and **no bytes**:
  `{ key, type: 'file', enabled, file: { sha256, name, size, contentType, mode: 'base64' | 'binary' } }`.
  The env/global JSON stays small however big the file is.
- Bytes go to the existing `file_blobs` (same dedupe by `sha256`). `file_refs` gets new owner types `environment` and `global` so GC keeps them.
- base64 input is decoded and stored as bytes, so the `sha256` is of the real content: the same file pasted as base64 or dropped as binary is recognised as the same file.
- **Mode** decides what `{{name}}` means in text: `base64` → the base64 string; `binary` → (open question Q4). In a form-data File row / binary body both modes send the raw bytes. A `binary` variable used in a text body is inserted as base64 and the editor shows a soft warning: `{{name}} is a binary file: it is inserted as base64`.
- Scope precedence is unchanged (environment overrides global).

## Long text values (owner, round 5)
- A text value over **256 KB** is not moved into a file by the app. The row says `This value is too long for a variable ({size}). Save it as a file variable.` with `Save as a file variable…`, which opens the usual dialog (as a variable, same scope, same name, mode as is, or base64 for valid base64 text). Over 6 MB: `This value is {size}: too long for a variable, and a file variable can be up to 6 MB.`

## Entry points (UX)
1. **Global / Environment editor**: `Add variable ▾` → `Text` / `File`. File row: Choose file / drop / Paste base64; mode switch `base64 | binary`; name, size, sha (short), `Used by N requests`.
2. **Drop a file on the app window** (outside a drop zone) → dialog `Save file as a variable`: name (from the file name), scope (default **Global**), mode (`binary` / `base64`). If the same `sha256` already exists: `This file is already saved as {{name}} in {scope}` with `Use it` (copies nothing) / `Save another name`.
3. **Pick a local file in a form-data File row or the binary body** → after the pick, a small prompt: `Save this file as a variable too?` `Save as variable` / `Just this request`, with `Don't ask me again`.
4. **File picker** in form-data / binary: `Choose file ▾` → `From computer…` and the list of file variables of the active scopes (name, size, scope). The row then shows `{{name}}` and resolves on Send.
5. **Right-click in the body editor → `Insert variable`**: file variables are listed with a file icon and `base64 · 1.2 MB`; inserting writes `{{name}}`.
6. **Migrating hardcoded files**: a request whose saved file (`sha256`) equals a file variable shows `Same file as {{name}}. Use the variable` in the file card.

## Limits (proposal, see Q2)
- Per file variable: up to **6 MB** (new env `FILES_MAX_VARIABLE_KB`, default 6144).
- Workspace file storage quota: **200 MB** (`FILES_MAX_WORKSPACE_MB` default 100 → 200), shared by request files and file variables, counted once per sha.
- A file variable used in a form-data row / binary body **counts toward the 5 files per request**. Its size is checked against the 6 MB variable limit, not the 1 MB request-file limit (assumption, confirm).

## Performance (to be reviewed by the architecture review)
- Lists and the env editor never load bytes: metadata only.
- Bytes are fetched on Send only, cached by `sha256` in the client (memory + IndexedDB), never refetched while the sha is unchanged.
- Realtime env updates carry metadata only.
- Scale target: tens of thousands of workspaces, hundreds of thousands of requests, hundreds of files of 1–5 MB per workspace.

## Layout
Prototype: `docs/plans/file-variables-prototype.html` (built from `docs/plans/prototype-template.html`). The dark bar at the bottom ("Prototype tools") holds the role switch, phone width, the simulated file drag, `Reload the window` and the States panel; it is docked under the app and never covers it.

- **Temporary file variables (round 3).** A one-off file is a variable named `{{temp.<name>}}` (name from the file, editable in the dialog). It lives in the browser window only (every request of that window can use it): in memory or as the picked `File` handle, never uploaded, never stored, gone when the window is closed or reloaded (owner, round 4); switching request tabs, workspace or environment keeps it; logout clears it. Another window does not see it. It is listed with the file variables under its own heading `Temporary · this window` (Insert file, Choose file, Insert variable list) and can be used in a text body, a form-data File row and the binary body. Chips of temporary variables have a dashed border. Files over 6 MB (400 MB, 1.2 GB) are always temporary. The Globals editor lists them at the bottom (`Temporary · this window`) with `Save as variable…` and `Remove`. A real variable name may not start with `temp.`.
- **One dialog for every file intake** (window drop, Insert file / Put a file here in a text body, `Save as variable` on a row, `Keep this one as a variable`, `Add for another environment…`). Title `Use {file}` (or what it does: `Insert {file}`, `Put {file} on line {n}`, `Save {file} as a variable`, `Add for another environment`). First choice, `Keep it`, two cards:
  - `For now, in this window` (default when a request is open or the dialog comes from a text body) → the name is shown as a line, `Name` `{{temp.invoice}}` `Change`, with `"temp." means the file is kept only in this window. Use this name in a body or a file field.`; `Change` opens the name field (fixed `temp.` prefix). Button `Use for now`.
  - `As a variable` (default when no request is open, and for Save as variable / Keep / Add for another environment) → `Where` pills and the name, button `Save variable`. Disabled over 6 MB with `A variable can be up to 6 MB. This file is {size}.`
  - `Where` default: Global; but when an environment already has a file variable whose name matches the file name (`contract-prod.xml` → `{{contract}}` in dev), the name is that name every time and the active environment is preselected (if the active one already has it: the first environment that does not). The active environment's pill says `(in use)`.
  - `In a text body, {{name}} gives`: base64 (help shows both sizes: `184 KB becomes 245 KB`) / as is. With the same name as an existing variable, its mode is preset. Hidden for files over 6 MB.
- **Global / Environment editor.** `Add variable ▾` opens `Text variable` / `File variable`. `File variable` adds the row and opens the file picker at once. A File row: checkbox, name (file icon), `File` in the Masked column, one file cell spanning Initial + Current:
  - empty: `Choose file`, `or drop it here` (desktop), `Paste base64`. The cell is a drop zone.
  - filled: icon, name, size, `sha 1a2b3c4d`, labelled `Replace` and `Download`. Second line: `In a text body:` `base64 | as is` and `Used by N requests`. Third line: what the switch means, with both sizes for base64.
  - lines under it when they apply: same name in other environments, Global variant, two rows with the same name, same file stored once, no longer stored, auto-stored long value.
  - phone (< 768px): the row becomes a card; actions move into a ⋮ menu.
  - **Every change to a file row saves at once** (owner, round 4; architecture 3A `PATCH`): add, replace, paste, mode, rename (on leaving the name cell), enable / disable, delete. Delete always asks first (owner, round 5). File rows are never unsaved. Toasts: `Saved {{name}} in {scope}` / `Files are saved at once. Requests can use it now.` · `Renamed {{old}} to {{new}} in {scope}` / `Saved at once.` (+ `{n} requests use {{old}}: they show it as not set.`) + `Undo` · `{{name}} turned off in {scope}` + `Undo` · `Delete {{name}}?` (`{n} requests use it: {names}. They will show {{name}} as not set.` / unused: `No request uses it. The file is deleted from {scope} at once.`) → `Deleted {{name}} from {scope}` / `Saved at once.`, no Undo. A rename removes older toasts that show the old name. Bad names are refused with `Not renamed` and the old name comes back.
  - The **name cell of a file row looks like a field** (border, title `Click to rename. Saved when you leave the field.`). The name is chosen as in the save dialog (the name another environment uses when the file name matches). When the row's name has no partner and other environments name their file differently, a line offers their names: `Other environments name their file {{contract}}. Use the same name so it switches with the environment.` (a click renames at once). This also catches the order "prod first, dev later".
  - Above the table: `File variables are saved as soon as you change them. Text variables are saved with Save.`; with unsaved **text** edits: `Not saved yet: {{token}}. Requests do not use these changes until you Save.` (never for file rows). `Persist all` has a title saying it copies Current into Initial values of text variables.
  - A text value over 256 KB shows the `too long` line and `Save as a file variable…` (see Long text values). A file stored **as is** is always inserted exactly as it is: `{{x}}` inside its content is never replaced (owners, rounds 4–5).
  - Export: `Include files` up to about 50 MB of files; above that the dialog says `Too many files to export this environment ({size}). Use the workspace export.`
  - Footer: `{n} file variables here · up to 6 MB each` and `Workspace files: {used} of 200 MB`.
- **Top bar vs sidebar (round 3).** The top-bar switch reads `● Using dev ▾` (title: the environment requests are sent with); its menu is headed `Send requests with` and ends with `Edit environments…`. The sidebar tab is `Environments` (was `Envs`), title `Edit Globals and environments`.
- **Body editor (text bodies).** *(Right-click menu superseded by `## Round 6`.)* Right-click: `Insert variable`, `Insert file ▸` (or `Put a file here ▸` on a base64 run), Cut / Copy / Paste. Insert point = where right-clicked (or the selection); a click on a base64 run selects the run. `Insert file ▸` lists `From computer…`, the file variables (`{file} · 184 KB · 245 KB as base64 · {scope}`, as-is ones `{file} · 12 KB · as is · {scope}`) and the temporary ones under `Temporary · this window`. `From computer…` → picker → if the file is already a variable or temporary file in use, it is inserted; else the dialog opens on `For now, in this window`. Over 6 MB: refused with its own dialog.
  - Typing `{{` opens the list without taking the focus. Undo / redo for every body change, `Undo` in the toast.
  - Written-out base64: one blue bar per run, naming the line and both sizes; `Use the variable` (same file) or `Keep this one as a variable`, and `Put a file here…`.
- **Switching body type** keeps the other modes' data until save, and says so.
- **Drop a file on the window**: overlay `Drop the file to use it`, then the dialog. `For now` puts `{{temp.x}}` where it fits in the open request (text body at the caret; form-data first empty File row or a new row; binary; a file over 6 MB on a raw request becomes the binary body and the raw text is kept). Same sha already saved: `Use it in "{request}"` / `Use another name`.
- **Form-data File row / binary body, `From computer…`**: up to 1 MB (and within 5 files and storage) the file is saved with the request as before, with the pick prompt. Bigger files become a temporary variable at once, no dialog: chip `{{temp.x}}` and `Temporary · this window: sent from this window only, never uploaded. Gone when you close or reload it. Over 1 MB, so the request cannot keep it.` + `Save as variable` (or `Over 6 MB, so it cannot be a variable.`).
- **Pick prompt**: `Save this file as a variable too?` · `Save as variable` / `Just this request` · checkbox `Don't ask this after I pick a file`, with the line `"Don't ask" stops only this question. Save as variable stays on the file's status line.`
- **`Saved with the request`** status line is a button: menu `Kept with this request and sent every time. Other requests cannot use it.` + `Save as variable…`.
- **`Choose file ▾`** and the row's ⋮ / Replace menu: `From computer…`, file variables, `Temporary · this window`, then `Add for another environment…` (picker → dialog as a variable, the row's variable name, an environment not in use preselected; the row then uses the name).
- **A row / binary body that uses a variable**: orange chip `{{name}}`, file name and size, `From the variable, in {scope}`. Not saved yet in the active scope: amber `{{contract}} is in prod but not saved yet. Save prod` (the link saves that scope). A temporary variable of a closed tab: `{{temp.x}} was a temporary file of a window that was closed or reloaded. Choose the file again.`
- **Saving a request that uses a temporary file**: dialog `Save "{request}"?` · `It uses {{temp.invoice}} (invoice.pdf, 184 KB), a temporary file of this window. The request keeps the name only: after you close or reload this window the file is gone, and sending shows it as not set.` · `Cancel` / `Save the request without the file` / `Keep it as a variable…` (→ dialog as a variable; every request of the tab that uses `{{temp.invoice}}` switches to the new name; then the request is saved). Over 6 MB: no Keep button and `It is over 6 MB, so it cannot be a variable. Choose the file again each time you open the request.`
- **Request changes made by the app** (Use the variable, Save and use) say in the toast that the request is not saved yet, with `Save the request`.
- **A blocked Send** (`Not sent`) keeps the last response but marks it: `Not sent · showing the last response from 14:02` beside `Response`, status greyed, body dimmed. A text body using a file variable that is not set in the active scope is blocked like a file field: `{{contract}} is not set in prod. Choose an environment that has it.`; an `as is` file that is not text: `{{name}} is not a text file. Switch it to base64.`
- **A saved file in a form-data row equal to a variable** shows the same blue bar as the text body, with a `Use the variable` button.
- **Send path messages (phase 5, architecture §10).**
  - *Browser extension, disk too full to stage a big file:* the send starts and fails; the **response area** shows status `Not sent` (red) and the body text below, plus a `Not sent` toast. Nothing else changes.
  - *Desktop app, a file over 64 MB with no path on disk* (dragged in from another app): the **file row** says so in advance (amber bar with `Choose the file from disk…`, which keeps the name `{{temp.x}}` and swaps in the file from disk); **Send** is blocked with a `Not sent` toast with the same text, and the last response is marked stale.
  - Plain browser: no new message (the browser streams the `File` itself).
- **Import an environment export with files (phase 6, architecture §11).** The Environments list has an import button (⇧, title `Import environment`; editors only). After the file is chosen:
  - the quota is checked first; when the files do not fit: dialog `Not imported`, nothing is created; `Import without files` brings the variables in with file rows that need their files again;
  - otherwise a progress dialog `Import "{name}"`: `Uploading files: {i} of {n} ({bytes} of {total})`, a bar, `Nothing is created until all files are in.`, `Cancel` (→ toast `Import stopped` / `Nothing was created.`);
  - a file over 6 MB or a file that cannot be read does not stop the import: that variable comes in without its file and the summary lists it; the row shows `The file was not imported. Choose it again.`;
  - summary dialog `Imported "{name}"`: `{n} variables, {m} files ({size}).` + the list, `Close` / `Open "{name}"`. A Globals export imported this way merges into Globals (`Variables with the same name were replaced.`). A name already in use gets a number (`staging 2`).
- **Echo (Send)**: a base64-inserted file shows its first bytes and `…({size} of base64 in all)`, and `"size": "184 KB · 245 KB as base64"`; temporary files show `"from": "{{temp.x}} (this window, not uploaded)"`.
- **File actions** labelled on desktop, ⋮ on the phone (adds `Save as variable…` and `Add for another environment…`). **Share link**: `Not shared`. **Settings**: brings the pick prompt back. **Viewer**: Download only.

## States and exact strings

| State | Where | Strings |
|---|---|---|
| Add menu | editor | `Add variable ▾` → `Text variable` · `File variable` (opens the picker) |
| Empty file row | editor | `Choose file` · `or drop it here` · `Paste base64` |
| Uploading | editor | `Uploading… {n}%` |
| Saved | editor | `Replace` · `Download` · `sha {8 hex}` · `In a text body:` `base64` / `as is` · `Used by {n} request(s)` |
| Mode help | editor | base64: `In a text body {{name}} gives base64 text: {size} becomes {base64 size}. File fields get the file as is.` · as is: `In a text body {{name}} gives the content exactly as it is ({size}). File fields get the file as is.` |
| Same name in another environment | editor | `Same name as {{name}} in {envs}, so it switches with the environment.` |
| Same name in Global row | editor | `{envs} has its own {{name}}; there it wins over Global.` (plural: `have their own`) |
| Two rows, same name | editor | `Another variable here is also named {{name}}. Only the last one is used.` |
| Same file in another scope | editor | `Same file as {{name}} in {scope}. It is stored once.` |
| File no longer stored | editor | `The file is no longer stored. Choose it again.` |
| Used by list | editor | header `Used by`; empty: `No request uses {{name}} yet.` |
| Over 6 MB | editor | `Not saved: a file variable can be up to 6 MB. This file is {size}.` |
| Storage full | editor, drop dialog | `Not saved: the workspace file storage is full ({used} of 200 MB). Delete files you no longer use, or ask an admin to raise the limit.` |
| Paste base64 | editor | `Paste base64` · `base64 text` · `File name` · `Used when the file is downloaded or sent in a file field.` · `Save`; error `This is not valid base64.` |
| Long text value | editor | `This value is too long for a variable ({size}). Save it as a file variable.` · `Save as a file variable…` → dialog `Save as a file variable`, intro `{{name}} becomes a file variable with this value. Requests keep using {{name}}.` |
| Text value over 6 MB | editor | `This value is {size}: too long for a variable, and a file variable can be up to 6 MB.` |
| Delete a file variable | editor | `Delete {{name}}?` · used: `{n} requests use it: {names}. They will show {{name}} as not set.` · unused: `No request uses it. The file is deleted from {scope} at once.` · `Cancel` / `Delete` → toast `Deleted {{name}} from {scope}` / `Saved at once.` |
| Export | editor | `Include files ({n} files, {size})` · `Files are written into the JSON as base64. Without them, file variables are exported by name only.` · over 50 MB of files: `Too many files to export this environment ({size}). Use the workspace export.` · `Close` / `Export without files` (→ toast `Exported` / `File variables were exported by name only.`) |
| Viewer note | editor | `You can view and download files. Only editors can add or change them.` |
| Window drag | window | `Drop the file to use it` |
| File dialog | drop, Insert file, Save as variable, Keep, Add for another environment | title `Use {file}` (`Insert {file}` · `Put {file} on line {n}` · `Save {file} as a variable` · `Keep line {n} as a variable` · `Keep {file} as a variable` · `Add for another environment`) · `Keep it` · `For now, in this window` / `Not uploaded. Gone when you close or reload this window.` · `As a variable` / `Stored in the workspace. Every request and teammate can use it.` (over 6 MB, disabled: `A variable can be up to 6 MB. This file is {size}.`) · `Where` · `Global (every environment)` · `{env}` (+ `(in use)`) · `An environment overrides Global when it has the same name.` · `Name` (temporary: prefix `temp.`) · `You use it as {{temp.name}}. Requests you save keep the name, not the file.` / `You use it as {{name}}.` · `In a text body, {{name}} gives` · `base64 text` / `For a file inside a JSON, XML or SOAP field. {size} becomes {base64 size}.` · `The content as is` / `For XML, JSON or text you want pasted in unchanged.` · `Form-data and binary bodies always send the file as is.` · `Cancel` / `Use for now` or `Save variable` |
| File dialog from Insert file | body | intro `The body gets {{name}}. The file is filled in when you send.` |
| File dialog from Keep this one | body | intro `Keeps the file that is written out on line {n} and puts {{name}} in its place.` |
| Name suggestion | save dialog | `Same name as {{name}} in {envs}, so it switches with the environment.` · otherwise `Names used in other environments:` + chips |
| Name errors | file dialog | `Enter a name.` · `Use letters, digits, and _ - . only.` · temporary name taken: `{{temp.name}} is already {file} in this window. Choose another name.` · variable: `Names starting with temp. are for temporary files. Choose another name.` |
| Name already used | save dialog | `Replace {{name}} in {scope}?` · `{{name}} is now {file} ({size}), used by {n} requests. It will be {new file} ({size}) instead.` (text variable: `{{name}} in {scope} is a text variable. It will become this file.`) · `Back` / `Replace` |
| Saved | toast | `Saved {{name}} in {scope}` / `Use it in a body (right-click, Insert file) or in a file field (Choose file).` · when a request was changed: `"{request}" now uses it. Send uses it now; save the request to keep it.` + `Save the request` · editor: `Files are saved at once. Requests can use it now.` |
| Same sha exists | file dialog | `This file is already saved as {{name}} in {scope}` · `Use another name` / `Use it in "{request}"` (no request or no body: `Copy {{name}}`) |
| Use it, done | toast | text body: `Inserted {{name}} in "{request}", line {n}` + `Undo` · form-data: `{{name}} is now the file of "{key}"` / `In "{request}".` · binary: `{{name}} is now the binary body` / `Of "{request}".` · copied: `Copied {{name}} to the clipboard` / `No request is open. Paste it in a body, or pick it under Choose file in a file field.` (request without a body: `This request has no body to put it in. …`) |
| Over 6 MB (incl. 400 MB, 1.2 GB) | file dialog | only `For now, in this window`; `As a variable` disabled with `A variable can be up to 6 MB. This file is {size}.`; no text-body mode |
| Temporary, done | toast | `Using {{temp.name}} for now` / `Kept in this window only and never uploaded. To keep it, choose Save as variable on the file.` |
| Viewer drops a file | toast | `Not saved` / `Viewers cannot save files in this workspace.` |
| Pick prompt | form-data, binary (files up to 1 MB) | `Save this file as a variable too?` · `Then every request can use it.` · `Save as variable` / `Just this request` · `Don't ask this after I pick a file` (title `Stops only this question, in this browser. Save as variable stays on the file's status line and menu.`) · `"Don't ask" stops only this question. Save as variable stays on the file's status line.` |
| Pick prompt, already a variable | form-data, binary | `This file is already saved as {{name}} in {scope}.` · `Use the variable` / `Keep the file here` |
| Don't ask this | toast | `We won't ask "Save this file as a variable too?" again` / `You can still save a file as a variable from its status line or its menu. Turn the question back on in Settings.` |
| Settings | settings | `Ask "Save this file as a variable too?" after I pick a file` · `Kept in this browser only.` |
| Choose menu | form-data, binary | `Choose file ▾` · `From computer…` · `File variables` · `{{name}}` / `{file} · {size} · {scope}` · `Temporary · this window` · `Add for another environment…` |
| No file variables | choose / insert menu | `No file variables yet. Save a file as a variable in Globals or an environment.` (insert menu: `No file variables yet. Choose From computer… to add one.`) |
| Variables only in other environments | choose / insert menu | `More in environments: {names}. Choose an environment at the top to use them.` |
| 5 files already | choose menu | variable items disabled · `This request already uses 5 files, the most a request can use. Remove one first.` |
| Row uses a variable | form-data, binary | chip `{{name}}` · `From the variable, in {scope}` · actions `Replace` `Download` `Remove` (⋮ adds `Save as variable…` for temporary / saved files, `Add for another environment…`) |
| Variable not set | form-data, binary | `{{name}} is not set in {env}. Choose an environment that has it, or another file.` (no environment: `Global (no environment chosen)`) · typed but not saved: `{{name}} is in {scope} but not saved yet.` + `Save {scope}` · temporary of a closed tab: `{{temp.name}} was a temporary file of a window that was closed or reloaded. Choose the file again.` |
| Variable's file no longer stored | form-data, binary | `The file of {{name}} is no longer stored. Choose it again in {scope}.` |
| Saved file = a variable | form-data, binary | `This file is already saved as {{name}} in {scope}.` (+ ` It switches with the environment ({envs} has its own file).`) · `Use the variable` → toast `"{request}" now uses {{name}}` / `Only this request changed. Send uses it now; save the request to keep it.` + `Save the request` |
| Form-data footer | form-data | `This request keeps {n} of 5 files, up to 1 MB each. A bigger file is sent from this window only, or save it as a file variable (up to 6 MB).` |
| Body type switched | body | `Your raw text is kept: switch back to raw to see it. Saving the request as {mode} drops it.` · `The binary file is kept until you save the request in another mode.` |
| Right-click | body editor | (round 6) `Insert file…` / `Put a file here…` · `Insert variable…` · then Monaco's own entries (`Change All Occurrences`, `Format Document`, `Cut`, `Copy`, `Paste`, `Command Palette`) |
| Insert file list | body editor | heading `Insert file` / `Put a file here, instead of the base64` · `From computer…` · `File variables` · `{{name}}` / `{file} · {size} · {base64 size} as base64 · {scope}` or `{file} · {size} · as is · {scope}` · `Temporary · this window` |
| Insert done | toast | `Inserted {{name}}` / `Replaced the base64 on line {n} with {{name}}` / `Used {{name}}: this file is already saved in {scope}` (temporary: `… already in this window`) / `Line {n} now uses {{name}}` — each with `Undo` |
| File too big for a text body | body editor | `File too big for a text body` · `{file} is {size}. A text body can take a file up to 6 MB. Send bigger files as a form-data file or as the binary body.` · `OK` |
| Insert variable list | body editor | `Filter variables` · file items `{size} · {base64 size} as base64 · {scope}` / `{size} · as is · {scope}` · `No variables match.` |
| Written-out base64 = a variable | body editor | `Line {n} has a file written out as base64. It is already saved as {{name}} in {scope}.` · `Use the variable` · `Put a file here…` |
| Written-out base64, no variable | body editor | `Line {n} has a file written out as base64 ({size} · {base64 size} as base64).` · `Put a file here…` · `Keep this one as a variable` |
| As is, not a text file | body editor | `{{name}} is set to "as is", but it is not a text file ({type}). Send stops until you switch it to base64.` |
| Not sent | toast | variable not set: `The file for "{key}" comes from {{name}}, which is not set in {env}.` · not saved yet: `{{name}} is in {scope} but not saved yet.` + `Save {scope}` · temporary of a closed tab: `{{temp.name}} was a temporary file of a window that was closed or reloaded. Choose the file again.` · no longer stored: `The file of {{name}} is no longer stored. Choose it again in {scope}.` · text body, file variable not set: `{{name}} is not set in {env}. Choose an environment that has it.` · as is, not text: `{{name}} is not a text file. Switch it to base64.` · text body too big: `The body is {size} after variables are filled in. A text body can be up to 32 MB.` |
| Temporary file row | form-data, binary | chip `{{temp.name}}` (dashed) · `Temporary · this window: sent from this window only, never uploaded. Gone when you close or reload it.` (+ ` Over 1 MB, so the request cannot keep it.`) · `Save as variable` / `Over 6 MB, so it cannot be a variable.` |
| Temporary list | Globals editor | `Temporary · this window` · `Files you used for now. They are not uploaded and are gone when you close or reload this window.` · `Used by {n} requests` · `Save as variable…` / `Over 6 MB: cannot be a variable` · `Remove` → toast `Removed {{temp.name}}` / `Requests that use it show it as not set.` |
| Save a request with a temporary file (one file; 2+ see round 6) | request | `Save "{request}"?` · `It uses {{temp.name}} ({file}, {size}), a temporary file of this window. The request keeps the name only: after you close or reload this window the file is gone, and sending shows it as not set.` · over 6 MB: `It is over 6 MB, so it cannot be a variable. Choose the file again each time you open the request.` · `Cancel` / `Save the request without the file` / `Keep it as a variable…` · toasts `Saved` / `{request}. {{temp.name}} is saved as a name only.` and `{request}, with the file as a variable.` |
| Saved with the request | form-data, binary | status line is a button → `Kept with this request and sent every time. Other requests cannot use it.` · `Save as variable…` |
| Add for another environment | choose / ⋮ menu | `Add for another environment…` → picker → dialog `Add for another environment`, intro `Same name {{name}}, so each environment sends its own file.` (no name yet: `Use the same name in each environment, so each one sends its own file.`) |
| Editor save state | editor | nothing unsaved: `File variables are saved as soon as you change them. Text variables are saved with Save.` · unsaved: `Not saved yet: {{a}}, {{b}}. Requests do not use these changes until you Save.` · `Persist all` title `Copies every Current value into its Initial value. Text variables only; files are not touched.` |
| Environment switch | top bar | `● Using {env} ▾` (title `The environment your requests are sent with. To edit one, use Environments in the sidebar.`) · menu head `Send requests with` · `No environment` · `{env}` · `Edit environments…`; sidebar tab `Environments` (title `Edit Globals and environments`) |
| Stale response | response | `Not sent · showing the last response from {hh:mm}` |
| File row changes | editor | `Renamed {{old}} to {{new}} in {scope}` / `Saved at once.` (+ ` {n} requests use {{old}}: they show it as not set.`) + `Undo` · `{{name}} turned on/off in {scope}` + `Undo` · `Not renamed` / name error · name cell title `Click to rename. Saved when you leave the field.` |
| Name used elsewhere | editor | `Other environments name their file {{name}}. Use the same name so it switches with the environment.` |
| Temporary name | file dialog | `Name` `{{temp.name}}` `Change` · `"temp." means the file is kept only in this window. Use this name in a body or a file field.` (field help: `"temp." means the file is kept only in this window. You use it as {{temp.name}}.`) |
| Temporary file unreadable | Not sent | `The file for {{temp.x}} can no longer be read. Choose it again.` (architecture 10A) |
| History / Console | history, console | the text as written: `{{name}}` (never the file content or base64); a file part shows name and size |
| Extension: disk full | response area + toast | status `Not sent` · body `Not enough disk space to send this file through the extension.` / `The extension copies {file} ({size}) to the browser's disk before it sends it, and the disk is too full.` / `Free up at least {size} of disk space and send again, or send it with the Desktop App.` · toast `Not sent` / `Not enough disk space to send this file through the extension.` |
| Desktop app: no path on disk | file row + toast | `{file} ({size}) came from another app, so it is not a file on disk. The desktop app sends big files only from disk. Choose the file from disk.` · `Choose the file from disk…` → toast `{{temp.x}} is now {file}, from disk` / `The desktop app can send it now.` · Send: `Not sent` with the same text (files over 64 MB only) |
| Import button | Environments list | icon button, title `Import environment` · picker title `Import an environment` |
| Import, storage full | dialog | `Not imported` · `The files need {size}, but the workspace has {free} free ({used} of 200 MB used). Nothing was created.` · `Delete files you no longer use, or ask an admin to raise the limit. Or import without the files: the file variables come in without their files.` · `Close` / `Import without files` |
| Import, uploading | dialog | `Import "{name}"` · `Uploading files: {i} of {n} ({bytes} of {total})` · `Nothing is created until all files are in.` · `Cancel` → toast `Import stopped` / `Nothing was created.` |
| Import, done | dialog | `Imported "{name}"` (Globals: `Imported Globals`) · `{n} variables, {m} files ({size}).` (Globals: + ` Variables with the same name were replaced.`) · notes: `{{name}}: the file is {size}. A file variable can be up to 6 MB. Imported without its file.` · `{{name}}: the file in the export cannot be read. Imported without its file.` · `Close` / `Open "{name}"` |
| Imported row without its file | editor | empty file cell + `The file was not imported. Choose it again.` |
| CLI, temporary file | terminal (text only) | see the block under this table |
| Echo | response | base64 file: first bytes + `…({base64 size} of base64 in all)`, `"size": "{size} · {base64 size} as base64"`; temporary: `"from": "{{temp.name}} (this window, not uploaded)"` |
| Share link | shared request | bar `Shared link · read-only. Files are not included: they show as Not shared.` · per file field `File · Not shared` (title `Files are not included in share links.`; the file's name is not in the link, a field sent from a variable shows `{{name}}` · `Not shared`) · the shared environment's variable list shows a file variable as `{{name}}` · `{file} · {size}` · `Not shared` (no sha, no type); for the recipient `{{name}}` is not set |
| Sizes | everywhere | `96 KB`, `1.2 MB`, `400.0 MB`, `1.2 GB`; wherever a base64 size appears both are shown: `184 KB · 245 KB as base64` |

CLI (`reqspace run`), a saved request that uses a temporary file, for a text use and for a file field; the run goes on to the next request:
```
  FAIL  POST   SubmitInvoice  error  0 ms
        FAIL  "{{temp.invoice}}" is a temporary file: it exists only in the app window that added it. In the app, use Save as variable on the file, then run again.
```

The numbers in strings (6 MB, 200 MB, 1 MB, 32 MB) are the configured / effective values: on MySQL with a small `max_allowed_packet` the server lowers the variable limit and reports it (architecture §13), and the strings show that value.

## Settled while prototyping (no open points left)
- Long text values are not moved into files by the app (owner, round 5): the row offers `Save as a file variable…`. No `expands` flag, no dropped-value note.
- Scripts get file variables as metadata (`{ type: 'file', name, size, contentType }`, owner round 3; architecture §7.1); no UI line needed.
- A temporary variable lives in the **browser window** (owner, round 4); `Temporary · this window` everywhere.
- Temporary files in a text body keep the 6 MB cap (architecture §7.2); bigger ones go into form-data / binary only.
- Files the request cannot keep (over 1 MB, the 6th file, storage full) become `{{temp.x}}` at once; files up to 1 MB are saved with the request, with the pick prompt. Temporary rows do not count toward the 5 files (architecture 10A).
- Every file-row change saves at once (owner, round 4); text rows keep Save.
- `as is` is never expanded (owners, rounds 4–5). This overrides architecture §7.1 step 4 ("expanded once") and closes §18.3.
- Environment export with files is limited to about 50 MB of files; bigger scopes use the workspace export (round 5).
- Where, when the active environment already has the name: the first environment that does not have it is preselected.
- Stem matching for the suggested name uses environment names only (not Global); the editor row also offers other environments' names.

## Done when
- [ ] Global and environment editors: `Add variable ▾` → `File variable` opens the picker; choose / drop / paste base64; `In a text body: base64 | as is`; name, size, short sha, `Used by N requests` (with the list); labelled Replace / Download; Delete (confirm when used). Metadata only: opening the editor loads no bytes.
- [ ] A new file variable in an environment gets the name already used by other environments when the file name matches, with the `Same name as …` line; duplicate names in one scope are flagged.
- [ ] A text value over 256 KB shows `This value is too long for a variable…` with `Save as a file variable…` (the usual dialog); over 6 MB says so with no button. Nothing is moved by itself.
- [ ] Body editor: right-click inserts at the clicked point; `Insert file ▸` (From computer… / file variables) inserts or replaces in place; a right-click on a base64 run replaces the whole run; typing `{{` filters without stealing focus; every app edit can be undone (toast `Undo`, Ctrl/⌘+Z, redo).
- [ ] Written-out base64 runs get the per-line bar with `Put a file here…` and `Keep this one as a variable` (or `Use the variable` when it is the same file).
- [ ] Every file intake (window drop, Insert file / Put a file here, Save as variable, Keep this one, Add for another environment) opens one dialog with `For now, in this window` / `As a variable`; Where defaults to Global, or to the active environment (name prefilled) when an environment already has that name; an existing name asks `Replace {{name}} in {scope}?`; an existing sha offers `Use it in "{request}"`; over 6 MB only `For now`, no text-body choice.
- [ ] Temporary file variables `{{temp.<name>}}`: kept by the browser window only (memory / `File` handle), never uploaded or stored; listed as `Temporary · this window` in Insert file, Choose file, Insert variable and the Globals editor; usable in text bodies (≤ 6 MB), form-data and binary; renaming in the dialog; gone after the window closes or reloads (`… was a temporary file of a window that was closed or reloaded`). A real variable cannot be named `temp.*`.
- [ ] Saving a request that uses a temporary file asks first: `Save the request without the file` or `Keep it as a variable…` (renames every use in the window's open requests, then saves).
- [ ] Form-data / binary: a picked file the request cannot keep (over 1 MB, 6th, storage full) becomes `{{temp.x}}` with `Save as variable`; files up to 1 MB show the pick prompt; `Don't ask this after I pick a file` says it stops only that question, is kept in localStorage, and Settings brings it back.
- [ ] `Saved with the request` opens `Save as variable…`; the file menus offer `Add for another environment…`.
- [ ] Every file-row change (add, replace, paste, mode, rename, enable, delete) saves at once through the single-variable `PATCH`, with `Undo` for rename / enable; delete always asks first and has no Undo; file rows never show as unsaved; text edits show `Not saved yet: {{names}}…`; Send never fails silently on a draft: `{{name}} is in {scope} but not saved yet. Save {scope}`. Toasts after the app changed a request say Send uses it and offer `Save the request`.
- [ ] The editor's file-row name looks editable and follows the same naming as the save dialog; a row without a same-name partner offers the names other environments use.
- [ ] A blocked Send marks the previous response `Not sent · showing the last response from {time}`; a text body whose file variable is not set (or `as is` on a non-text file) is blocked like a file field.
- [ ] `as is` files are always inserted exactly as they are. History and Console show `{{name}}` as written.
- [ ] Every base64 size shows both numbers (`184 KB · 245 KB as base64`): Insert lists, variable list, mode help, file dialog, written-out base64 bar, echo.
- [ ] Top bar `● Using {env} ▾` (menu `Send requests with` … `Edit environments…`) and sidebar tab `Environments` are told apart.
- [ ] `Choose file ▾` lists `From computer…` and the file variables of the active scopes; a row using `{{name}}` resolves on Send from the active scope; not set or no longer stored → the row is red and Send is blocked with `Not sent`.
- [ ] A saved request file equal to a file variable shows `This file is already saved as {{name}} in {scope}.` with a `Use the variable` button.
- [ ] Switching environment switches the file (form-data, binary and text bodies), with no refetch of bytes already cached by sha.
- [ ] In a text body a variable gives base64 or the content as is, per its switch; form-data and binary always send the file as is; `as is` on a non-text file shows the warning; a text body over 32 MB after filling in is not sent.
- [ ] Switching the body type keeps the other modes' data until save, and says so.
- [ ] Limits enforced on the server, with the exact strings: 6 MB per file variable (or the lower effective value), 200 MB per workspace (shared, counted once per sha), 5 files per request (variables count).
- [ ] Files of any size attached to form-data / binary (as temporary variables above 1 MB) are sent, streamed from the `File` handle, through every transport (browser, extension, Electron), never uploaded to storage.
- [ ] Export (`Include files` on by default, up to about 50 MB of files, else `Too many files to export this environment ({size}). Use the workspace export.`), workspace export / import (now with Global variables and their files), fork and copy carry the files; share links do not: files show `Not shared`. GC keeps blobs referenced by `environment` / `global` owners.
- [ ] Send path: the extension's disk-full failure shows in the response area (`Not sent`, what to do) with a toast; the desktop app flags a pathless file over 64 MB on its row and blocks Send with `Choose the file from disk…`.
- [ ] Environment / Globals import with files: quota checked first (nothing created, `Import without files`), progress with Cancel, files over 6 MB or unreadable come in without their file and are listed, summary with `Open`; rows without a file say so.
- [ ] CLI: a request that uses `{{temp.x}}` fails with the temporary-file message and the run goes on.
- [ ] Viewers: Download only; no add / replace / delete / mode / drop; a drop shows the viewer toast.
- [ ] Every state in the table renders with its exact string on desktop and at 390px.
- [ ] reqspaceDocs updated (file variables, limits, big files, share links).

## Usability
Round 1 (2026-12-11): 3 testers (haiku), each alone, headless, tasks in `file-variables-usability-tasks.md`. All 4 tasks finished by all 3, but with workarounds.

| Finding | Testers | Fix in the prototype (round 2) |
|---|---|---|
| No way to put a file into a text body; the only route was dropping on the window, then inserting a variable. | 3 of 3 | Right-click → `Insert file ▸` (`From computer…` / file variables) at the clicked point; `Save and insert`. |
| The written-out base64 bar's `Save it as a variable` was read as "replace with a new file", but it saved the old embedded file. | 3 of 3 | Two actions: `Replace with a file…` (replaces in place) and `Keep this one as a variable`; the bar names the line. |
| Selecting the base64 by hand was hard; one tester wiped the whole body and Undo did not bring it back. | 3 of 3 | No hand selection needed (bar actions; right-click on a run selects the whole run and offers `Replace this base64 with a file ▸`). Undo / redo for typing and every app edit, plus `Undo` in the toast. |
| Name trap: `contract-prod.xml` became `{{contractProd}}`, so prod would not switch. | 2 of 3 | Environment save preselects the name used in other environments when the file name matches, says `Same name as {{contract}} in dev, so it switches with the environment.`, offers the other names as chips. The env row repeats the line. |
| The prototype panel covered Send. | 2 of 3 | Docked as a bar under the app; it closes after a simulated drop. |
| `Add variable ▾ → File` "did nothing". | 1 | The item is now `File variable` (it was confused with the `File` label in the Masked column) and opens the picker at once. |
| `From computer…` gave no response once. | 1 | Not reproduced (opens the picker at 1440 and 390 in the scripted runs); likely a click on the wrong `From computer` text. No change. |
| Switching to binary silently dropped the XML. | 1 | The raw text is kept (it always was) and a line under the body types now says so; the 400 MB `Use it in this request only` on a raw request says it becomes the binary body. |
| `Use it` in the duplicate-drop dialog only copied to the clipboard. | 1 | `Use it in "{request}"` puts the variable in the open request; only with no request / no body it copies, and the toast says so. |
| Saving over an existing name replaced it with no question. | 1 | `Replace {{name}} in {scope}?` with Back / Replace. |
| File-row icons without labels. | 1 | Labelled `Replace` / `Download` / `Remove` on desktop (⋮ menu on the phone). |
| "Already saved as" appeared only after picking the file again. | 1 | The existing saved file shows `This file is already saved as {{name}} in {scope}.` (+ switches-with-environment note) and `Use the variable`. |
| Typing `{{` moved the focus into the list and swallowed keys; Insert variable inserted at the old caret. | 1 | `{{` list keeps the focus (type to filter, arrows, Enter / Tab); right-click inserts where clicked. |
| `binary` vs `base64` looked redundant. | 1 | Owner decision round 2: the switch is now `In a text body: base64 / as is`. |

Liked by testers: the save dialog and its `You use it as {{x}}` preview, the `Choose file` menu with file variables and their scope, the `Saved {{x}} in dev` toast, the environment switch with the response echo.

Round 2 (2026-12-11): same 3 tasks, 3 new testers (haiku). All finished; one wrong turn (T3).

| Finding | Testers | Fix in the prototype (round 3) |
|---|---|---|
| A file for a text body was forced through "save as a variable" (an unrequested Global variable); testers wanted a one-off "use here". | 2 of 3 | Owner decision round 3: temporary file variables. The dialog opens on `For now, in this tab` → `{{temp.invoice}}`, never uploaded; `As a variable` is the second card. Replaces `Save and insert` and `Use it in this request only`. |
| Unsaved confusion: a file added in the prod editor but not saved → Send in prod gave `unresolved` with no reason; after `Use the variable` several tabs showed unsaved dots; `Save` vs `Persist all` unclear; toast `Saved {{invoice}} in Global` next to `Unsaved changes`. | 3 of 3 | Files save at once in the editors. Send blocks a draft with `{{contract}} is in prod but not saved yet. Save prod` (same line on the row). The editor names what is not saved (`Not saved yet: {{token}}. …`) or says files save at once. Toasts after the app changed a request say so and offer `Save the request`. `Persist all` has a title. |
| Picker says 184 KB, echo says 245 KB (and 13 vs 17 KB); echo showed `<base64 of …>`, not bytes. | 3 of 3 | Both sizes wherever base64 appears (`184 KB · 245 KB as base64`); the echo shows the first bytes and `…(245 KB of base64 in all)`. |
| Where defaulted to Global for a prod file; the name was `contractProd` in one run, `contract` in another. | 2 of 3 | Owner decision round 3: Global, but the active environment when an environment already has that name; the name is that name every time (matching over all environments, not the selected pill). |
| Clicking `Saved with the request` did nothing. | 1 | It is a button: `Kept with this request only…` + `Save as variable…`. |
| The request's file menu had no "for prod" path. | 1 | `Add for another environment…` in Choose file / Replace / ⋮. |
| Sidebar `Envs` vs top-bar `Env:` looked alike. | 1 | Top bar `● Using dev ▾` with `Send requests with` … `Edit environments…`; sidebar tab `Environments`. |
| `Don't ask me again`: does it also stop Save as variable elsewhere? | 1 | `Don't ask this after I pick a file`, a line saying it stops only this question, and a toast naming the question. |
| `Choose file` opens a menu: one extra click. | 1 | Kept: the menu is where file variables and temporary files are picked. |

Liked: the `Replace with a file…` bar, `Use the variable`, `Same name as {{contract}} in dev`, `Not sent: {{contract}} is not set in prod`, the echo.

Round 3 (2026-12-11): 4 tasks (Task 4 new: 1.2 GB recording, save, reload), 3 new testers (haiku). All did all 4 tasks with no workarounds. Owner: no 4th round; the designer verified the fixes below headless at 1440 and 390.

| Finding | Testers | Fix (final pass) |
|---|---|---|
| After the temporary file was gone, Send showed `Not sent` but the Response panel still showed the old `200 OK` echo, so it looked like it worked. | 3 of 3 | A blocked Send marks the old response: `Not sent · showing the last response from 14:02`, status greyed, body dimmed. |
| `Add variable > File variable` in prod named `contract-prod.xml` `{{contractProd}}` and saved before the user could name it; the name cell did not look editable; `Saved at once` toast next to `Not saved yet … until you Save`. | 2 of 3 | Same naming as the dialog, plus a line offering the names other environments use (also when prod was made first). The name cell has a border and a title; rename saves at once with `Undo` (owner round 4). File rows never show `Not saved yet`. Small files no longer show a slow fake upload. |
| The fixed `temp.` prefix in the name field confused. | 2 of 3 | The name is a line `{{temp.invoice}} · Change` with one plain sentence about `temp.`; the field opens only on `Change`. |
| A text body with `{{contract}}` not set in prod was sent `200 OK` with `unresolved`. | 1 (bug) | Blocked: `{{contract}} is not set in prod. Choose an environment that has it.` |
| The toast after a rename kept the old name `{{contractProd}}`. | 1 (bug) | Rename has its own toast and removes older toasts with the old name. |
| A form-data row with the same file as a variable had no direct `Use the variable`. | 1 | The row shows the same blue bar as the text body, with a `Use the variable` button. |
| `Replace with a file…` read as "swap for a different file". | 1 | `Put a file here…` (right-click on a run: `Put a file here ▸`). |
| Footer `1 of 5 files in this request · saved files up to 1 MB, file variables up to 6 MB` unclear. | 1 | `This request keeps 1 of 5 files, up to 1 MB each. A bigger file is sent from this window only, or save it as a file variable (up to 6 MB).` |
| Does Send use an unsaved request change? Does `Saved with the request` mean it is sent next time? | 1 each | Toasts say `Send uses it now; save the request to keep it.`; the status menu says `Kept with this request and sent every time.` |
| Over 6 MB the save dialog felt like a dead end. | 1 | Kept (a variable cannot hold it); the button now says `Save the request without the file` and the dialog says to choose the file again next time. |

## Big files: sent, never stored (owner, 2026-12-11)
- A file of any size (400 MB, 1 GB and more) can be attached to a form-data File row or the binary body and is **sent**; above the storage limits it is **not stored anywhere** (no DB, no IndexedDB), only kept by the open tab, as `form-data-files-spec.md` already says for > 1 MB.
- Dropping or picking a file over 6 MB where a file variable would be made: no refusal dead end. Since round 3 it becomes a temporary file variable `{{temp.x}}` (the dialog offers only `For now, in this tab`), kept by the tab, not stored.
- Such files are streamed from disk on Send: never read whole into memory, never turned into a string. base64 of a big file is not offered in a text body (a 1 GB file is ~1.4 GB of base64, past what a browser string can hold): the cap for base64-into-text is part of the architecture review.
- The transport (browser fetch, extension, server proxy, Electron) must carry such a body without buffering it whole; the architecture review checks each path.

## Decisions (owner, 2026-12-11)
- Auto-externalise threshold: 256 KB.
- Limits: 6 MB per file, 200 MB per workspace.
- `binary` in a text body: inserted as base64 + soft warning.
- Export / share link / fork / copy: files travel with their content (fork/copy via `carry()`; JSON export embeds base64, with an `Include files` checkbox, on by default).
- `Don't ask me again`: local to the browser (localStorage); a link in the prompt's place in Settings brings it back.
- Security: like request files: not sealed, deduped by sha; viewers can download; only editors add / replace / delete.
- Counts toward the 5-files-per-request limit.

## Decisions, round 2 (owner, 2026-12-11)
- The base64 / binary switch becomes **"In a text body: base64 / as is"**. It only decides what `{{name}}` gives inside a text body (base64, or the file's content unchanged, e.g. XML/JSON/text files). In form-data and the binary body the file is always sent as is. It also covers a long text value moved into a file (as is).
- Share links: files do **not** travel in v1. A file field of a request shows as `File · Not shared` (its size and the `{{variable}}` it is sent from stay, its file name does not travel); a file variable of the shared environment shows its name and size, marked `Not shared`. Fork, copy and export do carry the content.
- File variables are not sealed at rest (same as request files). Client certificates stay in the existing sealed Certificates screen.
- Workspace export / import gains the **Global** variables, including their files.

## Decisions, round 3 (owner, 2026-12-11)
- **Temporary file variables (one-off files).** Every place that takes a file (Insert file in a text body, Replace with a file, form-data File row, binary body, window drop, the save dialog) always offers a one-off choice. It makes a **temporary file variable** that lives in the tab's session only (never stored on the server, gone when the tab is closed), named with a `temp` prefix and the file name (e.g. `{{temp.invoice}}`), name editable. It is listed with the other file variables (marked `Temporary · this tab`) and can be picked in a text body, a form-data File row and the binary body. Huge unstored files (400 MB, 1 GB) use the same mechanism. Saving a request that uses a temp variable must say clearly that the file will not be there after the tab closes, and offer to keep it as a real variable.
- Where default in the save dialog: Global; but when a variable with the same name already exists in an environment, the active environment is preselected.
- Long text moved into a file keeps only the effective value; the row notes that the other value was dropped.
- Scripts cannot read file content in v1: they get the metadata (name, size, sha256).

## Decisions, round 4 (owner, 2026-12-11)
- A temporary file variable lives in the **browser window** (every request of that window can use it until reload / close).
- **Every change to a file-variable row saves at once**: add, replace, mode, rename, enable/disable, delete (delete with Undo in the toast). File rows are never "unsaved".
- A file stored **as is** is inserted exactly as it is: `{{x}}` inside its content is not replaced. Only a long text value that the app moved into a file keeps expanding `{{x}}` as before.
- No 4th usability round: fix round-3 findings, the designer verifies them, and the spec is closed for implementation.

## Decisions, round 5 (owner, 2026-12-11, after the architecture review)
- **No automatic move of long text into a file.** A text value over 256 KB shows `This value is too long for a variable ({size}). Save it as a file variable.` with a button that opens the usual dialog (as is or base64). No `expands` flag, no dropped-value note; `as is` is always inserted exactly as it is.
- **Deleting a file variable is a confirm dialog** (`Delete {{contract}}?` + how many requests use it; a short confirm when unused), no Undo. Rename and enable / disable still save at once, with Undo.
- **Environment export with files** is limited to about 50 MB of files; bigger: `Too many files to export this environment ({size}). Use the workspace export.`
- **History and Console** show `{{name}}` as written.

## Round 6 (2026-12-11): files from the right-click menu; several temporary files on Save

### 6.1 Finding a file from the right-click menu

**What Monaco allows (checked against the built code: `BodyFileTools.tsx`, `monacoVariables.ts`, `BodyEditor.tsx`).**
- Standalone Monaco adds menu entries only through `editor.addAction`: flat entries, a static label, an optional
  keybinding, a `precondition` context key. **No submenu** in the public API. Submenus exist inside VS Code's
  `MenuRegistry` / `SubmenuItemAction`, which `monaco-editor` does not export; reaching them means deep imports of private
  `vs/platform/actions` modules (breaks on upgrade; not reachable when Monaco comes through the `@monaco-editor/react`
  loader). So the spec's `Insert file ▸` submenu is **not buildable**; this round replaces it.
- Monaco's menu cannot show headings, two-line items, sizes, icons, an empty state or a disabled item with a reason.
  One entry per file variable would need dispose / re-add on every change and would show a bare name only.
- Context keys can swap entries (already used: `reqspaceOnBase64Run`). Group `navigation` always sorts **first**; every
  other group sorts by id (today ours sit in `9_cutcopypaste`, in the middle, after Monaco's `1_modification`).
- Touch: Monaco's menu on a phone is unreliable (long-press). Right-click is never found by a first-time user anyway.

**Design (what the developer builds).**
1. Right-click in a text body, top of the menu, in group `navigation`: `Insert file…` (order 1) and `Insert variable…`
   (order 2). On a written-out base64 run **or inside a `{{…}}` token**, the first entry is `Put a file here…` and the
   whole run / token is selected (it is replaced, never split; a tester inserted into the middle of `{{temp.invoice}}`).
   Monaco's own entries follow unchanged. Read-only (viewer): our entries are hidden (`!editorReadonly`), Copy stays.
2. Each opens **the app's own list at the clicked point** (as built: `insert-file-menu`), keyboard focus on the first
   item, Esc returns to the editor. Heading `Insert file` / `Put a file here, instead of the base64` /
   `Put a file here, instead of {{name}}`. Order: `From computer…`, `File variables` (`{{name}}` +
   `{file} · {size} · {base64 size} as base64 · {scope}` or `… · as is · {scope}`), `Temporary · this window`.
3. **Zero file variables** (none in the active scopes, no temporary files, none in other environments): the list keeps
   `From computer…` and shows the empty state:
   `No file variables yet` · `A file variable keeps a file once, so every request can use it by name.` ·
   `To add one, choose From computer… above, then "As a variable". Or add it in Globals.` · button `Open Globals`
   (opens the Globals tab and its `Add variable ▾` menu). When only temporary files or other environments exist, the
   one-line note stays (`No file variables yet. Choose From computer… to add one.` / `More in environments: …`).
4. **A visible way in**: `Insert file…` button in the raw body toolbar, after `Beautify` (title
   `Put a file into the body at the cursor. Also on the right-click menu.`). Same list, inserts at the caret (a caret in
   a base64 run / token replaces it). Works on a phone, where right-click does not. *(Owner: confirm, see below.)*
5. **Form-data File cell and binary body**: right-click on the cell / drop area opens the same list as `Choose file ▾`,
   headed `Choose file` (empty) or `Replace the file` (filled). Same zero state, with `then "Save as variable"`.
   Viewers and share links: no menu.
6. **"as is" warnings get the fix in place** (3 of 3 testers were blocked by a stamp line they had not touched and had to
   find the switch in Globals): the existing warning `{{name}} is set to "as is", but it is not a text file …` gets a
   link button `Switch {{name}} to base64`; new warning when an `as is` text file sits inside quotes in a JSON body:
   `{{name}} goes in as is, inside quotes in a JSON body. Quotes or line breaks in {file} will break the JSON.` + the same
   button. The switch saves the variable at once; toast `{{name}} now gives base64` / `Changed in {scope}, for every
   request that uses it.` + `Undo`.

### 6.2 Saving a request that uses 2+ temporary files
- 1 temporary file: unchanged (the built dialog). 2 or more: **one dialog lists them all**.
- Title `Save "{request}"?` · `It uses {n} temporary files of this window. The request keeps their names only: after you
  close or reload this window the files are gone, and sending shows them as not set.` · `Keep the ones you need as
  variables. They are stored in the workspace (up to 6 MB each), and every request that uses them switches to the new
  name.`
- One row per file: checkbox (checked by default) + chip `{{temp.x}}` + `{file} · {size}`; then `Name` (`{{` field `}}`,
  default the temp name without `temp.`, made unique in Global: `invoice2`, with `Global already has {{invoice}}, so this
  one is named {{invoice2}}. Type another name if you like.`; when an environment already has a file variable of that
  name, the name and the environment are preset as in the save dialog) and `Where` (select: `Global (every environment)`,
  each environment, the active one `(in use)`). The text-body mode is the one the temporary file already has.
- Unchecked row: `Not kept: the request keeps the name {{temp.x}} only.` Footer note when some are left out:
  `The ones you do not keep stay {{temp.…}}: after a reload the request shows them as not set.` (the existing
  `… was a temporary file of a window that was closed or reloaded. Choose the file again.` then applies.)
- Over 6 MB: checkbox off and disabled, `Over 6 MB, so it cannot be a variable. Choose the file again each time you open
  the request.`
- Same bytes already a variable: `Same file as {{name}} in {scope}. The request will use {{name}}; nothing new is
  stored.` (no fields).
- Buttons: `Cancel` · `Save the request without the files` · primary `Keep {n} as variable(s) and save` (disabled at 0
  or when over quota).
- Errors (per row, on Keep): `Enter a name.` · `Use letters, digits, and _ - . only.` · `Names starting with temp. are for
  temporary files. Choose another name.` · `Two files here are named {{name}} in {scope}. Choose another name for one of
  them.` · `{{name}} is already in {scope} ({file}, {size}). Choose another name, or replace it.` (text variable:
  `(a text variable)`); `replace it` turns the row into `Replaces {{name}} in {scope}.` + `Choose another name`.
- Quota (checked before anything is stored, counted once per sha): `These files need {size}, but the workspace has {free}
  free ({used} of 200 MB used). Keep fewer files, or delete files you no longer use.` If the server still refuses one
  midway, the ones already stored stay stored and their rows say so, the failed row shows the storage message, and the
  request is not saved yet (dialog stays open).
- Done: every request of the window that used a kept `{{temp.x}}` switches to the new name (those become unsaved),
  this request is saved. Toast `Saved` / `{request}. Kept as variables: {{a}}, {{b}}.` (+ ` {{temp.c}} is saved as a
  name only.`). Without: `Saved` / `{request}. {{temp.a}}, {{temp.b}} are saved as names only.`
- Viewers cannot save requests, so they never see it. Phone: rows stack, Name and Where full width, buttons wrap.

### 6.3 New strings and data-testids
| Where | Strings | data-testid |
|---|---|---|
| Right-click | `Insert file…` / `Put a file here…` · `Insert variable…` | `ctx-insert-file`, `ctx-insert-variable` (Monaco action ids `reqspace.insertFile`, `reqspace.putFileHere`, `reqspace.addEnv`) |
| List heading on a token | `Put a file here, instead of {{name}}` | `insert-file-menu` |
| Zero file variables | `No file variables yet` · `A file variable keeps a file once, so every request can use it by name.` · `To add one, choose From computer… above, then "As a variable". Or add it in Globals.` (choose menu: `… then "Save as variable". …`) · `Open Globals` | `insert-no-vars`, `insert-open-globals`, `choose-no-vars`, `choose-open-globals` |
| Toolbar button | `Insert file…` (title above) | `body-insert-file` |
| Form-data / binary right-click | heading `Choose file` / `Replace the file` | `choose-menu`, `choose-menu-head` |
| as is warnings | `Switch {{name}} to base64` · `{{name}} goes in as is, inside quotes in a JSON body. Quotes or line breaks in {file} will break the JSON.` · toast `{{name}} now gives base64` / `Changed in {scope}, for every request that uses it.` + `Undo` | `asis-to-b64-{name}`, `asis-warning`, `asis-in-json-warning` |
| Save, 2+ temporary files | all strings in 6.2 | `save-temps-dialog`, `save-temps-text`, `save-temps-intro`, `save-temps-list`, `save-temps-row-{i}`, `save-temps-keep-{i}`, `save-temps-name-{i}`, `save-temps-scope-{i}`, `save-temps-bumped-{i}`, `save-temps-dup-{i}`, `save-temps-big-{i}`, `save-temps-left-{i}`, `save-temps-left-note`, `save-temps-error-{i}`, `save-temps-replace-{i}`, `save-temps-replaces-{i}`, `save-temps-undo-replace-{i}`, `save-temps-quota`, `save-temps-cancel`, `save-temps-without`, `save-temps-keep` |

Prototype: States `R6 …` (24 new, 101 in all); a state can be opened from the address with `#state=<label>`.

### 6.4 Usability (round 6, 2026-12-11)
3 testers (haiku), 5 tasks (`file-variables-usability-tasks.md`, Round 6), one at 390px for tasks 3–4. All 5 tasks done
by all 3.

| Finding | Testers | Fix |
|---|---|---|
| Send was blocked by `{{companyStamp}}` "as is" on a line they had not touched; the warning had no action, the fix was only in Globals. | 3 of 3 | `Switch {{name}} to base64` in the warning; toast says it changes every request, with Undo. |
| `as is` XML inside JSON quotes gives invalid JSON, no warning. | 2 of 3 | New warning line with the same switch. Owner question below (escape?). |
| `Put a file here` / Insert inside an existing `{{temp.invoice}}` split the token (`{{tem{{temp.invoice}}p.invoice}}`). | 1 (bad) | Right-click inside a token selects the whole token; the entry reads `Put a file here…`, the list `… instead of {{name}}`. |
| Right-click a few pixels off inserted outside the quotes. | 2 (own aim) | No change (the insert point is where clicked; Undo in the toast). |
| A temporary file in a text body has no "keep" action of its own; only Save offers it. | 1 | Not changed in this round: the Globals editor's `Temporary · this window` list has `Save as variable…`. Owner may add a written-out-style bar for `{{temp.x}}` in text bodies. |
| One tester used `Insert variable…` for the PDF (file variables are in that list too). | 1 | Fine: both paths work. |

Liked (3 of 3): the 2+ files save dialog (one row per file, name + Where, `invoice2` with its reason); right-click on the
form-data file field listing file variables; `Insert file…` listing sizes and base64 / as is.

### 6.5 Owner decisions needed
1. The visible `Insert file…` toolbar button (6.1 item 4): add it (recommended), or keep right-click only.
2. `as is` text inside JSON quotes: warn only (this round), or escape the content as a JSON string automatically?
3. One temporary file: keep the built single dialog, or use the list dialog for 1 too (one code path).
4. A `{{temp.x}}` in a text body: add a bar `{{temp.x}} is a temporary file of this window.` + `Keep as a variable…`?
