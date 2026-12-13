<p align="center">
  <img src="client/public/reqspace-logo.jpg" alt="reqSpace logo" width="120">
</p>

<h1 align="center">reqSpace</h1>

<p align="center">A self-hosted, open-source web API client: send HTTP, WebSocket, Socket.IO, SSE and Kafka requests, organize them in collections, and share them with your team.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: ISC" src="https://img.shields.io/badge/license-ISC-blue.svg"></a>
  <a href="https://hub.docker.com/r/itayp/reqspace"><img alt="Docker pulls" src="https://img.shields.io/docker/pulls/itayp/reqspace"></a>
  <a href="https://github.com/Itayp1/reqspace/releases/latest"><img alt="GitHub release" src="https://img.shields.io/github/v/release/Itayp1/reqspace"></a>
</p>

<p align="center">
  <a href="https://reqspace-docs.aidigitalservices.org">Documentation</a> ·
  <a href="https://reqspace-docs.aidigitalservices.org/desktop">Desktop download</a> ·
  <a href="https://hub.docker.com/r/itayp/reqspace">Docker Hub</a> ·
  <a href="https://github.com/Itayp1/reqspace/issues">Issues</a>
</p>

<p align="center"><strong>Try it now:</strong> open the <a href="https://reqspace.aidigitalservices.org">public instance</a> and sign in with Google, or sign in or create an account (the first Google sign-in creates an account).</p>

<p align="center">
  <img src="docs/store-assets/screenshot-1-send-request.png" alt="reqSpace: a collection, an environment variable in the URL and a JSON response" width="800">
</p>

reqSpace is a self-hosted, open-source alternative to Postman, Insomnia, Hoppscotch and Bruno: your collections, environments and history stay on a server you run. It runs in your browser (and as a desktop app for Windows and macOS), backed by a Node.js server that supports several databases and built-in authentication. You run the server with **either Docker or plain Node.js** (`npm run setup`, then `npm start`): see *Install the server* below.

## ✨ Features

