# Request tabs: reorder, overflow and a 20-tab limit

Prototype: `docs/plans/tabs-reorder-limit-prototype.html` (open it in a browser).

Owner request (translated): be able to move tabs left and right at the top; allow up to 20 open tabs; beyond that, say that tabs must be closed and ask whether to close them.

## 0. What the app does today (checked on `origin/dev` b40b165)

How it was checked: a clean worktree, own ports (API 3155/3165, client 5255/5265), temp SQLite, headless Playwright. It ran in the browser (`sqlite` project) **and in Electron** (`REQSPACE_TARGET=electron`). The probe was a throwaway spec that was deleted with the worktree. The two existing drag tests in `tests/e2e/ui/app-shell.spec.ts` pass on both targets.

| Area | Finding (same in browser and Electron) |
|---|---|
| Reorder by drag | Works (`RequestTabBar` HTML5 DnD → `requestStore.reorderTabs`). The order survives a reload (tabs are persisted). A 2 px drop line shows the side. |
| Discoverability | No grab cursor and no hint; the tab has no `title`. Nothing says tabs can be dragged. |
| Overflow while dragging | **No auto-scroll.** Holding the pointer at the strip's edge for 800 ms left `scrollLeft` at 0, so a tab cannot be dragged to a position that is off-screen. With Playwright `dragTo` (which scrolls mid-drag) the tab landed at index 5 instead of 28. |
| Drop at the end | Dropping on the empty area, or on **+**, does nothing. The only way to the last position is the right half of the last tab. |
| Keyboard | Tabs are `div`s with `tabIndex -1` and no `role`, so **no keyboard access** at all: select, close, reorder. `Ctrl+Shift+PageDown` does nothing. |
| Context menu | Duplicate, Close, Close Others, Close All to the Right/Left. Nothing to move a tab. |
| Count | **No limit.** 30 tabs opened (and survived a reload). At 1280 px the strip is 1024 px wide and its content 4859 px (about 4.7 screens). |
| Overflow UI | Hidden scrollbar (`scrollbar-hide`), no arrows, no tab list. The **+ and Connection buttons are inside the scroll strip and scroll off-screen** (not visible with 30 tabs, active tab last). A vertical mouse wheel does not scroll it. |
| Pinned tabs | Do not exist (no `pinned` field). Out of scope. |
| Dirty tabs | Drag the same as others. The x button and bulk closes already confirm first. |
| Environment tabs | Same drag behaviour. One tab per environment (`openEnvironmentTab` re-selects). |

## 1. Reorder

### 1.1 Drag (improve the existing drag)

- `cursor: grab` on tabs (`grabbing` while dragging). The tab `title` gets the full name, `· unsaved changes` if dirty, and `Drag to reorder · Alt+Shift+PgUp / PgDn`.
- The source tab is dimmed (`opacity .4`) while dragging.
- Drop indicator:
  - One line, absolutely positioned in the strip: 2 px `bg-primary` with a small caret at the top.
  - It is computed from the pointer x against tab mid-points, so it never flickers on child elements. This replaces the per-tab `data-drop-pos` span. Keep `data-drop-pos` on the target tab for tests.
- **Auto-scroll:** while dragging, if the pointer is within 48 px of either edge of the strip, scroll on every animation frame. Speed is proportional to the depth into the zone, about 16 px per frame at the very edge.
  - HTML5 `dragover` fires continuously, so store the last `clientX` and run a `requestAnimationFrame` loop from `dragstart` to `dragend`.
- **Drop anywhere in the bar:** handle `dragover` and `drop` on the bar container, not on each tab.
  - Past the last tab, including the empty area and the fixed buttons zone, drops at the **end**.
  - The insertion index is computed once in `drop`, the same as today's drop-side fix.
- Store: add `moveTab(tabId, toIndex)`. Keep `reorderTabs` as a thin wrapper so the existing tests keep passing.
- After a move: the moved tab is scrolled into view and flashes `bg-info-subtle` for 0.6 s (none with `prefers-reduced-motion`). An `aria-live` region announces `Moved "Get user" to position 3 of 12`.

### 1.2 Keyboard

