# Collection access: who in the workspace can open each collection

Status: design, 2026-12-14 (owner approved building the feature). Prototype: `docs/plans/collection-access-prototype.html`
(States panel and "Signed in as" behind "Prototype tools"; phone 390px and light/dark there too).
Source: exploratory tests 2026-12-14, finding C6 (`docs/plans/exploration-2026-12-14.md`) and the round-2 reports.

## The problem

- Today everyone invited to a workspace sees and edits (by workspace role) every collection in it. A team lead who uses
  Postman: "We give different API collections to different groups; reqSpace makes that a copy-to-another-workspace job."
  This is the one thing that stops his team from switching.
- The collection Share dialog starts with a chooser. Its first card, "Invite people to the workspace", closes the
  collection dialog and opens Workspace settings. Testers did not expect to leave the collection, and the card says
  "They ... can see every collection in this workspace", which is the opposite of what they wanted.

## What exists in code (2026-12-14)

- Workspace roles `viewer` / `editor` / `owner` (`server/src/routes/workspaces.ts`; Members tab in
  `client/src/components/workspace/WorkspaceSettingsModal.tsx`; options `ROLE_OPTIONS` in `client/src/components/ui/Listbox.tsx`).
- Collections have a `roles` JSON column (`[{ userId, role }]`). `checkPermission` in `server/src/routes/collections.ts`
  (~l.80-110) uses an entry only to LOWER the member's workspace role, and only on collection-kind routes (folders and
  requests ignore it; `readableRole` applies it to requests on some reads). No UI sets it. Workspace duplicate copies
  `roles` when members are copied.
- Role changes are pushed live: `workspace:role_changed` -> toast "Your role in this workspace is now <role>"
  (`client/src/components/common/SocketSync.tsx`). Removal: `workspace:access_revoked`.
- Environments: secret values are blanked for viewers (`maskSecretVariables`, `server/src/routes/environments.ts`).
- Share dialog: `client/src/components/collection/ShareLinkModal.tsx` (chooser + public link), opened from the
  collection menu "Share…" in `CollectionExplorer.tsx` (shown when the user can edit).
- The word "Guest" is taken: it is the signed-out mode (sidebar shows "Guest", `docs/plans/guest-mode-spec.md`).

## The model (decision)

Two small pieces, one rule.

1. **Each collection has "Who can open it"**: `Everyone in <workspace>` (default, today's behaviour) or
   `Only people in the list`.
2. **Each collection has a list of people**, each with `Can edit` or `Can view`. **A person in the list gets the access
   shown there, on this collection. Everyone else follows "Who can open it".** So the list both adds people (to a
   restricted collection, or a limited member to any collection) and changes someone's access (an editor set to
   Can view on one collection; a viewer set to Can edit on one).
3. **New workspace role `Limited`**: "Sees only the collections shared with them". A limited member is a workspace member
   with no default access: they see a collection only when they are in its list. This is how someone is invited "just
   for one collection".
4. **Workspace owners always have full access** to every collection (they can never lock themselves out, and someone can
   always fix a mistake).

Why this model:
- It is the model people already know from Google Drive / Notion ("General access" + a people list; Notion's guest =
  member who sees only shared pages). One rule ("the list wins") covers adding, restricting and lowering.
- A separate "guest workspace" or copies are what the team lead complained about. A per-collection list alone cannot
  invite an outsider without giving them every open collection; a role alone cannot say which collections. So both, kept
  as small as possible: one new role value, one setting, one list.
- Named `Limited`, not `Guest`, because "Guest" already means "using reqSpace without an account".

What each access allows (a single mapping, no new permission table):
- `Can view` on a collection = what a workspace viewer can do on a collection today (open, send, run, comment, read docs).
- `Can edit` on a collection = what a workspace editor can do on a collection today (change, add, delete, move,
  rename, duplicate, export, fork/copy out, public links if they are a full member).
- Everything at workspace level (create a collection, change environments and Globals, invite, settings, script hosts)
  still follows the workspace role. Limited members can do none of it.

Who may change access: **workspace owners only** (v1). Editors with Can edit see the People tab read-only.
(Open question 1.)

## Where it lives: the collection Share dialog

Opened from the collection menu "Share…" (owners and workspace editors who can edit the collection, as today).

Title `Share “<collection>”`. Two tabs: **People** (default) | **Public link**. The old chooser and its card "Invite
people to the workspace" are removed; nothing in this dialog sends you to Workspace settings.

### People tab (owner)
1. Add row: input `Add people by name or email`, access picker (`Can view` default / `Can edit`), button `Add`.
   Enter in the input = Add.
   - Typing shows suggestions: workspace members not in the list yet (not owners), each as `<name>` + `<email> ·
     Workspace editor|viewer|Limited member`.
   - A full email that is not a member shows `Invite <email>` + `They join <workspace> as a limited member and see only
     this collection.`
