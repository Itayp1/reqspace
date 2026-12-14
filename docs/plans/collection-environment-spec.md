# Attach environments to a collection

Owner approval: 2026-12-14. Prototype: `docs/plans/collection-environment-prototype.html` (States panel behind
"Prototype tools"; options A/B at the bottom right). Builds on `docs/plans/collection-access-spec.md`.

## The problem
- A Limited member opens a collection shared with them and the environment picker has nothing useful: the collection
  does not carry the environment its requests need (`{{baseUrl}}`, `{{apiKey}}`), so every Send opens Missing variables.
- A team with many collections wants to say "this collection runs against these environments", so people stop
  guessing which of 15 environments goes with which collection.

## What exists in code (2026-12-14)
- Environments are workspace-level (`client/src/components/environment/*`, `environmentStore`, one active environment
  per user, picked in the top bar). Secret values are blanked for viewers (`maskSecretVariables`).
- Collection variables live in Edit settings > Variables (`GroupEditModal.tsx`, tabs Description, Variables,
  Authorization, Pre-request Script, Tests, WSDL).
- Missing variables (`MissingVariablesModal.tsx`) already suggests the environment that defines the missing names
  (`Use <env> and send`, `Also possible: ...`).
- Runner (`CollectionRunnerModal.tsx`) has its own Environment select (default: the active one) and the CLI panel
  (`RunnerCliPanel.tsx`, `runnerCommand()`): `reqspace run collection.json -e environment.json ...`.
- Public link (`ShareLinkModal.tsx`): variable values `none | environment | custom`, and Servers built from an
  environment's host variable.
- Fork (`ForkModal.tsx`): `Copy environment (optional)`, one environment.

## The model (decision)
1. **Link, not copy, not move.** A collection keeps a list of workspace environments (0..10). The environment stays
   one object in the workspace: edits show everywhere, deleting it removes it from every collection. One environment can
   be attached to many collections.
2. **The first attached environment is the collection's default.** `Make default` moves another one to the top.
3. **Who sees an attached environment:** everyone who can open the collection.
   - Full members (editor/viewer): unchanged, they see every workspace environment; the collection's ones are listed
     first in the picker.
   - **Limited members see only environments attached to collections shared with them** (owner decision: this replaces
     collection-access-spec "Limited members see the workspace environments"). Read-only, secret values blank, they can
     type their own Current value (as viewers today). Globals: unchanged from the access spec (read-only, secrets blank).
4. **Who can attach/detach:** a workspace owner or editor who can edit the collection (Can edit). Viewers, Can view and
   Limited members see the list read-only.
5. **No auto-switch over a choice.** The default is picked only when the person has no environment yet (first open,
   or never chose one). A request from collection A on an environment not attached to A gets a hint, not a switch.

## Where it lives

### Edit settings > Environments (new tab, after Variables; collections only)
Tab label `Environments` + count when > 0. Changes apply at once with a toast (like Share > People); no Save.
- Intro: `The environments this collection runs on. Everyone who can open the collection can pick them, limited members
  too. Secret values stay hidden from viewers and limited members.`
- Each row: environment name, `Default` badge on the first, `Make default` (others), `Open` (opens the environment
  tab), `x` (aria-label `Detach <env>`), and a coverage line: `Has every variable the requests use` or
  `Missing {{apiKey}}` (warning colour). Coverage = `{{names}}` used in the collection's requests (URL, params, headers,
  body, auth) not defined in the environment or Globals.
- Add row: select `Choose an environment…` (each option shows `(missing apiKey)` when it lacks a used name) + `Attach`.
  Attach with nothing chosen: toast `Choose an environment first`. When all are attached: `Every environment in this
  workspace is attached.`
- Under the list: `The default is picked for you when you open a request here with no environment selected, and the
  runner and its command line start with it.`
- Empty state: `No environments attached` / `Requests here use {{baseUrl}}, {{apiKey}}. Attach the environment that
  defines them, so everyone who opens this collection can send right away.`
- Read-only: no Attach, Make default, x; line `Only workspace editors who can edit this collection can change this.`
- Toasts: `<env> attached to <collection>` / `Everyone who can open <collection> can now pick it.`;
  `<env> detached from <collection>` / `The environment is not deleted. Limited members who saw it only here no longer
  see it.`; `<env> is now the default for <collection>`.

### The environment page (footer under the variable table)
- `Attached to` + chips `<collection>` (`<collection> · default` where it is the default); a chip opens that
  collection's Edit settings > Environments.
