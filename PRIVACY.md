# Reqspace Transport: Privacy Policy

Effective date: 2026-12-06

Reqspace Transport is a browser extension that sends HTTP requests on behalf of the Reqspace web app (https://github.com/Itayp1/reqspace). This policy explains what the extension handles.

## Summary
- The developer collects no data. The extension has no servers, accounts or analytics.
- The extension sends nothing to the developer or to any third party.
- Your requests and the responses pass only between the Reqspace page you are using, the extension and the server you chose. The extension does not keep them.

## Data the extension handles
When you press Send in an allowed Reqspace site, the extension receives the request you composed: the address, method, headers (which may include API keys or tokens you typed) and body. It sends the request to the address you chose and returns the response (status, headers, cookies set by that server, body) to the Reqspace page. This data is kept in memory only while the request runs and is not stored, logged or shared by the extension. The extension sends your browser's own cookies with no request.

## Data stored on your device
Stored in the browser's extension storage on your device:
- The list of Reqspace sites you allowed (`chrome.storage.local`). It starts with these local development addresses: http://localhost:5173, http://localhost:3005, http://127.0.0.1:5173 and http://127.0.0.1:3005.
- A count of requests sent in the current browser session, shown in the popup (`chrome.storage.session`; cleared when the browser closes).

You can remove sites in the extension popup or options page. Removing the extension deletes this data.

## Where the extension runs
The extension's script is registered only on the sites you allowed. It does not read or change other pages. A site you allow can ask the extension to send requests to any address your computer can reach, so allow only Reqspace sites you trust.

## Proxy
If you configure a proxy in Reqspace, the extension sets the browser proxy for the duration of the proxied request and then restores your previous setting. Chrome's proxy setting applies to the whole browser profile, so other browsing may also use that proxy during that time. The extension does not send proxy credentials. Traffic through a proxy is subject to that proxy operator's policies.

## Permissions
The permissions requested (access to all addresses, scripting, storage, declarative net request, web request, proxy) are used only for the single purpose above, as explained on the store page.

## Limited Use
The use of information received by this extension adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements. Data is used only to provide the extension's single purpose (sending the requests you compose and returning the responses). It is not sold, not transferred to third parties except as needed to send your own requests to the server you chose, not used for advertising, and not used to determine creditworthiness or for lending. No humans read this data.

## Open source and changes
The source code is public at https://github.com/Itayp1/reqspace. If this policy changes, the new version will be published at this address with a new effective date.

## Contact
peretz.itay@gmail.com
