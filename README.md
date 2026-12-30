<p align="center">
  <img src="client/public/reqspace-logo.jpg" alt="reqSpace logo" width="120">
</p>

<h1 align="center">reqSpace</h1>

<p align="center">A self-hosted, open-source web API client: send HTTP, SOAP, WebSocket, Socket.IO, SSE and Kafka requests, organize them in collections, and share them with your team.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: ISC" src="https://img.shields.io/badge/license-ISC-blue.svg"></a>
  <a href="https://hub.docker.com/r/itayp/reqspace"><img alt="Docker pulls" src="https://img.shields.io/docker/pulls/itayp/reqspace"></a>
  <a href="https://github.com/Itayp1/reqspace/releases/latest"><img alt="GitHub release" src="https://img.shields.io/github/v/release/Itayp1/reqspace"></a>
</p>

<p align="center">
  <a href="https://reqspace-docs.aidigitalservices.org">Documentation</a> ·
  <a href="https://reqspace-docs.aidigitalservices.org/desktop">Desktop download</a> ·
  <a href="https://hub.docker.com/r/itayp/reqspace">Docker Hub</a> ·
  <a href="https://github.com/Itayp1/reqspace/issues">Issues</a>
</p>

<p align="center"><strong>Try it now:</strong> open the <a href="https://reqspace.aidigitalservices.org">public instance</a>; no account needed to start.</p>

<p align="center">
  <img src="docs/store-assets/screenshot-1-send-request.png" alt="reqSpace: a collection, an environment variable in the URL and a JSON response" width="800">
</p>

