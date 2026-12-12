# Spec: extension from the Chrome Web Store + invalid URL warning

Owner request, 2026-12-12. Two small UI changes; prototype first (owner asked for the uiux flow).

## A. Install the extension from the Chrome Web Store

Store page: https://chromewebstore.google.com/detail/reqspace-transport/lbhpofcchokchlobkkelghoehgdpcmhh

Today the install dialog ("Install reqSpace Extension", opened from Get app / "How to install") offers a .zip for
"Load unpacked" and a self-signed .crx inside a .zip. New behaviour:

- Main action: **Add from Chrome Web Store** (opens the store page in a new tab). One line under it:
  "Installs in one click and updates itself."
- Offline section, below, collapsed by default: **No internet access on this computer?**
  - Button **Download extension file (.crx)**: the official file from the Chrome Web Store, shipped with this
    reqSpace server, so it works without internet. Fetched fresh from Google at every build of reqSpace.
  - Steps: 1. Download the file. 2. Open `chrome://extensions` (copy button, as today). 3. Turn on Developer mode
    (top right). 4. Drag the downloaded file onto that page and confirm Add extension.
  - If the server has no file: the button is replaced by "The offline file is not available on this server."
- The .zip / "Load unpacked" downloads are removed (dialog and the "Extension not active" bar). The bar's Download
  link becomes a link to the store page ("Get extension").
- Step 2 "Allow this site" stays as it is.
- "Extension update available" bar: the action is **Update from Chrome Web Store** (store page); text:
  "Chrome updates store extensions by itself; to update now, open the store page or download the new offline file."
- Desktop app links stay.

## B. Invalid URL warning before Send

The URL in the address bar is checked as the user types (after resolving variables of the active environment and
Global), never blocking typing. Three cases:

1. **Unresolved variable**: `{{name}}` that is not defined in the active environment or Global. The variable is shown
   in red in the URL bar (the bar already colours variables). Message: "`{{name}}` is not defined in <environment name>
   or Global." (no environment selected: "is not defined in Global.")
2. **Missing scheme**: the resolved URL does not start with `http://` or `https://`. The app already sends such a
   URL as `http://...` (`client/src/transport/url.ts`). Message (a hint, amber not red): "No http:// or https:// at
   the start. It will be sent as http://<resolved URL>." Another scheme (ftp:, file:, ws:) is an error: "Only http://
   and https:// addresses can be sent."
3. **Invalid address**: the resolved URL cannot be parsed, or the host has characters a host cannot have (e.g.
   `ggdgyd.com[]`, spaces, `..`), or the port is not 1-65535. Message: "This is not a valid address: <resolved URL>."
   The bad part is underlined when it can be found (the host, the port).

Display:
- A thin red border on the URL bar plus one line of text just under it (role="alert" is too loud while typing: use a
  polite live region). Shows only after the user stops typing (~400 ms) or leaves the field, and always when they
  press Send.
- Hover/focus on the warning shows the resolved URL ("Resolved: https://…").
- Send still works (the user may know better): pressing Send with an invalid URL shows the same line, and the request
  is sent; an address that cannot be parsed at all shows its error in the response pane as today.
- Empty URL: no warning. Viewer role: same warning (read-only).
- Phone width 390px: the line wraps under the bar.

### Every address kind (owner, 2026-12-12: "socket and Kafka have their own prefix; make it infrastructure")
One shared check, `checkUrl(resolved, kind)` in `client/src/transport/url.ts`, with a rule per kind. A socket or Kafka
address is never judged by the HTTP rules.

| Kind | Where | Accepted | No scheme typed |
|---|---|---|---|
| HTTP (REST, SOAP, GraphQL) | request URL bar | `http://`, `https://` | hint: "No http:// or https:// at the start. It will be sent as http://…" |
| WebSocket | connection editor | `ws://`, `wss://`, `http://`, `https://` | error: "Add ws:// or wss:// at the start." |
| Socket.IO | connection editor | `http://`, `https://`, `ws://`, `wss://` | error: "Add http:// or https:// at the start." |
| SSE | connection editor | `http://`, `https://` | error: "Add http:// or https:// at the start." |
| Kafka | connection editor (brokers) | `host:port` list, comma or space separated, `kafka://` optional | n/a; each broker needs host and port |

