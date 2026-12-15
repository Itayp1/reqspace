# Login / start screen — spec

Status: owner decisions applied, 2 usability rounds, ready for the architect (2026-12-15). Prototype: `docs/plans/login-screen-prototype.html`.

## 1. Goal

One first screen that tells a new user, without training, the three ways to use reqSpace and lets them take one:

1. **Sign in** (main, most prominent): Google, or email and password.
2. **Offline**: no account, work stays on this device.
3. **Self-hosted**: connect to a reqSpace server you or your company runs.

The three are separate blocks, each with a short title and one plain line saying what it means and when to choose it. They are not one list of equal buttons.

## 2. What exists today (kept, not contradicted)

- **Web** `client/src/pages/LoginPage.tsx`: "Sign in to reqSpace", Username or Email + Password, OAuth buttons from `/api/auth/config` (only providers the server enabled), "Continue without an account" (guest mode, only when the server has `guestMode`), "Register" link or "Need an account? Ask your workspace admin for an invite link."
- **Desktop** `setup.html`: a separate first screen, "How do you want to use reqSpace?", three radio cards (Sign in / Register, Continue offline, Self-hosted), then the web login page of the chosen server. Offline asks for a Database folder. Self-hosted checks `<address>/api/health` (`main.js` `reqspace:check-server`). The login page in Electron adds "Connected to <host> · Change" and "Continue offline instead".
- This design **merges the two desktop screens into one** (sign-in is on the first screen, offline and self-hosted below it) and gives the web login the same layout.

## 3. The screen

Top to bottom, one column, max 440 px wide, centred; the same column at 390 px phone width.

- reqSpace logo. Title: **Welcome to reqSpace** (after connecting to a self-hosted server: **Sign in to <host>**). The sign-in block has its own title, **Sign in to your account**, so the page title does not repeat it.
- **Block 1, Sign in** (raised card, the only filled orange button on the page lives here).
  - Line: "Your work is saved in your account, on all your devices, and you can share it with your team."
  - **Continue with Google** (full width, tallest button).
  - "or" divider, **Sign in with email** (outline). It opens, in place: **Email**, Password (with **Forgot password?** at the right of its label), **Sign in** (orange). "Back" returns to the buttons.
  - Under it: "Don't have an account? Register" (or the invite-link hint when the server has no email registration).
  - Google only shows when the server enabled it; with no OAuth provider the email form is open from the start.