reqSpace is a self-hosted alternative to Postman, Insomnia, Hoppscotch and Bruno: your collections, environments and history stay on a server you run. It works in the browser and as a desktop app (Windows, macOS). The full guide is at **[reqspace-docs.aidigitalservices.org](https://reqspace-docs.aidigitalservices.org)**.

## ✨ Features

- **🌐 HTTP client:** every method, headers, params and bodies (JSON, XML, form-data, urlencoded, binary, GraphQL), file attachments and code snippets. [More](https://reqspace-docs.aidigitalservices.org/features)
- **🧼 SOAP / WSDL:** import a WSDL (with its XSD imports) into ready requests, validate requests and responses against the schema, generate sample responses, sign messages in with WS-Security UsernameToken, and refresh the WSDL when the service changes. [More](https://reqspace-docs.aidigitalservices.org/import-and-export)
- **🔌 WebSocket, Socket.IO, SSE and Kafka** connection tabs (Kafka and custom-header WebSockets in the desktop app). The desktop app can also send a request and wait for the Kafka message it causes. [More](https://reqspace-docs.aidigitalservices.org/websocket-socketio-sse-kafka)
- **📂 Collections & folders:** nested folders, inherited auth, drag and drop, copy and paste, Move to…, favorites, find and replace and bulk edit across a collection.
- **🔄 Environments & variables:** environments, globals, collection and personal variables, secrets encrypted at rest, and file variables. Give an environment a color and have it ask before sending. [More](https://reqspace-docs.aidigitalservices.org/environments-and-variables)
- **📜 Scripts & tests:** a Postman-compatible `pm` API, Express-style middleware, `axios`/`fetch`, request chaining; scripts reach only allowed hosts. Right-click a response value to create a test. [More](https://reqspace-docs.aidigitalservices.org/scripts-and-tests)
- **▶️ Runner:** run a collection 1 to 1000 times with a data file, export HTML, JUnit or JSON reports, or load-test one request.
- **📥 Import & export:** Postman, OpenAPI/Swagger, cURL, raw HTTP and WSDL in; Postman v2.1 out.
- **🔖 Saved responses:** save a response with its request, with secrets masked; exported as Postman examples. [More](https://reqspace-docs.aidigitalservices.org/saved-responses)
- **🔐 Request auth:** Bearer, Basic, API key, OAuth 2.0 token, WS-Security for SOAP, client certificates (mTLS) and a proxy (desktop app). [More](https://reqspace-docs.aidigitalservices.org/request-authentication)
- **🗂️ Team workspaces:** viewer, editor, owner and limited roles, invite links, forks that sync, live sync between users, a recycle bin and an audit log. [More](https://reqspace-docs.aidigitalservices.org/shared-workspaces)
- **🔒 Collection access:** every member opens every collection at their workspace role. A collection's Share dialog (People tab) only adds access: give a viewer Can edit on it, or give a Limited member Can view or Can edit, so you can invite someone for one collection. Workspace owners change a collection's people.
- **🧭 Environments attached to a collection:** attach the environments a collection runs on (Settings…, Environments tab; the first is its default). The default is picked when you open one of its requests with no environment, the runner and its Newman command start with it, and export, fork and public links carry it. A Limited member sees only the environments attached to the collections shared with them, with secret values hidden.
- **🔗 Sharing:** expiring public links with an access code, and offline HTML documentation for a collection.
- **📝 Descriptions:** write a Markdown description for each collection, folder (Settings…, Description tab) and request (Description tab); it is shown in View Documentation, the downloaded docs and on shared links (headings, bold, italic, lists, links, code, tables; raw HTML is shown as text, images as links). Up to 100,000 characters per edit; imported descriptions are kept whole.
- **🔑 Sign-in:** local accounts, Google, GitHub, Microsoft and any OAuth2/OIDC provider, set in the admin UI; guest mode to start without an account. [More](https://reqspace-docs.aidigitalservices.org/oauth-providers)
- **🤖 Access tokens and an agent skill** for the REST API (Swagger UI at `/api/docs/`). [More](https://reqspace-docs.aidigitalservices.org/api-and-access-tokens)
- **👥 Admin dashboard:** users (including password reset without email), workspaces, settings, error log and encrypted backup and restore. [More](https://reqspace-docs.aidigitalservices.org/admin-dashboard)
- **⌨️ Productivity:** tabs, `Ctrl+K` search, remappable shortcuts, response filters (JSONPath, XPath), history, light and dark theme.
- **📦 Databases:** SQLite, PostgreSQL, MySQL and SQL Server.
- **🖥️ Desktop app and browser extension:** the desktop app has an offline single-user mode; the Chromium extension sends requests without CORS limits. [More](https://reqspace-docs.aidigitalservices.org/browser-extension)

Not supported yet: importing Insomnia, HAR and Bruno files, exporting OpenAPI, gRPC, MQTT and NTLM.

## 🚀 Install the server

Run it with Docker or plain Node.js. Both serve the app on port 3005 and need two secrets, `JWT_SECRET` and `CERT_ENCRYPTION_KEY` (each `openssl rand -hex 32`). Full guide: [Docker](https://reqspace-docs.aidigitalservices.org/docker), [Configuration](https://reqspace-docs.aidigitalservices.org/configuration).

**Docker** (tags are exact versions; pick one from [Docker Hub](https://hub.docker.com/r/itayp/reqspace/tags)):

```bash
cat > reqspace.env <<EOF
JWT_SECRET=$(openssl rand -hex 32)
CERT_ENCRYPTION_KEY=$(openssl rand -hex 32)
DB_STORAGE_PATH=/data/reqspace.sqlite
EOF
docker run -d --name reqspace -p 3005:3005 --env-file reqspace.env -v reqspace-data:/data --restart unless-stopped itayp/reqspace:<version>
```

**Node.js 22** (no Docker):

```bash
git clone https://github.com/Itayp1/reqspace.git && cd reqspace
npm run setup
printf "JWT_SECRET=%s\nCERT_ENCRYPTION_KEY=%s\nDB_STORAGE_PATH=$PWD/data/reqspace.sqlite\n" $(openssl rand -hex 32) $(openssl rand -hex 32) > server/.env
npm start
```

Open http://localhost:3005 and create the admin account on the first screen (do it before exposing the server). For PostgreSQL, MySQL or SQL Server set `DB_CONNECTION_STRING` instead of `DB_STORAGE_PATH`. Behind a reverse proxy, set **Admin → Settings → Trust proxy** to `1`. Upgrading: back up, start the new version; the database migrates itself. Kubernetes manifests are in `k8s/`.

## 🖥️ Desktop app

Download for [Windows](https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Setup.exe) or [macOS (Apple Silicon)](https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Mac-arm64.dmg). It connects to your server or works offline on its own. The installed Windows app offers new versions and updates itself; the zip and the macOS app offer the download. The builds are not signed yet, so Windows and macOS warn on first run. [Guide](https://reqspace-docs.aidigitalservices.org/desktop)

## ⌨️ Command-line runner

The exported collection, environment and globals are Postman files, so **Newman** (Postman's own command-line runner) runs them in CI as they are and exits non-zero when a test fails. The runner's "Run in CI" panel builds the command from its settings. [Guide](https://reqspace-docs.aidigitalservices.org/command-line-runner)

```bash
npx newman run collection.json -e environment.json -g globals.json -d data.csv -n 3 --bail \
  --env-var apiKey="$APIKEY" -r cli,junit --reporter-junit-export results.xml
```

Pass secret variables from your CI's secrets with `--env-var` / `--global-var`. For an HTML report add `newman-reporter-htmlextra` and `-r cli,junit,htmlextra`. Requests that use reqSpace-only features (file fields and file bodies, `{{temp.x}}` files, WebSocket / Socket.IO / SSE connections, and scripts that call `use()` middleware, `axios`, `fetch`, `reqSpace.*`, `req.*`, `xpath()` or `pm.require()`) do not run under Newman; the panel lists them.

Without Node.js, or for those requests, use reqSpace's own runner in Docker:

```bash
docker run --rm -v "$PWD:/work" -w /work itayp/reqspace:<version> reqspace run collection.json -e environment.json -r junit -o results.xml
```

## 🆘 Locked out?

Run `docker exec -it reqspace node dist/cli/admin.js` (or `pnpm --dir server run admin` from a checkout) to set a new super-admin password.

## 💻 Development

```bash
cd server && pnpm install && pnpm run dev     # API on :3005
cd client && pnpm install && pnpm run dev     # web app on :5173
pnpm exec playwright test tests/e2e/<world>/  # e2e tests of one area
```

Built with React, TypeScript, Tailwind, Zustand and Vite on the client, and Node.js, Express and Sequelize on the server. More: [`docs/TESTING.md`](docs/TESTING.md), [`docs/SECRETS.md`](docs/SECRETS.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md). Before proposing a feature, check [`IGNORE.md`](IGNORE.md).

## ✍️ Code signing and privacy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). Windows installers are built only by GitHub Actions from this repository; committers, reviewers and approvers: [@Itayp1](https://github.com/Itayp1).

This program does not send any information to other systems unless the user or operator asks it to. The desktop app connects only to the server URL you configure (or its own local server offline) and checks GitHub Releases for updates. See [`PRIVACY.md`](PRIVACY.md).

## 📝 License

[ISC](LICENSE).
