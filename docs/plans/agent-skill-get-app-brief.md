# Agent skill in Get app: brief for the architect

- Client only. Nothing new is stored, and there is no new endpoint and no new server code.
- The Get app dialog (`ExtensionDownloadModal`) offers the existing agent skill zip, `GET /api/auth/agent-skill.zip`
  (signed-in only, about a few KB, no secret inside), saved as `reqspace-skill.zip`. Reuse the download and `saveFile`
  code from `AccessTokensTab` (move them to a shared helper, so that both places send the same request and show the same
  error toast).
- The dialog needs to know three things, all already on the client: guest or signed in (`useIsGuest`), whether the user
  is a super admin (`authStore.user.isSuperAdmin`), and how the dialog was opened (from the Get app button, or by a
  blocked request). The last one is new: a flag in `extensionStore` set by the Get app button and menu item, and left
  unset by the CORS paths (`UrlBar`, `CollectionRunnerModal`, `SharedCollectionPage`, `ExtensionInstallPrompt`).
- "Create an access token" must open the Settings dialog on the `tokens` tab from outside it. Today `GlobalSettingsModal`
  takes `initialTab` from its opener in the top bar. A store action or event that opens it with a given tab is needed.
- Hot paths: nothing runs on page load, on env switch, or on Send. The zip is fetched only when the button is clicked.
  Opening the dialog makes no extra request.
- Limits: one download at a time (the button is disabled while busy). A failure keeps the dialog open and allows a retry.
