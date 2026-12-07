<p align="center">
  <img src="client/public/reqspace-logo.jpg" alt="ReqSpace logo" width="120">
</p>

<h1 align="center">ReqSpace</h1>

<p align="center">A self-hosted, open-source web API client: send HTTP, WebSocket, Socket.IO, SSE and Kafka requests, organize them in collections, and share them with your team.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: ISC" src="https://img.shields.io/badge/license-ISC-blue.svg"></a>
  <a href="https://hub.docker.com/r/itayp/reqspace"><img alt="Docker pulls" src="https://img.shields.io/docker/pulls/itayp/reqspace"></a>
  <a href="https://github.com/Itayp1/reqspace/releases/latest"><img alt="GitHub release" src="https://img.shields.io/github/v/release/Itayp1/reqspace"></a>
</p>

<p align="center">
  <a href="https://reqspace-docs.aidigitalservices.org">Documentation</a> ·
  <a href="https://reqspace-docs.aidigitalservices.org/windows">Windows download</a> ·
  <a href="https://hub.docker.com/r/itayp/reqspace">Docker Hub</a> ·
  <a href="https://github.com/Itayp1/reqspace/issues">Issues</a>
</p>

<p align="center">
  <img src="docs/store-assets/screenshot-1-send-request.png" alt="ReqSpace: a collection, an environment variable in the URL and a JSON response" width="800">
</p>

ReqSpace is a self-hosted, open-source alternative to Postman, Insomnia, Hoppscotch and Bruno: your collections, environments and history stay on a server you run. It runs in your browser (and as a Windows desktop app), backed by a Node.js server that supports several databases and built-in authentication.

## ✨ Features

- **🌐 Complete HTTP client:** GET, POST, PUT, DELETE, PATCH, OPTIONS and more, with full control over headers, query parameters and body (JSON, text, XML, form-data, x-www-form-urlencoded, GraphQL). Code snippets for cURL, JavaScript (fetch, axios), Python (requests, httpx), Go and C#.
- **🔌 WebSocket, Socket.IO and SSE:** connection tabs for `ws`/`wss` sockets, Socket.IO (events, custom engine path) and Server-Sent Events.
- **📨 Kafka events:** consume a topic (group, partition, offset, commit on read) from a connection tab. Kafka, and WebSockets that need custom headers or SSL settings, run in the Windows desktop app because browsers cannot do them.
- **📂 Collections & folders:** organize requests in collections and nested folders; auth can be set at collection and folder level and inherited.
- **🔄 Environments & variables:** multiple environments (Local, Staging, Prod) plus global, collection and personal variables, usable as `{{variables}}` in URLs, headers and bodies; secret variables are encrypted at rest. A right-click popover shows which scope a variable resolves from and which values it overrides, and dynamic variables are supported.
- **📜 Scripts & tests:** pre-request and test scripts with a Postman-compatible `pm` API (`pm.test`, `pm.expect`, `pm.sendRequest`, ...), run in a sandboxed Web Worker; request chaining with `setNextRequest`; a response visualizer tab.
- **▶️ Collection runner & load tester:** run a collection with iterations and CSV data and export the results, and fire a request repeatedly with set concurrency.
- **📥 Import & export:** import Postman collections (v2.0 and v2.1) and Postman environments, OpenAPI / Swagger, cURL commands, raw HTTP requests and WSDL (SOAP); export collections as Postman v2.1 and environments in Postman format.
- **🔐 Request authentication:** Bearer, Basic, API key and OAuth 2.0 per request, client TLS certificates (mutual TLS), an optional HTTP proxy, a cookie manager and a request console.
- **🗂️ Shared workspaces:** every user gets a personal workspace and can create more for a team. A workspace holds its own collections and environments; invite people by email or with expiring invite links (1 hour or 1 day, optionally single-use) as viewer, editor or owner, mark a workspace public (read-only for every user), and follow its activity feed. Duplicate a workspace, copy collections, requests and environments between workspaces, or fork a shared collection into your personal workspace with auto-sync of upstream changes. Admins can export and import a workspace as JSON.
- **🔗 Sharing:** public, revocable share links for collections, generated documentation per collection, and request comments.
- **🔑 Sign-in:** built-in local accounts, plus Google, GitHub, Microsoft (Entra ID) and any custom OAuth2/OIDC provider (Keycloak, Okta, Authentik, ...), configured in the admin UI without a restart.
- **🤖 Access tokens for agents:** a signed-in user who is not a super admin creates an access token in Global Settings → Access tokens (confirming with the current password; an account that signs in only through SSO must have signed in within the last 10 minutes) (expires after 7, 30 or 90 days, creation is refused once the user has 20 active tokens; this is a check at creation, not a lock, so simultaneous requests can exceed it slightly). Send it as `Authorization: Bearer <token>` to the REST API and it acts as that user, with the permissions the user has at the time of each call. The value is shown once and only its SHA-256 is stored. Revoke it in the same tab; changing the password revokes that user's active tokens in a separate step right after the new password is saved (if that step fails the request errors and the tokens stay valid), signing out does not. A token cannot create or revoke tokens, sign out, change the password, or change the proxy, TLS and client certificate settings, and it never reads the stored proxy password. Access tokens do not apply to the desktop app's `--offline` mode, where every request is signed in as the local user and the header is ignored. Every endpoint the token can call is listed in the API docs: Swagger UI at `/api/docs/`, the OpenAPI 3.1 document at `/api/openapi.json` (sign-in or token required), generated from the routes and their request schemas, so it always matches the server. The API only reads and changes data (workspaces, collections, folders, requests, environments, history, ...); it never sends a saved request from the server: the agent sends it from its own machine, as the browser does.
- **👥 Roles & admin dashboard:** role-based access control, user management, SMTP, rate limits and security settings, an error log, and an encrypted full-system backup and restore.
- **📜 History & audit log:** every request is kept in your personal, searchable history, and system-wide changes are audited.
- **⌨️ Productivity:** request tabs (duplicate, reorder, close others), global search across collections, folders, requests and URLs (`Ctrl+K`), remappable shortcuts for search, save and send, bulk editing of headers and parameters, JSON path filtering of responses, and a light and dark theme.
- **⚡ Live sync:** changes made by one user appear in other open clients in real time (Socket.IO, with an optional Redis adapter for several replicas).
- **📦 Multi-database:** SQLite, PostgreSQL, MySQL and SQL Server (`mssql`).
- **🖥️ Desktop app & browser extension:** a Windows desktop app with an offline single-user mode, and a transport browser extension that lets the web app send requests without CORS limits.
- **🐳 Docker ready:** a multi-stage image published on Docker Hub as `itayp/reqspace`.

