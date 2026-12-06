# Chrome Web Store submission: Reqspace Transport

Package: `reqspace-transport.zip` (built by `node scripts/build-extension-zip.js` from `extension/`; the manifest `version` must be higher than the last upload).
Visibility: **Unlisted** (same review and policies as Public; only people with the link can install).
Sources: developer.chrome.com/docs/webstore (publish, cws-dashboard-privacy, cws-dashboard-listing, images, review-process, troubleshooting, program-policies, blog/cws-policy-updates-2026).

## 1. Account (one time, done by the owner)
- [ ] Developer account registered in the dashboard, one-time registration fee paid.
- [ ] 2-Step Verification on the Google account (required to publish or update).
- [ ] Contact email verified (Account page, "Verify email"; it cannot be changed later).
- [ ] Publisher name set (shown as "Offered by").
- [ ] Trader / non-trader declaration chosen honestly (a trader's address and phone appear publicly on the listing).
- [ ] New publishers may publish at most two extensions.

## 2. Package checks (already verified in the repo)
- [x] Manifest V3, ZIP far below 2 GB, `manifest.json` at the ZIP root.
- [x] No remote code: no `eval`, `new Function`, `importScripts`, or scripts loaded from URLs. The dynamically registered content script is `content.js` from the package.
- [x] No obfuscation (plain readable JS).
- [x] Every permission is used: `storage` (allowlist), `scripting` (registers `content.js` for allowed origins), `declarativeNetRequest` + `declarativeNetRequestWithHostAccess` (set forbidden request headers such as Origin/Cookie for a user's request), `webRequest` (read response headers such as Set-Cookie for the page), `proxy` (client-side proxy for one request), `host_permissions <all_urls>`.
- [x] Icons 16/32/48/128 present (128x128).
- [ ] Re-check before every upload: no permission is listed that the code does not use.

## 3. Listing fields (copy and paste)

**Name:** Reqspace Transport

**Short description (manifest `description`, keep identical):** Sends requests on behalf of the Reqspace web app, bypassing CORS restrictions.

**Detailed description** (starts with what it does; no keyword repetition):
> Reqspace Transport lets the Reqspace API client (the web app you or your team host) send HTTP requests to any API without being blocked by the browser's CORS rules.
>
> How it works: you install the extension, open your Reqspace site, click the extension icon and press Add to allow that site. From then on, requests you send from Reqspace go through the extension. It works only on sites you allowed, and only when you press Send.
>
> What it does not do: it does not collect, store or send your data to us or anyone else. It does not run on other websites. Requests go only to the addresses you type in Reqspace.
>
> Optional: send a request through a proxy you configured in Reqspace.

**Category:** Developer Tools. **Language:** English.

**Single purpose** (Privacy tab):
> Send the HTTP requests that the user composes in the Reqspace API client web app, without the browser's CORS restrictions, and return the responses to that app. The extension only serves Reqspace sites that the user explicitly allowed.

**Permission justifications** (one per permission, paste in the Privacy tab):
- `host_permissions` (`<all_urls>`): Reqspace is an API client. The user decides which API address to call, so the destination cannot be known in advance. Requests are sent only on behalf of Reqspace sites the user allowed, and only when the user presses Send. No other use is made of this access.
- `scripting`: Registers the extension's own bridge script (`content.js`, packaged) only on the sites the user added to the allowlist, so the script never runs on any other page.
- `storage`: Stores the user's list of allowed Reqspace sites and a per-session request counter. Nothing leaves the browser.
- `declarativeNetRequest` and `declarativeNetRequestWithHostAccess`: Temporarily set request headers that fetch() forbids (Origin, Referer, Cookie, Host, User-Agent) for a single request the user sent, and remove the rule after it finishes.
- `webRequest`: Read the response headers (including Set-Cookie) of the request the extension just sent, so Reqspace can show them to the user. It does not block or modify other traffic.
- `proxy`: When the user chose a proxy for a request, the extension sets the browser proxy only for the duration of that request and then restores the previous settings.

**Remote code:** "No, I am not using remote code."

**Data usage (Privacy tab):** The extension does not collect or transmit user data to the developer. The content of requests the user composes and the responses pass between the Reqspace page, the extension and the server the user chose; they are not kept. If the dashboard requires a type to be ticked for this pass-through, tick only what applies ("Web history" and "Website content" are not collected; "Authentication information" may pass through as headers the user typed) and keep the privacy policy consistent. Tick all three certifications (no sale of data, no use unrelated to the single purpose, no use for creditworthiness or lending).

**Privacy policy URL:** host section 5 below at a public URL (for example the repo file `docs/chrome-web-store.md` is not enough: publish it as its own page, e.g. a `PRIVACY.md` on GitHub or a page on the Reqspace site) and paste that URL. The policy must also state Limited Use compliance (included in section 5).

**Homepage / support URL:** the Reqspace GitHub repository or site (optional).

**Test instructions tab (important: reviewers cannot guess the flow):**
> 1. Install the extension.
> 2. Open https://<your demo Reqspace address>/ (credentials: <demo user> / <demo password>). Create a request to https://httpbin.org/get without CORS headers (any public API works).
> 3. Press Send. The page shows that the extension is not allowed on this site.
> 4. Click the extension icon, press Add (the site's address is prefilled), then press Send again. The response is shown.
> The extension does nothing on any other site: it is registered only for the allowed origins.

(A reachable demo instance and a demo account are needed here; without them the reviewer cannot see the extension work and may reject it.)

## 4. Images
- [x] Store icon 128x128 PNG: 96x96 artwork with 16 px transparent padding on each side. `extension/icons/icon128.png` is full bleed (no padding), so upload `docs/store-assets/store-icon-128.png` as the store icon instead.
- [ ] Screenshots: 1 to 5, exactly 1280x800 (or 640x400), full bleed, square corners. Suggested: (1) Reqspace sending a request, (2) the "allow this site" dialog, (3) the extension popup, (4) the options page.
- [ ] Optional small promo tile 440x280 and marquee 1400x560 (only for featuring; Unlisted does not need them).

## 5. Privacy policy text (publish at a public URL)

> **Reqspace Transport: Privacy Policy**
>
> Reqspace Transport is a browser extension that sends HTTP requests on behalf of the Reqspace web app.
>
> **What we collect:** Nothing. The extension has no servers, no analytics and no accounts, and it sends no data to the developer or to any third party.
>
> **What the extension handles:** The requests you compose in Reqspace (address, headers, body) are passed to the server you chose, and its response (headers, body, cookies set by that server) is passed back to the Reqspace page. This data is not stored by the extension and is not sent anywhere else. If you choose a proxy in Reqspace, the request goes through that proxy.
>
> **What is stored:** The list of Reqspace sites you allowed and a request counter for the current browser session, in the browser's extension storage on your device. You can remove sites in the extension popup or options page, and removing the extension deletes this data.
>
> **Where it runs:** Only on the Reqspace sites you allowed. It does not read or change other pages.
>
> **Limited Use:** The use of information received by this extension adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements. Data is used only to provide the single purpose described above, is not sold, and is not used for advertising, creditworthiness or lending.
>
> **Contact:** <support email>.

## 6. Risks and how this submission handles them
| Risk | Handling |
|---|---|
| Broad host permission `<all_urls>` lengthens review | Justification above; content script is limited to allowed origins; Unlisted does not exempt it. Expect days to a few weeks. |
| `proxy` / `webRequest` look invasive | Both justified as per-request, user-triggered; code restores proxy settings and removes rules. |
| Single-purpose | One purpose (CORS-free transport for Reqspace); no unrelated features. |
| Reviewer cannot reproduce | Test instructions with a demo instance and account (section 3). |
| Descriptions misleading or keyword-stuffed | Description above states what it does and does not do. |
| 2026 policy changes (Limited Use, prominent disclosure; enforced since 2026-08-01) | Privacy policy and in-extension wording state the allowlist flow; no data collection. |
| Update triggers re-review | Every version goes through review; bump `manifest.json` version each time. |

## 7. After submitting
- Review usually takes a few days, up to a few weeks; contact support after 3 weeks.
- An approved item is staged; **publish it within 30 days** or it reverts to draft.
- If rejected, the email names the policy; fix and resubmit, or appeal once per violation from the item page.
- When published, replace the download link in `client/src/components/common/ExtensionDownloadModal.tsx` with the store URL.