- The strip becomes `role="tablist"` (`aria-label="Open tabs"`). Each tab gets `role="tab"`, `aria-selected`, `aria-posinset/aria-setsize`, and a roving `tabIndex` (0 on the active tab, -1 on the others). The x button is `tabIndex -1` (Delete closes instead).
- On a focused tab:
  - ←/→ move focus (wrapping), Home/End go to the first/last tab.
  - Enter or Space selects the tab. Delete closes it (with the same dirty confirm).
  - Shift+F10 or the ContextMenu key opens the context menu.
- **Move shortcuts:** new rebindable entries in `client/src/utils/shortcuts.ts`:
  - `moveTabLeft: 'alt+shift+pageup'`
  - `moveTabRight: 'alt+shift+pagedown'`
  - Labels in `GlobalSettingsModal`'s `SHORTCUT_LABELS`: "Move tab left", "Move tab right".
  - They move the **focused** tab if a tab has focus, otherwise the **active** tab. Listener: `window`, capture phase (like `validateResponse`). At the first or last position it does nothing.
  - Why not `Ctrl+Shift+PageUp/PageDown`: Chrome and Firefox use them to move the *browser* tab and never pass them to the page. Add `ctrl+shift+pageup` and `ctrl+shift+pagedown` to `RESERVED` so a user cannot bind them.
  - No clash with the existing defaults (`ctrl+k`, `ctrl+s`, `ctrl+enter`, `alt+shift+enter`, `alt+shift+r`, `alt+shift+s`) or with Monaco: Monaco binds `Alt+PageUp/PageDown` (scroll) and `Ctrl+Shift+Alt+PageUp/PageDown` (column select), not `Alt+Shift+PageUp/PageDown`. Electron's menus are role-only (`editMenu`, `viewMenu`, `windowMenu`).
  - macOS shows ⌥⇧PgUp / ⌥⇧PgDn; on laptops that is Fn+↑/↓.

### 1.3 Context menu

Order: Duplicate Tab · *separator* · **Move Left** `⌥⇧PgUp` · **Move Right** `⌥⇧PgDn` · **Move to Start** · **Move to End** · *separator* · the existing Close items.

- Move Left and Move to Start are disabled on the first tab; Move Right and Move to End on the last.
- With one tab, all four are disabled.
- `data-testid`: `tab-menu-move-left`, `tab-menu-move-right`, `tab-menu-move-start`, `tab-menu-move-end`.
- The existing close items also get `disabled` when they have nothing to close.
- The menu is keyboard-navigable (↑/↓; Escape already closes it). Focus goes to the first enabled item when it opens.

## 2. How 20 tabs fit (overflow)

- Tab width is unchanged (`max-w-[180px]`), with a **min width of 96 px** so the method and a few letters of the name always show. Tabs do not shrink below that; the strip scrolls instead. At 1280 px about 9-10 tabs are visible.
- **Fixed right cluster, outside the scroll strip:** the tab-list button, **+** (`new-tab-btn`) and **Connection** (`new-connection-btn`). This fixes them scrolling away today.
- **Only when overflowing:**
  - fade masks at the edges that have hidden tabs
  - ‹ › arrow buttons (`aria-label` "Scroll tabs left/right") that scroll by 80 % of the width and are disabled at the ends
- A vertical wheel over the strip scrolls it horizontally. The active tab is always scrolled into view (as today).
- **Tab list button** (`data-testid="tab-list-btn"`, `aria-haspopup="dialog"`):
  - It shows the open-tab count: a plain number normally; `18/20` in amber from limit−2; `20/20` in red at the limit.
  - It opens a popover with a filter input (focused), every open tab in bar order (method or ENV/WS/SNAP, name, an "Unsaved" badge, the active one bold), and a close x per row.
  - Enter opens the first match. The footer says "N of 20 tabs open · limit in Settings › General".
- Narrow screens (< 640 px): the arrows hide (touch scrolls), "Connection" becomes icon-only, and the list button stays.

## 3. The tab limit

### 3.1 Setting

- A **per-user setting** "Maximum open tabs" in Global Settings › General: a number input, **default 20, range 5-50**, saved with the other settings (`PUT /auth/settings`; add `maxOpenTabs: z.number().int().min(5).max(50).optional()` to `updateSettingsSchema`).
- Why per-user and not admin:
  - Tabs live only in the user's own browser (`localStorage`). They cost the server nothing, so there is nothing for an admin to protect.
  - Screen size and habits differ per person.
  - An admin-wide ceiling can be added later if a real need appears.
