# Files in form-data and the binary body: UX spec

Prototype: `docs/plans/form-data-files-prototype.html`.

## Today (audit)
- File contents are never saved; after a reload only the name is left, with a small amber line. **Send skips that row silently** (only a Console warning), so the server gets a request without the file. (Error prevention, visibility: High)
- The Text / File switch in the key cell is `opacity-0` until hover, so on a touch phone you cannot switch a row to File at all. (High)
- Nothing tells the user whether a file is kept. (Medium)

## Rules (owner-approved)
- A file of ≤ 1 MB in a form-data File row, or as the binary body, is saved with the request.
- It is not saved, but still attached and sent from this tab, when: it is > 1 MB; it would be the 6th saved file of the request; the workspace storage (default 100 MB) is full; or the upload failed.
- New body type **binary**: one file is the whole body. Content-Type comes from the file, unless the user set a `Content-Type` header (the header wins). Unknown type: `application/octet-stream`.

## Layout
- **Type switch** (key cell): an always-visible small select, `Text ▾` / `File ▾`. Not shown to viewers.
- **File cell**: file icon, name, size, actions. On desktop the actions are icon buttons with titles. On the phone (< 480px) the file sits full width under the key, and a ⋮ menu holds the actions as words (44px targets).
- **Long names**: the name stem truncates and the extension always stays visible (`…name.pdf`). The stem uses `dir="auto"` so Hebrew truncates correctly. The full name is in the title.
- **Size**: `96 KB`, `812 KB`, `3.1 MB` (1 decimal from 1 MB).
- **Footer** under the form-data table (editors): counts and storage, so the limits are visible before a file is refused.
- **Drag and drop**: desktop only. Drop on a File row, or on the binary drop zone. No drop hint on touch devices.
- **Removing** a saved file is an unsaved change of the request: the file is deleted when the request is saved; Undo / not saving brings it back. No confirm.
- **Upload starts on pick.** Send works at once (it uses the local file). If the request is saved during an upload, Save waits for it.

## States and exact strings

| State | Shows | Strings |
|---|---|---|
| Empty (form-data) | button + hint (desktop) | `Choose file` · `or drop it here` |
| Picking | native picker; nothing extra | — |
| Uploading | name, size, progress bar, Remove | `Saving with the request… {n}%` |
| Saved | green line; Replace, Download, Remove | `Saved with the request` |
| Too big | amber box; Replace, Remove | `Not saved: the file is over 1 MB. It is sent only from this tab, until you close it.` |
| 6th file | amber box | `Not saved: a request saves up to 5 files. It is sent only from this tab, until you close it.` |
| Quota full | amber box | `Not saved: the workspace file storage is full (100 MB). It is sent only from this tab, until you close it.` (the number is the configured quota) |
| Upload failed | red box + Retry | `Not saved: the upload failed. It is sent only from this tab.` · `Retry` |
| After reload, not saved | name struck through, size, red box, button | `This file was not saved. Choose it again to send it.` · `Choose again` |
| Send with that row on | Send is blocked; error toast; the row is already red | Title `Not sent`, text `The file for "{key}" was not saved. Choose it again, or turn the row off.` |
| Viewer, saved file | name, size, Download only | `Saved with the request` |
| Viewer, file not saved | name struck through, size | `Not saved with the request` |

Action labels:
- Desktop button titles: `Replace file`, `Download`, `Remove file`.
- Phone ⋮ menu items: `Replace file`, `Download`, `Remove file`, `Delete row`.

Footer:
- `{n} of 5 files saved with this request · up to 1 MB each`
- On the right: `Workspace files: {used} of {quota}`. Shown when used ≥ 80% or when a file was refused for quota; otherwise hidden.
- Phone: `{n} of 5 files saved · up to 1 MB each`.

### Binary body
- **Body type radio**: `binary`, placed after `raw`.
- **Empty, desktop**: a dashed drop zone with `Drop a file here`, the button `Choose file`, and the line `Files up to 1 MB are saved with the request. Bigger files are sent, but not saved.`
- **Empty, phone**: one large `Choose file` button and the same line.
- **Dragging over**: `Drop to attach the file`.
- **With a file**: a card with icon, name, size, the save line (the same strings as form-data), and the Content-Type line:
  - `Content-Type: {type} · from the file`
  - `Content-Type: {value} · set in Headers`
  - `Content-Type: application/octet-stream · file type unknown`
- **Actions**: `Replace`, `Download` (saved only), `Remove file` (✕ title). On the phone these are three full-width buttons: `Replace`, `Download`, `Remove`.
- **Switching away**: switching to another body type keeps the binary file until the request is saved in another mode, the same as the other modes keep their data today.

## Done when
- [ ] Text / File switch visible without hover, and usable on touch.
- [ ] Every state in the table renders with its exact string, on desktop and at 390px.
- [ ] Long Hebrew and English names keep the extension visible; full name in the title.
- [ ] Footer counts update live; the storage line appears at ≥ 80% or after a quota refusal.
- [ ] Send with a missing (not saved) file in an enabled row is blocked with the `Not sent` toast. The silent skip is removed.
- [ ] Viewers see Download for saved files only, with no Choose / Replace / Remove / drop.
- [ ] Binary body: drop zone (desktop), Choose file, card, and the Content-Type source line; a header override is shown as `set in Headers`.
- [ ] Drag and drop on File rows and the binary zone works on desktop; no drop hints on touch.
- [ ] reqspaceDocs updated (new body type, saved files and their limits).
