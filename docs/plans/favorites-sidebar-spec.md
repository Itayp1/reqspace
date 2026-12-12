# Favorites in the sidebar: one place per thing (UX spec)

Date: 2026-12-12. Prototype: `docs/plans/favorites-sidebar-prototype.html` (open in a browser; "Prototype tools" at
the bottom has Before / after, phone width, viewer role and a States list).
Builds on `saved-responses-favorites-spec.md` (Favorites, owner decision 2026-12-10). This spec changes only the
sidebar part of it; the header star, the ⋮ menu items and the per-user, per-workspace storage stay.

## Problem (owner report, screenshot 2026-12-12)
The Collections tab shows a favorite collection twice: once in FAVORITES (no chevron, clicking it does not open it in
place, its ⋮ has only "Remove from favorites") and again in COLLECTIONS (chevron, opens, full ⋮, yellow star). Two rows
with the same name and the same folder icon that behave differently. Owner: "the most confusing thing in the world".

Root cause: `FavoritesSection` in `client/src/components/collection/CollectionExplorer.tsx` lists favorite requests AND
favorite collections. A collection row there is a shortcut (`revealCollection`: opens the real row below and scrolls to
it), but it looks like a tree row. Favorite requests in the same list are fine: they open the request, exactly like the
tree row does.

## Decision: favorite collections float to the top, only requests get a quick list
1. **A favorite collection is never copied.** It moves to the top of the COLLECTIONS list and keeps its filled star. It
   is the same row as before: chevron, expands in place, drag, full ⋮ menu. Nothing else to learn.
   - Order: favorite collections first, then the rest; both groups follow the chosen sort (Manual / Name / ...).
   - A thin divider line separates the favorite group from the rest (only when both groups have rows).
   - Filter: favorite collections that match stay on top; the rest follow.
2. **Favorite requests keep a quick list**, renamed **"Favorite requests"** (heading, star icon, count, collapsible,
   remembered open/closed). Requests are the thing buried deep in folders, so a shortcut list earns its place.
   - Each row: method, request name (`dir="auto"`), and under it a small folder icon + collection name, so it reads as
     "this request, which lives in that collection". Clicking opens the request, same as its tree row.
   - ⋮ on a row = the same menu as the request in the tree (Add/Remove favorite, Rename, Duplicate, Delete for editors),
     plus **"Show in collection"** at the top (opens its collection, scrolls to it, highlights it briefly).
   - The list is hidden when there are no favorite requests. The COLLECTIONS heading shows only when the list is shown
     (as today), so a workspace with only favorite collections looks like a plain tree with stars at the top.
   - "Show all N" after 6 rows stays as today.
3. **Feedback when starring** (toast, no new UI):
   - Collection: "**<name> is a favorite**. Favorite collections stay at the top of Collections." The row flashes at its
     new place.
   - Request: "**<name> is a favorite**. Find it under Favorite requests at the top of Collections." The row flashes.
   - Removing (star click, ⋮, header star): "<name> was removed from favorites." with **Undo** (as today).
4. Unchanged: the header star "Favorite" on the request, ⋮ "Add to favorites" / "Remove from favorites", filled star on
   favorite tree rows (always visible, also on touch), favorites are personal (viewers can star), deleted items drop out.

### Why not the other options
- *Make Favorites rows expandable copies of the tree*: two live copies of the same folder, expanding one does not expand
  the other, rename/drag happen in two places. Still a duplicate, just a better-behaved one.
- *Drop the Favorites section entirely, stars only*: loses the one-click path to a request buried three folders deep,
  which is why favorites were asked for (F3 in the earlier spec).
- *Keep collections in the list but restyle them as shortcuts*: a first-time user still sees the same name twice and
  has to learn which one is "real".

## Strings
- Section heading: `Favorite requests`; second heading `Collections`.
- Menu: `Add to favorites`, `Remove from favorites`, `Show in collection`.
- Toasts: `<name> is a favorite` / `Favorite collections stay at the top of Collections.` /
  `Find it under Favorite requests at the top of Collections.` / `<name> was removed from favorites.` + `Undo`.
- Star button title: `Remove from favorites`; aria-label `Remove <name> from favorites`.

## States (all in the prototype's States list)
Default (2 favorite requests, 2 favorite collections); favorite collection opened; no favorites; favorite collections
only; favorite requests only; many favorite requests; filter with matches / no results; sorted by Name; both sections
collapsed; favorite request open in a tab (row highlighted); favorite request deleted (drops out); empty workspace;
viewer (no New / Rename / Duplicate / Delete, favorites still work); phone 390px with the drawer open (44px rows, ⋮
always visible); Before (today) for comparison.

## Done when
- [ ] A favorite collection appears exactly once in the Collections tab, at the top of COLLECTIONS, with its star, and
      expands in place.
- [ ] The quick list holds requests only and is titled "Favorite requests"; each row shows its collection name.
- [ ] A row in the quick list opens the request; its ⋮ has the request's menu plus "Show in collection".
- [ ] Starring shows the toast and flashes the row at its new place; removing offers Undo.
- [ ] Sort and filter keep favorite collections first within the result.
- [ ] Phone (390px) and viewer role behave as in the prototype.
- [ ] e2e: existing favorites tests in their existing spec are updated (collection rows no longer in `favorites-list`);
      no new test files.
- [ ] `CHANGELOG.md` line, e.g. "Favorite collections now sit at the top of your collections instead of appearing
      twice; the Favorites list is now just your favorite requests." reqspaceDocs updated.

## For the architect (no new data)
- Storage unchanged: `pinnedCollections` (favorite collection ids) and `favoriteRequests` per workspace in the user
  settings. No migration.
- Change is render-only in the Collections tab: order collections as (favorites in the chosen sort) + (others in the
  chosen sort); remove collection rows from the quick list; add "Show in collection" (reuse the reveal logic) and the
  request menu to quick-list rows.
- Hot path: the tree re-sorts on every favorites toggle, sort change and filter keystroke; it is a partition of the
  already-sorted list (O(n)), no extra requests to the server.
- Manual drag order: dragging inside a group reorders within the stored manual order; a favorite collection cannot be
  dropped below the divider (or the drop is ignored) because its position comes from being a favorite.

## Usability
Tasks for testers (plain language, the control is never named). Prototype: `docs/plans/favorites-sidebar-prototype.html`
at its default state; task 7 at phone width.
1. You work with the Payments collection every day. Make it the first collection you see in the sidebar.
2. Now open the Refund request that lives in Payments.
3. You send the "create a customer" request (Hebrew name יצירת לקוח) many times a day. Set things up so you can open
   it later without going into its folder.
4. Open "Create order" the fastest way you can find. Then find out which collection it belongs to and show it there.
5. Look at the sidebar and explain, in your own words, why Payments and לקוחות are listed before Orders API.
6. You no longer use Payments every day. Make it a normal collection again. Then change your mind and bring it back.
7. On a phone: open "Create order" from the sidebar.

What we watch for: task 1 and 5 (do testers understand "favorite collections go to the top" without the toast), task 2
(nobody looks for Payments in two places), task 4 ("Show in collection" found from the quick list or the tree).

Results: not run yet (run 3 haiku testers when asked; fix where 2 of 3 stumble, record findings here).