- Not attached: `Not attached to any collection. Limited members can't see it.`
- Editors: `+ Attach to a collection` opens a menu `Attach <env> to` with the collections it is not attached to.

### Share > People (collection-access-spec)
A line under the people list, so the owner sees what a Limited member gets:
- Attached: `Limited members see only the environments attached to this collection: dev, staging.` `Manage environments`.
- None (warning colour): `Limited members have no environment for this collection. Requests use {{baseUrl}},
  {{apiKey}}, so they will have to type the values.` `Attach an environment`.
Both links open Edit settings > Environments.

### Env picker (top bar)
- With a request tab active whose collection has attachments: `No environment`, then heading `For <collection>` with
  the attached ones (`default` tag on the first), then `Other environments` (full members) /
  `From your other collections` (Limited: environments attached to their other shared collections).
- Limited member with none: `No environments shared with you.` / `Ask the owner of the collection to attach one. You can
  still type the values when you send.` Sidebar Envs tab, same case: `No environments shared with you` /
  `Environments appear here when a collection shared with you has one attached.`

### Default picked on open
Opening (or switching to) a request tab when the person has no environment and never chose one: the collection's
default becomes active, toast `Environment: dev` / `The default environment of Orders API.` Choosing `No environment`
in the picker counts as a choice (no more auto-picks this session).

### Request on an environment not attached to its collection
Two options in the prototype (owner to pick, recommendation A):
- **A. Hint under the URL** (`env-mismatch-hint`): `Orders API runs on dev or staging. You're on prod.` (or `No
  environment is selected.`) + `Switch to dev` (the default) + `x` (`Don't show again for this environment`, remembered
  per collection + environment for this browser).
- **B. Dot on the env picker**: an amber dot on the picker; its tooltip and the menu's first line say
  `Orders API runs on dev or staging.`
Not shown when the collection has no attachments.

### Missing variables
- The best suggestion prefers attached environments: `<env> is attached to <collection> and defines all of them.`
  `Use <env> and send`.
- A secret the person can't see: `{{apiKey}} is a secret in dev, so its value is hidden from you. Type your own value;
  it is saved for you only.` (viewers/Limited save to Personal variables, as today).

### Runner
- Environment select starts on the collection's default (else the active one). Optgroups `Attached to <collection>`
  (`dev (default)`) and `Other environments` (Limited: only what they can see).
- CLI: `1. Export the collection and the environment dev (the default of this collection).`; `-e` uses the selected
  environment's file name: `... reqspace run collection.json -e dev.postman_environment.json --reporter junit --out
  results.xml`. `Export environment` disabled with `Select an environment first` when none. A viewer/Limited export
  leaves secret values empty (toast says so).

### Public link
- Variable values default to `From an environment` with the collection's default when it has one (else `No values`,
  as today). Select optgroups `Attached to <collection>` / `Other environments`. Caption: `dev is attached to Orders
  API. Shares baseUrl. Secret values are never shared.`
- Servers: when adding a server, attached environments are offered first.

### Export
- Collection Export dialog: checkbox (checked) `Also export its environments: dev, staging` / `Each environment is a
  separate file. Secret values are left empty.` Downloads `<collection>.postman_collection.json` +
  `<env>.postman_environment.json` each. None attached: `No environments are attached to this collection.`
- reqSpace JSON export keeps the attachment as environment names; import re-attaches by name when an environment with
  that name exists in the target workspace (otherwise nothing, no error).
- Postman import: no change (Postman has no such link).

### Fork / Copy to workspace
- `Environments`: one checkbox per attached environment (`Copy dev`), all checked. `The copies are attached to the fork.
  Secret values are copied only if you can see them.` Replaces the single `Copy environment (optional)` select when the
  collection has attachments; the old select stays for collections without.
- Fork sync (pull/push changes) does not sync attachments.
- Duplicate inside the same workspace: the copy keeps the same links.

### Deleting an environment
Confirmation when attached: `Delete dev?` / `dev is attached to Orders API. It will be removed from that collection, and
limited members who saw it only there lose it.` / `This can't be undone.` Buttons `Cancel` / `Delete`.

## Live updates (pushed, no reload)
- Attached: every open picker/sidebar updates. A Limited member who gains it: toast `prod is now available` / `It was
  attached to Orders API.` Full members: silent.
- Detached / deleted / access to the collection removed: a Limited member who loses it sees it leave the picker and
  sidebar; its open tab closes; if it was active the picker goes to `No environment` and toast `dev is no longer
  available to you` / `It was detached from Orders API. Pick another environment.` (On access removal the existing
  access toast is enough.)
