# What's new in reqSpace

## 1.14.23 (2026-12-13)
- While a request is waiting for its answer you now see how many seconds it has been, a note when the server is slow, and a Cancel button right in the response area. The request's tab shows a small spinner, and on a phone Send switches to the response view at once.

## 1.14.22 (2026-12-13)
- While a slow request is sending, the "Sending…" circle keeps turning, also when the system's "Reduce motion" setting is on. Before, it stood still, so it looked as if nothing was happening.

## 1.14.21 (2026-12-13)
- `NODE_ENV=prd` now counts as production, like `NODE_ENV=production`. Before, it ran the server in development mode (table structure changed on every start, cookies not marked secure).
- The request address is checked when you press Send, after the collection, folder and request pre-request scripts have run, so an address that a script completes is no longer flagged while you type.
- Importing a WSDL whose ports share one binding (for example Load.0, Load.1, Load.2) now makes one folder named after the binding with each operation once, as SoapUI shows it. The other addresses are listed in the import notes.

## 1.14.20 (2026-12-13)
- Fixed: upgrading a server on PostgreSQL no longer stops at "Database Connection Error" (migration 039, column "workspaceId" does not exist).

## 1.14.18 (2026-12-13)
- Double-clicking a folder or collection in the tree just opens and closes it; it no longer starts a rename by mistake. Rename stays in the row's menu (requests can still be renamed with a double-click).

## 1.14.13 (2026-12-13)
- Copy a request and paste it into any folder or collection: Copy and Paste in the tree's menu, or Ctrl/⌘+C and Ctrl/⌘+V on a selected tree row.
- Dragging in the Collections tree is clearer: a line shows exactly where a request will go (also into another folder), the folder under the pointer lights up, a moved folder stays open, and the moved row flashes with a "Moved to …" message.
- Folders can be moved with Move to… (also on a phone). The Move to… dialog opens on the item's current place, and clicking a folder or collection there also opens it.
- When dragging, the line's start shows the level the request will land at, and a reorder says where it went ("above" or "below" which request).
- The Collections tree remembers which collections and folders you left open on this device, per workspace.

## 1.14.12 (2026-12-13)
- Using reqSpace without an account is now on by default, and an admin can turn it off in Admin > Settings. The server's public address (used in sign-up emails) and who can search for users are settings there too. Super-admin password login, if turned off, is turned back on with the recovery command.

## 1.14.10 (2026-12-13)
- The "not a valid address" message no longer keeps changing when the address has {{$guid}} (or another dynamic variable): it shows the variable as you wrote it.

## 1.14.9 (2026-12-13)
- On a phone, Bulk edit and Find and replace open across the full screen width again instead of a squeezed half-width panel.
- The desktop app gets every update, not only the bigger ones: each new version is published as a desktop release, and the app updates itself to it.

## 1.14.6 (2026-12-13)
- Get app now has the AI agent skill: download it for Claude Code or another agent, then create an access token.
- The agent skill (Settings > Access tokens > Download skill) now covers everything an AI agent can do through the API: SOAP/WSDL, importing cURL, Postman and WSDL, scripts and Express-style middleware, script hosts, find and replace, saved responses, history, the recycle bin, file variables, share links and running a collection with `reqspace run`.

## 1.14.5 (2026-12-13)
- Closing Find and replace or Bulk edit no longer asks "Discard your changes?": nothing is changed until you press Replace or Apply, so it just closes.

## 1.14.2 (2026-12-12)
- Script hosts also apply to redirects in the desktop app and the command line (a redirect to a host outside the list is refused), and `reqspace run` takes `--allow-host` to name the hosts scripts may call.

## 1.14.1 (2026-12-12)
- Scripts can only call hosts on your workspace's new "Script hosts" list. When a script tries another host, a dialog asks you to Block it, Allow once, or Always allow it in the workspace (editors and owners; viewers can only block). Existing workspaces start with the hosts their requests already use. The Collection Runner blocks unlisted hosts instead of asking.

## 1.14.0 (2026-12-12)
- This release rolls up everything since 1.13: guest mode with local browser storage and moving your work to an account, a desktop start screen, a proxy choice (none, system or custom), `axios` and `fetch` in scripts, Express-style middleware snippets, favorite collections at the top of Collections, and safer scripts.

## 1.13.29 (2026-12-12)
- A script can no longer send requests to link-local or cloud metadata addresses (such as 169.254.169.254); in the desktop app this is checked again after the address is looked up and on every redirect. Your own requests are not affected.
- The command-line runner works again with scripts (it stopped with "addEventListener is not a function" since 1.13.19), and `fetch` works in it.

## 1.13.28 (2026-12-12)
- A script's changes to environment or global variables now stay in your app: they are no longer saved to the shared environment when you edit or rename it, unless you change that variable yourself. A variable a script removes shows as disabled until then.
- A test script no longer sees the Cookie header of the request that was sent.

## 1.13.24 (2026-12-12)
- Script safety: a script can no longer leave a request stuck on "Sending" (a script now always ends within 60 seconds, and each request it sends waits at most 30 seconds), a flood of console lines or tests is cut at 1000 each, and a visualizer template can no longer break out of its frame's script.

## 1.13.22 (2026-12-12)
- Settings > Proxy now has a choice: **No proxy** (the default), **Use system proxy** or **Custom proxy**. Either proxy can ask for a username and password.

