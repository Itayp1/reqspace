# Chrome Web Store submission: Reqspace Transport

Package: `reqspace-transport.zip` (`node scripts/build-extension-zip.js`; the manifest `version` must be higher than the last upload).
Visibility: **Public (Listed)**, non-trader. Privacy policy: `PRIVACY.md` at the repo root (URL: `https://github.com/Itayp1/reqspace/blob/master/PRIVACY.md` once it is on `master`; use the `dev` URL until then).
Never commit the demo password to this public repo: paste it only into the dashboard's Test instructions field.

## Before you upload
- [ ] Developer account, one-time fee paid, 2-Step Verification on, contact email verified, publisher name set.
- [ ] Trader declaration: **non-trader**.
- [ ] Zip rebuilt from the committed `extension/` (version 1.2.3 or higher).
- [ ] Store icon: `docs/store-assets/store-icon-128.png` (96x96 art with 16 px padding).
- [ ] Screenshots (1280x800, upload in this order): `screenshot-1-send-request.png`, `screenshot-2-cors-blocked.png`, `screenshot-3-allow-site.png`, `screenshot-4-active.png`, `screenshot-5-options.png`.
- [x] Support email: peretz.itay@gmail.com (in `PRIVACY.md`; also paste in the Support field).
- [ ] Demo account works on https://reqspace.aidigitalservices.org (log in once yourself).

## 1. Name and description

**Name:** `Reqspace Transport`

**Manifest description (101 characters):**
```
Lets the Reqspace API client send requests to any API without browser CORS blocks, on sites you allow.
```
The current text works, but the proposed one says what the extension does and mentions the allowlist.

## 2. Detailed description (plain text)

```
Reqspace Transport lets the Reqspace API client send HTTP requests to any API address, including APIs that the browser would normally block with CORS rules.

Reqspace is a free, open-source tool for testing APIs. A public instance runs at https://reqspace.aidigitalservices.org, and you can host your own. Reqspace Transport is the small helper that makes its Send button work for any address.

How to use it
1. Install the extension and open your Reqspace site.
2. Click the extension icon and press Add to allow that site. (Reqspace can also ask you with a confirmation dialog.)
3. Compose a request in Reqspace and press Send. The extension sends it and returns the response to the page.

What it does
- Sends the requests you compose in Reqspace, to the address you typed, only when you press Send.
- Can set headers the browser normally forbids (for example Origin, Cookie, User-Agent) when you add them to a request.
- Shows the response, including Set-Cookie headers, in Reqspace.
- Optionally sends a request through a proxy you configured in Reqspace. While a proxied request is running, the proxy applies to the whole browser profile, and your previous setting is restored afterwards.

What it does not do
- It does not collect, store or send your data to the developer or to anyone else. It has no servers, analytics or accounts.
- It does not run on websites you have not allowed. It is registered only on the sites in your allowed list, and you can remove sites at any time in the popup or options page.
- It does not send your browser's own cookies with requests.
- It does not read or change the pages you browse.

Good to know
- Only allow Reqspace sites you trust. A site you allow can ask the extension to send requests to any address your computer can reach, including local and private network addresses.
- By default, localhost addresses of the Reqspace development server (ports 5173 and 3005) are already in the allowed list. You can remove them.

Open source: https://github.com/Itayp1/reqspace
Privacy policy: https://github.com/Itayp1/reqspace/blob/master/PRIVACY.md
```

## 3. Single purpose statement

```
Send the HTTP requests that the user composes in the Reqspace API client web app to the address the user chose, without browser CORS restrictions, and return the responses to that app. It works only on Reqspace sites the user has allowed.
```

## 4. Permission justifications (one per permission)

