# Plan: publish Reqspace Transport on the Chrome Web Store

For the next session (needs the browser tools, `mcp__claude-in-chrome__*`). Everything is ready in the repo; only the dashboard work is left. All texts to paste are in `docs/chrome-web-store.md`.

## State (2026-12-06, version 1.7.35 on `dev`)
- Extension 1.2.3: `extension/` (content script only on allowed origins, `<all_urls>` host permission, plain `declarativeNetRequest` removed, new manifest description).
- Zip: `node scripts/build-extension-zip.js` writes `reqspace-transport.zip` at the repo root (rebuild if `extension/` changed).
- Store icon: `docs/store-assets/store-icon-128.png`. Screenshots (1280x800, in this order): `screenshot-1-send-request.png`, `screenshot-2-cors-blocked.png`, `screenshot-3-allow-site.png`, `screenshot-4-active.png`, `screenshot-5-options.png` (all in `docs/store-assets/`).
- Privacy policy: `PRIVACY.md` (support email peretz.itay@gmail.com). Public URL for now: https://github.com/Itayp1/reqspace/blob/dev/PRIVACY.md. A stable URL needs the file on `master`; promote only with the user's approval.
- Developer account: the user paid the one-time fee. Visibility **Public (Listed)**, **non-trader**.
- Demo account on https://reqspace.aidigitalservices.org: `reviewer@aidigitalservices.org`. The password is NOT in the repo; it is in `/tmp/demo-user/pw` on the user's Mac (if the file is gone, ask the user; they can reset it in Admin > Users or via the Oracle Postgres, database `reqspace`, container `xpq5wyetxqm9nsahhg5fftd4`).

## Steps
1. Open https://chrome.google.com/webstore/devconsole and sign in (the user's Google session in Chrome; stop and ask if a login or 2-Step prompt appears).
2. New item: upload `reqspace-transport.zip`.
3. Store listing tab: name, detailed description, category Developer Tools, language English, icon, the 5 screenshots, homepage https://github.com/Itayp1/reqspace, support URL https://github.com/Itayp1/reqspace/issues.
4. Privacy tab: single purpose, one justification per permission (`host_permissions`, `scripting`, `storage`, `declarativeNetRequestWithHostAccess`, `webRequest`, `proxy`), remote code = No, data usage = Authentication information + Website content, tick all 3 certifications, privacy policy URL.
5. Test instructions tab: paste the reviewer steps from `docs/chrome-web-store.md` section 6 and fill in the demo user and password (never commit the password).
6. Distribution tab: Public, non-trader, all regions.
7. Before pressing Submit: run the reviewer steps yourself in the browser (install the unpacked extension, GET https://example.com/, Add the site in the popup, Send again). Check that example.com still sends no `Access-Control-Allow-Origin`.
8. Submit for review. Review takes days to a few weeks. After approval, publish within 30 days.

## After approval
- Replace the zip download in `client/src/components/common/ExtensionDownloadModal.tsx` (and the install prompt text) with the Web Store link; the "Load unpacked" steps can stay as a fallback.
- Update `docs/chrome-web-store.md` status, bump the version, run the extension and modal specs, push `dev`.
