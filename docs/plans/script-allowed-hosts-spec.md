# Script allowed hosts (workspace allowlist for script requests): MVP spec

Prototype (visual source of truth): `docs/plans/script-allowed-hosts-prototype.html` (to be built from `docs/plans/prototype-template.html` by the uiux agent before any code).

## Why (security review, 2026-12-12)
Pre-request and post-response scripts can call `pm.sendRequest`, `axios` and `fetch`. The host performs the request from the user's machine (browser, Electron or the reqSpace Transport extension, which removes CORS). `checkUrl` in `client/src/sandbox/netApi.ts` only blocks reqSpace itself. A script in an imported collection can therefore:
1. read environment/globals/collection variables (including secrets) and post them to any URL;
2. call `localhost`, `192.168.x.x`, `10.x.x.x`, `169.254.169.254`, read the answer and send it out.

## Owner decisions (2026-12-12)
- A **per-workspace allowlist of hosts** that scripts may call. A script request to a host not on the list is held and the user is warned; they can approve (the host joins the allowlist) or block.
- **Who can approve and manage the list: editor, owner and admin** (workspace roles `editor` and `owner`; `admin` = SuperAdmin, who already bypasses workspace role checks in `server/src/middleware/rbac.ts`). Viewers cannot approve or edit; they see the list read-only.

## Scope
- Applies **only to requests that originate in a script** (`pm.sendRequest`, `axios`, `fetch`). Send, Runner requests and mock calls are unchanged.
- Entry is a `host:port` pair (port omitted = the scheme default). No paths, no wildcard except an explicit `*.example.com` (one leading label; never `*`).
- Checked in the app, in `client/src/utils/scriptHost.ts`, before `host.send`, so browser, Electron and extension behave the same. The check also runs on **every redirect hop** of a script request.
- Private targets (loopback, RFC1918, link-local, `169.254.169.254`, `.local`) get a stronger warning in the dialog; they are never on the list by default.

## Flow
1. Script requests host H. If H is on the list: goes through.
2. If not: the request waits and the dialog `script-host-prompt` opens: host, scheme, whether it is a private address (`script-host-private-warning`), which request/folder/collection script asked, and the first 3 variable names the script read (if any) as a hint.
3. Buttons (editor+ only): `script-host-allow-once`, `script-host-allow-always` (adds to the workspace list), `script-host-block` (default focus; Esc = block).
4. Viewer: dialog text "This workspace does not allow scripts to call H. Ask an editor or owner." with only `script-host-block`.
5. Block / no answer in 60 s: the script request fails with `Script request to H was blocked (not in the workspace allowlist)`; the Console shows the same line.
6. The script timeout does not count the time spent waiting for the user (same rule as pm.sendRequest waiting for a response); the 60 s hard limit still applies.
7. Several requests to the same unlisted host in one run show one dialog.
8. **Collection Runner / CLI (no one to ask):** the request is blocked with the same error. The CLI takes `--allow-host <host>` (repeatable) and reads the workspace list when run with a workspace token.

## Manage the list
- Workspace settings, new section "Script allowed hosts" `script-hosts-section`: table `script-host-row` (`data-host`): host, added by, added on, source (approved from a script / added by hand / migrated), remove `script-host-remove`; add field `script-host-add-input` + `script-host-add`. Viewers see the table without actions.
- Each entry stores who approved it and when so an admin can review and remove.

## Server
- Migration (next number): table `workspace_script_hosts` (`id`, `workspaceId`, `host`, `addedBy`, `addedAt`, `source`), unique (`workspaceId`, `host`).
- `GET /api/workspaces/:id/script-hosts` (viewer+), `POST` (editor+), `DELETE /api/workspaces/:id/script-hosts/:hostId` (editor+). Role is enforced in the API with `requireWorkspaceRole('editor')`, never only by hiding buttons. Host is normalised (lower-case, punycode, port) and validated server-side; `*` alone is rejected.
- Realtime event `workspace:script-hosts` so other members see a new entry at once; audit `workspace.script-host.add|remove` with host and user.
- Export/import of a workspace or collection never carries the allowlist (an imported file cannot approve itself).

## Edge cases
- The URL is built from `{{variables}}`: the check uses the final resolved host.
- IP literals and DNS names are different entries; a name that resolves to a private address is only caught when the name itself is private (`localhost`, `*.local`). Known limit (DNS rebinding), listed under Phase 2.
- Redirect from an allowed host to an unlisted host: the redirect is held and prompts as in step 2.
- Guest mode (see `guest-mode-spec.md`), confirmed: no workspace, so no list: every unlisted host is allow-once only, nothing is stored.
- Existing workspaces (owner decision 2026-12-12): the migration fills the list with the hosts of the URLs already in the workspace's requests (resolved `{{vars}}` skipped, private/loopback hosts **not** pre-filled), `source = 'migrated'`, so there is no wave of prompts. Entries are visible and removable like any other.

