# Secrets inventory

Moved out of the README (names and locations only; never add values).

Every credential the project needs, where it lives, and how to set it. **Names and locations only — no values are recorded here, and none should ever be added.** This repository is public; a value committed to it is disclosed the moment it is pushed, and rewriting history does not un-disclose it.

### First-run setup

When the database has no superadmin, the login page becomes a "Create the admin account" form (name, username or
email, password of at least 8 characters). It is open to whoever reaches the server first, so complete it before
exposing the service. Once an admin exists, `POST /api/auth/setup` returns 409. To reset the admin, delete the
superadmin row from the users table; the setup form is offered again on the next page load, no restart needed.

### Server environment

Set in a `.env` file in the directory the server starts from (gitignored; `server/.env` when started from `server/`), or as a Kubernetes Secret / ConfigMap in a cluster. `NODE_ENV` and `PORT` are also set by the Dockerfile and `k8s/configmap.yaml`.

| Variable | Purpose | Notes |
|---|---|---|
| `NODE_ENV` | `production` enables production behaviour (secure cookies, CORS off, generic error messages) | Default: `production`. Only `pnpm dev` (ts-node-dev) defaults to `development`; tests set `test` |
| `PORT` | API listen port | Default `3005` |
| `CLIENT_DIST_PATH` | Built client to serve | Relative to `server/`; default `../client/dist` |
| `MAX_BODY_SIZE` | Max JSON/form body size | Default `5mb` |
| `JWT_SECRET` | Signs and verifies session JWTs | Required. Generate on the login page or `openssl rand -hex 32`; see the warning below |
| `DB_STORAGE_PATH` | SQLite file path | Default: `./data.sqlite`; with `NODE_ENV=production`, `<APPDATA or ~/.config>/reqspace/data.sqlite` |
| `DB_CONNECTION_STRING` | SQL connection string (host, credentials, database) | Used for postgres, mysql and mssql. **Embeds the password** — treat the whole string as a secret |
| `REDIS_URL` | Shared rate-limit store | Optional; **may embed a password** |
| `CERT_ENCRYPTION_KEY` | 64-hex-char AES-256-GCM key sealing client-certificate keys and the credentials in Admin → Settings | Required for saving credentials in Settings. Generate on the login page or `openssl rand -hex 32`; losing it makes sealed values unreadable |

OAuth providers, SMTP, cookie security, rate limits, trust proxy, allowed origins, error-log options and the OAuth redirect allowlist are **not** environment variables: they live in the database and are edited in Admin → Settings (see *Server & Security settings* in the README).

> ⚠️ **`JWT_SECRET` and `CERT_ENCRYPTION_KEY` — read this before deploying.** Both come from the environment only; the server never creates or stores them. If `JWT_SECRET` is missing, the API answers 503 until it is set. The login page shows which of the two are missing and has a **Generate** button for each: it creates the value in your browser, you copy the `NAME=value` line into the server's environment variables (a `.env` file works) and restart. The same two values must be set on every replica. `utils/secrets.ts` rejects a list of known placeholder and publicly leaked `JWT_SECRET` values, a `JWT_SECRET` shorter than 32 characters in production, and a `CERT_ENCRYPTION_KEY` that is not 64 hex characters. Keep a copy of both somewhere safe: a lost `CERT_ENCRYPTION_KEY` makes the sealed credentials unreadable, and a changed `JWT_SECRET` signs everyone out.
>
> `k8s/secret.yaml` used to ship `JWT_SECRET` as the base64 of `change_me_in_production`, and that string was *not* on the rejection list — so any cluster applying the manifest booted with a signing key published in this public repository. **The value is now removed from the manifest and rejected at startup.** Because it was committed, it is permanently burned: **if you ever deployed that manifest, rotate `JWT_SECRET` now.** Rotation invalidates every existing session automatically, which is the intended effect. History rewriting is *not* required and should not be attempted.

### Runtime configuration stored in the database

These are **not** environment variables. They live in the `system_config` row (`id: 'global'`; JSON columns `auth`, `history`, `proxy`, `server`) and are entered through the Admin Dashboard at runtime. The secrets below are stored encrypted (AES-256-GCM, `CERT_ENCRYPTION_KEY`).

| Field | Purpose |
|---|---|
| `auth.googleOAuth.clientId` | Google OAuth application id |
| `auth.googleOAuth.clientSecret` | Google OAuth application secret |
| `auth.githubOAuth.clientId` / `clientSecret` | GitHub OAuth app credentials (redirect `<origin>/auth/github/callback`) |
| `auth.microsoftOAuth.clientId` / `clientSecret` / `tenantId` / `requireVerifiedEmail` | Microsoft Azure / Entra ID app registration (redirect `<origin>/auth/microsoft/callback`; scopes `openid email profile`). With `common`/`organizations`/`consumers`, work and school accounts need the `xms_edov` optional claim on the ID token while `requireVerifiedEmail` is on (default); or set a specific tenant |
| `auth.customOAuth.*` | Any standard OAuth2/OIDC provider (Keycloak, Okta, Authentik, ...): `name` (button label), `clientId`, `clientSecret`, `authorizeUrl`, `tokenUrl`, `userinfoUrl` (must return a verified `email`), `scope`. Redirect `<origin>/auth/custom/callback` |
| `auth.smtp.user` | SMTP account |
| `auth.smtp.pass` | SMTP password |
| `proxy.username` | Upstream proxy credentials |
| `proxy.password` | Upstream proxy credentials |

`GET /api/admin/config` and `PUT /api/admin/config` mask these on read.
`GET /api/admin/export/:workspaceId` no longer includes the config in its dump at all, so a workspace export
carries no instance-wide credentials. Import does not write them either.

### Per-user secrets stored in the database

| Field | Purpose | Status |
|---|---|---|
| `users.clientCertificates[].passphrase` and key material | Client TLS certificates for mutual-auth requests | **Encrypted with AES-256-GCM**, and excluded from `GET /api/auth/me`. |
| `users.passwordHash` | bcrypt hash, cost 12 everywhere | OK |

The client no longer persists request credentials to browser `localStorage`: bearer tokens, basic-auth
passwords, API keys and sensitive header values are stripped before every write, and a store migration wipes
what earlier builds had already saved. A reloaded tab therefore reopens on the right auth type with empty
fields, by design. **Still outstanding:** nothing. All noted items (SEC-3, SEC-4, SEC-8) have been completed.

### CI / CD

GitHub Actions repository secrets, used by `.github/workflows/docker-publish.yml`:

| Secret | Purpose |
|---|---|
| `DOCKERHUB_USERNAME` | Docker Hub login |
| `DOCKERHUB_TOKEN` | Docker Hub access token — use a scoped token, not an account password |

### Test-only

Optional. Read by `test-all-dbs.ps1`; when unset, that backend is skipped.

`TEST_DB_POSTGRES_URL` · `TEST_DB_MYSQL_URL`

### Where secret material is allowed to live

| Path | Tracked in git | Contains |
|---|---|---|
| `server/.env` | ❌ gitignored | Real values |
| `server/.env.example` | ✅ tracked | Placeholders and documentation only |
| `k8s/secret.yaml` | ✅ tracked | Nothing — the `data:` block is deliberately empty. `deployment.yaml` consumes it via `envFrom: secretRef`, so the object must exist but may be empty. Real cluster values come from a sealed secret or an external secrets manager |

Before adding any new credential: put the name and a placeholder in `server/.env.example`, add a row to this table, and confirm the file holding the real value is gitignored.

