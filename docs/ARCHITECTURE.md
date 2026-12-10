# Architecture

Moved out of the README.

## 🏛️ Architecture Decisions

Standing principles. The concrete work they imply is in [`TODO.md`](TODO.md).

1. **Client-side scripts are sandboxed.** Pre-request and test scripts belong in a Web Worker or a
   sandboxed iframe — never on the main thread with `window`, `localStorage` and the app's authenticated
   HTTP client in scope.
2. **Offline mode is loopback-only.** The `--offline` command-line flag (passed only by the desktop app; a server is always online and no env var can enable it) signs the local user in automatically, so the
   server binds to `127.0.0.1` and refuses any non-loopback peer. Header (`X-Auth-User`) authentication no longer exists.
3. **Strict input validation.** `zod` schemas on every endpoint that accepts a body — no `req.body`
   spread into a model.
4. **Proxying is not the central server's job.** Long-term, proxy requests are executed by external
   proxies or from the client station, not by the shared Reqspace server.
5. **SSRF to private networks is a feature, not a bug** — local network development is the point of an
   API client, and requests go from the user's machine. What the server itself opens (the admin SMTP test) reaches private
   hosts only with the admin setting `proxy.allowPrivateTargets`.
6. **SQL is first-class.** All DB access goes through repositories.
7. **The database is a test-matrix axis.** Anything that touches persistence is expected to run against
   every supported backend.
8. **Access tokens (agents) are opaque and act as their creator.** `authenticate` (`server/src/middleware/auth.ts`) accepts
   `Authorization: Bearer <access token>` after the `--offline` branch (which signs in the local user and never reads the header) and before the cookie check: the token is looked up by its SHA-256 (`access_tokens`,
   `AccessTokenRepository`), must be neither revoked nor expired, and its owner must be active, not a super admin and not
   awaiting a forced password change; then `req.user` is the owner, so permissions are the owner's live ones (no scopes) and no
   cookie is set. `tokenVersion` is not used (logout bumps it too); `POST /api/auth/change-password` revokes every active
   token of the user explicitly, as a separate step after the password is saved (not in one transaction). Token management (`/api/auth/access-tokens`), logout and change-password refuse a request that
   itself used a token.
9. **The API docs are generated from the routers.** `validate()` keeps its zod schema on the middleware, and
   `buildOpenApi` (`server/src/utils/openapi.ts`) walks the user routers mounted in `index.ts` (not auth, admin, bootstrap
   or errors) into OpenAPI 3.1, with request bodies from `z.toJSONSchema`. `GET /api/openapi.json` needs a sign-in or a
   token; Swagger UI (`swagger-ui-dist`) is served at `/api/docs/`, mounted before the `/api` routers whose
   `router.use(authenticate)` would answer 401 for it. The server never sends a user's saved request.

## 📈 Scalability Targets

The working targets are **10,000 workspaces, 100,000 collections, 100,000+ requests** (design headroom to
20M) and **10,000 concurrent sockets**. They drive five requirements — indexing on every foreign key, cursor
pagination with lazy-loaded tree nodes, granular socket deltas instead of whole-tree refetches, cached RBAC
and system config, and a Redis adapter with sticky sessions.

Indexing shipped (migrations `001`-`003`, applied through `umzug` on boot). The other four have not:
opening a workspace still issues 1 + 2×N HTTP requests, nothing but history paginates and it uses offsets
with no cap, socket events trigger whole-tree refetches, and there is no Redis adapter behind
`replicas: 2`. Status and remaining work: [`TODO.md`](TODO.md) `PERF` and `SOCK`.


## Working on this repo (humans and agents)


* **Build after changing code.** PM2 serves the built output — see *Build & Deploy* in the README.
* **Never leave background processes running.** Kill any dev server, test runner or watcher you started
  before you finish.
* **No DB access outside a repository.** `server/src/repositories/*` is the only place allowed to import
  a Sequelize model.
* **Every change ships a test** that fails before it and passes after.