- The hint under the field: "Opening one more tab asks you which tabs to close. Unsaved tabs are never closed without asking."

### 3.2 What counts

- Every tab counts: request, connection, environment and snapshot (read-only saved response).
- **Re-selecting a tab that is already open never counts.** That covers the same request `_id`, the same environment, or the same snapshot. Replacing a tab's content in place (e.g. Save As on an unsaved tab, a refresh of an open request) does not count either.

### 3.3 One gate for every path

Today every path except Duplicate goes through `requestStore.setActiveRequest` (it appends when no existing tab matches). Put the gate there and in `duplicateTab`, so no caller can bypass it:

```
setActiveRequest(req):
  existing tab? -> select/replace as today (no gate)
  tabs.length < maxOpenTabs -> append as today
  else -> set tabLimit = { pending: req, kind: 'open' }   // TabLimitDialog renders from this state
duplicateTab(id): same check; pending = { kind: 'duplicate', sourceTabId }
```

`TabLimitDialog` (mounted once, next to the tab bar) resolves it:
- **Confirm:** close the chosen tabs (no second confirm; the dialog already warned), then apply the pending open or duplicate.
- **Cancel:** drop the pending item. If the item was already created on the server (new request in a collection, cURL/SOAP import), show a toast so the user knows where it is.

| Path (file) | Opens a new tab when | At the limit |
|---|---|---|
| **+** New tab (`RequestTabBar` → `newTab`) | always | dialog |
| Connection (`newConnectionTab`) | always | dialog |
| Open request from the tree (`CollectionExplorer` → `setActiveRequest(fallbackReq)`) | not already open | dialog. The background fetch that follows (`setActiveRequest(res.data)`) only replaces an open tab, so it must be skipped if the pending open was cancelled. It already checks `current?._id === request._id`. |
| New request in a collection (`collectionStore` ~741) | always | dialog. The request is already created on the server, so on Cancel toast `Request created in <collection> - not opened (tab limit)`. |
| Duplicate (`duplicateTab`, context menu) | always | dialog; the copy is inserted after its source as today. If the source itself was closed in the dialog, the copy goes at the end. |
| Environment (`openEnvironmentTab`: TopBar eye menu, EnvironmentSidebar, ImportModal env import) | env not already open | dialog |
| Global search result (`GlobalSearchModal`) | not already open | dialog (the search modal closes first) |
| Import cURL (`ImportModal` ~438), SOAP operation picker (single created request) | always | dialog. The request is created first, so on Cancel toast "Imported - not opened (tab limit)". |
| Recent list on the start screen (`RequestEditor` ~71 → `setActiveRequest`, or history replay) | not already open | dialog |
| Share link `/share/:shortId` | never: `SharedCollectionPage` has its own tab list in that page and does not use `requestStore`; Fork/Copy-to-workspace open no tabs | - (no gate) |
| History replay / save from history (`HistorySidebar`) | the entry is not open | dialog |
| Saved response (`openSnapshotTab`, `SnapshotView`) | snapshot not already open | dialog |
| Save As of an unsaved tab (`SaveRequestModal` ~140) | never (it reuses the tab) | - |
| Reload / restore persisted tabs | never | - (see 3.5) |

### 3.4 The dialog (`data-testid="tab-limit-dialog"`)

- Title: **Tab limit reached**.
- Lead text:
  - "You have **20** tabs open and the limit is **20**. Close a tab to open **"Get user"**."
  - With N needed: "Close **N** tabs…", plus a line saying they are over the limit because it was lowered or the tabs were open before.
- List: every open tab, **least recently used first**. Each row shows a checkbox, method/ENV/WS/SNAP, name, an "Unsaved" badge if dirty, a "Current" badge on the active tab, and "used 2 h ago".
  - This needs a `lastUsedAt` on each tab, set on select and open. It is not persisted, so after a reload, persisted tabs count as used at load time in bar order.
- **Pre-selected:** exactly the number needed (`tabs.length − limit + 1`), taken from the least recently used tabs that are **not dirty, not conflicted, not the active tab, and not a connection that is currently connected**. Links above the list: "Select suggested" and "Clear".
- Primary button:
  - `Close N tab(s) and open` (`data-testid="tab-limit-confirm"`).
  - Disabled with the text `Select K more` until enough tabs are ticked.
  - If any ticked tab is dirty, the button turns `danger` and a red note appears: "1 selected tab has unsaved changes. They will be lost."
  - **A dirty tab is never closed unless the user ticked it themselves.**
