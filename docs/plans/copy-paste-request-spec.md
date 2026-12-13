# Copy and paste a request in the Collections tree: spec

Status: **draft for the owner** (2026-12-13). Prototype: `docs/plans/copy-paste-request-prototype.html`.

## The ask (owner, 2026-12-13)
"Copy a request, and paste it wherever I choose."

Today the tree has `Duplicate` (copy into the same folder) and `Move to…` (moves, no copy). There is no way to copy a
request into a different folder or collection in one step.

## The flow
1. Request row "⋯" menu (and right-click): new item **Copy** (right after `Duplicate`). Desktop shortcut: select the row,
   `Ctrl/⌘+C` while the tree has focus (not while typing in an editor or field).
2. A small toast: `Copied "<name>". Open a folder's or collection's menu and choose Paste.`
3. Collection and folder "⋯" menus (and right-click) show **Paste "<name>"** while something is copied (hidden
   otherwise). Request rows also show **Paste "<name>" here**, which pastes into that request's folder. Desktop:
   `Ctrl/⌘+V` with a collection/folder/request row selected pastes there.
4. Paste makes a new request in that place (same body, headers, auth, scripts, settings, saved responses — what
   `Duplicate` already copies). Name: the same name; if that place already has one with that name, `<name> (Copy)`,
   then `(Copy 2)`… (existing `uniqueName`).
5. After paste: the place opens, the new row scrolls into view and flashes once. The new request is **not** opened in a
   tab (same as Duplicate). Toast: `Pasted "<name>" into <Collection › Folder>.`
6. The copied request stays copied: paste again as many times as wanted, anywhere, until another Copy replaces it.

## Rules
- The copy is kept in memory for the session and current workspace. Switching workspace clears it (copying to another
  workspace stays the job of `Copy to workspace`).
- What is pasted is the request **as saved when pasted** (unsaved edits in an open tab are not included — same as
  Duplicate).
- If the copied request was deleted before paste: Paste items disappear; a stale shortcut paste shows
  `The copied request no longer exists.`
- Viewers: no Copy, no Paste (same as Duplicate). Guests: allowed (their own workspace).
- Paste error: the existing error toast; nothing is half-made.
- Phone: same menu items (the "⋯" menu works on touch); no keyboard shortcuts.
- Not in scope: copying folders/collections (folder `Duplicate` stays), cut, the system clipboard.

## Strings
- Menu: `Copy`, `Paste "<name>"`, `Paste "<name>" here`
- Toasts: `Copied "<name>". Open a folder's or collection's menu and choose Paste.` /
  `Pasted "<name>" into <path>.` / `The copied request no longer exists.`

## Build notes (for the implementer)
- Reuse `copyRequestInto(source, collectionId, folderId, name)` and `uniqueName` in `client/src/store/collectionStore.ts`;
  add `copiedRequestId` + `pasteRequest(collectionId, folderId)`.
- Menus in `client/src/components/collection/CollectionExplorer.tsx` (request ~L370, folder ~L560, collection ~L820).
- Tests go into the existing collections-tree spec of its world (`docs/plans/e2e-worlds.md`); no new test file.
- CHANGELOG line: `Copy a request and paste it into any folder or collection.`

## Open questions
Found while building the prototype; the prototype's choice is in brackets, to confirm or change.
1. Where `Paste "<name>"` sits in the collection and folder menus. [Right after `New Folder`, with the other "make
   something here" items.]
2. "Selected row" for `Ctrl/⌘+V`: the tree has no selection for collections/folders today (a click only opens or closes
   them). [The last clicked row, while it keeps focus, with the focus ring.]
3. `Ctrl/⌘+C` on a collection/folder row, and `Ctrl/⌘+V` when nothing is copied. [Nothing happens, no toast.]
4. After a name clash, which name the Pasted toast shows. [The new one: `Pasted "Get order (Copy)" into Orders API › Payments.`]
5. Path in the toast for a folder inside a folder. [Not shown; assumed `Collection › Folder › Sub-folder`.]
6. Phone: after Paste from the drawer, does the drawer stay open so the flash is seen? [Stays open.]
7. Long names in the menu label. [Cut with "…", full label in a tooltip; the menu is `w-48` today.]
8. Build note: `uniqueName(name, taken)` alone gives `<name> 2`, not `(Copy)`. To match the spec call
   ``uniqueName(`${name} (Copy)`, taken)`` only when `name` is taken (as `duplicateRequest` does). And `forRole` hides
   viewer items by label; `Paste "<name>"` has a changing label, so it needs another way to be marked editor-only.
