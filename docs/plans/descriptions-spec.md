# Descriptions for collections, folders and requests

Status: design, approved for design by the owner on 2026-12-14. Prototype: `docs/plans/descriptions-prototype.html`
(open it in a browser; "Prototype tools" at the bottom has the States list, the viewer role, the phone width and two
simulations: a teammate saving a description, and opening the shared link).

## Problem

Collections, folders and requests already store a `description` (from Postman / OpenAPI import and the API), and it is
shown on the public share page, in View Documentation (`DocumentationModal`) and in the downloaded docs HTML. But nobody
can write or change it inside the app: Edit settings (`GroupEditModal`) has Variables, Authorization, Pre-request
Script, Tests; the request editor has no description field. Testers (round 3) called this the biggest gap for API
documentation shared with outsiders. Descriptions are also drawn as raw text, so imported Markdown shows as
`# Title **bold**`.

## Design in short

- **Request**: a new **Description** tab in the request editor, between Tests and Comments. Next to the breadcrumb, a
  one-line summary of the description (click opens the tab), or **Add a description** when it is empty.
  Editing it is like editing any other field of the request: the tab gets the unsaved dot, Save / Cmd+S saves it.
- **Collection and folder**: a **Description** tab, first in the Edit settings dialog, which now opens on it. Saved with
  the dialog's Save (and Cmd+S), like the rest of that dialog.
- **One editor everywhere**: Write / Preview toggle, Markdown, a one-line formatting hint.
- **Markdown is drawn** (a safe subset) in the editor's Preview, View Documentation, the share page and the docs HTML.
- **Viewers** see the description drawn, read only, with no Write / Preview toggle.

## Where it is written

### Request: the Description tab
- Tab order: Params, Authorization, Headers, Body, Pre-request Script, Tests, **Description**, Comments, Settings.
  The tab label shows the same small dot as Body when there is a description.
- Breadcrumb line (right of `Collection / Folder / Request`):
  - has a description: a file icon and the first readable line, Markdown marks removed, cut with an ellipsis; click
    opens the Description tab (`desc-summary`).
  - empty, editor: `+ Add a description` (`desc-add`), opens the tab in Write.
  - empty, viewer: nothing.
  - phone: the line drops under the request name (the tab strip scrolls, so this is the way in on a phone).
- The tab opens in **Preview** when there is text, in **Write** when it is empty. The choice of Write / Preview is
  remembered per request while the tab stays open (not saved).
- Why a tab and not a side panel: it is the existing pattern of the request editor, it saves with the request, and it
  works on a phone with no new layout. Comments stays separate: Comments is a conversation among the team, Description
  is what readers of the docs see. The line "Shown in the docs and on shared links." says so on the tab.

### Collection and folder: Description in Edit settings
- Tree "..." menu > **Edit settings** opens the dialog on **Description** (first tab). Tabs: Description, Variables
  (collection only), Authorization, Pre-request Script, Tests (and WSDL where it exists today).
- Saved with the dialog's **Save** together with the other tabs; Cmd+S saves the dialog while it is open.
- New: the dialog shows "Unsaved changes" in its footer once something changed, and closing it (X, Cancel, Esc, click
  outside) with unsaved changes asks:
  - title `Discard changes?`, text `Your changes to {name} are not saved.`, buttons `Keep editing` / `Discard`.
  Today it closes silently; with long text that loses work.
- View Documentation, for an editor, shows `No description yet.` + `Add a description` where a collection or folder
  has none; the link opens Edit settings on Description. Viewers see nothing there.

## The editor (same for all three)

- Top: segmented `Write` | `Preview`, then the muted line `Shown in the docs and on shared links.`
- Write: a plain multi-line text box, monospace, `dir="auto"` (Hebrew works), resizable, fills the tab.
  Placeholder:
  - request: `Add a description so people know what this request does.`
  - collection: `Add a description so people know what this collection is for.`
  - folder: `Add a description so people know what this folder is for.`
- Under it (Write only): `Formatting: # Heading **bold** *italic* - list `code` [link](https://…)`.
- Preview: the drawn Markdown, exactly as readers will see it; empty: `Nothing to preview yet.`
- Viewer: the drawn Markdown only; empty: `No description yet.`
- No toolbar of formatting buttons (out of scope); the hint line is enough for the subset.

## Length limit

- 20,000 characters per description (collection, folder, request). Server rejects longer on create/update.
- The counter appears at 18,000: `18,240 / 20,000`. Over the limit it turns red: `Too long: 20,412 / 20,000. Shorten it
  to save.`
- Save while over the limit: nothing is saved, toast `Not saved` / `The description is longer than 20,000 characters.`,
  and the Description tab is brought to front. The other edits of the request stay unsaved too (one save, one result).
- Import: see open question 1.

## Markdown: the safe subset

Drawn: headings (`#`..`######`, shown as four sizes), paragraphs and line breaks, **bold**, *italic*, bulleted and
numbered lists (one level), links, inline `code`, fenced code blocks.

Rules:
- Links: only `http:`, `https:`, `mailto:`; open in a new tab with `rel="noopener noreferrer nofollow"`. Any other
  scheme (`javascript:`, `data:`) shows as plain text.