2. `Who can open it` (two radio cards):
   - `Everyone in <workspace>` — `Each member gets their workspace role: editors can edit, viewers can view.`
   - `Only people in the list` — `Other members don't see it. Workspace owners always can.`
3. `People in the list` + count, then rows. Workspace owners come first, fixed: `Owner · always has access`.
   Each other row: avatar, name (`(you)` for yourself), `<email> · <Workspace editor|Workspace viewer|Limited member>`,
   or for an invite `<email> · Invited, joins when they sign in`; and an access picker:
   `Can edit` / `Can view` / last option `Remove access` (or, for a full member while the collection is open to
   everyone, `Back to workspace role (Editor|Viewer)`).
4. Line under the list: open to everyone -> `Everyone else in <workspace> gets their workspace role. Limited members
   see it only if they are in the list.`; only the list -> `No one else can open it.`
5. Changes apply at once (like the role picker in Members today), each with a toast. No Save button.

### People tab (workspace editor with Can edit)
Same content, read-only: no add row, radios disabled, access shown as text, and a note at the top
`Only workspace owners can change who has access.`

### Public link tab
Unchanged (expiry, access code, variable values, servers, note, Active links). Public links are separate from People:
restricting a collection does not turn off its public links (the confirmation says so).

### Confirmation when restricting
Switching to `Only people in the list` when some members would lose access opens:
- Title `Restrict “<collection>”?`
- `<n> people in <workspace> will lose access right away. Tick anyone who should keep it:`
- One checkbox per person: `<name> · keep with Can edit|Can view` (their current access). Ticked people are added to
  the list with that access.
- When people from the list have this collection open: `Their open tabs of this collection close. Unsaved changes stay
  in the tab until they close it.` (always shown, short)
- When the collection has active public links: `Its public link keeps working. You can turn it off under Public link.`
- Buttons `Cancel` / `Restrict access`.
No confirmation when nobody loses access, when opening up to everyone, or when removing one person (the row action is
explicit and reversible).

### Toasts (owner)
- Added: `Access updated` / `<name> can now edit|view “<collection>”.`
- Changed: same.
- Back to workspace role: `Access updated` / `<name> now has their workspace role on “<collection>”.`
- Removed: `Access removed` / `<name> can no longer open “<collection>”.`
- Invite: `Invitation sent` / `<email> will see only “<collection>” after they sign in.`
- Restricted: `Access updated` / `Only people in the list can open “<collection>” now.`
- Opened up: `Access updated` / `Everyone in <workspace> can open “<collection>” now.`
- Server failure (any change): `Couldn't update access` / `Check your connection and try again. Nothing was changed.`

### Errors under the add input
- Empty: `Type a name or an email address.`
- No match and not an email: `No one in <workspace> matches “<text>”. To invite someone new, type their full email, like
  name@company.com.`
- Several matches: `Several people match “<text>”. Pick one from the list.`
- Owner: `<name> is a workspace owner and always has access.`
- Already listed: `<name> is already in the list. Change their access there.`

## What each person sees

### Tree
- Only the collections they can open. A restricted collection shows a lock icon (title `Only people in the list can
  open it`) to everyone who can see it. A collection they can only view shows an eye icon in the tree (title `View only: you can open and
  send, not change`) and `View only` in the request breadcrumb, and no Save (as a workspace viewer today).
- Limited member with nothing shared: tree empty state `No collections yet` / `Collections shared with you show up here.
  Ask a workspace owner to share one.` No "New collection" button.
- Collection menu: `Share…` only for owners and workspace editors with Can edit (as today).

### Search, runner, docs, comments, saved responses
- Search (requests and collections), the runner's collection list, documentation, comments and saved responses show
  only collections the person can open. A run of a collection they lose mid-run stops with the existing stop summary.

### History
- History is personal and stays (it is what they sent). An entry from a collection they can no longer open shows
  `No access to <collection>` and opens as a new unsaved request, not linked to the collection.

### Environments and Globals
- Full members: unchanged (environments are workspace-level; restricting a collection does not hide environments).
- Limited members: see the workspace environments and Globals read-only, like a viewer: secret values blank, they can
  type their own Current value. (So `{{baseUrl}}` works.) Teams should mark sensitive values Secret. (Open question 2.)

### Sidebar footer and settings
- The footer under the user name says `Workspace owner|editor|viewer` or `Limited member`.
- Limited members: no Invite button, no workspace Members tab, cannot create public links, cannot create collections or
  environments.

### Live changes (the app already pushes role changes)
Applied without a reload, to the affected person only:
- Access removed: the collection leaves the tree; its tabs close, except tabs with unsaved changes, which stay with a
  banner `You no longer have access to “<collection>”. Your unsaved changes stay in this tab until you close it.` and no
  Save. Toast `You no longer have access to “<collection>”` / `A workspace owner changed who can open it.`