- **🌐 Complete HTTP client:** GET, POST, PUT, DELETE, PATCH, OPTIONS and more, with full control over headers, query parameters and body (JSON, text, XML, form-data, x-www-form-urlencoded, GraphQL). Paste a JavaScript object (`{name: 'x', tags: ['a',]}`) into a raw JSON body and a **Convert object to JSON** button appears after Beautify: it quotes keys, re-quotes strings, drops trailing commas and comments, keeps `{{variables}}` and exact numbers, never runs the code, and is undone with one Ctrl/⌘+Z (also `Alt+Shift+J` or the editor's right-click menu, at any body size). Code snippets for cURL, JavaScript (fetch, axios), Python (requests, httpx), Go and C#.
- **📎 File attachments:** send a file as a form-data field, or as the whole body (**binary** body type; `Content-Type` comes from the file unless you set the header). A file of up to 1 MB is saved with the request, so it is there after a reload and for your teammates (up to 5 files per request, 200 MB per workspace, identical files stored once). A bigger file, or one over those limits, is still sent from the window where you chose it as a temporary file (`{{temp.name}}`), but is not saved: pick it again after a reload, or save it as a file variable. Saving a request that uses temporary files lists them in one dialog, where each can be kept as a file variable (its own name, Globals or an environment) or left as a name only. Files of 200 MB and more can be sent with the browser, the desktop app or the extension (version 1.4.0 or newer). History and Postman export carry the file name, not the content; a share link carries neither (the field shows as *File · Not shared*); workspace export and import carry saved files.
- **🗂️ File variables:** keep a file (up to 6 MB) as a variable in Globals or an environment and use it by name in any request: `{{contract}}` in a text body gives its base64 text or its content as is, and a form-data field or the binary body can send it as the file. A different file per environment switches with the environment. To put one into a text body, right-click in the body (*Insert file…* is first in the menu; on a file written out as base64 or inside a `{{variable}}` it reads *Put a file here…* and replaces it whole) or use the **Insert file…** button next to Beautify; right-clicking a form-data file field or the binary body opens the same list of files. Dropping a file on the window offers to keep it as a file variable or to use it once (a dropped `.json` / `.yaml` opens Import only when it is a collection, an environment or an OpenAPI document). Environment export can include the files; share links list them as *Not shared*; the command-line runner fills them in.
- **✨ What's new:** after an update a small card says so, once per user and browser, and opens the list of changes (the repo's `CHANGELOG.md`, built into the app). Open it any time from **Settings → About** (on a phone also from the top bar's *More actions* menu).
- **🔌 WebSocket, Socket.IO and SSE:** connection tabs for `ws`/`wss` sockets, Socket.IO (events, custom engine path) and Server-Sent Events.
- **📨 Kafka events:** consume a topic (group, partition, offset, commit on read) and produce messages to it (value, optional key and headers) from a connection tab. Kafka, and WebSockets that need custom headers or SSL settings, run in the desktop app because browsers cannot do them. SSE connections take custom headers and a Last-Event-ID; Kafka supports SASL, SSL/mTLS and listing topics and consumer groups. gRPC and MQTT are not supported.
- **📂 Collections & folders:** organize requests in collections and nested folders; auth can be set at collection and folder level and inherited. **Find and replace** and **Bulk edit** (editors and owners; viewers do not see them) change all the requests of a collection or folder, subfolders included: from its menu (**Find and replace…** / **Bulk edit…**), the icon in the URL bar, the **Bulk edit … in …** link on a request's tabs, or `Ctrl+K`. Find and replace searches URLs, query params, headers, auth, bodies and scripts (or one of them), with match case, whole word and regular expressions (`$1`), previews every match, and replaces one match, one request or all. Bulk edit adds, sets, removes or resets headers and query params, adds, sets or removes form-data and urlencoded fields, sets the auth type (Inherit, None, Bearer, Basic, API Key), and adds code to or clears the pre-request and test scripts. Only requests change: folder and collection settings are never searched or changed, and neither are names, descriptions, variables, saved responses or history. A confirmation comes first (except for **Replace** on a single match) and **there is no undo**. Apply is all or nothing and is refused if a request was saved since the preview; secret values are masked in the preview; open tabs with unsaved edits keep them and offer the new version; changed requests in a fork stop receiving updates from the source. Limits: 5,000 requests and 20,000 matches at a time.
- **🔄 Environments & variables:** multiple environments (Local, Staging, Prod) plus global, collection and personal variables, usable as `{{variables}}` in URLs, headers and bodies; secret variables are encrypted at rest. A right-click popover shows which scope a variable resolves from and which values it overrides, and dynamic variables are supported.
- **📜 Scripts & tests:** pre-request and test scripts with a Postman-compatible `pm` API (`pm.test`, `pm.expect`, `pm.sendRequest`, ...), run in a sandboxed Web Worker; request chaining with `setNextRequest`; a response visualizer tab.
- **▶️ Collection runner & load tester:** run a collection for 1 to 1000 iterations with an optional delay between requests, feed it a CSV or JSON data file, stop it at any time and export the results as an HTML report, JUnit XML or JSON (reports hold the URL as saved, with `{{variables}}`, and no headers, bodies or auth), and fire a request repeatedly with set concurrency.
- **📥 Import & export:** import Postman collections (v2.0 and v2.1), reqSpace's own collection format and Postman or reqSpace environments, OpenAPI 3 and Swagger 2 (JSON or YAML, as a file or pasted; security schemes become request auth and example bodies are generated), cURL commands, raw HTTP requests and WSDL (SOAP); export collections as Postman v2.1 (an editor's export from the app is a plain file that includes the secret values, so handle it like a password; a viewer's has none) and environments in Postman format. Not supported yet: importing Insomnia, HAR or Bruno files, and exporting OpenAPI. The Import dialog has the tabs **File**, **OpenAPI**, **cURL**, **Raw HTTP** and **WSDL (SOAP)**.
- **🧼 WSDL import (SOAP):** give a URL and the WSDL's linked XSD and WSDL imports are collected automatically (an import that cannot be loaded is listed, and you can add it as a file); for an uploaded or pasted WSDL, a missing-imports box lists the imports it needs and the files you add are matched by name, and imports from other hosts are fetched only after you allow it; for a URL, imports from hosts other than the WSDL's own are listed and fetched only after you allow them too (local and private network addresses are pointed out), and a host first reached through a fetched file is asked about again. Well-known schemas (SOAP encoding, `xml.xsd`, xmlmime, WS-Addressing, WS-Security, XML Signature, and the `s:schema` element of .NET DataSets) come from built-in copies when the WSDL does not include them, also for a relative import with the published file name (such as `xmldsig-core-schema.xsd`); a copy in the WSDL or its imports always wins. After the import, the schema is compiled once and the result says so if Validate will not be able to use it. It reads WSDL 1.1 with SOAP 1.1 and 1.2 ports, each request with the right envelope and `Content-Type` (SOAP 1.1: `text/xml` plus `SOAPAction`, `""` when the action is empty; SOAP 1.2: `application/soap+xml` with `action`). Ports with an HTTP binding are skipped and bindings with `use="encoded"` are noted in the result; WSDL 2.0 documents are rejected; a DOCTYPE is ignored, but a file that uses entities from it is rejected. XSD 1.1 constructs, missing WSDL parts and namespace-only imports that nothing provides are noted in the result. Overloaded operations each get their own request and schema. Sample bodies are cut at about 20 KB each and 2 MB per import (later requests get an empty Body, with a note). A WSDL and its imports are limited to 50 files and 4 MB, and the imported schemas are stored with the collection. Added files are matched by file name only, so if two different imports share a name (such as `v1/types.xsd` and `v2/types.xsd`), import from the WSDL URL instead.
- **✅ Validate against WSDL:** a request imported from a WSDL has a **Validate** button on its Body tab (also `Alt+Shift+Enter`, and *Validate against WSDL* in the collection tree menu). It checks, in your browser and without sending anything, that the body is well-formed XML, that the SOAP envelope is right, that the payload element is the operation's and that it matches the WSDL's XSD, including imported schemas. Problems are listed with line, expected and found, and underlined in the editor; unresolved `{{variables}}` and a wrong `SOAPAction` are warnings. Operations with `use="encoded"`, schemas the validator cannot compile (such as XSD 1.1), parts given by `type=` in a document-style operation and body elements no schema declares get an envelope check only (*Not checked*); an operation without input parts expects an empty Body. A DOCTYPE in the body is a warning (SOAP forbids it). The XML validator (libxml2 as WebAssembly, about 280 KB gzipped) is downloaded the first time you validate.
- **🧩 New SOAP request:** right-click a collection that has a stored WSDL (or one of its folders) and choose *New SOAP request…* (editors only). Pick one or more operations, grouped by service and port with the SOAP version, address, input/output elements, faults and `SOAPAction`; search narrows the list, and the arrow keys, Space and Enter work in it. Each new request gets the URL, headers and sample body the import makes and is linked to the WSDL; by default it goes into its port's folder (from a folder: into that folder), and a second request for the same operation is named like `GetQuote (2)`.
- **🔄 Refresh WSDL:** when the service changes, right-click the WSDL collection (or one of its service/port folders) and choose *Refresh WSDL…*, or use *Refresh WSDL…* on the collection settings' **WSDL** tab or the WSDL link on a request's Body tab (editors only; viewers see the source and *Last refreshed* as view only). Get the new WSDL from its URL (prefilled from the import; *Set URL* on the WSDL tab adds one for a file or pasted import), a file or pasted text; it is fetched from your machine like Import, never by the server. If nothing changed, only *Last refreshed* moves. Otherwise a review lists each operation as changed (with what changed, such as the `SOAPAction` or input element), added, removed or the same, a moved endpoint address (an operation whose service or port was only renamed, such as WCF `BasicHttpBinding_…` to `BasicHttpsBinding_…`, is matched and keeps its requests; overloads are matched by their input), and the linked requests: requests not edited since they were generated are updated automatically; for an edited one choose *Overwrite* (default; your values are kept in elements that still exist, also after a namespace or SOAP version change, with repeated elements and Header blocks such as `wsse:Security` carried over; the review lists values that have no place and says when a body is not well-formed XML so nothing can be kept; a saved response *Before WSDL refresh · <date>* is kept first, even past 50 saved responses), *Keep mine* or *Create new* (a copy named `<name> (updated)`). Options: create requests for new operations, move URLs still equal to the old address, and for requests of removed operations *Delete* (default, with a warning: they and their saved responses cannot be restored; a request that was edited or has scripts or saved responses is deleted only when you tick *Delete it anyway* on it, otherwise it is kept and marked *Not in WSDL*), keep them marked *Not in WSDL*, or move them to an *Obsolete* folder. Apply changes everything in one step; if anything fails, nothing is changed. A request whose operation is gone shows *Not in WSDL* in the tree and on its Body tab, and Validate says *Not checked · operation not in WSDL*. Other members see the changes live with a toast; an open tab with unsaved edits keeps them and offers to load the updated request. Name, scripts and auth are never changed, and changes to method, URL, any header (disabled ones too) and body count as edits.
- **✅ Validate the response:** a request imported from a WSDL also has a **Validate** button next to the response status (`Alt+Shift+R`). It checks the SOAP envelope and version, a `Content-Type` that does not fit the SOAP version (a warning), that the Body has the operation's output element and that it matches the XSD; a `soap:Fault` must have its 1.1 or 1.2 parts, and its detail is validated when it is a declared fault (*Valid fault*); an undeclared detail and a Fault with HTTP 2xx are warnings. A response that is not XML (an HTML error page, JSON, binary) is *Not checked*; a one-way operation expects an empty response. To check every response, turn on *Validate responses against the WSDL* in Global Settings, or per request in its Settings tab or with *Auto* in the results panel; then the check runs after each send without a toast. Lines point at the Pretty view when formatting kept every text value, otherwise at Raw.
- **🧪 Sample response:** with no response yet, *Show a sample response* (also in the request's tree menu) builds a response from the WSDL without sending anything: the output element with type-valid values (enumerations, dates, numbers), or a declared fault or a plain SOAP Fault with status 500, picked in the banner. The sample is marked *Sample*, checks itself against the WSDL, runs no scripts, is not saved in History, and closes back to what was shown before, or with the next send.
- **🔖 Save a response to the request:** **Save response** in the response bar (`Alt+Shift+S`, editors) saves the request as written and its response (status, headers, body up to 512 KB; a binary body keeps its headers only) with the request, with a name and an optional description; up to 50 per request. Auth values (OAuth passwords and secrets too), headers whose name holds token, key, secret, auth, signature, password or cookie, `user:password@` in the URL and password/token values written in the body (such as `wsse:Password`) are saved as `••••••` unless you tick *Include secret values* (they are then encrypted at rest when `CERT_ENCRYPTION_KEY` is set). The button then says *Response saved* until the next Send. The **Saved responses** tab next to Body (with a count; shown even before anything is sent) lists the responses saved with this request: click one to open it there read-only (status, when and by whom it was saved, the request as sent, and the response, which can be validated when the request is WSDL-linked) and *All saved* goes back; a row's ⋮ menu opens it, restores it into the request as unsaved changes (masked values keep the current ones), duplicates it as a new request, renames or deletes it. The download icon (*Download response*) saves the body to a file instead. Viewers can open saved responses; saved responses are removed with their request. The save dialog warns first when the body is over 512 KB (only the first 512 KB are kept) or binary (the body is not kept). Without *Include secret values*, the value of a secret variable written out in the URL, a header or the body is saved as `{{name}}`. Duplicate, Copy to workspace and Fork take the saved responses along (a viewer's fork gets their secrets masked). A share link lists them read-only under each request and publishes them as they were saved (the share and save dialogs say so), without secret values, credential headers or password/token values in the body, and without the resolved URL. Collection export writes them as Postman examples (`item.response[]`, valid against Postman's Collection v2.1.0 schema, with the preview language taken from the Content-Type), and importing a collection turns Postman examples back into saved responses (the first 50 per request); a body that was cut at 512 KB stays marked as cut. The *Header* auth type is exported as a Postman API key sent in a header.
- **⭐ Favorites:** star a request with *Favorite* next to its name in the request header, or use *Add to favorites* / *Remove from favorites* in the ⋮ menu of a request or collection. Favorite requests are listed in a collapsible **Favorite requests** section at the top of the Collections tab (click to open; the ⋮ menu has *Show in collection*). Favorite collections are not copied there: they move to the top of the Collections list, above a divider, and keep a filled star. They are personal, per user and workspace, so viewers can use them too; deleted or no longer reachable items drop out on their own. Collections pinned with the former *Pin to top* are favorites.
- **🔐 Request authentication:** Bearer (with a custom prefix), Basic, API key (in a header or the query string) and OAuth 2.0 per request, client TLS certificates (mutual TLS, per host or wildcard host, desktop app), an optional personal HTTP proxy (desktop app), a cookie manager and a request console. OAuth 2.0 here means an access token you paste: it is sent as `Authorization: Bearer <token>`, and reqSpace does not run the OAuth 2.0 token flow for you. NTLM is not supported. Per-request settings: follow redirects, verify SSL, timeout and encode URL.
- **🗂️ Shared workspaces:** every user gets a personal workspace and can create more for a team. A workspace holds its own collections and environments; invite people by email or with expiring invite links (1 hour or 1 day, optionally single-use) as viewer, editor or owner, mark a workspace public (read-only for every user), and follow its activity feed. Duplicate a workspace, copy collections, requests and environments between workspaces, or fork a shared collection (or a share link) into your personal workspace with automatic sync of upstream changes. A fork is marked with a fork icon; **Detach from source** in its menu makes it a regular collection, and so does reqSpace on its own (with a notice and an audit entry) when the source workspace or collection is deleted or you lose access to it: the fork and everything in it is kept. What each role can do is listed under *Workspace roles* below. An invite to an email address that has not joined yet is listed with a **Pending** badge and "Invited as <role>"; that person gets access the next time they sign in or open reqSpace. Presence shows who has a request open. Admins can export and import a workspace as JSON.
- **🔗 Sharing:** public share links for collections that expire after 1, 7 or 30 days, are protected by an access code by default (6 digits or your own 4 to 12 characters, shown once, stored only as a hash; 3 wrong codes lock the link for everyone until the creator unlocks it or issues a new code; a correct code resets the count), and can carry chosen variables: don't share any values, copy them from a workspace environment, or choose the values yourself. Secret variables are included only after you confirm, start unchecked and are sealed at rest. Values are frozen when the link is created while the collection stays live. A recipient fills in missing values in their own browser tab (kept in sessionStorage, never sent to the server) and requests run from their browser. The recipient can also edit a request (method, URL, params, headers, body, auth) and send the edited version: open it with the arrow on its card; the changes stay in that browser tab (sessionStorage, never sent to the server, gone when the tab closes), the card shows **Edited**, and **Reset to original** or **Reset all** brings the shared version back. A closed request card shows the request's headers and body. Edits survive a page reload in the same tab; if the creator changes a request after you edited it, the card offers **Keep my version** or **Use the new version**. **Fork to my workspace** copies the shared version, not your edits. Variables a recipient adds while editing are asked for when they send and kept for the tab. A secret supplied by the link is used but never shown. A link stops working when it expires, is revoked, or its creator loses editor access. The collection menu has one **Share…** entry that offers sharing with workspace people or a public link; the sidebar **Invite** button adds people to the workspace. A link can carry a note for the recipient and your name ("Shared by"), which you can hide. **Settings, My public links** and the share dialog's **Active links** tab list the links with their status, last-opened time, Copy, Unlock, New code and Revoke (the dialog links to the full list: **See all your public links**); creation, revoke, expiry, lock, unlock and new code are written to the audit log (`share.*`). Also: generated documentation per collection (**View Documentation** in the collection menu; secret values are masked until revealed) and request comments. The documentation window has **Download HTML**: one self-contained HTML file to email to people without reqSpace. It opens in any browser, works offline, and lists every request (method, URL, params, headers, auth type, body) with its saved responses as examples (status, headers, body and a table of the JSON fields with their types). Each request has **Try it**: send it from the browser and see the response, or **Copy as cURL** when the API does not allow calls from a web page (CORS) or cannot be reached. Pick an environment to fill in the values of the variables the requests use; secret values, credential headers, auth values, card numbers and secret-looking query and body values are left out (a removed value becomes a `{{name}}`), and the reader fills in what is missing in a Variables panel kept in their browser. The window warns when the chosen environment points to localhost. Any workspace member can download it. Editors also get **Share link…** there, which opens the share dialog for a live link instead of a file. A folder's menu has **View Documentation** too: the same window and file for just that folder and its subfolders.
- **🔑 Sign-in:** built-in local accounts, plus Google, GitHub, Microsoft (Entra ID) and any custom OAuth2/OIDC provider (Keycloak, Okta, Authentik, ...), configured in the admin UI without a restart.
- **🤖 Access tokens for agents:** a signed-in user who is not a super admin creates an access token in Global Settings → Access tokens (confirming with the current password; an account that signs in only through SSO must have signed in within the last 10 minutes) (expires after 1, 7 or 30 days, or never; the API also still accepts 90; creation is refused once the user has 20 active tokens; this is a check at creation, not a lock, so simultaneous requests can exceed it slightly). Send it as `Authorization: Bearer <token>` to the REST API and it acts as that user, with the permissions the user has at the time of each call. The value is shown once and only its SHA-256 is stored. Revoke it in the same tab; changing the password revokes that user's active tokens in a separate step right after the new password is saved (if that step fails the request errors and the tokens stay valid), signing out does not. A token cannot create or revoke tokens, sign out, change the password, or change the proxy, TLS and client certificate settings, and it never reads the stored proxy password. Access tokens do not apply to the desktop app's `--offline` mode, where every request is signed in as the local user and the header is ignored. Every endpoint the token can call is listed in the API docs: Swagger UI at `/api/docs/`, the OpenAPI 3.1 document at `/api/openapi.json` (sign-in or token required), generated from the routes and their request schemas, so it always matches the server. The API only reads and changes data (workspaces, collections, folders, requests, environments, history, ...); it never sends a saved request from the server: the agent sends it from its own machine, as the browser does.
  - **Agent skill, .env and regenerate:** the same tab (and the **AI agent skill** section of **Get app**; a guest sees a sign-in hint there) has **Download skill**, a zip with a `reqspace/` folder holding a Claude Code / Agent Skills `SKILL.md` for this server's REST API (this server's URL filled in, no secret; it covers collections, folders and requests including SOAP/WSDL and GraphQL, environments and file variables, scripts, Express-style middleware and script hosts, importing cURL, Postman and WSDL, find and replace, saved responses, history, the recycle bin, share links, and running requests with curl or `reqspace run`) and a `.env.example`. Right after a token is created, besides Copy, **Download reqspace.env** saves `REQSPACE_URL` (the server URL, as in SKILL.md: `PUBLIC_URL` when set) and `REQSPACE_TOKEN` as `reqspace.env` (browsers rename files that start with a dot); put it in the skill's folder (the skill reads `.env` or `reqspace.env`) and keep it out of git. The file is made in the browser and cannot be downloaded again. **Regenerate** on a token row (same password / recent sign-in check) creates a new token with the same name and revokes the old one in one step (`POST /api/auth/access-tokens/:id/rotate`, audit `auth.access_token.rotate`); the new value is shown once. A token that never expires still stops working when it is revoked or the password changes.
- **👥 Roles & admin dashboard:** role-based access control, user management, SMTP, rate limits and security settings, an error log, and an encrypted full-system backup and restore.
- **📜 History & audit log:** every request is kept in your personal, searchable history, grouped by day (Today, Yesterday, then the date); each row shows the method and path, a status chip, the host and how long ago it was sent. Changes are audited: workspace and member changes, and adding, editing, renaming, moving and deleting collections, folders and requests (imports and forks as one summary event). Request sends are not audited. Each workspace shows its changes in Workspace settings → Activity. Audit entries are kept for `AUDIT_RETENTION_DAYS` days (default 365; `0` keeps them forever).
- **🗂️ Request tabs:** move a tab by dragging it (the strip scrolls at its edges), with `Alt+Shift+PageUp/PageDown` (rebindable) or the tab menu's *Move Left/Right/to Start/to End*; tabs are keyboard reachable (←/→, Home/End, Enter, Delete). The tab list button next to **+** shows the count and every open tab with a filter. At most 20 tabs are open (Global Settings › General › *Maximum open tabs*, 5-50); opening one more asks which tabs to close, pre-selecting the least recently used saved ones, and never closes unsaved tabs you did not tick.
- **⌨️ Productivity:** request tabs (duplicate, reorder, close others), global search across collections, folders, requests and URLs (`Ctrl+K`), remappable shortcuts for search, save and send, bulk editing of a request's headers and parameters as text, JSON path and XPath filtering of responses, and a light and dark theme.
- **⚡ Live sync:** changes made by one user appear in other open clients in real time (Socket.IO, with an optional Redis adapter for several replicas). With the Redis adapter, permission changes (a role change, removing a member, revoking a super admin) take effect on every replica at once; without it another replica can take up to 30 seconds. Saving never warns about a newer version that you saved yourself from this browser (another tab or window of it) or this desktop app; a version saved by another user, or by you from another browser, device or the desktop app, keeps your unsaved edits, marks the tab with a warning and asks before overwriting it. The same applies to requests, environments and Globals.
- **📦 Multi-database:** SQLite, PostgreSQL, MySQL and SQL Server (`mssql`).
- **🖥️ Desktop app & browser extension:** a desktop app for Windows and macOS with an offline single-user mode, and a transport browser extension (Chromium browsers) that lets the web app send requests without CORS limits.
- **🐳 Docker ready:** a multi-stage image published on Docker Hub as `itayp/reqspace`.

## 📖 Using reqSpace

### Variables

Scopes, narrowest wins: variables set by a script for the current run (`pm.variables`), then iteration data from a runner data file, then personal (profile) variables, then the active environment, then collection variables, then globals (Postman's order; personal variables are your own overrides). A value can hold other variables (`Urlpop` = `https://{{gateway}}/endpoint`): they are resolved too, up to 10 levels deep, with the same scope order; a cycle (`a` = `{{b}}`, `b` = `{{a}}`) is left unresolved and reported in a warning and the Console, an undefined variable inside a value is listed in **Missing Variables**, and hovering such a variable shows what it resolves to, or the cycle or the undefined name. When you press Send, reqSpace checks for variables that do not resolve and lists them in a **Missing Variables** dialog. If the missing variables are defined in an environment that is not active, the dialog shows one main button, **Use <environment> and send**, which activates that environment and sends the request. Under it, **Or create these variables yourself** opens a form where you give each variable a value and a scope (**Create & Run**); **Run Anyway** sends the request as it is. The address bar checks the address as you type, after resolving its variables: an undefined variable is shown in red and named under the bar ("`{{apiHost}}` is not defined in Dev or Global."), a broken host or port is underlined ("This is not a valid address: …"), and a missing `http://` gets a hint that it will be sent as `http://…`; hover the line to see the address as it will be sent. Send still works. Connection tabs check their own kind of address the same way: `ws://` or `wss://` for WebSocket, `http(s)://` or `ws(s)://` for Socket.IO, `http(s)://` for SSE, and `host:port` brokers (comma or space separated, `kafka://` optional) for Kafka. The editor hints variable names as you type.

Viewers can create, edit and delete their own **Profile Variables** (the **Profile Variables** entry in the environments sidebar). They are stored on the server per user and apply in every workspace. When a request uses an undefined `{{variable}}`, a viewer's **Missing Variables** dialog saves the value to their Profile Variables (Personal scope) and sends the request. Shared environments, collection variables and globals are read-only for viewers.

The active environment is chosen in the **Using** picker in the top bar, which is headed **Send requests with**, has a search box, shows how many variables each environment has and ends with **Edit environments…**. On a phone the picker opens as a bottom sheet, like the other dialogs. A new environment becomes the active one when no environment is active. In the environment and Globals editors, **Persist all** (editors and owners only) copies every current value into its initial value after a confirmation; save the environment to keep the change.

The top row of the sidebar is the logo and the workspace switcher; **New workspace…** and **Join with Invite Link…** are at the bottom of the switcher's menu. When no request is open, the main area shows a home screen with the workspace name and its number of collections, **Create a Request** and **Import** buttons, your recent requests and the keyboard shortcuts for Send, Save and Search. An open request shows its collection and folder path above its name. The request and the response share the height half and half; drag the bar between them to resize it (the size is remembered in this browser) and double-click the bar to go back to half and half.

Dynamic variables (written `{{$name}}`): `$guid` and `$randomUUID` (a UUID), `$timestamp` (Unix seconds), `$isoTimestamp`, `$randomInt` (0 to 999), `$randomBoolean`, `$randomFirstName`, `$randomLastName`, `$randomEmail`, `$randomColor` (a hex color) and `$randomWord`.

### Scripts

Pre-request and test scripts run in a Web Worker. The `pm` object has: `pm.environment`, `pm.globals`, `pm.collectionVariables`, `pm.variables` and `pm.iterationData` for variables; `pm.request` (editable in a pre-request script) and `pm.response` (`code`, headers, cookies, `to`); `pm.test` (with `.skip`) and `pm.expect` (chai); `pm.sendRequest`, `pm.visualizer.set` and `pm.require`. Outside `pm`: `reqSpace.setNextRequest` and `console.log`, `console.warn`, `console.error`. `require` supports lodash, uuid, crypto-js, chai and ajv. For XML and SOAP: `xml2Json(pm.response.text())` gives the same shape as in Postman (attributes in `$`, text next to attributes in `_`, repeated elements as an array, prefixes kept in the names), and `xpath(pm.response.text(), '//ns:Item/ns:Name')` runs XPath 1.0, returning an array of text values for matched nodes, or a number, string or boolean for functions such as `count()`. The document's own prefixes work as they are, default namespaces are `ns`, `ns2`, ..., and a third argument (`{ s: 'http://example.com/shop' }`) adds your own. The response filter above the body takes the same XPath for XML responses; its **?** button lists the namespaces. A script that runs for more than 10 seconds is stopped (waiting for a `pm.sendRequest` response does not count), every script ends within 60 seconds in all, each request a script sends waits at most 30 seconds, and **Cancel** stops it at once. Scripts can only call hosts on the workspace's **Script hosts** list (workspace settings; every workspace starts with the hosts its requests already use): for any other host a dialog asks you to **Block**, **Allow once** or **Always allow in this workspace** (editors and owners; viewers can only block, a guest can only allow once), it blocks by itself after 60 seconds, and the Collection Runner blocks such a host instead of asking. The desktop app and the command line also refuse a redirect to a host outside the list (the browser cannot check redirects). A script cannot send requests to link-local or cloud metadata addresses (such as `169.254.169.254`); the desktop app checks this again after the address is looked up and on every redirect. What a script sets, unsets or clears in the environment or globals changes them in the app only: saving the environment keeps the stored values, unless you edited that variable yourself (a variable a script removes shows as disabled), and a test script does not see the sent Cookie header. Chaining a login token: in the login request's test script call `pm.environment.set("token", pm.response.json().token)`, then use `{{token}}` in later requests. Scripts can also be written as Express-style middleware: `use((req, res, next) => { ... })`. `req` has `method`, `url`, `path`, `hostname`, `query`, `headers` (lower-case names), `body` (parsed JSON when it is JSON), `params` and `get(name)`; in a pre-request script, changes to `req.method`, `req.url`, `req.query`, `req.headers` and `req.body` are what gets sent. In a test script, `res` has `statusCode`, `statusMessage`, `headers`, `body`, `text`, `responseTime`, `get(name)` and `json()`; `res.locals` is shared along the chain. Collection, folder and request scripts are joined in that order, so their middleware runs in that order, each one only after the one before calls `next()`; `next(err)` fails the script, and a middleware that does not call `next()` ends the chain. A middleware may be `async`, or call `next()` later from `pm.sendRequest` or `setTimeout`. Scripts can also send requests with `axios` (or `require('axios')`) and `fetch`: reqSpace sends them the same way as `pm.sendRequest` (never with the browser's cookies, at most 10 per script), only to absolute `http(s)` URLs and never to reqSpace itself. `await` works inside an `async` middleware or an `(async () => { ... })()` block.

### How requests are sent

A request is sent by the desktop app when you use it, otherwise by the browser extension when it is installed, otherwise by the browser's own `fetch` (CORS applies). Large responses in the desktop app are held back and you choose Save or Discard.

- **Encode URL** is on by default: characters a URL cannot carry (spaces, quotes, non-ASCII, a lone `%`) are percent-encoded and existing `%XX` stay as they are. Turn it off for everything in Global Settings → General → *Encode URL automatically*, or per request in its settings.
- **Redirects:** when the desktop app follows a redirect to another host (or port), it drops `Authorization`, `Cookie`, `Proxy-Authorization` and the client certificate chosen for the first host.
- **Client certificates (mTLS):** add them in the desktop app under Global Settings → General → *Client Certificates (mTLS)*; a browser, with or without the extension, cannot attach one.

### Browser extension

The transport extension works in Chromium browsers (Chrome, Edge, Brave; Manifest V3) and lets the web app send requests without CORS limits, only to origins on its allowlist. Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/reqspace-transport/lbhpofcchokchlobkkelghoehgdpcmhh): click **Get app** in the top bar, or **How to install** on the banner that appears after a request was really blocked by CORS (there is no banner before that), then **Add from Chrome Web Store**. Store installs update themselves. For a computer without internet, the same dialog has **No internet access on this computer?**: it downloads the store's own `.crx` from your reqSpace server (`https://<your-server>/extension/reqspace-transport.crx`, fetched from the store at every build, or once on first request when the build had no internet); open `chrome://extensions`, turn on Developer mode and drag the file onto the page. After installing, click the extension's icon on the reqSpace tab and press **Allow this site**. Limits: it cannot skip SSL certificate checks (*Verify SSL* off needs the desktop app) and cannot attach client certificates. The request timeout and *Follow redirects: off* need extension 1.5.0 or newer; a redirect that is not followed shows its status and headers, but no body. The app checks `/extension/version.json` for updates; it reports the version inside the store's `.crx` (refreshed daily), so an update shows only once the store has it.

### Workspace roles

Open **Share** next to the workspace name to invite people and see the members (**Share with people**); a collection's menu has **Public view link** for a read-only link that needs no sign-in. In the dialog, type an email address (suggestions show only people you already share a workspace with), pick a role and click **Invite**. The role picker describes each role: Viewer (send requests and comment), Editor (change requests, collections and environments), Owner (manage members and workspace settings). A member has one role for the whole workspace; to share only one collection, copy it to a separate workspace and invite people there.

| Action | Viewer | Editor | Owner |
|---|---|---|---|
| Open collections, folders, requests and environments; send requests; own history | Yes | Yes | Yes |
| See the values of secret variables | No | Yes | Yes |
| Comment on a request, delete your own comment | Yes | Yes | Yes |
| Delete other people's comments | No | Yes | Yes |
| Export a collection, see the Activity tab, leave the workspace | Yes | Yes | Yes |
| Fork a collection into your personal workspace | Yes | Yes | Yes |
| Create, edit, move and delete collections, folders and requests; import; find and replace and bulk edit | No | Yes | Yes |
| Create, edit and delete environments and global variables | No | Yes | Yes |
| Create a public view link (revoke: the link's creator or an owner) | No | Yes | Yes |
| Invite and remove members, change roles, create invite links | No | No | Yes |
| Rename, make public, duplicate or delete the workspace | No | No | Yes |

A workspace always keeps at least one owner. In a public workspace every signed-in user who is not a member acts as a viewer. A super admin can do everything in every workspace; their workspace switcher lists only the workspaces they are a member of, and every other workspace is opened from Admin → Workspaces with **Open**. A personal workspace cannot be deleted.

A viewer's collection export, and an API export without `?includeSecrets=true`, carries no secrets: auth values read `STRIPPED` (and import as empty), secret variables, credential headers, secret query and form fields, passwords in URLs and bodies are blank, and secrets in saved responses are masked; `{{variable}}` references stay. Collection export and import keep the request settings (follow redirects, verify SSL, timeout, encode URL, response validation, connection settings), the raw body language and the path variables. A collection file also carries the imported WSDL documents its requests link to (each once, masked like the rest in an export without secrets), so Validate, sample responses and Refresh WSDL work after importing it anywhere; Postman ignores this extra data. On import each document is checked again (at most 20 documents of 50 files, 5 MB per file); one that cannot be read is skipped with a warning and its requests come in without the link. The collection import API accepts files up to 50 MB (or `MAX_BODY_SIZE`, if that is larger).

### Recycle bin

Deleted collections, folders and requests go to the workspace's recycle bin: the trash icon in the sidebar, next to **Workspace settings**. A folder or collection comes back with everything inside, including saved responses and attached files. The last 100 deletions per workspace are kept, with no time limit. Everyone in the workspace sees them; editors restore (not in a collection where their role is viewer), and owners delete permanently or empty the bin.

- If the folder an item was in is gone, it is restored at the collection root. If its collection is deleted too, restore the collection first.
- Public share links and fork links are not restored.
- Items removed by a WSDL refresh or an overwriting import do not go to the bin.
- The bin is not part of a system backup or export, and a system import in replace mode empties it.
- Attached files of deleted items still count against the workspace file quota.
- After rotating `CERT_ENCRYPTION_KEY`, keep `CERT_ENCRYPTION_KEY_PREVIOUS` set while older items are in the bin: **Encrypt stored secrets now** does not rewrite them.

### Admin dashboard

Super admins open the Admin Dashboard with tabs for Users, Workspaces, Logs, Errors, Settings and Server. It opens from **Admin** in the sidebar footer.

- **Users:** add a user, promote or revoke admin, suspend, delete (with a preview of what is removed) and force a password change.
- **Workspaces and Logs:** every workspace on the server, with its owner, members, number of collections and requests and an approximate storage size; **Open** switches the app to a workspace (also one the super admin is not a member of) and **Manage Permissions** edits its members. Manage Permissions has a type-ahead for people: a registered user is added at once, and an address with no account gets a pending invite. The Workspaces list shows **Team** workspaces by default, with **Personal** and **All** as the other filters, a search by name or owner and **Load more** paging. Logs is the audit log of system-wide changes.
- **Errors:** the error log groups repeated errors by fingerprint and purges entries after 30 days.
- **Settings:** OAuth providers (each can use its own outbound proxy for the sign-in calls), SMTP with a Test button, email sign-up and allowed email domains, session length (token lifetime in days and the refresh window), disabling super-admin password login, history limits, and the Server & Security card. The admin proxy setting is stored server-side and does not route the requests you send from the app.
- **Email sign-up:** with SMTP enabled, people can register with their email address and receive a sign-up link. The link uses `PUBLIC_URL`; allowed email domains restrict who may register (empty means any domain).
- **Super-admin password login:** it can be turned off in Settings (use OAuth instead). The recovery command (see below) turns it back on if OAuth or the database is broken.
- **Guest mode:** an admin setting (Admin > Settings, on by default). Visitors of the web app start working at once without an account; their work stays in their own browser until they sign up or sign in, and then they can move it into their account. Turn it off to require sign-in. The desktop app has its own start screen and ignores it.
- **History limits:** maximum request body size (KB), total per user (MB), total per workspace (MB), maximum number of records and retention in days (0 or empty means no limit). Personal history is searchable and an entry can be saved to a collection.
- **Server tab:** a masked view of the server environment, Stored secrets (see key rotation below), and a Redis test. Redis host, port, TLS and database can also be set in Settings (`REDIS_URL` wins over them). Rate limits run in memory until Redis is configured and switch to it as soon as it is saved, with no restart; if Redis fails they fall back to memory. The live-sync adapter picks up Redis at the next restart.
- **Backup:** an encrypted full-system export and import (saved responses, attached files, imported WSDL files and the requests' links to them included, streamed so large installations do not load the whole backup into memory; backups from older versions still restore) with a preview, and per-workspace export and import (with saved responses, their files and imported WSDL files). A workspace export without secrets is plain JSON: secret variables, auth values, credential headers, secret query and form fields and passwords in URLs and bodies are blank, and secrets in saved responses are masked (text typed into scripts or descriptions, and attached files, are not checked). An export with secrets asks for a password (min 8 characters) and the whole file is encrypted like a system backup (`.rqsw`); importing it asks for the password and checks the file before anything is stored. Older plain export files still import. By API: `GET /api/admin/export/<workspaceId>` (no secrets), `POST` the same path with `{"password": "..."}` (encrypted; `?includeSecrets=true` is no longer accepted), and import an encrypted file with the base64 password in the `x-transfer-password` header. An import upload may take up to 6 hours (other requests are cut after 5 minutes; a reverse proxy in front of the server has its own limits). Both imports stream the file (to the server's temp folder, which needs that much free space) and accept up to `SYSTEM_IMPORT_MAX_SIZE` (default 4gb). A merge import that conflicts with what is here (an account with the same email, or items with the same id) asks you to choose: keep what is here, or overwrite with the backup (passwords, roles and items; overwritten accounts are signed out). Replace mode replaces every account and password.

### Environment variables beyond the basics

| Variable | Default | Purpose |
|---|---|---|
| `PUBLIC_URL` | unset | Public base URL of the server; required for email sign-up links (email sign-up is refused while unset) |
| `AUDIT_RETENTION_DAYS` | `365` | Days the audit log keeps entries; older ones are deleted daily; `0` keeps everything |
| `USER_DIRECTORY_GLOBAL` | `false` | `true` lets everyone search every user; by default people only find users they share a workspace with |
| `SYSTEM_IMPORT_MAX_SIZE` | `4gb` | Largest system backup or workspace export file that can be imported |
| `FILES_MAX_FILE_KB` | `1024` | Largest attached file that is saved with a request (KB); bigger files are sent but not saved |
| `FILES_MAX_VARIABLE_KB` | `6144` | Largest file a file variable can hold (KB). On MySQL / MariaDB it is lowered to what `max_allowed_packet` can carry: set that to 64 MB or more |
| `FILES_MAX_WORKSPACE_MB` | `200` | Saved attached files per workspace (MB) |
| `CERT_ENCRYPTION_KEY_PREVIOUS` | unset | Old encryption keys (comma separated) while rotating `CERT_ENCRYPTION_KEY` |

### API and health check

`GET /api/health` returns `{"status":"ok","dbType":"sqlite","uptime":12.3,"timestamp":"..."}` (the database type is the one in use) and is meant for health checks. With an access token (see *Access tokens for agents* above): `curl -H "Authorization: Bearer $TOKEN" https://your-server/api/workspaces`.

### Not supported (yet)

Importing Insomnia, HAR and Bruno files, exporting OpenAPI, gRPC and MQTT connections, and NTLM authentication. The browser extension supports Chromium browsers only.

## ⌨️ Command-line runner

`reqspace run` runs a collection without the browser, for CI. It uses the same code as the app for variables, authentication, scripts (the `pm` API) and reports. Scripts can only call hosts you name with `--allow-host <host>` (repeatable; `host`, `host:port` or `*.domain`); a request to any other host fails.

### Get it

With Docker (the image holds the command; use the tag of your server version):

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work itayp/reqspace:VERSION \
  reqspace run collection.json -e environment.json --reporter junit --out results.xml
```

From the repository (Node 22 or newer):

```bash
cd client && pnpm install && pnpm run build:cli && cd ..
node client/dist-cli/reqspace.mjs run collection.json -e environment.json --reporter junit --out results.xml
```

`client/dist-cli/` holds three files that need only Node; copy them together.

### Use it

Export the collection (collection menu > Export) and the environment (environment tab > Export), or read them from a server with an [access token](#api-and-health-check):

```bash
reqspace run collection.json -e environment.json
REQSPACE_TOKEN=... reqspace run --server https://reqspace.example.com --collection "Payments" --workspace "Team" -e Staging
```

| Flag | Meaning |
|---|---|
| `-e`, `--environment <file>` | Environment file. With `--server`, also the name or id of an environment on the server. |
| `-g`, `--globals <file>` | Globals file (same format as an environment file). |
| `--env-var name=value` | Set an environment variable; repeatable. Use it to pass CI secrets. |
| `-d`, `--data <file>` | Iteration data, `.json` (array of objects) or `.csv`. |
| `-n`, `--iterations <n>` | 1-1000. Default: the number of data rows, otherwise 1. |
| `--delay <ms>` | Pause between requests. |
| `--timeout <ms>` | Time limit per request. Default: none. |
| `-k`, `--insecure` | Do not verify TLS certificates (they are verified by default). |
| `-r`, `--reporter <kind>` | `junit`, `html` or `json`; repeatable. |
| `-o`, `--out <file>` | Report file, one per `--reporter`, in the same order. |
| `--server <url>`, `--collection <name\|id>`, `--workspace <name\|id>` | Read the collection from a server. `--workspace` is needed only when the name is in several workspaces. |
| `--token <token>` | Access token. Prefer the `REQSPACE_TOKEN` environment variable: arguments show in process lists and logs. |

File variables are filled in too: with `--server` their files are read from the server, and with an environment file they come from an export made with **Include files**. A temporary file (`{{temp.name}}`) exists only in the app window that added it, so a request that uses one fails with a message that says so.

Exit code: `0` every request passed, `1` a request or one of its tests failed, `2` the run could not start (bad arguments, unreadable file, server or token problem, empty collection).

GitHub Actions:

```yaml
      - name: API tests
        run: |
          docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work -e API_KEY itayp/reqspace:VERSION \
            sh -c 'reqspace run tests/collection.json -e tests/environment.json --env-var apiKey="$API_KEY" -r junit -o results.xml'
        env:
          API_KEY: ${{ secrets.API_KEY }}
```

### Differences from the app

- Requests run folder by folder in the order of the collection file (folders first), which can differ from an order you arranged by dragging between folders and requests.
- No files: a request with a file field or a binary body fails. No cookie jar, client certificates or proxy.
- Variables a script sets last for the run only; nothing is written back to the files or the server.
- With `--server`, a token of a viewer gets the collection without its secrets.

### Running scripts you did not write

Each script runs in a separate Node process with an empty environment, under Node's permission model (it cannot read your files, write files, or start processes), inside a `vm` context without `process` or `require`. A body that names a local file is refused. This limits what a script can do; it is not a hardened sandbox:

- `vm` alone is not a security boundary. A script that escapes it is still held by the process limits above, but it runs as the same user and can signal other processes, including the runner.
- On Node 22 and 24 the permission model does not restrict the network.
- Requests and `pm.sendRequest` reach whatever the CI machine can reach, with the variables of the run, including secrets.

Run collections you do not trust in a throwaway container without secrets.

## 🛠️ Tech Stack

- **Frontend:** React, TypeScript, TailwindCSS, Zustand (State Management), Vite/Rolldown
- **Backend:** Node.js, Express, TypeScript, Sequelize (SQL)
- **Containerization:** Docker, GitHub Actions
- **Desktop:** Electron (Windows and macOS)

## 🚀 Install the server: Docker or Node.js

The server runs **either in Docker or as a plain Node.js process**. Pick one; both serve the API and the web app on port 3005, and both need the same two secrets.

| | Path A: Docker | Path B: Node.js (no Docker) |
|---|---|---|
| You need | Docker | Node.js 22 LTS (what the Docker image uses), git, pnpm (`corepack enable`) |
| Start | `docker run` with an env file | `npm run setup`, then `npm start` |
| Secrets | `reqspace.env` (`--env-file`) | `server/.env` or the process environment |
| Database file (SQLite) | `/data/reqspace.sqlite` on the `reqspace-data` volume | `DB_STORAGE_PATH`, or the per-OS default below |
| Keep it running | `--restart unless-stopped` | `pm2 start dist/index.js --name reqspace --cwd server` |
| Update | pull a newer tag, recreate the container | `git pull && npm run setup`, restart |

**Two secrets are required in both paths:** `JWT_SECRET` and `CERT_ENCRYPTION_KEY` (each `openssl rand -hex 32`). The server never creates them. Without `JWT_SECRET` the API answers 503, and `CERT_ENCRYPTION_KEY` encrypts the credentials stored in Settings.

### Path A: Docker

Tags are exact versions (there is no `latest` tag). Pick one from the [Tags tab on Docker Hub](https://hub.docker.com/r/itayp/reqspace/tags) and use it in place of `<version>`.

```bash
cat > reqspace.env <<EOF
JWT_SECRET=$(openssl rand -hex 32)
CERT_ENCRYPTION_KEY=$(openssl rand -hex 32)
DB_STORAGE_PATH=/data/reqspace.sqlite
EOF

docker run -d --name reqspace \
  -p 3005:3005 \
  --env-file reqspace.env \
  -v reqspace-data:/data \
  --restart unless-stopped \
  itayp/reqspace:<version>

curl http://localhost:3005/api/health    # {"status":"ok",...}
```

Open http://localhost:3005 and create the admin account on the first screen. Keep `reqspace.env`.

The container runs as the user `node`. A named volume works as is; for a host folder on Linux (`-v ./data:/data`) run `mkdir data && sudo chown 1000:1000 data` first, otherwise SQLite fails with EACCES.

For PostgreSQL or MySQL, set `DB_CONNECTION_STRING` in `reqspace.env` instead of `DB_STORAGE_PATH`, for example `DB_CONNECTION_STRING=postgres://reqspace:change-me@reqspace-db:5432/reqspace`. All settings: https://reqspace-docs.aidigitalservices.org/configuration

### Path B: Node.js (no Docker)

```bash
git clone https://github.com/Itayp1/reqspace.git && cd reqspace
npm run setup    # pnpm install + build, server and client (the server serves client/dist)
cat > server/.env <<EOF
JWT_SECRET=$(openssl rand -hex 32)
CERT_ENCRYPTION_KEY=$(openssl rand -hex 32)
DB_STORAGE_PATH=$PWD/data/reqspace.sqlite
EOF
npm start        # http://localhost:3005 (set PORT to change it)
curl http://localhost:3005/api/health
```

Open http://localhost:3005 and create the admin account on the first screen. `npm start` runs from `server/`, so it reads `server/.env`; variables already in the process environment (shell, pm2, systemd) win over the file. The file is optional if you set the variables another way. `npm run setup` may print two harmless warnings about the `.npmrc` keys `node-linker` and `minimum-release-age`. A C/C++ toolchain is needed only if `sqlite3` has no prebuilt binary for your platform.

Without `DB_STORAGE_PATH`, the SQLite file is created silently at `%APPDATA%\reqspace\data.sqlite` (Windows), `~/Library/Application Support/reqspace/data.sqlite` (macOS) or `~/.config/reqspace/data.sqlite` (Linux). Do not copy `server/.env.example` unchanged: its `DB_STORAGE_PATH=/data/...` is meant for Docker. SQLite runs in WAL mode, so two more files, `<database file>-wal` and `<database file>-shm`, sit next to the database file while the server runs (in Docker they are in the same volume). They are part of the database.

To keep it running under pm2: `pm2 start dist/index.js --name reqspace --cwd server` from the repository root. To update: `git pull && npm run setup`, then restart. The Electron desktop app is `npm run start:desktop`.

### Public URL and email sign-up

`PUBLIC_URL` is the public base URL of the server (for example `https://reqspace.example.com`). It is required for the links in sign-up emails: while it is unset, email sign-up (SMTP) is refused. Set it in `reqspace.env` or `server/.env` like the other variables.

### Open it from another machine

Open the server by its address from another machine (`http://<server-ip>:3005`) and it works over plain HTTP, which is fine on a LAN or for testing. For production put it behind HTTPS (a reverse proxy such as Caddy, nginx or Traefik) and set **Admin → Settings → Server & Security → Trust proxy** to `1`. Complete the first-run setup before exposing the server.

### Upgrading

1. **Back up first.** Copy the SQLite file, together with its `-wal` and `-shm` files if they are there, while the server is stopped (a copy of the one file from a running server can miss recent changes), or dump PostgreSQL/MySQL, or make a full-system export in Admin → Settings. Keep `JWT_SECRET` and `CERT_ENCRYPTION_KEY` with the backup.
2. **Start the new version.** Docker: pull the newer tag and recreate the container with the same env file and volume. Node.js: `git pull && npm run setup`, then restart.
3. **The database upgrades itself at startup.** The server runs the pending migrations before it accepts requests and logs `DB migrations up to date`. There is no separate migration command. For example, an older database that kept workspace members inside the `workspaces` table is moved to the `workspace_members` table on the first start of a newer version.

Migrations only go forward: after an upgrade the database cannot be opened by the older version, so going back means restoring the backup. Full-system export files keep their format, and a file made by an older version still imports.

**Several replicas (Kubernetes, pm2 cluster):** the migrations take a lock in the database, so only one replica runs them and the others wait. Old and new replicas share the database during a rolling update, and an old replica can fail once the new one has changed the schema. For a release that changes the schema, stop the old replicas first (scale to zero or use the `Recreate` strategy), then start the new version.

### Kubernetes

The `k8s/` folder holds manifests: a Deployment (2 replicas, non-root user 1000), a Service (port 80 to 3005), an Ingress with cookie affinity, a HorizontalPodAutoscaler (2 to 10 pods at 70% CPU), a Redis Deployment and Service, a ConfigMap (`NODE_ENV`, `PORT`, and `REDIS_URL` pointing at the bundled Redis) and an empty Secret. Build your own image and set its name in `deployment.yaml` (it uses `reqspace-web:latest`). Supply `JWT_SECRET` and `CERT_ENCRYPTION_KEY` yourself, for example `kubectl create secret generic reqspace-web-secret --from-literal=JWT_SECRET="$(openssl rand -hex 32)" --from-literal=CERT_ENCRYPTION_KEY="$(openssl rand -hex 32)"`; every replica needs the same values. With more than one replica use PostgreSQL or MySQL (`DB_CONNECTION_STRING`), not SQLite, and set `REDIS_URL` so rate limits and live sync are shared and permission changes reach every pod at once (without Redis another pod can take up to 30 seconds). Behind the Ingress set Trust proxy to `1` in Admin → Settings. `GET /api/health` returns the database status and is the endpoint to use for liveness and readiness probes.

Keep `JWT_SECRET` and `CERT_ENCRYPTION_KEY` safe: a lost `CERT_ENCRYPTION_KEY` makes the sealed credentials unreadable, and a changed `JWT_SECRET` signs everyone out.

## 💻 Local Development

If you want to contribute or run the project locally:

### Prerequisites
- Node.js 22 LTS (the version the Docker image uses)
- A supported database (or just use the default SQLite!)

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/Itayp1/reqspace.git
   cd reqspace
   ```

2. **Install Dependencies:**
   ```bash
   # Install Server dependencies
   cd server
   pnpm install

   # Install Client dependencies
   cd ../client
   pnpm install
   ```

3. **Configure Environment Variables:**
   Copy the example environment file in the server directory:
   ```bash
   cd server
   cp .env.example .env
   ```
   Then set `DB_STORAGE_PATH` to a writable path (the example value `/data/...` is meant for Docker), or remove that line to use the per-OS default SQLite location.

4. **Run the Application (Development Mode):**
   ```bash
   # In one terminal window (Start Server)
   cd server
   pnpm run dev

   # In another terminal window (Start Client)
   cd client
   pnpm run dev
   ```


## 📦 Build & Deploy

### Without Docker (git clone + npm)

See *Install the server: Docker or Node.js*, Path B, above.

### Build the Docker image yourself

```bash
docker build -t reqspace .
```

Builds client and server inside the image (see the `Dockerfile`). The build argument `APP_VERSION` sets the version shown in the client.

### PM2 (maintainers' local deployment)

The project runs under **PM2** via `ecosystem.config.js`, which executes `deploy.js`: it builds the client and the
server (TypeScript) and serves everything on port 3005. PM2 watches for changes, so a code change triggers a
rebuild. The server hosts the client bundle, so build before PM2 can serve a change.

```bash
pm2 logs reqspace      # live logs
pm2 restart reqspace   # restart
pm2 stop reqspace      # stop
pm2 list               # what's running
```

## ⚙️ Configuration & Databases

reqSpace picks the database from the scheme of `DB_CONNECTION_STRING`: `postgres://`, `mysql://`, `mssql://` or `sqlserver://`. Without it, SQLite is used. Set it in server/.env:

```env
# postgres, mysql or mssql. Leave unset for SQLite.
DB_CONNECTION_STRING=postgres://user:password@host:5432/reqspace
```

For Postgres, MySQL and SQL Server, `DB_POOL_MAX` sets how many database connections one server process may open (default `20`; Sequelize's own default is 5). With several pods, pods x `DB_POOL_MAX` must stay below the database's connection limit.

**What belongs in `.env` and what does not.** The `.env` file holds only what the server needs *before* the
database is reachable: the database connection, `REDIS_URL`, the secrets `JWT_SECRET` and `CERT_ENCRYPTION_KEY`,
and process parameters (`NODE_ENV`, `PORT`, `CLIENT_DIST_PATH`, `MAX_BODY_SIZE`). The admin account is
not configured here: on first start the app shows a setup screen to create it (see *First-run setup* below). **Every other setting is stored in the database and
edited by a super admin in Admin Dashboard → Settings** — no restart and no `.env` edit. That includes OAuth
providers (Google, GitHub, Microsoft, custom), SMTP, the HTTP proxy, history limits, and the *Server & Security*
card (cookie `Secure` flag, rate limits, trust proxy, allowed origins, OAuth redirect URIs, error-log options).

### Server & Security settings

Stored in the `server` section of `system_config`, edited in Admin → Settings → *Server & Security*, and picked up
by every instance within about 30 seconds.

| Setting | Default | Purpose |
|---|---|---|
| Session cookie `Secure` flag | Auto | Auto follows the request: the cookie is `Secure` when the request arrived over HTTPS (directly, or through a proxy that sends `X-Forwarded-Proto: https`) and not over plain HTTP, so sign-in works on both. HSTS and `upgrade-insecure-requests` are also sent only on HTTPS requests. *Always* forces `Secure`; *Never* turns it off |
| Rate limiting on/off | On | Master switch for every limiter below |
| Login / registration per IP | 15 per 15 min / 10 per hour | Brute-force and signup-abuse throttles |
| Writes / reads per IP | 300 / 2000 per minute | General API ceilings |
| Shared-link views / error reports per IP | 100 per 15 min / 30 per minute | Public endpoints |
| Trust proxy | off | Hop count (`1`) or IP/CIDR list. **Behind a reverse proxy or ingress set this**, otherwise every visitor shares one IP and rate-limit bucket |
| Extra allowed origins | none | CORS and cross-origin check for extra dev/test clients; ignored in production |
| OAuth hostnames | localhost defaults | Enter only the hostname (e.g. `app.example.com`); the app adds `/auth/<provider>/callback` and shows the full redirect URLs with a Copy button to paste into each provider |
| Error-log de-duplication window | 60000 ms | `0` records every occurrence |
| Record 401/403 responses | On | Include auth failures in the error log |

Stored credentials (OAuth client secrets, SMTP password, proxy password) are encrypted at rest with
`CERT_ENCRYPTION_KEY` (AES-256-GCM); migration `020` seals values written by older versions. If the key is
missing or wrong, the affected secret is treated as unset and must be re-entered.

The same key also seals the secrets inside your data: values of `secret` variables (environment, global,
collection and personal), the secret fields of auth blocks (bearer token, basic password, API key value,
OAuth2 token/secret), the secrets of saved connection tabs (WebSocket token and password, Kafka password and Kafka mTLS key) and your personal proxy password. They are sealed on write and opened on
read, so the app and exports behave as before; a database dump or backup shows only ciphertext. Plaintext
from older versions, and values written before a key existed, are sealed when an admin runs **Admin → Server → Stored secrets → Encrypt stored secrets now**. Connection-tab secrets saved by an older version are sealed by the upgrade itself when a key is set (migration `030`). In History, the values of credential headers (names holding token, key, secret, auth, signature, password, cookie, session or credential) are encrypted too; other headers, bodies and URLs, in requests and in history, are **not** encrypted.

**Rotating the key:** set the new key in `CERT_ENCRYPTION_KEY` and list the old one(s), comma separated, in
`CERT_ENCRYPTION_KEY_PREVIOUS`, then restart. Values are read with either. Open **Admin → Server → Stored secrets**: it
shows how many values use the current key, are plaintext, use a previous key, or cannot be opened. Press
**Encrypt stored secrets now** to re-seal them with the new key. When the counts show nothing pending you can
remove `CERT_ENCRYPTION_KEY_PREVIOUS`. A value that no listed
key can open is left untouched (never blanked). Re-sealing is safe to interrupt:
each value is updated on its own, a mix of old and new keys reads fine while `CERT_ENCRYPTION_KEY_PREVIOUS` is still set, and pressing the button again finishes the job. Remove the old key only when the panel shows nothing pending.


### First-run setup

When the database has no superadmin, the login page becomes a "Create the admin account" form (name, username or
email, password of at least 8 characters). It is open to whoever reaches the server first, so complete it before
exposing the service. Once an admin exists, `POST /api/auth/setup` returns 409. To reset the admin, delete the
superadmin row from the users table; the setup form is offered again on the next page load, no restart needed.

The full list of environment variables, the stored runtime settings and where each secret lives: [`docs/SECRETS.md`](docs/SECRETS.md).

## 🖥️ Desktop app (Electron)

Desktop app guide (Windows and macOS): https://reqspace-docs.aidigitalservices.org/desktop. Windows: download the latest installer from [Releases](https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Setup.exe).
The installer is not code-signed yet, so Windows SmartScreen may warn: click *More info → Run anyway*, or install from
PowerShell, which skips the browser download warning:

```powershell
irm https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Setup.exe -OutFile $env:TEMP\reqSpace-Setup.exe; & $env:TEMP\reqSpace-Setup.exe
```

**macOS (Apple Silicon):** download [reqSpace-Mac-arm64.dmg](https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Mac-arm64.dmg),
open it and drag reqSpace to Applications. The app is not signed or notarized yet, so the first time macOS blocks it:
right-click the app and choose *Open*, or allow it under *System Settings → Privacy & Security → Open Anyway*.
In offline mode the database and its keys (`reqSpace.sqlite`, `reqSpace.keys.json`) are in
`~/Library/Application Support/reqspace/reqspace/` unless you pick another folder; the keys file must stay next to the database.

The Windows portable build keeps its database next to the `.exe` (the folder named by `PORTABLE_EXECUTABLE_DIR`). The app updates itself from new releases. A release is published every time a new `version` of `package.json` reaches the `master` branch,
patch versions included.

A reqSpace server is always online and always requires sign-in. Single-user offline mode exists only in the
desktop app. On first launch it asks whether to connect to a server:

- **Yes** — enter the server URL; the app opens that server and you sign in as usual.
- **No** — the app starts its own embedded server on `127.0.0.1` with the `--offline` flag: no sign-in, one local user,
  data in a SQLite file (folder chosen on the setup screen, changeable under *File → Database location…*).

*File → Connect to a server… / Work offline instead…* returns to that question later. Offline mode is a command-line
flag passed by the desktop app, not an environment variable, so no `.env` can switch sign-in off on a server.
Switching an existing local install to offline signs in as a new local user (`local@reqspace.local`); accounts and data
created with sign-in are not shown there.


## 🧪 Running the tests

Playwright (browser and API level) plus Jest for server units and DB repositories, and Vitest for the client.

```bash
node scripts/run-server-e2e.js                  # server units + server e2e (starts its own server on :3005)
pnpm exec playwright test                       # full Playwright suite (sqlite)
pnpm exec playwright test tests/e2e/<world>/    # one area
pnpm exec playwright test --ui                  # debug visually
```

Details (the `fperrors` check every test runs, how the test servers get their settings, CI matrix): [`docs/TESTING.md`](docs/TESTING.md).

## 🔑 Google OAuth Setup

You can enable Google Authentication without touching the code!
1. Log in to reqSpace with an Admin account.
2. Go to the **Admin Dashboard** -> **Settings**.
3. Toggle "Enable Google OAuth" and enter your Client ID and Secret.
4. Save, and the "Continue with Google" button will instantly appear on the login screen.

### Getting a Client ID/Secret

Google has no API for creating a standard OAuth 2.0 Web application client —
it's Console UI only ([APIs & Services → Credentials → Create Credentials →
OAuth client ID](https://console.cloud.google.com/apis/credentials)). Add the
app's origin(s) (dev, any tunnel, prod) to Authorized JavaScript origins, and
`<origin>/auth/google/callback` to Authorized redirect URIs — this app uses
the authorization-code flow (`POST /auth/google` exchanges a `code` for
tokens server-side), not just an ID-token button, so both are required and
"OAuth hostnames" (Admin → Settings, at the top of the OAuth providers) must list your
hostname. Type just the hostname; the full redirect URL is built for you and
shown with a Copy button.

### Setting it headlessly (no admin login needed)

Steps 1-4 above assume an interactive admin session. Since this config lives
in `system_config.auth.googleOAuth` (see *Configuration & Databases* above) rather than an env var, you can set it directly against the
database instead — useful for scripted/CI setup: read the row, JSON-merge in
`{ enabled: true, clientId, clientSecret }`, write it back. Same effect as
the admin form. Treat this like any other write to a production database —
credentials belong in gitignored files or a secrets manager, never inline in
a script or committed anywhere.

## 🆘 Locked out? Recover admin access

If SSO stops working and nobody remembers an admin password, open a shell next to the server and run the recovery command. It asks for an email and a new password (hidden), makes that account a super admin that signs in with email and password, signs out its old sessions, and offers to turn admin password sign-in back on if Settings had switched it off. It runs no migrations, so start the server once before using it.

```bash
# Docker
docker exec -it reqspace node dist/cli/admin.js

# Kubernetes
kubectl exec -it deploy/reqspace -- node dist/cli/admin.js

# From a source checkout
pnpm --dir server run admin
```

It prints which database it is connected to (never the password). The change takes effect within 30 seconds and is written to the audit log as `admin.cli_recovery`. For scripts, pass `--email you@example.com --yes` with the password in the `REQSPACE_ADMIN_PASSWORD` environment variable (or `--password-stdin`); the password is never accepted as an argument. Exit codes: 0 done, 1 error, 2 bad input or you answered no.

## 📚 Project docs

Maintainer material that used to live in this README:

- [`docs/TASKS.md`](docs/TASKS.md): the task board (done and open work) and the template for new tasks.
- [`docs/SECRETS.md`](docs/SECRETS.md): secrets inventory: every environment variable, the settings stored in the database, and where secret material may live.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): architecture decisions, scalability targets, and rules for working on the repo.
- [`docs/TESTING.md`](docs/TESTING.md): test details and test-plan fixes.
- [`IGNORE.md`](IGNORE.md): what we decided not to build, and why.
- [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md), [`PRIVACY.md`](PRIVACY.md).

## 🤝 Contributing

Contributions, issues, and feature requests are welcome!
Feel free to check the [issues page](https://github.com/Itayp1/reqspace/issues) and read [`CONTRIBUTING.md`](CONTRIBUTING.md).

Before proposing a feature, check [`IGNORE.md`](IGNORE.md): it records what we have already decided not
to build, and why.

## ✍️ Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).
Windows installers are built only by GitHub Actions from this repository.

- Committers, reviewers and approvers: [@Itayp1](https://github.com/Itayp1)

## 🔒 Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the
person installing or operating it. The desktop app connects only to the server URL the user configures (or to its own
local server in offline mode) and checks GitHub Releases for application updates.

## 📝 License

This project is open-source and available under the [ISC License](LICENSE).