## 1.13.19 (2026-12-12)
- Scripts can call `axios` (also `require('axios')`) and `fetch`, for example to get a token in a middleware and put it in a header. reqSpace sends these requests the same way as `pm.sendRequest`, never with your browser's cookies; a new snippet shows how.

## 1.13.16 (2026-12-12)
- The script snippets list has two Express-style middleware examples: one changes a header, the JSON body and the query before sending, and one checks the response.

## 1.13.12 (2026-12-12)
- Follow redirects, SSL verification, Encode URL and timeout are now set only in Settings; a request no longer has its own copy.
- The proxy can be used for all requests or only for the domains you list, and a response that went through the proxy shows a small **Proxy** tag.

## 1.13.10 (2026-12-12)
- Scripts can be written as Express-style middleware: `use((req, res, next) => { ... })` with `req.query`, `req.headers`, `req.body` and, after the response, `res.statusCode`, `res.body` and `res.get()`. Put one on a collection or folder and it runs for every request in it, in order, each passing on with `next()`.

## 1.13.9 (2026-12-12)
- Favorite collections now sit at the top of your collections instead of appearing twice. The Favorites list at the top is now "Favorite requests" only, and its ⋮ menu has **Show in collection**.

## 1.13.8 (2026-12-12)
- Right-click on empty space in the collections list offers **New collection**.

## 1.13.7 (2026-12-12)
- The "Choose file" list works with the keyboard (arrows, Escape back to the button), closes when the page scrolls, and stays on screen on a phone. The favorite star is easier to tap.

## 1.13.6 (2026-12-12)
- The environment menu in the top bar has **New environment…**: it opens Environments with the name field ready.

## 1.13.5 (2026-12-12)
- The favorite star on a collection or folder row no longer jumps aside when you point at the row, and clicking it removes the favorite (with Undo).

## 1.13.4 (2026-12-12)
- Picking a variable from the `{{` list in a JSON body puts quotes around it when its value is text (`"{{name}}"`); numbers, true/false and names that are not set go in without quotes. Turn it off in Settings > Body editor.

## 1.13.3 (2026-12-12)
- A JSON body can use a variable without quotes for a number or true/false (`"count": {{count}}`): the editor no longer marks it as broken JSON, and Beautify keeps it.
- Typing `{{` in the body lists your environment and global variables first, before the built-in ones like `$guid`.

## 1.13.2 (2026-12-12)
- Paste a cURL command anywhere outside a text field and Import opens on its cURL tab with the command filled in.

## 1.13.1 (2026-12-12)
- The "Choose file" list of a form-data row shows in full instead of being hidden by the table.
- A focused Key field no longer draws its orange frame over the Text/File type list.

## 1.13.0 (2026-12-12)
- The Chrome Web Store extension, the offline extension file, the address check before Send and the request tab click fix are now in the main release (details under 1.12.1 to 1.12.4).

## 1.12.4 (2026-12-12)
- Clicking a request tab (Headers, Body, Script...) right after typing a URL with an undefined {{variable}} now works on the first click.
## 1.12.3 (2026-12-12)
- "Extension update available" appears only when the new version is really on the Chrome Web Store, not while it is still in review.
## 1.12.2 (2026-12-12)
- The extension's "Update available" button now opens its Chrome Web Store page (extension 1.5.2).
## 1.12.1 (2026-12-12)
- Install the reqSpace Transport extension from the Chrome Web Store with one click; it updates itself.
- No internet on the computer? The install dialog downloads the extension file (.crx) from your reqSpace server, with the steps to add it.
- The address bar warns before you send when the address is not valid: an undefined {{variable}} (shown in red, with where it is missing), a broken host or port, or a missing http://. Hover the warning to see the address as it will be sent.
- WebSocket, Socket.IO, SSE and Kafka connections check their own kind of address (ws://, http://, host:port brokers) the same way.
## 1.12.0 (2026-12-11)
- File variables, temporary files, the What's new card and the new right-click file menus are now in the main release (details under 1.11.53 and 1.11.54).

## 1.11.54 (2026-12-11)
- What's new: after an update a small card tells you so, and this list opens from it. You can open it any time from Settings > About (on a phone also from the top bar's "More actions" menu).
- Right-click in a text body: "Insert file…" and "Insert variable…" are now at the top of the menu, and the body toolbar has an "Insert file…" button. On a file written out as base64, or inside a {{variable}}, "Put a file here…" replaces the whole of it.
- Right-click a form-data file field or the binary body to choose or replace the file.
- A warning about a file variable set to "as is" now has "Switch to base64" right in it, with Undo.
- Saving a request that uses temporary files shows them all in one dialog: keep each one as a variable with its own name and place, or save the request without them.
- A .json or .yaml file dropped on the window opens Import only when it is a collection, an environment or an OpenAPI file. Any other file is offered as a file to use.
- Share links no longer show the name of a file attached to a request: the field reads "File · Not shared".

## 1.11.53 (2026-12-11)
- File variables: keep a file (up to 6 MB) as a variable in Globals or in an environment, and use it by name in a text body (as base64 or exactly as it is), in a form-data field, or as the binary body.
- Drop a file on the window to save it as a file variable, or send it once as a temporary file.
- A file you pick for a request can be saved as a file variable from the row that asks about it.
- Environment export can include the files; the command-line runner fills file variables in; share links list them as "Not shared".
- The environment picker in the top bar now reads "Using", and the sidebar tab is called "Environments".