## Phase 2
Name-resolution check for rebinding; per-collection allowlists; "trust this collection" shortcut on import; showing which variables a script read before it asks; CLI list sync.

## Tests (existing files only, no new spec files)
- `tests/e2e/scripts/scripts.spec.ts`: unlisted host prompts; allow once; allow always then no prompt; block fails the script with the message; private-address warning; redirect hop; Runner blocks without a prompt.
- `tests/e2e/workspaces-rbac-share/roles-permissions.spec.ts`: viewer sees no approve button and gets 403 on `POST`/`DELETE`; editor and owner can; admin can.
- `tests/e2e/realtime/realtime-sync.spec.ts`: another member sees the new host.
- Server jest in the closest existing file for normalisation and the unique constraint; client vitest in `client/src/utils/scripts.test.ts` for the check and redirect hops.
- Tag one test `@electron`.

## Docs and changelog
Same task: one line in `CHANGELOG.md` under the next version; reqspaceDocs page on scripts/security and workspace settings, README copy refreshed with `cp`.

## UX notes
Prototype: `docs/plans/script-allowed-hosts-prototype.html` (built 2026-12-12 from the template). Bar at the bottom: "Prototype tools" has the role switch (owner / editor / admin / viewer / guest), phone width 390px, light/dark and a States list for every state below.

### What the prototype decides
- **Dialog `script-host-prompt`** is `role="alertdialog"` (aria-labelledby the title, aria-describedby the first line), modal, focus trapped. Default focus on `script-host-block`; Esc = Block; clicking outside does nothing (no accidental answer).
  - Title: "A script wants to call a new host"; for a private target "A script wants to call a private address" with a warning icon.
  - First line (editor+): "The script is paused. Choose whether it may send a request to this host." Viewer: the spec text "This workspace does not allow scripts to call H. Ask an editor or owner."
  - Host box `script-host-name`: `host[:port]` large in mono, then "HTTPS · full URL".
  - `script-host-private-warning`: "This is a private address (your own computer or local network). A script that calls it can read internal services and send what it finds somewhere else. Allow it only if you trust everyone who can edit this script."
  - `script-host-redirect` (redirect hop): "This is a redirect. The script called A (allowed), which sent it on to this host."
  - Facts: "Asked by: Pre-request Script of **Create order** (Orders API)" `script-host-source`; "It read: up to 3 variable chips" `script-host-vars` + "The script could send these values to the host."; when one run has several requests to the host: `script-host-count` "N requests to this host are waiting. Your answer applies to all of them."
  - Countdown `script-host-countdown` / `script-host-seconds`: "Blocks automatically in 60 s" with a draining bar (not aria-live, to avoid a reading every second).
  - Buttons, left to right: `script-host-allow-always` "Always allow in this workspace" (tooltip "Adds H to this workspace's Script allowed hosts"), `script-host-allow-once` "Allow once", `script-host-block` "Block" (primary style: the safe choice is the obvious one). Viewer: only Block. Guest: no Always allow, plus `script-host-guest-note` "Guest mode has no workspace list, so nothing is saved. The script will ask again next time."
  - Phone (< 768px): same content as a bottom sheet, buttons full-width 44px, stacked Block / Allow once / Always allow (Block on top).
