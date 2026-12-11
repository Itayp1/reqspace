# Saved responses and favorites: UX spec

## Owner decision (2026-12-10)
These override the spec below where they differ.
1. **Saved responses: option B's layout**, with this wording: the response-bar button is **"Save response"**; after saving it shows **"Response saved"**; the tab next to Body is **"Saved responses"** with a count badge. The download button (today also titled "Save response") becomes **"Download response"**. The word "snapshot" does not appear in the UI. Inside the tab it is clear the list belongs to this request. The sidebar camera and the sidebar snapshot child rows go away; everything they offered (open, rename, delete, compare, restore, duplicate as request) stays reachable from the tab or the opened saved response. At 390px the tab row stays usable (scrolls inside the pane, no page clipping) with the longer label.
2. **Favorites:** a collapsible **"Favorites"** section at the top of the Collections tab (F1, not a fourth tab), for requests and collections, replacing "Pin to top" (existing pinned collections become favorites, per user per workspace as today). Star with the word "Favorite" by the request name in the request header (visible on touch and on phone), "Add to favorites" / "Remove from favorites" in the ⋮ menus, filled star on favorited tree rows including on touch. Hebrew names render correctly. Deleted or inaccessible items do not linger or break the section.

Prototype: `docs/plans/saved-responses-favorites-prototype.html` (open in a browser).
Blind-test images (real app at 1280x800, one option applied, no captions): `A|B|C-before.png`, `A|B|C-after.png`, `A|B|C-mobile.png` in the session scratchpad `vote/` folder.

## 1. Audit (Nielsen)

### Saved responses ("snapshots")
| # | Problem | Heuristic | Severity |
|---|---------|-----------|----------|
| S1 | The save action is a bare camera icon in the response bar. A blind tester read it as "screenshot?" and picked the request's **Save** button instead (2/5 confidence). | Match with the real world; recognition over recall | High |
| S2 | No tooltip on touch, so on the owner's Android phone the icon cannot be learned at all. | Flexibility / mobile | High |
| S3 | The download icon right next to it has `title="Save response"` (save to file). Two different "save response" actions side by side. | Consistency | Medium |
| S4 | After saving, the only trace is a 12px camera on the sidebar row. The tester did not notice any change; guessed the sidebar camera (1/5) or History to view it. On the phone the sidebar is a closed drawer, so there is no trace at all. | Visibility of system status | High |
| S5 | The words differ per place: "Save to request", "Save response to request", "Saved responses", "snapshot" (dialog title, delete confirm, loading text). | Consistency | Medium |
| S6 | Opening a saved response opens a separate editor tab (SnapshotView), away from the live response, so comparing means switching tabs. | Minimise memory load | Low |

### Favorites
| # | Problem | Heuristic | Severity |
|---|---------|-----------|----------|
| F1 | There never was a Favorites tab; the owner remembers one, so the mental model is "favorites in the sidebar". | Match with user's model | High |
| F2 | The only similar feature, "Pin to top", works only for collections and its row button is `pointer-coarse:hidden` (eda6e56), so on the phone it exists only in the ⋮ menu. | Visibility; mobile | High |
| F3 | Requests cannot be pinned, but the owner opens individual requests (often Hebrew names) most. | Flexibility and efficiency | Medium |

## 2. Saved responses: three options

All three: an explicit **text label** (not icon-only), placed inside the response pane (not near the request Save), a different verb or object than the request Save, and a green "done" state while the saved response is the one shown. The download button's title becomes "Download response" (S3). The word "snapshot" leaves the UI (S5).

- **A. "Save response" + children in the sidebar.** Bookmark icon + "Save response" in the response bar; after saving it shows "Saved". Saved responses are child rows under the request in the sidebar tree (request gets a chevron, opens automatically after the first save), Postman-style. Weakness: on the phone the list is in the closed drawer, so the trace is only the button.
- **B. "Add to Saved" + a Saved tab in the response pane.** A **Saved** tab right after Body (`Saved (0)` before, `Saved [1]` badge after). Button "Add to Saved", after saving "Added to Saved". List, empty state and the opened saved response all live in that tab. Sidebar unchanged. Weakness: on the phone the response tab strip scrolls (Test Results gets cut).
- **C. "Save as example" + Examples menu in the header.** Postman's term. After saving, an "Examples 1 ▾" menu next to the request name in the header (on the phone under the status line) and a "1 example" badge on the sidebar row. Weakness: the row badge truncates names (visible in C-after: "Get h..."), bad for long Hebrew names; "example" can read as "sample".

## 3. Recommendation: B