- Secondary: **Cancel** (and Escape, and a click on the overlay) opens nothing. The created-request cases show the toasts above.
- Footer link: "Change the limit in Settings": closes the dialog (as Cancel) and opens Settings › General focused on the field.
- After Confirm: toast `Closed 2 tabs and opened "Get user"`. Closed tabs are not reopenable from the toast; they are saved requests or clean tabs, reachable from the tree or History.
- Focus starts on the primary button (or the first checkbox if it is disabled) and is trapped in the dialog, using the existing `ModalOverlay` behaviour.
- If every tab is dirty, nothing is pre-selected: the user must tick tabs (red warning) or Cancel.

### 3.5 Over the limit without opening

- If the user lowers the setting, or has more persisted tabs than the limit (e.g. after upgrading), **nothing is closed automatically.** The count badge shows red `28/20`.
- The next open shows the dialog asking for `28 − 20 + 1 = 9` tabs.
- Lowering the limit in Settings shows a hint under the field: "You have 28 tabs open. Nothing is closed now; the next tab you open will ask you to close 9."

## 4. Acceptance criteria

1. Dragging a tab shows a grab cursor, a dimmed source and one drop line. Holding the pointer within 48 px of an edge scrolls the strip, and the tab can be dropped at a position that was off-screen when the drag started.
2. Dropping on the empty area after the last tab, or on the fixed button area, moves the tab to the end.
3. The order after any move survives a reload (browser and Electron).
4. Tabs are reachable with Tab: a single stop on the active tab. ←/→/Home/End move focus; Enter selects; Delete closes, confirming if dirty.
5. Alt+Shift+PageUp/PageDown moves the focused tab, or else the active tab, one position. It does nothing at the edges. Both are rebindable; `ctrl+shift+pageup/pagedown` are rejected as reserved.
6. The context menu has Move Left/Right/to Start/to End, correctly disabled at the edges.
7. Moves announce `Moved "X" to position N of M` to screen readers.
8. With more tabs than fit: arrows and fades appear, and **+**, Connection and the tab list stay visible at all times.
9. The tab list shows all open tabs, filters by name, selects on click or Enter, and can close tabs. The count badge turns amber at limit−2 and red at the limit.
10. With 20 tabs open, each path in the 3.3 table opens the limit dialog instead of a 21st tab. Re-selecting an already-open request, environment or snapshot never does.
11. The dialog pre-selects only clean, non-active, least recently used tabs, exactly as many as needed. Confirm closes them and opens the pending item.
12. Ticking a dirty tab shows the red warning and a danger button. A dirty tab is never closed unless ticked.
13. Cancel opens nothing and leaves all tabs as they were. When the item was already created on the server (import, new request), a toast says it was created but not opened.
14. The limit is a user setting (default 20, 5-50) that persists for the user. Lowering it closes nothing; the next open asks for the right number.
15. No new `fperrors` rows.

## 5. Test cases

The project rule is that new tests go into **existing** files only. Do not create new test files.

### E2E: `tests/e2e/ui/app-shell.spec.ts`, inside `test.describe("tab-bar")` (next to `Tab Operations` and `Tab close and context menu`)

Use the existing `dragTabOnto` helper and `registerUser`. Open N tabs quickly with `new-tab-btn` clicks; with the limit at 20, use 19 + 1.