- **While waiting** the response pane shows `script-waiting`: "Running pre-request script: waiting for you to allow or block H".
- **Blocked / timed out**: the response pane shows "Not sent" and `script-error` "Pre-request Script error" + `script-error-message` = exact spec line `Script request to H was blocked (not in the workspace allowlist)`, then a hint by role: editor+ "To let scripts call it, Send again and allow it, or open Script allowed hosts." (link opens the section); viewer "Ask an editor or owner of this workspace to allow it."; timeout adds "No one answered within 60 seconds, so it was blocked." and a warning toast. The Console (desktop) opens with one `console-log-error` line holding the exact message; the Console status-bar button shows a red error count (on phone it stays closed, the count is the cue).
- **Always allow** adds the host and shows a toast "H is now allowed. Scripts in <workspace> can call it." with "Manage allowed hosts".
- **Workspace settings** gets a 3rd tab "Script hosts" (`workspace-script-hosts-tab`, between Members and Activity), visible to every role. Section `script-hosts-section` titled "Script allowed hosts", intro: "Pre-request and test scripts in this workspace can only call these hosts. When a script calls any other host, reqSpace asks first. Sending a request yourself is not affected."
  - Add row (editor/owner/admin): `script-host-add-input` (placeholder "api.example.com, *.example.com or host:8443"; help "A host name or IP, with a port if it is not the usual one. You can paste a full URL.") + `script-host-add` "Add host"; Enter adds. A pasted URL is reduced to `host[:port]`, lower-case, default port dropped. Errors in `script-host-add-error` (role=alert): empty "Enter a host, like api.example.com."; `*` "A star alone would allow every host. Use *.example.com instead."; star elsewhere "Use * only at the start, like *.example.com."; duplicate "H is already on the list."; bad "This is not a valid host name." Adding a private host is allowed by hand but warns in the toast.
  - Table `script-hosts-table`, rows `script-host-row[data-host]`: Host (mono, plus a red "Private" badge for private targets), Added by, Added on, Source badge `script-host-source-badge` = "Approved from a script" (info) / "Added by hand" (neutral) / "Migrated" (warning; tooltip explains it came from the URLs already in the workspace's requests; added by "reqSpace"), `script-host-remove` (aria-label "Remove H"). Remove has no confirm: a toast "H removed. Scripts will ask again before calling it." with `script-host-undo`.
  - Empty: `script-hosts-empty` "No hosts yet. Scripts will ask before calling any host." Footer: "N hosts. Exporting or importing a collection never changes this list."
  - Viewer: same table without the add row and remove buttons, and `script-hosts-readonly` "Only editors and owners can change this list."
  - Realtime: a host added by someone else appears at once with a short green highlight and an info toast "Noa Cohen allowed H".
  - Phone: rows become cards (host, who, date, badge; remove on the right).
- **Runner** (`runner`): unlisted hosts fail without a dialog; each failed item shows `runner-result-error` "<Script tab> error: Script request to H was blocked (not in the workspace allowlist)"; one note `runner-blocked-note` above the results: "The Runner can't stop to ask, so scripts could not call H1, H2. If you trust them, add them to Script allowed hosts and run again." (`runner-open-script-hosts`; viewer: "Ask an editor or owner…"). Console gets the same exact line per blocked host.
- **CLI** (`cli-output`): `✗ <request>` / the same error line / "Allow it for this run with --allow-host H, or add it to the workspace list." and a ready-to-copy rerun line with `--allow-host` flags.
- The script editor shows a small line under Pre-request Script / Tests: "Scripts can only call hosts on this workspace's list. See allowed hosts" (`script-hosts-link`), so the rule is findable before anything is blocked.

### Usability tasks (plain language, for 3 testers)
1. You opened "Create order" and pressed Send. Something popped up. Let the script reach the partner's login service this time only, and check the order went through.
2. Send "Create order" again, and this time make sure the script never has to ask about that service again for anyone in your team.
3. Send "Sync inventory". Decide whether this is safe; you do not trust the person who wrote the script. Make sure it does not happen, then find where reqSpace tells you what went wrong.
4. A colleague asks why their script fails with "was blocked". Find the place where your team's list of hosts that scripts may call is kept, and add `https://Reports.Acme.test:8443/v2/` to it.
5. Someone allowed `hooks.slack.com` last week. Find out who, and remove it. Then change your mind and bring it back.
6. Try to let scripts call every host at once. What does reqSpace tell you?
7. (As a viewer) A script you ran asks about a new host. What can you do, and who do you have to ask?
8. Run the whole "Orders API" collection. Some requests fail. Find out why and fix it so the next run passes.
9. (Phone) Send "Create order" on your phone and block the request.

### Distilled requirement for the architect
- **Store**: per workspace, a set of host entries `{ host (normalised "name[:port]" or "*.name[:port]"), addedBy (user id; system for migrated), addedAt, source: approved|manual|migrated }`, unique per workspace. Typical size tens of entries; cap it (e.g. 500) and say so in the API error.
- **Move**: `GET` list (viewer+), `POST` add (editor/owner/admin; also used by "Always allow"), `DELETE` (same roles). Role enforced in the API. A realtime `workspace:script-hosts` event to every member on add/remove; audit add/remove. Never in export/import.
- **Show**: the list (with added-by name, date, source) in Workspace settings; the prompt needs only the cached list in the client.
- **Hot paths**:
  - Workspace open / page load: fetch the list once with the workspace data (one small GET or included in the existing workspace payload), keep it in the client store, update from the realtime event. No fetch per script request.
  - Env switch: nothing changes (the list is per workspace, not per environment); the check uses the host after `{{vars}}` are resolved for that request.
  - Every Send whose script calls a host: an in-memory lookup of the resolved host (exact match, or `*.` suffix with same port) before `host.send`, and again on every redirect hop. Unlisted: pause that script call (the script timeout clock stops, a 60 s hard limit runs), one dialog per host per run, then allow once (memory only, this run) / allow always (POST, then continue without waiting for realtime) / block. Send itself, Runner's own requests and mocks are not checked.
  - Runner / CLI: same lookup, no pause; unlisted = immediate failure with the exact message. CLI: `--allow-host` (repeatable) plus the workspace list when it has a workspace token.
  - Guest: no list, nothing stored; allow-once only.
- **Private detection** (client side, for the stronger warning and the "Private" badge): loopback, RFC1918, link-local incl. 169.254.169.254, `::1`, `localhost`, `*.local`. Migration never pre-fills these.
- **Migration**: one pass per workspace over request URLs; skip URLs whose host still has `{{vars}}` and private hosts; insert as `migrated`, added by system.