## 🛠️ Tech Stack

- **Frontend:** React, TypeScript, TailwindCSS, Zustand (State Management), Vite/Rolldown
- **Backend:** Node.js, Express, TypeScript, Sequelize (SQL)
- **Containerization:** Docker, GitHub Actions
- **Desktop:** Electron (Windows)

## 🐳 Quick Start (Docker)

Tags are exact versions (there is no `latest` tag). Pick one from the [Tags tab on Docker Hub](https://hub.docker.com/r/itayp/reqspace/tags), for example `1.7.60`.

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
  itayp/reqspace:1.7.60
```

Open http://localhost:3005 and create the admin account on the first screen. Keep `reqspace.env`: without `JWT_SECRET` the API answers 503, and `CERT_ENCRYPTION_KEY` encrypts the credentials stored in Settings.

For PostgreSQL or MySQL, set `DB_CONNECTION_STRING` in `reqspace.env` instead of `DB_STORAGE_PATH`, for example `DB_CONNECTION_STRING=postgres://reqspace:change-me@reqspace-db:5432/reqspace`. All settings: https://reqspace-docs.aidigitalservices.org/configuration

## 💻 Local Development

If you want to contribute or run the project locally:

### Prerequisites
- Node.js (v20+ or v22+ recommended)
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
   *By default, ReqSpace uses a local SQLite database requiring zero configuration!*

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

```bash
git clone https://github.com/Itayp1/reqspace.git && cd reqspace
npm run setup    # pnpm install + build, server and client
npm run start    # serves API and client on :3005
```

Needs Node and pnpm (`corepack enable`). Variables come from the process environment (pm2, shell,
systemd); `server/.env` only fills the ones that are not already set, and is optional. To run it
under pm2 instead: `pm2 start dist/index.js --name reqspace --cwd server`. The Electron desktop app
is `npm run start:desktop`.

### Build the Docker image yourself

```bash
docker build -t reqspace .
```

Builds client and server inside the image (see the `Dockerfile`).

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

ReqSpace picks the database from the scheme of `DB_CONNECTION_STRING`: `postgres://`, `mysql://` or `mssql://`. Without it, SQLite is used. Set it in server/.env:

```env
# postgres, mysql or mssql. Leave unset for SQLite.
DB_CONNECTION_STRING=postgres://user:password@host:5432/reqspace
```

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
| Session cookie `Secure` flag | Auto | Auto = secure in production only. *Never* is the opt-out for HTTP-only self-hosting (it also turns off HSTS / upgrade-insecure-requests) |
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
OAuth2 token/secret, NTLM password) and your personal proxy password. They are sealed on write and opened on
read, so the app and exports behave as before; a database dump or backup shows only ciphertext. Plaintext
from older versions, and values written before a key existed, are sealed when an admin runs **Admin → Server → Stored secrets → Encrypt stored secrets now** (nothing is changed at startup). Headers, bodies, URLs and history are **not** encrypted.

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

Windows guide: https://reqspace-docs.aidigitalservices.org/windows. Download the latest Windows installer from [Releases](https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Setup.exe).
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

The app updates itself from new releases. A release is published when `version` in `package.json` becomes a new `X.Y.0`
(major or minor); patch bumps do not build the desktop app.

A ReqSpace server is always online and always requires sign-in. Single-user offline mode exists only in the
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
1. Log in to ReqSpace with an Admin account.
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
in `system_config.auth.googleOAuth` (see *Runtime configuration stored in the
database* above) rather than an env var, you can set it directly against the
database instead — useful for scripted/CI setup: read the row, JSON-merge in
`{ enabled: true, clientId, clientSecret }`, write it back. Same effect as
the admin form. Treat this like any other write to a production database —
credentials belong in gitignored files or a secrets manager, never inline in
a script or committed anywhere.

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