- The button names its destination ("Add to Saved") and the destination is a tab one cm away with a count, so save and view are learned together (recognition, visible status). This directly answers the blind-test result: the action is clearly not the request Save, and saving leaves a self-explaining trace.
- Same place on desktop, desktop-site mode and the phone; no drawer needed. The owner works mostly on the phone.
- Saved responses sit next to the live Body, so comparing is one tap (fixes S6 without building a diff).
- No extra width taken from sidebar rows, so Hebrew request names keep their space.
- Let the blind-test votes confirm; if testers find A clearly faster on desktop, A's sidebar children can be added later as a second path.

B details:
- Tab order: Body, Saved, Cookies, Headers, Test Results (Saved second so it stays on screen at 390px).
- `Saved (0)` when empty (same pattern as "Test Results (0)"); with saved ones a primary-strong count badge.
- When a request has saved responses but no live response yet, show the tab strip anyway so they can be read without sending.
- Dialog: title "Add this response to Saved", primary button "Add to Saved", last line "Find it later in the Saved tab of this request." Keep name / description / include secrets / size notes as today.
- After saving: button becomes "Added to Saved" (success-subtle fill, check icon) until the next Send; no toast.
- Saved tab list rows: status (colored mono), name (`dir="auto"`, left-aligned, truncate), relative time, ⋮ (Open, Restore request, Duplicate as request, Rename, Delete with confirm). 44px rows on touch.
- Opening one shows it inside the tab: banner with "All saved" back button, name, "200 OK · saved <date> by <user> · read-only", "Restore request"; body below.
- Remove the sidebar camera toggle (`snapshot-toggle`) and the response camera button.
- Keyboard shortcut (`saveSnapshot`) stays, now shown in the button title on desktop.

## 4. Favorites

One concept, **Favorite**, for requests and collections (and folders if cheap). It replaces "Pin to top"; existing `pinnedCollections` are migrated to favorites. Personal, per user and workspace, like pins today; viewers can star.

Marking:
- **Star + the word "Favorite" in the request header** next to "Collection / Request name", always visible, 32px tall on touch. Filled orange star = favorite. On the phone this header line is shown (today it is not); the name truncates, the star never does.
- ⋮ menu of requests and collections: "Add to favorites" / "Remove from favorites".
- Favorited rows in the tree show a small filled star (always visible, also on touch).

Reaching them, **recommended F1: a "Favorites" section at the top of the Collections tab**, collapsible, with its count. Request rows: method, name (`dir="auto"`), muted collection name on the right. Collection rows: folder icon + name; click scrolls to and opens it in the tree. Hidden when empty (the header star is the discovery path). Why not a tab: four tabs do not fit the 256px sidebar, a tab costs one more tap on the phone (drawer opens on Collections), and it hides the tree. The section sits where the owner already looks first.

Alternative F2 (drawn in the prototype): a fourth tab "★ Favorites". Use it only if the owner insists on a tab; then the drawer must reopen on the last used tab.

## 5. Done when

Saved responses (option B)
- [ ] No camera icon anywhere for saved responses; the word "snapshot" is gone from visible text (dialog, confirm, loading, toasts).
- [ ] Response bar shows a labelled "Add to Saved" button (text visible on desktop and at 390px); after saving it shows "Added to Saved" until the next Send.
- [ ] Download button title is "Download response".
- [ ] Response pane has a "Saved" tab after Body: "Saved (0)" when empty, count badge when not; visible at 390px without scrolling the tab strip.
- [ ] Saved tab: list (status, name, time, ⋮), empty state with the "Add to Saved" hint, opened view with "All saved", read-only line and "Restore request".
- [ ] Saved tab is reachable for a request with saved responses even before any Send.
- [ ] Hebrew names render with `dir="auto"`, left-aligned next to the status, truncated.
- [ ] Sidebar camera toggle removed; e2e specs that use `response-save-snapshot` / `snapshot-toggle` updated in their existing spec file.
- [ ] Blind first-look re-test: a junior picks the right control to save and to view without clicking.

Favorites
- [ ] Star + "Favorite" in the request header on desktop and phone (32px touch target), toggles and shows state.
- [ ] ⋮ "Add to favorites" / "Remove from favorites" on requests and collections; "Pin to top" removed.
- [ ] Existing pinned collections appear as favorites after upgrade.
- [ ] Favorites section at the top of Collections, collapsible, count, hidden when empty; request rows open the request, collection rows reveal it in the tree.
- [ ] Favorited rows in the tree show a filled star, also on touch devices.
- [ ] Favorites are per user per workspace and work for viewers.
- [ ] reqspaceDocs updated (visible feature change).
