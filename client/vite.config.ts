/// <reference types="vitest/config" />
import { defineConfig, createLogger, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseChangelog } from './src/utils/changelog.ts';

// The dev proxy logs a full stack for every websocket a closing page leaves half-open; it is not actionable.
const logger = createLogger();
const logError = logger.error;
logger.error = (msg, options) => {
  if (/ws proxy (socket )?error/.test(msg) && /ECONNABORTED|ECONNRESET/.test(String(options?.error?.message ?? msg))) return;
  logError(msg, options);
};

// The script sandbox worker must not reach the API (its cookie-bearing fetch); pm.sendRequest is the only way out.
// Same policy as the server's (server/src/index.ts); the built worker is assets/worker-*.js.
const SANDBOX_CSP = "connect-src 'none'; worker-src 'none'";
const sandboxCspMiddleware = (req: any, res: any, next: () => void) => {
  if (/sandbox\/worker|assets\/worker-/.test(req.url ?? '')) res.setHeader('Content-Security-Policy', SANDBOX_CSP);
  next();
};
const sandboxCsp = {
  name: 'sandbox-csp',
  configureServer(server: any) { server.middlewares.use(sandboxCspMiddleware); },
  configurePreviewServer(server: any) { server.middlewares.use(sandboxCspMiddleware); },
};

// Unique per build: baked into the bundle and written to dist/version.json, which the server announces over the socket.
const BUILD_ID = String(Date.now());

// Shown in Settings > About. Docker builds pass APP_VERSION (the client stage has no root package.json); local builds read it.
const APP_VERSION = process.env.APP_VERSION || (() => {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')).version; } catch { return 'dev'; }
})();

// What's new: CHANGELOG.md (repo root; the Docker build copies it in) parsed here, so the bundle carries the list and nothing is fetched.
const CHANGELOG = (() => {
  try { return parseChangelog(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf-8')); } catch { return []; }
})();

// A git worktree links node_modules to the parent checkout. Vite follows the link, so assets a package loads by URL
// (xmllint.wasm, fonts) get a path outside this folder and the dev server answers 403. Allow the real folder too;
// in a normal install it is this folder's own node_modules, already inside the default.
const CLIENT_ROOT = fileURLToPath(new URL('.', import.meta.url));
const REAL_NODE_MODULES = (() => { try { return [realpathSync(CLIENT_ROOT + 'node_modules')]; } catch { return []; } })();

export default defineConfig({
  // e2e runs pass their own cache dir (see playwright.config.ts); normal dev keeps node_modules/.vite.
  ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
  customLogger: logger,
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID), __APP_VERSION__: JSON.stringify(APP_VERSION), __CHANGELOG__: JSON.stringify(CHANGELOG) },
  plugins: [
    tailwindcss(),
    react(),
    sandboxCsp,
    {
      name: 'version-file',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ buildId: BUILD_ID }) });
      },
    },
  ],
  // Fonts are never inlined as data: URLs: the server's content policy lets fonts come from files only.
  build: { assetsInlineLimit: (file: string) => (/\.(woff2?|ttf)$/.test(file) ? false : undefined) },
  // Monaco is a huge lazily-imported module: transform it up front so the first editor does not
  // time out fetching it when the dev server is busy.
  optimizeDeps: { include: ['monaco-editor', '@monaco-editor/react', 'chai', 'lodash', 'crypto-js', 'ajv', 'ajv-draft-04', 'uuid'] },
  server: {
    warmup: { clientFiles: ['./src/components/common/monacoEditorImpl.ts'] },
    // ../server/src/utils: the pure parsers the guest-mode import / export shares with the server.
    fs: { allow: [searchForWorkspaceRoot(CLIENT_ROOT), fileURLToPath(new URL('../server/src/utils', import.meta.url)), ...REAL_NODE_MODULES] },
    proxy: {
      '/api': {
        target: process.env.REQSPACE_PROXY_TARGET || 'http://localhost:3005',
        changeOrigin: true,
      },
      // The extension package and its version/changelog are served by the API.
      '/extension': {
        target: process.env.REQSPACE_PROXY_TARGET || 'http://localhost:3005',
        changeOrigin: true,
      },
      '/ws': {
        target: process.env.REQSPACE_PROXY_TARGET || 'http://localhost:3005',
        ws: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
  },
});