- Raw HTML is shown as text, never run. Images (`![x](url)`) show as a link, never loaded (no tracking pixels on the
  share page).
- Not drawn (shown as typed): tables, nested lists, block quotes, task lists, footnotes.
- Variables `{{name}}` in a description are shown as typed, never resolved (a description is public text; resolving
  could leak an environment value onto a shared link).
- One renderer, one look, in four places: editor Preview, View Documentation, share page, downloaded docs HTML. The
  output is sanitised with the client's existing DOMPurify (allow-list of the tags above) before it is shown; the docs
  HTML gets the same output and a small inline stylesheet.
- Old descriptions were shown as plain text with line breaks kept. Drawn as Markdown, plain text still reads the same
  (a single line break stays a line break). A line starting with `#` or `-` now becomes a heading / list: accepted.

## Viewer role

- Request Description tab: read only, drawn; no Write / Preview; `No description yet.` when empty; no breadcrumb
  `Add a description`.
- Tree menu: no Edit settings (as today); View Documentation shows the drawn descriptions and hides the
  `Add a description` links.

## Live updates

No new mechanism; descriptions ride the existing ones.
- A saved request description reaches teammates like any saved request field. If the teammate has the request open
  with no unsaved changes, the tab simply updates. If they have unsaved changes, the existing conflict banner shows
  (who saved, load their version or keep mine).
- A saved collection / folder description updates the tree store like the other Edit settings fields.
- Share page: a description is part of what the link shows. With the live link (public-link-live-updates), the update
  summary already says `The collection's name or description changed.`; request and folder descriptions count as a
  change of that request / folder.
- Unsaved text is never shown anywhere but in the editor of the person typing.

## How it looks to an outsider (share page)

- Collection description: drawn under the "Shared by ..." line, above the Variables panel.
- Folder: its name as a small heading above its first request, its description drawn under it.
- Request: its description drawn right under the request's header row (method, name, URL, Send), above the body summary.
- No description: nothing is shown (no empty-state text for outsiders).
- `dir="auto"` on every drawn block.

## Out of scope

- A formatting toolbar, live side-by-side preview, image upload or embedded images, tables.
- Descriptions on environments, variables, params and headers (the existing per-row Description cells stay as they are).
- Version history of descriptions, comments on descriptions.
- A separate "Overview" page/tab for collections (Postman style); Edit settings + View Documentation cover it.
- Editing descriptions from the share page or View Documentation in place.
- Resolving `{{variables}}` inside descriptions.

## data-testid list

Request: `rtab-Description`, `desc-summary`, `desc-add`, `desc-editor`, `desc-write`, `desc-preview-tab`, `desc-input`,
`desc-preview`, `desc-rendered`, `desc-count`, `desc-readonly`, `desc-empty`.
Edit settings: `group-tab-Description`, `group-desc-editor`, `group-desc-write`, `group-desc-preview-tab`,
`group-desc-input`, `group-desc-preview`, `group-desc-count`, `group-unsaved`, `group-edit-cancel`,
`group-edit-save-btn` (exists), `discard-dialog`, `discard-keep`, `discard-confirm`.
Docs and share: `doc-description`, `doc-folder-description`, `doc-request-description` (exist), `docs-empty-<id>`,
`docs-add-<id>`, `share-description`, `shared-folder-description`, `shared-request-description` (exist).

## Usability tasks (plain language; not run yet)

Give the tester only these and the prototype path; they think aloud.

1. People outside your team will read the "Create order" request. Explain to them, in one or two sentences, what it
   returns, and make the word "201" stand out. Make sure your text is kept.
2. Check how your text from task 1 will look to someone reading it, before you share it.
3. The "Get order" request has no explanation at all. Add one.
4. Write a short introduction for the whole "Orders API" collection that starts with a title and has a numbered list
   of two steps.
5. The "Payments" folder has no explanation. Add one, then change your mind and leave without keeping it.
6. See what an outsider who opens the shared link would see for this collection.
7. (Viewer) You can only read this workspace. Find out what "Create order" does.
8. (Phone width) Find and read the explanation of "Create order" on a phone.

Watch for: does the tester find the Description tab or the breadcrumb line first; does anyone look in Comments; do they
find Edit settings for a collection; do they understand Write / Preview; do they press Save after typing.

## Usability

Not run yet (to do when asked: 3 haiku testers, findings here).

## Open questions for the owner

1. Imported descriptions longer than 20,000 characters: keep them as they are (and refuse only edits that stay over the
   limit), or cut them at import? Proposal: keep on import, limit only on create/update from the app and API.
2. Should Edit settings open on Description every time (proposed, for discovery), or stay on its current first tab
   (Variables for a collection, Authorization for a folder)?
3. Is the Markdown subset enough (no tables)? OpenAPI imports often contain tables; they would show as typed text.

## Owner decisions (2026-12-14)
- Prototype approved.
- Q1: no tight limit. Imported descriptions are kept whole, never cut. Edits from the app and the API are limited to a generous 100,000 characters (the counter appears from 90,000); everything that says 20,000 / 18,000 in this spec means 100,000 / 90,000.
- Q2: yes, "Edit settings" opens on the Description tab.
- Q3: yes, the Markdown subset includes tables (GFM pipe tables, with header row and alignment), in all four places.