| # | Test |
|---|---|
| T1 | `drag shows a single drop line and drops after the last tab on the empty area`: 3 tabs; drag tab 1 onto the bar's empty area right of the last tab. Order is 2, 3, 1. |
| T2 | `dragging near the strip edge auto-scrolls`: 15 tabs at a 1280 px viewport, scrolled to the start. Real-mouse drag of tab 1 held at the right edge for 1 s: the strip `scrollLeft` > 0. Drop: tab 1 sits past index 8. Also tag `@electron`, or keep it untagged so it runs in both targets. |
| T3 | `keyboard: tablist roles, roving focus, Enter, Delete`: tabs have `role=tab`; Tab reaches only the active one; ArrowRight + Enter selects the next tab; Delete on a dirty tab shows the confirm. |
| T4 | `Alt+Shift+PageUp/PageDown move the active tab and stop at the edges`: 3 tabs, the last one active. PageUp twice: it is first; PageUp again: unchanged; PageDown: second. Order survives a reload. |
| T5 | `context menu Move Left/Right/Start/End and their disabled state`: right-click the first tab and check Move Left/Start are disabled; Move to End; check the order. |
| T6 | `+ and Connection stay visible when tabs overflow; arrows scroll`: 25 tabs (limit raised to 30 in settings first): `new-tab-btn` is in the viewport; the right arrow is visible and enabled; clicking it increases `scrollLeft`. |
| T7 | `tab list filters, selects and shows the count`: 19 tabs; the badge shows `19/20` with the amber class; filter "Get"; Enter selects that tab. |
| T8 | `the 21st tab opens the limit dialog with clean LRU tabs preselected`: 20 tabs, two of them dirty (edit the URL); click **+**: the dialog is visible, exactly 1 checkbox is checked, and it is not a dirty or active tab. Confirm: 20 tabs, the new tab is active, and the pre-selected one is gone. |
| T9 | `limit dialog never closes a dirty tab unless ticked; ticking warns`: tick a dirty row: the warning text and danger class appear. Cancel: still 20 tabs, nothing opened, dirty tabs intact. |
| T10 | `every open path hits the gate`: at 20 tabs, check in turn: tree request (not open), environment (TopBar eye → edit), Ctrl+K search result, duplicate from the menu, history replay, saved response (snapshot). Each shows `tab-limit-dialog`; Cancel each. Then click a tree request that is **already open**: no dialog, it is selected. |
| T11 | `import cURL at the limit: Cancel keeps the import and says so`: 20 tabs; import a cURL: dialog; Cancel: toast contains "not opened", still 20 tabs, and the request exists in the workspace. Also check that opening `/share/<id>` in the same browser is unaffected (its own page). |
| T12 | `lowering the limit closes nothing; the next open asks for the excess`: 12 tabs; set the limit to 10 in Settings › General: 12 tabs remain, the hint text is shown, the badge reads `12/10`; click +: the dialog asks to close 3 (3 checked), and the button reads `Close 3 tabs and open`. |
| T13 | Extend the existing `Drag and drop to reorder tabs`: also assert the order after `page.reload()`. |

### Client vitest

- `client/src/store/requestStore.test.ts`:
  - `moveTab` bounds and no-op cases
  - `reorderTabs` still works through the wrapper
  - `setActiveRequest` at the limit sets `tabLimit.pending` and does not append; for an existing `_id` it selects and does not gate
  - `duplicateTab` at the limit gates
  - resolving the dialog closes the chosen ids, then opens the pending item
  - the pre-selection helper `suggestTabsToClose(tabs, need, activeId)` skips dirty, conflicted, active and connected tabs and orders by `lastUsedAt`
- `client/src/utils/shortcuts.test.ts`:
  - the defaults `moveTabLeft` and `moveTabRight`
  - `validateShortcut('ctrl+shift+pageup', …)` returns the reserved error
  - `formatShortcut` shows `PgUp`/`PgDn` (it currently capitalises the key, giving `Pageup`, so add a display map): `formatShortcut('alt+shift+pageup', true) === '⌥⇧PgUp'` and `formatShortcut('alt+shift+pagedown', false) === 'Alt+Shift+PgDn'`
  - `matchesShortcut` matches Alt+Shift+PageDown

### Server jest

- `server/src/tests/validate.test.ts`: `updateSettingsSchema` accepts `maxOpenTabs` values 5, 20 and 50, and rejects 4, 51 and 20.5.

### Electron

- T2, T4 and T8 run in the Electron target as part of the normal Electron suite (`pnpm run test:e2e:electron`). Drag, auto-scroll and the shortcut must be checked there too, because native DnD is handled by Electron's Chromium.

## 6. Out of scope

- Pinned tabs, tab groups, and dragging a tab into a new window.
- Reopening closed tabs (Ctrl+Shift+T is browser-reserved anyway).
- Next/previous tab shortcuts: Ctrl+Tab and Ctrl+PgUp/PgDn are taken by the browser. A separate, rebindable pair could come later.
- An admin-wide tab limit.

## 7. Docs

These are visible changes: the reorder methods, the tab list, the limit and the new setting. Add them to the README and the matching `reqspaceDocs` page in the same task (CLAUDE.md rule).