Other scheme: "Only <accepted> addresses can be sent." (HTTP) / "... can be connected to." (connections), the scheme
underlined. Bad host or port: "This is not a valid address: <url>." Kafka: "This is not a valid broker: <broker>. Use
host:port, e.g. localhost:9092." with that broker underlined. The connection editor shows the same warning line under
its URL field, with the same timing, and Connect still tries.

Out of scope: checking that the host exists (DNS).

## Prototype strings

Prototype: `docs/plans/extension-store-url-check-prototype.html` (2026-12-12). Strings and choices the spec did not fix:

- Several undefined variables in one URL: one line, "`{{a}}` and `{{b}}` are not defined in <environment name> or
  Global." (three or more: "`{{a}}`, `{{b}}` and `{{c}}` are ...").
- The undefined variable is red with a wavy underline, only in the URL bar and the connection URL / Brokers field
  (today it is amber, dashed; every other field stays as today). A defined one stays orange.
- The bad part (host, port, or the `ftp:` scheme) is underlined in the URL bar when it appears there as typed; when it
  comes from a variable it is underlined only in the "Resolved: ..." tip.
- Hint (no scheme) uses an amber border and an info icon; errors use a red border and a warning icon.
- The warning also shows when a saved request with a bad URL is opened (not only after typing).
- While typing, the previous warning stays as it was until the 400 ms pause (no flicker on every key).
- Offline step 2 keeps today's wording: "Open a new tab and paste `chrome://extensions`" (copy chip, "copied").
- Offline step 3: "Turn on **Developer mode** (top right)." Step 4: "Drag the downloaded file onto that page and
  confirm **Add extension**."
- No offline file on the server: the four steps are hidden too, only "The offline file is not available on this
  server." shows (steps without a file are a dead end).
- "Extension not active" bar: text unchanged; buttons "How to install" (main) and "Get extension" (secondary, opens
  the store page in a new tab), then Dismiss.
- "Extension update available" bar: "Installed `x`, latest `y`." stays before the new sentence; "download the new
  offline file" is a link that downloads the .crx. Without an offline file the sentence ends: "Chrome updates store
  extensions by itself; to update now, open the store page." The "What's new" list stays.
- The "Resolved: ..." tip is not read by the live region: the region announces only the warning message; the tip is
  the warning's description, read when the warning gets focus.
- `ftp:` (and any other non-http scheme) in the HTTP URL bar: Send keeps today's "Not sent" message,
  "Unsupported protocol "ftp:" - only http:// and https:// URLs can be sent", and nothing is sent.
- Send with an address that cannot be parsed: the response pane shows "Could not reach <url>" and the transport error
  (prototype text: "TypeError: Failed to fetch (invalid URL)").

### Connection editor (WebSocket / Socket.IO / SSE / Kafka)
- Accepted list in the other-scheme error is written out with "and": "Only ws://, wss://, http:// and https://
  addresses can be connected to." (WebSocket), "Only http://, https://, ws:// and wss:// addresses can be connected
  to." (Socket.IO), "Only http:// and https:// addresses can be connected to." (SSE).
- A connection address without a scheme is an error (red), never the amber hint: nothing adds a scheme for you.
- Kafka: the first broker that fails is named and underlined (one line, even if several fail). A broker without a
  port ("localhost") is a bad broker. `kafka://` is accepted before the list or before each broker.
- Switching the protocol re-checks the address at once (it is not typing).
- Connect with a bad address: the log shows "Connecting to <resolved address>…" then the transport's error on a red
  line; the warning stays. Prototype texts for those errors (stand-ins for what each transport reports today):
  WebSocket "Failed to construct 'WebSocket': The URL '<url>' is invalid."; Socket.IO "Connection error: <url> could
  not be reached."; SSE "Could not connect: <url> is not an http(s) address."; Kafka "Could not connect to the
  brokers: <list>"; undefined variable "Could not connect to <url>: variable not defined: <name>."
- Empty connection field + Connect: "Not connected" / "Enter a connection URL" (no warning line for an empty field).