- Default changed: no toast; next auto-pick uses the new default.
- An environment attached to two shared collections stays while one of them still has it.

## Empty states and limits
- Max 10 environments per collection (Attach disabled with `Up to 10 environments per collection`).
- Folders: no attachments (collection only).

## Testids (prototype = implementation)
`group-edit-tab-Environments`, `col-env-list`, `col-env-row-<env>`, `col-env-default-badge`,
`col-env-make-default-<env>`, `col-env-open-<env>`, `col-env-detach-<env>`, `col-env-coverage-<env>`,
`col-env-attach-select`, `col-env-attach`, `col-env-empty`, `col-env-readonly`, `col-env-default-help`;
`env-attached-to`, `env-attached-col-<collectionId>`, `env-attach-to-collection`, `env-attach-menu`,
`env-attach-opt-<collectionId>`; `env-menu-for`, `env-menu-empty`, `env-menu-mismatch`, `side-env-empty`;
`env-mismatch-hint`, `env-mismatch-switch`, `env-mismatch-dismiss`; `missing-var-best`, `missing-var-activate-env`,
`missing-var-secret-note`; `share-env-note`, `share-env-manage`, `share-values-env`, `share-values-env-select`,
`share-values-caption`; `runner-env`, `runner-cli-command`, `runner-cli-export-env`; `export-with-envs`,
`export-no-envs`; `fork-env-<env>`, `fork-no-envs`; `env-delete-attached`, `env-delete-confirm`.

## Out of scope (v1)
- Per-environment access (sharing an environment without a collection).
- Attaching to folders; an environment owned by a collection (copy/move models).
- Auto-switching the active environment when you change tabs.
- Values per collection (collection Variables stay as they are; they still override the environment).
- Postman export of the link itself.

## For the architect
- Store: collection -> ordered list of environment ids (same workspace only), order = default first. Max 10.
- Read: `GET /workspaces/:id/environments` for a Limited member returns only environments attached to collections they
  can open (masked like a viewer). The access check for reading one environment follows the same rule. Hot path: every
  page load and every collection share/unshare for Limited members; compute from the collection-access table + the
  attachment table in one query.
- Every collection payload carries `environmentIds` (tree load), so the picker grouping, auto-pick and hint are
  client-side with no extra request on tab switch or env switch. Send is unchanged.
- Push on attach/detach/default/delete to everyone who can open the collection; Limited members also get a refreshed
  environment list.
- Delete environment removes it from all attachment lists in the same transaction.
- Fork/copy: copy the checked environments into the target workspace and attach the copies. Export: environment files
  with secrets blank; reqSpace JSON carries names.
- Runner CLI file name: `<env>.postman_environment.json` (sanitised).

## Usability tasks (plain language, never naming the control)
1. (Editor) New people on the team keep asking which environment goes with Orders API. Make it so Orders API runs
   against dev and staging, with dev as the usual one.
2. (Editor) Billing API has nothing set up yet. Make it work for people who only have access to Billing API.
3. (Editor) You are on prod and open "Create order". Get back to the environment this collection normally uses.
4. (Limited member, Noa) You were just given access to Orders API. Send "Get order". Then explain why one value was
   missing and how you got past it.
5. (Limited member) The owner stopped sharing dev with you while you were working. What changed, and send "Create
   order" anyway.
6. (Editor) Your CI must run Orders API against its usual environment. Get the command and the files it needs.
7. (Editor) Send a colleague in another company Orders API with the environments it needs, as Postman files.
8. (Editor) You want to delete the dev environment. Before you do, find out who would be affected.
What to watch: do they find the Environments tab in Edit settings (or look in Share / the environment first); do they
understand "default"; do they read the mismatch hint or ignore it (A vs B); does a Limited member understand the empty
picker message.

## Open questions for the owner
1. Mismatch: option A (hint under the URL, recommended) or B (dot on the picker)?
2. Auto-pick the collection's default when the person has no environment yet (recommended), or never auto-pick?
3. Limited members and Globals: keep Globals visible read-only (current decision), or hide them too, now that Limited
   members see only attached environments?
4. Should a workspace editor with only Can view on a collection be able to attach (environments are workspace-level),
   or only those with Can edit (recommended, prototype)?

## Owner decisions (2026-12-14)
- Prototype approved; the owner asked to go with the designer's recommendations.
- Q1: option A, the hint under the URL with "Switch to <default>".
- Q2: yes, pick the collection's default when the person has no environment yet; never over a choice they made.
- Q3: Limited members keep seeing Globals read-only with secret values blank (unchanged).
- Q4: only people with Can edit on the collection attach or detach environments.
