# Agent skill in Get app: spec

Prototype: `docs/plans/agent-skill-get-app-prototype.html` (copied from `prototype-template.html` on 2026-12-13).
The prototype tools at the bottom switch the account (signed in, guest, super admin), make the next skill download fail,
and switch to phone width. The States list jumps to every state below.

## What changes
The **Get app** dialog (`ExtensionDownloadModal.tsx`, opened by `get-app-btn` and, on a phone, by **...** > **Get app**)
gets a new section, **AI agent skill**, at the bottom of the body. It comes after the two desktop app buttons and before
**Dismiss**. The extension stays first because the same dialog opens when a request is blocked by CORS. Nothing else in
the dialog moves. The download uses the existing `GET /api/auth/agent-skill.zip` and the existing `saveFile` code from
`AccessTokensTab.tsx`. No new endpoint.

When the dialog is opened from **Get app** (not by a blocked request), one line under the subtitle links to the lower
sections so they can be found without scrolling. Without this, all 3 testers scrolled past the extension steps before
they found the skill.

## UI strings (exact)

### Jump line (only when opened from Get app; not shown when opened by a blocked request)
- `Also here: Desktop app · AI agent skill`. Both parts are links that scroll the dialog body to that section.
  testids: `gx-jump`, `gx-jump-skill`.

### Section, signed-in user (`gx-skill`)
- Heading (bot icon): `AI agent skill`
- Text: `Lets an AI agent such as Claude Code work with your collections, environments and requests.`
- Button (secondary, full width, download icon): `Download skill (.zip)` (`gx-skill-download`)
- Step 1: `Unzip it into your agent's skills folder, for example .claude/skills/. This makes a reqspace folder with SKILL.md inside.`
- Step 2: `Create an access token, download its reqspace.env file and move it into that reqspace folder.`
  The words **Create an access token** are a link (`gx-skill-token-link`). It opens Settings on the **Access tokens** tab
  (`GlobalSettingsModal` with `initialTab="tokens"`). The Get app dialog closes.
- `.claude/skills/`, `reqspace`, `SKILL.md` and `reqspace.env` are shown as `<code dir="ltr">`.

### Downloading
- The button is disabled with `aria-busy`, and its label is `Downloading…`.

### Downloaded
- Under the button, in success colour with a check icon and `role="status"`: `Downloaded reqspace-skill.zip` (`gx-skill-done`).
  It stays until the dialog closes.

### Download failed
- Toast (error), the same string as Settings: `Could not download the skill`
- Under the button (danger colour, `role="alert"`): `The download did not work. Check your connection and try again.` (`gx-skill-failed`)
- The button label becomes `Try again`. A successful retry shows the Downloaded state.

### Guest / local mode (no account): show the section, no download button
- Heading and text as above.
- Lock icon + `Sign in to use the agent skill. The agent works through your account, so it needs one.` (`gx-skill-guest`)
- Buttons: `Sign in` (secondary, goes to `/login`, `gx-skill-signin`) and `Create account` (primary, goes to `/register`,
  `gx-skill-register`).
- Why show it instead of hiding it: the guest-mode rule is that a locked feature shows a short "Sign in to use this" note
  where its entry point was, so it does not disappear without a trace. The zip and the token both need an account (the
  zip endpoint is signed-in only, and Settings has no Access tokens tab for a guest). The wording follows `GuestLock`
  (`tokens`: "... so they need one"). In the test, all 3 testers understood that they had to sign in first.

### Super admin
- Download works as for a signed-in user. Step 2 is replaced by:
  `Super admin accounts cannot use access tokens. Sign in with a regular account to connect an agent.` (`gx-skill-superadmin`).
  The Settings dialog has no Access tokens tab for them, so a link would lead nowhere.

### Phone (390px)
- Same section and strings. The dialog fills the width minus 16px on each side, and the body scrolls. On a phone, Get app
  is reached from **...** (More actions) > **Get app**, as today.

### Electron
- No change: the Get app button and menu item are hidden in the desktop app.

### Settings > Access tokens: one copy fix
The testers were confused by three different descriptions of where `reqspace.env` goes. In the token reveal, replace
`Or download it as reqspace.env and save it in the same folder as the skill (reqspace/); the skill reads .env or reqspace.env there.`
with:
`Or download it as reqspace.env and move it into the skill's reqspace folder, next to SKILL.md.`
(The rest of that paragraph, `Keep it out of version control. If it is lost, regenerate the token.`, stays.)

## CHANGELOG line
`Get app now has the AI agent skill: download it for Claude Code or another agent, then create an access token.`

## Usability

Three haiku testers each worked alone in a headless browser, with 5 tasks written in plain language: get what an AI
assistant needs, save its personal key to a file, a download that fails, a guest without an account, and phone width.
Before the fixes, every tester completed tasks 1, 2, 3 and 5. Task 4 was correctly understood as "sign in first".

| Finding | Testers | Fix |
|---|---|---|
| The skill sits under a dialog titled "Install reqSpace Extension", below the fold. Testers scrolled and wondered whether they needed the extension. | 3/3 | Added the jump line `Also here: Desktop app · AI agent skill`, shown only from Get app. The title and the extension-first order stay as they are, for the CORS case. |
| Where `reqspace.env` goes: "next to SKILL.md" in one place and "that reqspace folder" or "same folder as the skill (reqspace/)" in others. The zip's folder name was never stated. | 3/3 | Step 1 now says the zip makes a `reqspace` folder with `SKILL.md`. Step 2 and the Settings reveal both say "move it into that reqspace folder". |
| A failed download shows only a fading toast, with no reason or next step. | 3/3 | Added an inline alert, and the button label becomes `Try again`. The toast is kept. |
| On a phone, Get app is in the unlabelled **...** menu. | 3/3 hesitated, all found it | Not changed. This is the existing app pattern, and connecting an agent is a desktop task. |
| A guest only learns that an account is needed when they reach the section. | 1/3 | Covered by the jump line, which shows the section from the top. |
| In the token reveal, "I saved it" is the primary button and the file download is secondary. | 1/3 | Not changed (existing Settings screen). |

The fixes were checked with a headless run: the jump line scrolls to the skill, a failure followed by a retry shows the
alert and then the Downloaded state, and the CORS-opened dialog has no jump line.
