# Security policy

## Supported versions

Only the latest release receives security fixes. The desktop app updates itself from new GitHub Releases;
a server install should follow the latest `itayp/reqspace` image.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on <https://github.com/Itayp1/reqspace/security/advisories/new>.

Include the version, steps to reproduce and the impact. You can expect an acknowledgement within a few days;
fixes are released as a new version and credited in the release notes unless you prefer otherwise.

## Scope

In scope: authentication and authorization, secret storage, the desktop app's IPC bridge, the public share links.
Out of scope: findings that need an already-compromised server or machine, and denial of service by an
authenticated admin.

## Running behind a reverse proxy

By default the server trusts no proxy headers, so every client appears to come from the proxy's address and shares one
login rate-limit bucket. Behind Traefik, nginx, a Cloudflare Tunnel or similar, set **Admin > Settings > Server > trust
proxy** to the number of proxies between the browser and the app. Too low and users share limits; too high and clients
can forge their address with `X-Forwarded-For`. The right number depends on your deployment.

## Known dependency advisories (accepted)

`pnpm audit` in `server/` reports `tar` (< 8) advisories, reached through `sqlite3 -> node-gyp -> tar`. They concern
extracting untrusted tar archives. We accept them for now because:

- `tar` is not loaded by the server at runtime. It is only used by `node-gyp` at install time, to unpack the
  Node.js headers from nodejs.org, and the Docker runtime image has no build toolchain.
- `sqlite3` installs from a prebuilt binary (`prebuild-install`), so `node-gyp` does not even run for it. Only
  `better-sqlite3` (dev dependency, used by the e2e tests) compiles from source.
- Upgrading is blocked upstream: `node-gyp` (latest 13.1.0) still depends on `tar@^7`, `sqlite3` accepts only
  `node-gyp@12.x`, and forcing `tar@8` breaks native builds (`extract needs input or file`).

Remove this note once a `node-gyp` release supports `tar@8` and `pnpm audit` is clean.
