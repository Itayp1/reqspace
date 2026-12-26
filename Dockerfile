# ── Builder ───────────────────────────────────────────────────────────────────
# Base images are pinned by digest; to take security updates, move the digest to the current one of the tag.
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS builder

WORKDIR /app

# Build dependencies for native modules (sqlite3; better-sqlite3 is test-only).
RUN apk add --no-cache python3 make g++ zip && corepack enable

# Install with the lockfile (reproducible) before copying source, so the
# dependency layers cache independently of code changes.
COPY client/package.json client/pnpm-lock.yaml client/.npmrc ./client/
RUN cd client && pnpm install --frozen-lockfile
COPY client ./client
# What's new: the client build bundles the changelog
COPY CHANGELOG.md ./CHANGELOG.md
# The app and the command-line runner (`reqspace run`) share the server's pure parsers (guest mode import / export, collection files).
COPY server/src/utils ./server/src/utils
ARG APP_VERSION=dev
RUN cd client && APP_VERSION=$APP_VERSION pnpm run build
# The command-line runner: the server's collection parser and the desktop app's HTTP sender.
COPY electron/httpRequest.js ./electron/httpRequest.js
RUN cd client && pnpm run build:cli

# The official extension .crx from the Chrome Web Store, fetched fresh at every build, for offline installs.
COPY extension ./extension
COPY scripts/fetch-extension-crx.js ./scripts/fetch-extension-crx.js
# Kept in its own folder so the runtime COPY works even when the download failed (the server then fetches it on demand).
RUN node scripts/fetch-extension-crx.js && mkdir -p crx && (mv reqspace-transport.crx crx/ 2>/dev/null || true)

COPY server/package.json server/pnpm-lock.yaml server/.npmrc ./server/
RUN cd server && pnpm install --frozen-lockfile
COPY server ./server
RUN cd server && pnpm run build

# Re-resolve server deps to production-only. Native addons are compiled here,
# while the build toolchain is still available, so the runtime image needs none.
RUN cd server && pnpm install --frozen-lockfile --prod

# ── Runtime ───────────────────────────────────────────────────────────────────
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400

WORKDIR /app

ENV NODE_ENV=production
# Single source of truth for the port across the stack (CR#17).
ENV PORT=3005

# Copy prebuilt artifacts and production node_modules only — no python/g++ in
# the final image.
COPY --from=builder /app/server/package.json ./server/package.json
COPY --from=builder /app/server/node_modules ./server/node_modules
COPY --from=builder /app/server/dist ./server/dist
# The agent skill template served by /api/auth/agent-skill.zip
COPY --from=builder /app/server/assets ./server/assets
COPY --from=builder /app/client/dist ./client/dist
COPY --from=builder /app/client/dist-cli ./cli
RUN chmod +x /app/cli/reqspace.mjs && ln -s /app/cli/reqspace.mjs /usr/local/bin/reqspace
COPY --from=builder /app/crx/ ./
# manifest.json + changelog.json: /extension/version.json tells installed extensions about updates.
COPY --from=builder /app/extension ./extension

# Run as the non-root user that ships with the base image.
RUN chown -R node:node /app && mkdir -p /data && chown node:node /data
USER node

WORKDIR /app/server

EXPOSE 3005

CMD ["node", "dist/index.js"]