- Small heading **Other ways to use reqSpace**.
- **Block 2, Work offline** (flat row, no card shadow).
  - Line, desktop: "No account and no internet needed. Your work stays on this computer." Web: "No account needed. Your work stays in this browser."
  - Button **Continue offline**.
  - Desktop opens a short confirm in place: "Your work will be saved in" + folder path + **Change folder…**, "You can switch to an account later from the File menu.", **Start offline** / Cancel.
  - Web goes straight into the app (today's guest behaviour). Shown only when the server allows guest mode.
- **Block 3, Self-hosted server** (bordered box). **Desktop app only** (owner, 2026-12-15): on the web the server serves the page itself, so neither reqSpace online nor a company server's page shows it.
  - Line: "Connect to a reqSpace server that you or your company runs."
  - Field **Server address**, placeholder `https://reqspace.example.com`, button **Connect**.
  - While checking: button "Connecting…", disabled.
  - On success the top block signs in to that server: title "Sign in to <host>", only that server's providers, and the box shows "Connected to <host>" with **Change** and **Disconnect, use reqSpace online**. No toast (it outlived the state it described).
  - Help line under the field: "You can leave out https://. You sign in on the next step."

### 3.1 Password reset (owner, 2026-12-15)

Where it applies: only where the email form exists, i.e. signing in to a server (reqSpace online, a company's server on the web, or a self-hosted server from the desktop app). Never in offline mode (no account, no form) and never on the desktop with no server.

- **Forgot password?** link on the email form, right of the Password label.
  - When the server can send email (SMTP on and Public URL set, the same condition as `emailRegistration` today), it opens the request screen.
  - When it can't, the link shows under the form: "This server can't send email. Ask your workspace admin to reset your password." (Admins can already set a temporary password that must be changed at next sign-in: `mustChangePassword`.)
- **Request screen**, title **Reset your password**. Line: "Enter the email you sign in with. We'll send you a link to choose a new password." Field **Email** (filled from the sign-in form if typed), button **Send reset link** ("Sending…"), **Back to sign in**.
- **Check your inbox**: "If <email> has a reqSpace account with a password, a link to reset it is on its way. It works for one hour."
  - Same page whether or not the account exists, so it does not tell who has an account.
  - "Didn't get it? Check your spam folder, or send it again." and **Send it again**. After one resend: "Sent again. Wait a few minutes before asking for another."
- **From the email link** (opens in the browser, on that server's web address; on desktop the user then signs in in the app):
  - "Checking your link…".
  - Then **Choose a new password**: "For <email>. At least 8 characters.", **New password**, **Confirm new password**, **Save new password** ("Saving…").
  - Expired, used or broken link: **This link does not work**, "This link is invalid or has expired. A reset link works for one hour, and only once.", **Get a new link** (back to the request screen), **Back to sign in**.
  - Success: **Password changed**, "You can now sign in with your new password.", "For your safety, you were signed out on your other devices.", **Sign in** (back to the sign-in form, email filled, focus on Password).
- **Request screen, Google hint** (only when the server has an OAuth provider): "Signed up with Google? You have no password: go back and choose Continue with Google." (round-2 fix).
- **The two emails** (owner, 2026-12-15). The "Check your inbox" page is identical for every address; what differs is only the mail:
  - **Account with a password** — subject "Reset your reqSpace password". Body: "Someone asked to reset the password for <email> on reqSpace.", button **Choose a new password** (the link), "The link works for one hour, and only once. If you didn't ask for this, you can ignore this email: your password stays the same."
  - **Active account with no password** (signs in with Google or another sign-in service) — subject "How you sign in to reqSpace". Body: "Someone asked to reset the password for <email> on reqSpace.", "This account has no password: you sign in with Google. Open reqSpace and choose **Continue with Google**.", button **Open reqSpace** (`<publicUrl>/login`), "If you didn't ask for this, you can ignore this email." The account does not record which provider it used, so "Google" is the label of the enabled provider; with several, the mail lists them ("with Google, GitHub or Microsoft").
  - No account, or a suspended one: no mail.
- Password changed mail (after a successful reset): subject "Your reqSpace password was changed", body "The password for <email> was changed on <date>. If this wasn't you, contact your workspace admin." 

## 4. Exact strings

| Where | Text |
|---|---|
| Empty sign-in form | Enter your email and your password. (today: "Enter your username or email and your password.") |
| Wrong credentials | The email or password is wrong. (approved; shown by the client on a 401, the server keeps "Invalid credentials") |
| Reset: Google hint | Signed up with Google? You have no password: go back and choose Continue with Google. |
| Reset: too many requests | Too many reset requests — please try again later. (server, 429) |
| Google failed | Failed to initiate Google login |
| Google waiting | Waiting for Google… Finish signing in in the window that opened. |
| Empty address | Enter your server's address. |
| Not an address | That isn't a web address. Enter it like https://reqspace.example.com |
| Unreachable | Can't reach <host>. Check the address, and that the server is running and reachable from this computer. |
| Not reqSpace | This address answers, but it isn't a reqSpace server. Check the address. |
| Reset: empty email | Enter your email. |
| Reset: not an email | Enter a valid email address. |
| Reset: empty new password | Enter a new password and confirm it. |
| Reset: too short | Password must be at least 8 characters long. (as `ForcePasswordChangeModal`) |
| Reset: mismatch | Passwords do not match. (as `ForcePasswordChangeModal`) |
| Reset: bad link | This link is invalid or has expired. A reset link works for one hour, and only once. |
| Reset: no email on server | This server can't send email. Ask your workspace admin to reset your password. |
| Hosted unreachable (desktop) | Can't reach reqSpace online. Check your internet connection and try again, or continue offline. |

The server-check strings are today's `main.js` strings, unchanged.

## 5. Owner decisions (2026-12-15)

1. **Self-hosted box: desktop app only.** Removed from both web pages (reqSpace online and a company server's page).
2. **Email form: option A** (opens on click). Option B (always open) stays in the prototype only.
3. **Wrong credentials text: "The email or password is wrong."** approved as a change; today the server sends "Invalid credentials".
4. **This page replaces `setup.html` as the desktop first screen.** File > Change connection still opens it, with the current connection shown.
5. **Password reset by email**: add it (section 3.1). Only where the email form exists.
6. **Field label "Email"**: login is by email only, so "Username or Email" becomes "Email"; "The email or password is wrong." stays.

## 6. Usability tasks

Plain words, no control names.

1. You just installed reqSpace. Get into the app with your Google account.
2. Get in with your email `dana@acme.test` and your password `reqspace`. (First try a wrong password and say what the screen tells you.)
3. You are on a plane with no internet and no account. Start working, and keep your work in your Documents folder.
4. Your company runs its own reqSpace at `reqspace.acme.local`. Connect to it. (First type `acme` with a typo, `reqspace.acme.locl`.)
5. After connecting to your company server, go back to the normal online reqSpace.
6. Tell us, before clicking anything: where is your work kept with each of the three choices?
7. You forgot your password (`dana@acme.test`). Get a new one (first try `abc`), then sign in with it.
8. Ask for a reset, but open an old link. Get out of it and get a fresh link.
9. A colleague who signs in with Google asked for a reset: read the email they get and say what they should do.
10. Before clicking: would the reset page tell a stranger whether `dana@acme.test` has an account?

Pass mark: tasks 1 to 4 done with no wrong first click; task 6 answered right for all three.

## Usability

Run 2026-12-15: 3 testers (haiku), headless Playwright, each alone; one at 390 px phone width, one less technical using Enter. Tasks as in section 6 (tester 3 also: empty submit, a bad address with a space, `www.example.com`, start Google then switch to email).

All tasks done by all three, no wrong first click. Task 0: all three named the three places right (account online, this computer, the company server). The block layout worked: nobody mixed up the three paths; nobody hesitated on the self-hosted errors (all four strings understood).

Found, and fixed in the prototype:
| Finding | Testers | Fix |
|---|---|---|
| After "Use reqSpace online instead" a "Connected, sign in to <host> above" message was still on screen | 2 of 3 | Toast removed on connect (the title change says it); toasts cleared on disconnect |
| Google finished by itself in 2.5 s; no account choice, Cancel only briefly reachable | 2 of 3 | A stand-in Google window with the account and Cancel; nothing happens until the user acts. Real app: unchanged flow, waits for the Google window |
| After Start offline the app showed the signed-in team, user and "Online" | 3 of 3 | Prototype data: offline opens "Local workspace" with a starter collection; the status line reads "Offline · <folder>"; the toast names the folder |
| "Change folder…" toast read like a prototype note | 2 of 3 | Toast removed; the path changing is the feedback |
| "Use reqSpace online instead" unclear (back to cloud, or sign in to the company?) | 1 of 3 | Renamed **Disconnect, use reqSpace online** |
| Placeholder shows https:// but an address without it was accepted | 1 of 3 | Help line "You can leave out https://. You sign in on the next step." |

Noted, not changed (1 tester each, mild):
- "Can't reach <host>" gives no typo hint. The text already says "Check the address"; kept as `main.js` has it.
- No "Forgot password?" link. The app has none today; a reset flow is a separate feature (open question for the owner).
- Field says "Username or Email", the approved error says "email". Resolved (owner, 2026-12-15): login finds the user by email only (`UserRepository.findByEmail` in `POST /api/auth/login`; users have no username), so the label becomes **Email** and the error stays.
- Option A hides the email form behind one click; one tester expected it open. Owner kept A.

### Round 2 (2026-12-15, after password reset was added)

3 testers (haiku), same setup; one at 390 px. Tasks 0-5 again plus 7-10. All reset tasks done by all who ran them: the request, inbox, expired link, short and mismatched password, success and sign-in with the new password were all understood. Task 10: answered right (the page shows the same text for every address). Task 9: the tester read the Google-only mail and said "use Continue with Google".

Found, and fixed in the prototype:
| Finding | Testers | Fix |
|---|---|---|
| "Change folder…" changed the path with no folder picker | 2 of 3 | A stand-in folder picker dialog ("Choose a folder", Cancel / Choose folder). Real app: the system picker (`pickDbFolder`) |
| Google waiting: the stand-in window was a modal that blocked "Sign in with email"; two Cancel buttons; one tester saw no window | 2 of 3 | The stand-in Google window is now inside the waiting card (marked "Prototype only"), one Cancel, and "Sign in with email" stays usable and cancels the wait. Real app: same rule, choosing email cancels the Google wait |
| After a reset the old password still worked and the new one was lost on reload | 2 of 3 | Prototype only: the new password is kept across reloads and the old one stops working (a "Set it back" link in Prototype tools) |
| The Google-only mail was addressed to dana@ although another address was typed | 1 of 3 | The mail uses the typed address |
| The offline workspace showed "Invite" and "Workspace editor" | 1 of 3 | Prototype only: hidden offline, sidebar reads "Offline, no account". Real app: already handled by offline mode |
| The request page never says that Google accounts have no password | 1 of 3 | Line "Signed up with Google? You have no password: go back and choose Continue with Google." when the server has an OAuth provider |

Noted, not changed: the empty-form error does not say which field (both fields are marked red, as today); the offline folder is only shown after "Continue offline" (the line already says "stays on this computer"); with option A the Sign in button is one click away (owner kept A).

## 7. Brief for the architect

Everything below is what to build. Strings are in section 4 and 3.1; test ids are the prototype's.

### 7.1 Client: the start / login page (`client/src/pages/LoginPage.tsx`)
- One page, three blocks (section 3). Shown at `/login` (web) and as the desktop first screen.
- Data on load: `GET /api/auth/config` (exists) gives `googleOAuth`, `githubOAuth`, `microsoftOAuth`, `customOAuth`, `emailRegistration`, `guestMode`, `adminLoginDisabled`, `needsSetup`; add `passwordReset` (7.3). Desktop: `window.reqspaceSetup` (exists: `checkServer`, `hostedUrl`, `pickDbFolder`, `defaultDbDir`, `choose`) and `window.electron` (exists: `workOffline`, `changeConnection`, `desktopInfo`).
- Block 1: `OAuthButtons` (exists, test ids `oauth-<provider>`), then **Sign in with email** (`login-with-email`) opening the form: `login-email` (label **Email**, `type="email"`, `autocomplete="email"`), `login-password`, `login-forgot`, `login-submit`, `login-error`, `login-email-back`. Waiting for Google: `google-wait`, `google-cancel`. Footer: `login-register` or `login-no-signup-hint` (exists).
  - With no OAuth provider the form is open from the start. `needsSetup` (first admin) keeps today's form as it is.
  - Choosing email while Google waits cancels the wait.
  - On a 401 from `POST /api/auth/login` the client shows **"The email or password is wrong."** (client-side mapping; the server keeps `{ message: 'Invalid credentials' }`, so API clients and 429/403 texts are untouched). Both fields get `aria-invalid`, password cleared and focused (as today).
  - Empty form: "Enter your email and your password." `adminLoginDisabled` hints stay.
- Block 2 (`block-offline`): web shows it only when `guestMode`, button `login-work-offline` calls today's `ContinueWithoutAccount` logic (`auth-continue-guest` behaviour; keep that test id on the same button or alias it). Desktop: `login-work-offline` opens `offline-confirm` with `offline-folder`, `offline-change-folder` (`reqspaceSetup.pickDbFolder()`), `offline-cancel`, `offline-start` (`reqspaceSetup.choose({ mode: 'local', dbDir, offline: true })`).
- Block 3 (`block-self`), **desktop only** (`window.reqspaceSetup` present and the page runs in Electron): `self-url`, `self-connect`, `self-error`, `self-connected`, `self-change`, `self-online`. Connect calls `reqspaceSetup.checkServer('self', address)` (exists, same errors, 6 s timeout); on `{ url }` it calls `choose({ mode: 'remote', url })`, which reloads the window on that server's `/login`. "Disconnect, use reqSpace online" = `choose({ mode: 'remote', url: await hostedUrl() })`.
- New page **`/forgot-password`** (`ForgotPasswordPage.tsx`, inside `GuestGuard` like `/register`): test ids `reset-request`, `reset-email`, `reset-send`, `reset-error`, `reset-google-hint`, `reset-back`; after 202 the same page shows `reset-sent`, `reset-sent-text`, `reset-resend`, `reset-resent`. Client checks: empty → "Enter your email.", not an email → "Enter a valid email address." 429 → the server message.
- New page **`/reset-password?token=…`** (`ResetPasswordPage.tsx`, `GuestGuard`): `reset-checking` → `GET verify`; ok → `reset-form` (`reset-for`, `reset-new`, `reset-confirm`, `reset-save`, `reset-error`); 400 → `reset-bad` (`reset-bad-text`, `reset-new-link` → `/forgot-password`, `reset-back`); 200 → `reset-done` (`reset-done-text`, `reset-signin` → `/login?email=<email>`, which fills Email and focuses Password). Client checks before sending: empty → "Enter a new password and confirm it.", < 8 → "Password must be at least 8 characters long.", differ → "Passwords do not match." (confirm cleared). Reuse the layout of `CompleteRegistrationPage.tsx`.
- `login-forgot` with `passwordReset: false` shows `login-forgot-hint` ("This server can't send email. Ask your workspace admin to reset your password.") instead of navigating.

### 7.2 Desktop (Electron)
- **Replaces `setup.html` (approved).** With no saved connection, `main.js` loads the hosted server's `/login` (`HOSTED_URL`), and the login page shows blocks 2 and 3 from `window.reqspaceSetup`. If the hosted server can't be reached at first start, fall back to a local page with the same layout and no block 1, showing "Can't reach reqSpace online. Check your internet connection and try again, or continue offline." plus **Try again**. (Keep `setup.html` as that fallback, restyled to this layout, or a new file in its place; same IPC.)
- File > Change connection (`reqspace:change-connection`, exists) opens this page with the current connection shown (connected server in block 3, or the offline folder).
- `setup-choice` / `check-server` IPC are reused unchanged. Their sender check (`main.js` line ~23: only `setup.html` or the app URL) must allow the login page of the hosted and the connected self-hosted server; it does today via `isAppUrl`; confirm for the hosted URL before a connection is saved.
- The reset email link opens in the system browser on the server's web address; the user then signs in in the app. Nothing to add in Electron.

### 7.3 Server (`server/src/routes/auth.ts`, `utils/mailer.ts`, `schemas/auth.schemas.ts`)
- `GET /api/auth/config`: add `passwordReset: smtpReady(config.auth.smtp) && !!publicUrlOf(config)` (same as `emailRegistration` today).
- **`POST /api/auth/password/forgot`** body `{ email }` (zod `forgotPasswordSchema`: `email: z.string().trim().email('Invalid email')`, strict).
  - 403 `{ message: 'Password reset by email is not available' }` when `passwordReset` is false.
  - Otherwise always **202 `{ message: 'If this address has an account, an email is on its way.' }`**, same body and similar timing for every address (do the lookup and send the mail after answering, like `/register/request`).
  - Rate limit: a new `resetLimiter` (per IP, 1 h window, `getServerSettings().rateLimit.registerMax` or a new `resetMax`, message "Too many reset requests — please try again later.") plus at most 3 mails per address per hour (silently skipped, still 202).
  - User found, `status === 'active'`, `passwordHash` non-empty, and not (`isSuperAdmin && adminLoginDisabled`): send the **reset mail** (`resetMail(link, origin)` in `mailer.ts`, same HTML frame as `signupMail`). Link `<publicUrl>/reset-password?token=<jwt>`.
  - User found, active, `passwordHash` empty (OAuth / `authType: 'sso'`): send the **"How you sign in" mail** (`ssoSignInMail(origin, providerLabels)`, labels of the enabled OAuth providers from config, e.g. "Google"). Link `<publicUrl>/login`.
  - Anything else: no mail. Audit `auth.password_reset_requested` (with `userId` when found).
- **Token**: `jwt.sign({ purpose: 'reset', uid, v: <tokenVersion>, h: <first 16 hex of sha256(passwordHash)> }, getJwtSecret(), { algorithm: 'HS256', expiresIn: '1h' })`. Valid only if `purpose === 'reset'`, the user exists and is active, and `v` and `h` still match: one use, and void after any password change or sign-out-everywhere.
- **`GET /api/auth/password/verify?token=`** → 200 `{ email }`, or 400 `{ message: 'This link is invalid or has expired' }`.
- **`POST /api/auth/password/reset`** body `{ token, password }` (zod: `token: z.string().min(1).max(2000)`, `password: registerSchema.shape.password`, strict; < 8 → 400 'Password must be at least 8 characters').
  - Bad token → 400 `{ message: 'This link is invalid or has expired' }`.
  - Sets `passwordHash` (bcrypt, `BCRYPT_ROUNDS`), `mustChangePassword: false`, `tokenVersion + 1`; `AccessTokenRepository.revokeAllForUser(id, 'password_reset')`; `disconnectUserSockets(id)`; audit `auth.password_reset`; sends the **password changed** mail. 200 `{ message: 'Password changed', email }`. Does not sign in (no cookie).
  - Same `resetLimiter`.
- Login: no change (`findByEmail`; 401 'Invalid credentials' stays on the wire).

### 7.4 Tests to add or update (existing files only)
- `tests/e2e/auth/auth-session.spec.ts:384` asserts "Enter your username or email and your password." → "Enter your email and your password." Add there: the wrong-password text "The email or password is wrong.", the "Email" label, Forgot password with `passwordReset` off (hint) and on (request page, same 202 screen for a known and an unknown address).
- No test asserts the text "Invalid credentials" or the label "Username or Email" (checked: e2e and client tests assert only the 401 status: `auth-api-security.spec.ts:34`, `admin-users.spec.ts:86`, `server/src/tests/auth.e2e.test.ts:91`). They stay green.
- Server jest: add to `server/src/tests/auth.e2e.test.ts`: forgot → 202 for known, unknown, SSO-only and suspended addresses (mail sent only to the right ones, with the right template; mock `sendMail`); verify ok / expired / reused; reset sets the hash, bumps `tokenVersion`, revokes access tokens, a second use → 400; short password → 400; rate limit → 429.
- Electron: `tests/e2e/platform/electron-app.spec.ts` drives `setup.html` (`desk-opt-hosted|offline|self`, `desk-url`, `desk-continue`, `desk-error`, `desk-db-dir`, `desk-browse`) and the login page's `login-work-offline` / `login-change-server`: about 22 lines. They move to the new test ids (`block-offline`, `offline-start`, `self-url`, `self-connect`, `self-error`, `offline-change-folder`, ...). `login-change-server` is replaced by `self-change` / File menu.
- Reset page e2e (mail captured with the existing SMTP test setup, if any; otherwise call the token endpoint path through a server test hook): into `tests/e2e/auth/auth-session.spec.ts`.

### 7.5 What exists today (for reference)
- Mail: `server/src/utils/mailer.ts` (`smtpReady`, `sendMail` via nodemailer, `signupMail`). Link origin: `publicUrlOf(config)`. Pattern: `/register/request|verify|complete` in `routes/auth.ts`. Password rule: `registerSchema` (8+). Session revoke: `/change-password` (bumps `tokenVersion`, revokes access tokens). Admin reset: `routes/admin.ts` sets a temporary password with `mustChangePassword`.
- Users have no username; login is `UserRepository.findByEmail`. OAuth users are created with `passwordHash: ''`, `authType: 'sso'`, and the provider is not stored.

### 7.6 Store and hot paths
- Desktop keeps the chosen connection (hosted URL, self-hosted URL, or offline + database folder) in its existing config (`main.js` `readConfig`). Web stores nothing new (guest mode already uses `reqspace-mode`). The server stores nothing new for reset (stateless signed token; the per-address mail cap can be in memory like `failedLogins`).
- Page load: one `GET /api/auth/config`. Nothing on Send or env switch; the screen shows only when signed out.