- Changed to view: open tabs become read-only. Toast `You can now only view “<collection>”` / `A workspace owner changed
  your access.`
- Changed to edit: Toast `You can now edit “<collection>”`.
- Shared with you: the collection appears. Toast `“<collection>” was shared with you` / `<owner> gave you view|edit
  access.`
- Workspace role changed to/from Limited: existing toast `Your role in this workspace is now <role>`, and the tree updates.

## Workspace settings, Members tab
- Role picker gains `Limited` — `Sees only the collections shared with them` (after Viewer).
- Under each member's email:
  - limited: `Sees only: <collections>` or `Sees no collections yet`;
  - full member left out of restricted collections: `Doesn't see: <collections>`.
- Invite form with role `Limited` shows: `Limited members see nothing until you share a collection with them (Share on
  the collection).`
- Changing a member to `Limited` asks: `Make <name> a limited member?` / `They stop seeing the collections open to
  everyone in <workspace>: <list>. They keep the collections where they are in the list.` / `Cancel` / `Make limited`.
- Changing Limited to Viewer/Editor: at once, toast `<name> is now a viewer|editor` / `They see every collection open to
  everyone.`
- Invite links (`InviteLinksTab`) stay workspace-wide; `Limited` is offered there too (a link-joined limited member sees
  nothing until shared).

## Out of scope (v1)
- Access per folder or per request; access per environment.
- A "Can manage" access so non-owners can change a collection's people (open question 1).
- Groups / teams ("share with QA group").
- "Request access" from a collection someone cannot see.
- An invite link for one collection (invites by email from the Share dialog only).
- Hiding environments from limited members (open question 2).
- Changing what the workspace roles mean today.
- Public share page and public workspaces: unchanged, except that a restricted collection is not visible to visitors of a
  public workspace (they are not in its list).

## For the architect (what must be stored, checked and pushed)
- Store per collection: `access: 'everyone' | 'listed'` (default `everyone`) and the list (reuse `roles`:
  `[{ userId, role: 'viewer'|'editor' }]`, plus pending email invites `{ email, role }` that turn into a `userId` on
  sign-in). Workspace member role gains `limited`.
- Effective access of user U on collection C: owner -> edit; U in C's list -> that role (it wins, up or down);
  U limited -> none; C listed -> none; else U's workspace role. Superadmin as today.
- Check it on EVERY route that touches a collection's content: collection, folder, request, saved responses, comments,
  docs, runner, export, fork/copy, move (both ends), search, tree load. Today folders/requests ignore it.
- Tree load (every page load and workspace switch): list endpoints return only collections the user can open.
- Live events: collection/folder/request events must go only to users who can open that collection (today
  `emitToWorkspace`). An access change emits to each affected user (removed / changed / shared) and invalidates the role
  cache for that user+collection.
- Audit log: `collection.access_change` (who, collection, person, old -> new, general access change).
- Limited members read environments and Globals masked like viewers.

## Usability tasks (plain language, never naming the control)
Prototype: `docs/plans/collection-access-prototype.html`. Tester starts as Dana (workspace owner) unless the task says so.
1. A developer from a partner company, lee@vendor.com, needs to try the Payments API. He must not see anything else in
   your team's space. Give him what he needs.
2. From now on, the Orders API is only for Ron and Avi. Noa should keep everything else. Set it up.
3. Avi is an editor, but on the Payments API he should only look and send, not change anything. Make it so.
4. Without opening each collection, find out which collections Maya can see.
5. Who can open the Payments API right now, and who can change it? Answer in your own words.
6. Switch to Maya (Prototype tools, "Signed in as"). Send a request you have access to. Then use "Live: remove my access"
   and explain what just happened to you.
7. On a phone-size screen, as Dana, let Noa look at the Payments API.
Watch for: do testers look for this in the Share dialog or in Workspace settings; do they understand "Everyone in Acme
team" vs "Only people in the list"; do they understand "Limited member"; is the restrict confirmation clear.

## Open questions for the owner
1. Should workspace editors with Can edit be able to change a collection's people (Postman lets collection editors
   manage), or owners only (v1 here)?
2. Limited members see workspace environments and Globals read-only with secrets blank. Is that acceptable, or must
   environments be hidden from them (then they need their own variables to send anything)?
3. May the list RAISE access (a workspace viewer set to Can edit on one collection)? This design says yes ("the list
   wins"); today's server only lowers.

## Owner decisions (2026-12-14)
- Prototype approved.
- Q1: only workspace owners change a collection's people; editors with Can edit see the People tab read-only.
- Q2: Limited members see environments and Globals read-only with secret values blank, like viewers today.
- Q3: yes, the list may raise access (a workspace viewer set to Can edit on one collection can edit it).