- **host_permissions `<all_urls>`:** Reqspace is an API client, and the user chooses which API address to call, so the destination cannot be known in advance. The extension contacts an address only when the user presses Send in an allowed Reqspace site. It does not read or modify the pages the user browses.
- **scripting:** Registers the extension's own packaged `content.js` only on the origins in the user's allowed list (`chrome.scripting.registerContentScripts`). It also injects the script into already-open tabs of those origins. It never runs elsewhere.
- **storage:** Stores the user's list of allowed Reqspace sites in `chrome.storage.local`. Stores a request counter for the popup in `chrome.storage.session`, which is in memory and cleared when the browser closes. Nothing leaves the device.
- **declarativeNetRequestWithHostAccess:** Fetch cannot set some headers (Origin, Referer, Cookie, Host, User-Agent). When the user adds one to a request, the extension adds a temporary session rule matching that exact URL for background requests only, and removes it when the request ends.
- **webRequest:** Read-only. Reads the response headers, including Set-Cookie, that fetch hides. It only collects them for the request the extension itself just sent. It cannot block or modify traffic and stores nothing.
- **proxy:** Used only if the user configured a proxy in Reqspace. The browser proxy is set while that request is running and the previous setting is restored when the last proxied request ends. Because Chrome's proxy setting is browser-wide, other browsing may also use it during that time. This is disclosed in the listing.
- **Remote code:** "No, I am not using remote code." All JavaScript is packaged in the extension. There is no `eval`, `new Function`, `importScripts` or script loaded from a URL.

## 5. Data usage disclosure

**Recommended ticks:**
- **Authentication information.** Users may put API keys or tokens in the headers they send.
- **Website content.** Request and response bodies pass through.

Do not tick the other types. The extension keeps none of this data and sends it only where the user directs. Ticking is the conservative choice, because under-disclosing is the riskier mistake. Whatever you tick, the privacy policy below says the same.

**Certifications:** tick all three.
- No sale or transfer of user data outside approved use cases.
- No use or transfer unrelated to the single purpose.
- No use or transfer to determine creditworthiness or for lending.

## 6. Reviewer test instructions (paste into the Test instructions field)

Replace the two placeholders with the real demo account. Do not commit them.

```
Reqspace is a web app; this extension is its helper. Five steps:

1. Install the extension.
2. Open https://reqspace.aidigitalservices.org/ and sign in with: <DEMO_USER> / <DEMO_PASSWORD>
3. Click "New request", set GET and the URL https://example.com/ (it sends no CORS headers, so the browser blocks it without the extension), then press Send. Expected: the page says the request was blocked and shows an install/allow dialog.
4. Click the extension icon (puzzle piece, then Reqspace Transport). The popup shows "Not connected" and this site's address is already filled in. Press Add.
5. Go back to the Reqspace tab and press Send again. Expected: status 200 and the example.com HTML in the response.

Optional: press the x next to the site in the popup and Send again. The request is blocked again: the extension only works on sites the user allowed and does nothing on any other site.
```

Verify before submitting: example.com still returns no `Access-Control-Allow-Origin` header, and the exact wording on screen in steps 3 and 5 matches.

## 7. Support, category and risks

- **Homepage URL:** https://github.com/Itayp1/reqspace
- **Support URL:** https://github.com/Itayp1/reqspace/issues (plus peretz.itay@gmail.com)
- **Category:** Developer Tools
- **Language:** English
- **Visibility:** Public, non-trader.

**Candid risks and mitigations**

| Risk | Mitigation |
|---|---|
| `<all_urls>` and `proxy` are sensitive permissions and slow review (days to weeks). | The justifications above are accurate and detailed. The allowlist-only content script is a strong point. |
| The extension is effectively an open HTTP relay for any allowed page, including to private and local addresses. A malicious allowed site could abuse it. | Disclosed in the listing and policy. Only the user can add sites, through the popup or a confirm dialog. |
| Default localhost origins are pre-allowed. A reviewer may see this as contradicting "only sites you allow". | Disclosed in the listing and policy. Consider an empty default list in production (a small code change: `DEFAULT_ALLOWLIST` appears in four files). |
| The proxy setting is browser-wide during a request. | Disclosed. The previous setting is restored afterwards. |
| `declarativeNetRequest` is redundant and may draw a "block content" warning. | Remove it from `manifest.json` (see the audit above). |
| The reviewer cannot reproduce the flow. | The demo account and the exact steps above. The demo instance must be up and the account stable during review. |
| The data-usage tick mismatches the policy. | The ticks and the policy text are aligned in section 5 and `PRIVACY.md`. |
| The privacy policy URL must be a page you own. | Use the GitHub `PRIVACY.md` URL. Confirm the path on the default branch, or host it on the Reqspace site instead. |
| Policy updates in force (Limited Use, prominent disclosure). | The Limited Use paragraph is included, and the listing states what the extension does and does not do. |
