import './loadEnv';
import { crxManifestVersion } from './utils/zipDir';
import 'express-async-errors';
import express from 'express';
import http from 'http';
import net from 'net';
import { Server as SocketIOServer } from 'socket.io';
import { attachRedisAdapter } from './utils/redisAdapter';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import morgan from 'morgan';
import helmet from 'helmet';
import compression from 'compression';
import path from 'path';
import jwt from 'jsonwebtoken';

import authRouter from './routes/auth';
import workspacesRouter from './routes/workspaces';
import inviteLinksRouter, { inviteSignupRouter } from './routes/inviteLinks';
import invitesRouter from './routes/invites';
import collectionsRouter from './routes/collections';
import environmentsRouter from './routes/environments';
import historyRouter from './routes/history';

import adminRouter from './routes/admin';
import usersRouter from './routes/users';
import shareRouter from './routes/share';
import { presenceRoom } from './utils/collectionAccess';
import importExportRouter from './routes/importExport';
import { hasNul } from './middleware/validate';
import userProfileVariablesRouter from './routes/userProfileVariables';
import forksRouter from './routes/forks';
import filesRouter from './routes/files';
import trashRouter from './routes/trash';
import { FileRepository, capFileLimitToPacket } from './repositories/FileRepository';
import errorsRouter from './routes/errors';
import { recordError, recordHandledError } from './utils/errorReporter';
import { FpErrorRepository } from './repositories/FpErrorRepository';
import { CascadeRepository } from './repositories/CascadeRepository';
import { AuditLogRepository } from './repositories/AuditLogRepository';
import { SystemConfigRepository, getServerSettings } from './repositories/SystemConfigRepository';
import { UserRepository } from './repositories/UserRepository';
import { SqlWorkspace } from './db/sql-models';
import { getUserWorkspaceRole } from './middleware/rbac';
import { authenticate } from './middleware/auth';
import { buildOpenApi } from './utils/openapi';
import { checkEnvSecrets, getJwtSecret, warnMissingSecrets } from './utils/secrets';
import { sealPendingSecretsAtBoot } from './utils/sealAtRest';
import bootstrapRouter from './routes/bootstrap';
import { secretsGate } from './middleware/secretsGate';
import { dbDownBody } from './utils/dbGate';
import { rateLimit } from './middleware/rateLimit';
import { guardRequestTime } from './utils/requestDeadline';


const app = express();
const server = http.createServer(app);

// ג”€ג”€ DB state (updated during bootstrap) ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
let dbStatus: 'starting' | 'ok' | 'error' = 'starting';
let dbError: string | null = null;
let dbType: string = 'unknown';

// Browser origins allowed outside production: the Vite dev server plus the admin's
// "Allowed origins" setting. Read per request so a change applies without a restart.
// Any loopback port counts as a dev client (parallel Vite/test clients), plus the admin's list.
const isDevOrigin = (origin: string) => {
  try { const u = new URL(origin); if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return true; } catch { /* malformed -> not allowed */ }
  return getServerSettings().allowedOrigins.includes(origin);
};
const corsOrigin = (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) =>
  cb(null, process.env.NODE_ENV === 'production' ? false : !!origin && isDevOrigin(origin));

// Socket.io
export const io = new SocketIOServer(server, {
  // Mirrors the REST API's CORS policy: same-origin only in production,
  // the Vite dev server in development. '*' would let any site open an
  // authenticated socket against this server.
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  path: '/ws',
  // CORS only covers long-polling; a websocket upgrade carries the cookie from any same-site page,
  // so apply the same Origin rule as the REST API's non-GET check. No Origin = non-browser client.
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    if (!origin) return cb(null, true);
    let host: string | null = null;
    try { host = new URL(origin).host; } catch { /* malformed -> refused */ }
    const fwd = app.get('trust proxy') ? req.headers['x-forwarded-host'] : undefined;
    cb(null, !!host && (host === req.headers.host || host === fwd || (process.env.NODE_ENV !== 'production' && isDevOrigin(origin))));
  },
  });

// After socket.io has attached, so the guard runs before its handler too.
guardRequestTime(server);

/**
 * Verifies the socket's auth cookie against the DB, the same way the HTTP auth does
 * (active status and matching tokenVersion, so logout / password change revoke it).
 * `revoked` is true only when a validly signed token was rejected (SEC12).
 * Throws when the DB lookup fails, so a transient error never counts as a verdict.
 */
async function checkSocketAuth(socket: import('socket.io').Socket): Promise<{ userId: string | null; revoked: boolean; presenceUser?: { id: string; name: string; avatar?: string | null } }> {
  const anonymous = { userId: null, revoked: false };
  const token = socket.handshake.headers.cookie
    ?.split(';')
    .map(part => part.trim())
    .find(part => part.startsWith('token='))
    ?.slice('token='.length);
  const secret = getJwtSecret();
  if (!token || !secret) return anonymous;
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(token, secret) as jwt.JwtPayload;
  } catch {
    return anonymous;
  }
  if (!payload.sub) return anonymous;
  const user = await UserRepository.findById(String(payload.sub));
  if (!user || user.status !== 'active' || (payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
    return { userId: null, revoked: true };
  }
  return { userId: String(payload.sub), revoked: false, presenceUser: { id: user.id, name: user.name, avatar: user.avatar } };
}

import { workspaceRoleCache, superAdminCache, applyCacheInvalidation } from './utils/cache';

// Another pod changed a role / super-admin flag / workspace visibility: drop this pod's cached answer (RT-H1).
// The socket drops themselves (socketsLeave / disconnectSockets) already reach every pod through the adapter.
io.on('cache:invalidate' as any, ((inv: any) => { if (inv && typeof inv === 'object') applyCacheInvalidation(inv); }) as any);

// A socket with no cookie still connects (anonymous); a revoked token is refused in the connection handler.
io.use(async (socket, next) => {
  try {
    Object.assign(socket.data, await checkSocketAuth(socket));
  } catch {
    socket.data.retry = true;
  }
  next();
});

io.on('connection', (socket) => {
  if (socket.data.revoked) { socket.disconnect(true); return; }
  // The user could not be loaded: drop the transport only, so the client reconnects on its own.
  if (socket.data.retry) { socket.conn.close(); return; }
  const userId = socket.data.userId;
  // Per-user room: lets the server push user-targeted events (e.g. workspace
  // access revoked) to every tab/device of that user.
  if (userId) socket.join('user:' + userId);
  // Announce the build this server serves so a stale tab reloads itself (also after a redeploy, on reconnect).
  try {
    const { buildId } = JSON.parse(require('fs').readFileSync(path.join(clientDistPath, 'version.json'), 'utf8'));
    if (buildId) socket.emit('version', { buildId });
  } catch { /* no version.json (dev / old build) */ }
  const MAX_ROOMS = 50;

  const authorizedWorkspaces = new Set<string>();
  // Periodic token check
  const tokenInterval = setInterval(async () => {
    const check = await checkSocketAuth(socket).catch(() => null);
    if (check && (!check.userId || check.userId !== userId)) {
      // Only a revoked token is a final "io server disconnect" (the client never reconnects). A merely expired
      // handshake token drops the transport so the client reconnects with its refreshed cookie (RT-M1).
      if (check.revoked) socket.disconnect(true); else socket.conn.close();
    }
  }, 60000);

  socket.on('disconnect', () => clearInterval(tokenInterval));

  socket.on('join:workspace', async (workspaceId: string) => {
    if (!userId || typeof workspaceId !== 'string') return;
    if (socket.rooms.size >= MAX_ROOMS) return; // cap rooms per socket (SOCK-4)

    // Use roleCache to avoid DB reads during reconnect storms (PERF-5/SOCK-4)
    let cachedRole = workspaceRoleCache.get(`${userId}:${workspaceId}`);
    let cachedSuperAdmin = superAdminCache.get(userId);
    let cached = (cachedRole !== undefined && cachedSuperAdmin !== undefined) ? { role: cachedRole, isSuperAdmin: cachedSuperAdmin } : undefined;
    if (!cached) {
      const role = await getUserWorkspaceRole(userId, workspaceId).catch(() => null);
      const user = await UserRepository.findById(userId).catch(() => null);
      cached = { role, isSuperAdmin: user?.isSuperAdmin ?? false };
      workspaceRoleCache.set(`${userId}:${workspaceId}`, cached.role);
      superAdminCache.set(userId, cached.isSuperAdmin);
    }
    if (!cached.role && !cached.isSuperAdmin) return;
    authorizedWorkspaces.add(workspaceId);
    socket.join('workspace:' + workspaceId);
  });

  socket.on('leave:workspace', (workspaceId: string) => {
    if (typeof workspaceId !== 'string') return;
    authorizedWorkspaces.delete(workspaceId);
    socket.leave('workspace:' + workspaceId);
  });

  socket.on('presence:open', (payload) => {
    if (!userId || !payload || typeof payload !== 'object') return;
    const { workspaceId, requestId } = payload;
    if (typeof workspaceId !== 'string' || typeof requestId !== 'string' || requestId.length > 64 || !socket.rooms.has('workspace:' + workspaceId)) return;
    // The identity comes from the authenticated socket, never from the client payload (no spoofing).
    // Only to the people who can open the request's collection (collection-access-spec), never back to the sender.
    presenceRoom(userId, workspaceId, requestId).then((room) => room.except(socket.id).emit('presence:open', { requestId, user: socket.data.presenceUser })).catch(() => {});
  });
  socket.on('presence:close', (payload) => {
    if (!userId || !payload || typeof payload !== 'object') return;
    const { workspaceId, requestId } = payload;
    if (typeof workspaceId !== 'string' || typeof requestId !== 'string' || requestId.length > 64 || !socket.rooms.has('workspace:' + workspaceId)) return;
    // The identity comes from the authenticated socket, never from the client payload (no spoofing).
    // Only to the people who can open the request's collection (collection-access-spec), never back to the sender.
    presenceRoom(userId, workspaceId, requestId).then((room) => room.except(socket.id).emit('presence:close', { requestId, user: socket.data.presenceUser })).catch(() => {});
  });
});

// Behind an Ingress/reverse proxy, trust X-Forwarded-* so req.ip, rate limiting
// and `secure` cookies work correctly (CR#8, CR#16). Opt-in.
// R5.5: the default is NOT to trust X-Forwarded-For (a directly reachable server
// would let any client pick its own req.ip and dodge the rate limiters). Behind
// a proxy set the trust proxy value (a hop count such as 1, or a CIDR/IP list) in
// Admin > Settings > Server; it is re-applied whenever it changes.
let appliedTrustProxy: string | undefined;
app.use((_req, _res, next) => {
  const value = getServerSettings().trustProxy.trim();
  if (value !== appliedTrustProxy) {
    appliedTrustProxy = value;
    app.set('trust proxy', value === '' || value === 'false' ? false : (/^\d+$/.test(value) ? parseInt(value, 10) : value));
  }
  next();
});

// Middleware
// Invite and sign-up tokens are credentials: keep them out of the access log.
morgan.token('url', (req) => (req as express.Request).originalUrl.replace(/(\/api\/invite-links\/)[^/?]+/, '$1:token').replace(/([?&]token=)[^&]+/, '$1:redacted'));
app.use(morgan('dev'));
// Baseline HTTP hardening. CSP is left disabled here because the SPA + Monaco
// currently need a permissive policy; tighten via a dedicated CSP later.
const isProd = process.env.NODE_ENV === 'production';
// HTTPS-only behaviour (upgrade-insecure-requests, HSTS) follows the same switch
// as the session cookie's Secure flag: setting it to "Never" in Admin > Settings is the
// documented opt-out for HTTP-only self-hosting, where forcing an upgrade breaks the app.
// The inline theme script in index.html (applies dark mode before React mounts) is allowed by its hash, nothing broader.
// Read from the served build (hash follows the build's own bytes); the source index.html covers dev and tests.
function inlineScriptHashes(): string[] {
  const dist = process.env.CLIENT_DIST_PATH ? path.resolve(__dirname, '..', process.env.CLIENT_DIST_PATH) : path.resolve(__dirname, '../../client/dist');
  for (const file of [path.join(dist, 'index.html'), path.resolve(__dirname, '../../client/index.html')]) {
    try {
      const html = require('fs').readFileSync(file, 'utf8') as string;
      return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${require('crypto').createHash('sha256').update(m[1]).digest('base64')}'`);
    } catch { /* try the next file */ }
  }
  return [];
}
const inlineScriptSrc = inlineScriptHashes();
const buildHelmet = (httpsOnly: boolean) => helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      // 'unsafe-eval' is required by the script runner (client/src/utils/scripts.ts uses
      // new Function). SEC-3 is what removes it; 'wasm-unsafe-eval' does NOT cover new Function.
      // NOTE: We implemented SEC-3 which uses new Function inside worker.ts. So the worker needs 'unsafe-eval'.
      // Actually, since we still use new Function in worker.ts, we need it.
      // static.cloudflareinsights.com: Cloudflare Web Analytics beacon, auto-injected when the site is proxied by Cloudflare.
      scriptSrc: ["'self'", "'unsafe-eval'", "https://static.cloudflareinsights.com", ...inlineScriptSrc],
      styleSrc: ["'self'", "'unsafe-inline'"],          // Tailwind + inline <style> in App.tsx
      imgSrc: ["'self'", "data:", "blob:"],
      // Open on purpose: the browser transport calls arbitrary third-party APIs.
      // Hosts that don't send CORS headers are handled by the browser extension.
      connectSrc: ["'self'", "https:", "http:", "ws:", "wss:"],
      workerSrc: ["'self'", "blob:"],
      childSrc: ["'self'", "blob:"],
      frameSrc: ["'self'", "data:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
      upgradeInsecureRequests: httpsOnly ? [] : null,
    },
  },
  hsts: httpsOnly ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
});
const helmetHttps = buildHelmet(true);
const helmetPlain = buildHelmet(false);
// Only on requests that actually came over HTTPS (directly, or via a TLS proxy's X-Forwarded-Proto); on plain
// HTTP (e.g. http://<LAN-IP>:3005) an upgrade directive makes the browser fetch every asset over https and the page stays blank.
// Secure cookies = "Always" keeps them on for every request.
app.use((req, res, next) => {
  const mode = getServerSettings().cookieSecure;
  const https = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  return (isProd && mode !== 'off' && (https || mode === 'on') ? helmetHttps : helmetPlain)(req, res, next);
});
// The visualizer frame is sandboxed (no origin of its own), so the same-origin resource policy would refuse it
// its two public scripts.
app.get(['/handlebars.min.js', '/visualizer.js'], (_req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});
// PERF-6: gzip API responses. The tree/list endpoints are the ones this
// actually matters for — JSON compresses well, and text-heavy request
// bodies/scripts are exactly what make those payloads large.
app.use(compression());
// Cap request bodies. 50mb made the process trivial to OOM (CR#8). Override via
// MAX_BODY_SIZE if a deployment legitimately needs larger payloads.
const MAX_BODY_SIZE = process.env.MAX_BODY_SIZE || '5mb';
const jsonBody = express.json({ limit: MAX_BODY_SIZE });
// A workspace import is a whole export file: that route streams it to disk itself, after the admin check.
// A collection file may embed WSDL documents, and a guest's whole browser data comes in one move: those routes parse it themselves, after authentication, with a higher limit.
const ownBody = (req: express.Request) => /^\/api\/admin\/import\//i.test(req.path) || (req.method === 'POST' && /^\/api\/(collections\/import|workspaces\/[^/]+\/import-local)\/?$/i.test(req.path));
app.use((req, res, next) => (ownBody(req) ? next() : jsonBody(req, res, next)));
app.use(express.urlencoded({ extended: true, limit: MAX_BODY_SIZE }));
// JWT_SECRET is needed to sign any login: until it exists the API answers 503 (except the setup helpers).
checkEnvSecrets();
app.use('/api', secretsGate);
app.use(cookieParser());
app.use(cors({
  origin: corsOrigin,
  credentials: true,
}));

// R5.3b: defence in depth next to SameSite=Lax — reject state-changing API calls
// whose Origin is a foreign site. Requests without an Origin (curl, server-to-server,
// same-origin GET-like navigations) are unaffected.
// "Allowed origins" (Admin > Settings > Server) lets parallel dev/test clients on other ports pass the check in non-production.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  let originHost: string | null = null;
  try { originHost = new URL(origin).host; } catch { /* malformed -> rejected below */ }
  const fwdHost = req.app.get('trust proxy') ? req.get('x-forwarded-host') : undefined;
  if (originHost && (originHost === req.get('host') || originHost === fwdHost || (!isProd && isDevOrigin(origin)))) return next();
  res.status(403).json({ message: 'Cross-origin request blocked' });
});

// A NUL byte in the URL path can never be a valid id/segment; letting it reach
// the DB layer surfaces as an SQL syntax error (500). Reject it as a 400 instead.
app.use('/api', (req, res, next) => {
  let decoded = req.path;
  try { decoded = decodeURIComponent(req.path); } catch { return res.status(400).json({ message: 'Malformed URL' }); }
  if (decoded.includes(' ')) return res.status(400).json({ message: 'Invalid characters in URL' });
  next();
});

// Same for NUL characters inside JSON string values (ids, names, ...): embedded in a
// query they break the SQL (500). No legitimate payload contains one.
app.use('/api', (req, res, next) => {
  // A binary response's text legitimately contains NUL; keep the history entry instead of refusing it
  // (Postgres cannot store NUL in text either).
  if (req.method === 'POST' && /^\/api\/workspaces\/[^/]+\/history$/.test(req.originalUrl.split('?')[0]) && typeof req.body?.responseBody === 'string') {
    req.body.responseBody = req.body.responseBody.split(String.fromCharCode(0)).join('�');
  }
  if (req.body && typeof req.body === 'object' && hasNul(req.body)) return res.status(400).json({ message: 'Invalid characters in request body' });
  next();
});

// Records 5xx responses that routes send without throwing. Exceptions that reach
// the error handler set res.locals.errorRecorded so they are not recorded twice.
app.use((req, res, next) => {
  // req.path is relative to whichever router is current when 'finish' fires, so take the full path now.
  // Invite-link tokens are credentials: keep them out of the stored error rows.
  const fullPath = req.originalUrl.split('?')[0].replace(/(\/api\/invite-links\/)[^/]+/, '$1:token');
  res.on('finish', () => {
    const authFailure = (res.statusCode === 401 || res.statusCode === 403) && getServerSettings().captureAuthFailures
      && !/^\/api\/auth\/(me|login|logout)$/.test(fullPath) && !res.locals.expectedAuthFailure;
    if ((res.statusCode < 500 && !authFailure) || res.locals.errorRecorded || fullPath === '/api/health') return;
    const cause = res.locals.routeError;
    const causeError = cause instanceof Error ? cause : cause != null ? new Error(String(cause)) : null;
    void recordError({
      source: 'server',
      kind: authFailure ? 'server-auth' : 'server-5xx',
      message: causeError ? `${req.method} ${fullPath} responded ${res.statusCode}: ${causeError.message}` : `${req.method} ${fullPath} responded ${res.statusCode}`,
      stack: causeError?.stack ?? null,
      route: fullPath,
      method: req.method,
      status: res.statusCode,
      userId: (req as { user?: { id?: string } }).user?.id ?? null,
      userAgent: req.get('user-agent') ?? null,
    });
  });
  next();
});

// ג”€ג”€ Health check ג€” always responds, reports DB state ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// EXPLORE-R3-304: API answers are live data. With only Express's ETag the browser kept them and revalidated,
// and a 304 could reach axios as an error. Routes that cache on purpose (tree, files) set their own header.
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// API answers are data: a browser never loads them as a script, a JSON module or a worker, and import() in the script
// sandbox would. Clients that send no Sec-Fetch-Dest are not browsers. Swagger UI's own scripts live under /api/docs.
app.use('/api', (req, res, next) => {
  if (['script', 'json', 'worker'].includes(String(req.headers['sec-fetch-dest'])) && !req.path.startsWith('/docs/')) return res.status(403).json({ message: 'Forbidden' });
  next();
});

app.get('/api/health', (_req, res) => {
  const status = dbStatus === 'ok' ? 200 : (dbStatus === 'starting' ? 503 : 503);
  // Never leak the raw DB error (can contain a connection string) in
  // production ג€” return a generic message instead (CR#24).
  const isProd = process.env.NODE_ENV === 'production';
  res.status(status).json({
    status: dbStatus,
    dbType,
    dbError: dbError ? (isProd ? 'Database unavailable' : dbError) : undefined,
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// ג”€ג”€ Block API routes if DB is not ready ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// Client error reports go to a separate store, so they are accepted even when the main DB is down.
app.use('/api/errors', errorsRouter);

app.use('/api', (req, res, next) => {
  // Always allow the health check even if the DB is down. (The previous
  // '/admin/db-config' carve-out referenced a route that doesn't exist ג€” CR#18.)
  if (req.path === '/health') return next();
  if (dbStatus !== 'ok') {
    return res.status(503).json(dbDownBody({
      dbStatus,
      dbError,
      dbType,
      isProd: process.env.NODE_ENV === 'production',
    }));
  }
  next();
});

// API Routes
// Ceilings come from Admin > Settings > Server (defaults: 300 writes / 2000 reads per
// minute), so a test server boots at the real limits and the SEC-10 checks can observe a 429.
const mutationLimiter = rateLimit({ name: 'api-write', windowMs: 60_000, max: () => getServerSettings().rateLimit.mutationMax, message: 'Too many requests - please slow down.' });
app.use('/api', (req, res, next) =>
  ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? mutationLimiter(req, res, next) : next()
);
// SEC-10: a high ceiling covering reads too (tree/list/history GETs), so a scripted
// attacker hammering read endpoints is still caught. Deliberately generous — even a
// workspace with hundreds of collections expanding many tree nodes in a burst stays
// far under this; it exists to catch automated abuse, not to throttle real usage.
const readLimiter = rateLimit({ name: 'api-read', windowMs: 60_000, max: () => getServerSettings().rateLimit.readMax, message: 'Too many requests - please slow down.' });
app.use('/api', (req, res, next) => (req.method === 'GET' ? readLimiter(req, res, next) : next()));
// API docs for agents with an access token: the user API only (no auth/session, no admin), built from the routers.
// Mounted before the '/api' routers, whose router.use(authenticate) would otherwise answer 401 for the public Swagger UI.
let openApiDoc: object | undefined;
app.get('/api/openapi.json', authenticate, (_req, res) => {
  openApiDoc ??= buildOpenApi([
    ['/api/workspaces', workspacesRouter], ['/api/invite-links', inviteLinksRouter], ['/api/share', shareRouter],
    ['/api', filesRouter], ['/api', trashRouter], ['/api', collectionsRouter], ['/api', environmentsRouter], ['/api', historyRouter], ['/api', importExportRouter],
    ['/api/user-profile-variables', userProfileVariablesRouter], ['/api', forksRouter], ['/api/users', usersRouter],
  ], '1.0.0');
  res.json(openApiDoc);
});
app.get('/api/docs/swagger-initializer.js', (_req, res) => {
  res.type('application/javascript').send("window.onload = () => { window.ui = SwaggerUIBundle({ url: '/api/openapi.json', dom_id: '#swagger-ui', persistAuthorization: false }); };");
});
app.use('/api/docs', express.static(require('swagger-ui-dist/absolute-path')(), { index: 'index.html' }));
app.use('/api/auth', authRouter);
app.use('/api/bootstrap', bootstrapRouter);
app.use('/api/workspaces', workspacesRouter);
app.use('/api/invite-links', inviteSignupRouter); // the two signed-out paths, before the router that authenticates
app.use('/api/invite-links', inviteLinksRouter);
app.use('/api/invites', invitesRouter);
// Mounted before the generic-'/api' routers below: their own `router.use(authenticate)`
// has no path prefix, so it swallows every '/api/*' request that reaches it ג€” including
// these two routers' deliberately-public routes (anonymous share-link viewing) ג€” unless
// share is matched first.
app.use('/api/share', shareRouter);
app.use('/api', filesRouter);
app.use('/api', trashRouter);
app.use('/api', collectionsRouter);
app.use('/api', environmentsRouter);
app.use('/api', historyRouter);

app.use('/api/admin', adminRouter);
app.use('/api/users', usersRouter);
app.use('/api', importExportRouter);
app.use('/api/user-profile-variables', userProfileVariablesRouter);
app.use('/api', forksRouter);

// The official .crx from the Chrome Web Store, for computers without internet (scripts/fetch-extension-crx.js
// downloads it at every build). A server built offline fetches it once on first request.
const extensionCrxPath = path.resolve(__dirname, '../../reqspace-transport.crx');
const extensionDirPath = path.resolve(__dirname, '../../extension');
const EXTENSION_STORE_CRX_URL = 'https://clients2.google.com/service/update2/crx?response=redirect&prodversion=131.0&acceptformat=crx3&x=id%3Dlbhpofcchokchlobkkelghoehgdpcmhh%26uc';
const extensionDownloadLimiter = rateLimit({ name: 'extension-download', windowMs: 60_000, max: 20, message: 'Too many extension downloads - please try again later.' });
// The store file is the truth for the extension version the app reports. The build ships it; a running server
// also refreshes it once a day, so a newly approved store version shows without a rebuild. Offline: kept as is.
let crxFetch: Promise<void> | null = null;
function ensureExtensionCrx(refresh = false): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require('fs');
  if ((!refresh && fs.existsSync(extensionCrxPath)) || process.env.NODE_ENV === 'test') return Promise.resolve();
  crxFetch ??= fetch(EXTENSION_STORE_CRX_URL, { signal: AbortSignal.timeout(15_000) })
    .then(async (r) => {
      const buf = Buffer.from(await r.arrayBuffer());
      if (!r.ok || !crxManifestVersion(buf)) return;
      const tmp = `${extensionCrxPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, extensionCrxPath); // a download in progress never reads a half-written file
    })
    .catch(() => { /* no internet */ })
    .finally(() => { crxFetch = null; });
  return crxFetch;
}
void ensureExtensionCrx();
setInterval(() => { void ensureExtensionCrx(true); }, 24 * 60 * 60 * 1000).unref();
// The version users can really install: the one inside the store's .crx, not the repo's manifest (a newer one may
// still be in review). No .crx (offline build): no version, so no update bar. The test server uses the repo's.
const versionNotAfter = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return true;
};
app.get('/extension/version.json', (_req, res) => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require('fs');
  const offlineFile = fs.existsSync(extensionCrxPath);
  let version: string | null = null;
  try {
    version = process.env.NODE_ENV === 'test'
      ? JSON.parse(fs.readFileSync(path.join(extensionDirPath, 'manifest.json'), 'utf8')).version
      : offlineFile ? crxManifestVersion(fs.readFileSync(extensionCrxPath)) : null;
  } catch { /* no package on this server */ }
  let changelog: Array<{ version: string }> = [];
  try { changelog = JSON.parse(fs.readFileSync(path.join(extensionDirPath, 'changelog.json'), 'utf8')); } catch { /* no changelog shipped */ }
  res.set('Cache-Control', 'no-cache');
  // Only the changes users can install: entries up to the store version.
  return res.json({ version, changelog: version ? changelog.filter((e) => versionNotAfter(e.version, version as string)) : [], offlineFile });
});
// The old "Load unpacked" zip is gone: links to it (the popup of extensions up to 1.5.1, bookmarks) open the store page.
app.get('/extension/reqspace-transport.zip', (_req, res) => res.redirect(302, 'https://chromewebstore.google.com/detail/reqspace-transport/lbhpofcchokchlobkkelghoehgdpcmhh'));
app.get('/extension/reqspace-transport.crx', extensionDownloadLimiter, async (_req, res) => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require('fs');
  await ensureExtensionCrx();
  if (!fs.existsSync(extensionCrxPath)) return res.status(404).json({ error: 'The offline extension file is not available on this server' });
  // octet-stream: Chrome would refuse to install application/x-chrome-extension from a non-store site.
  res.set('Content-Type', 'application/octet-stream');
  return res.download(extensionCrxPath, 'reqspace-transport.crx', { headers: { 'Content-Type': 'application/octet-stream' } });
});

// Catch unmatched /api/* routes before the SPA fallback to return a JSON 404
// instead of the client's index.html (R2.2).
app.use('/api', (_req, res) => {
  res.status(404).json({ message: 'Not found' });
});

// robots.txt for the sign-in-only app: crawlers may see the public entry (/ and /login), everything private or API is off limits.
// Served by a route (not a file) so the SPA fallback below can never answer it with index.html. Content lives on the docs site, so no Sitemap here.
export const ROBOTS_TXT = [
  'User-agent: *',
  'Allow: /$',
  'Allow: /login',
  'Disallow: /api/',
  'Disallow: /admin',
  'Disallow: /invite/',
  'Disallow: /share/',
  'Disallow: /register',
  'Disallow: /auth/',
  'Disallow: /extension/',
  '',
  '# Product documentation: https://reqspace-docs.aidigitalservices.org',
  '',
].join('\n');
app.get('/robots.txt', (_req, res) => {
  res.type('text/plain; charset=utf-8').send(ROBOTS_TXT);
});
// The app has no sitemap (the docs site does); a real 404 beats the SPA's index.html for crawlers.
app.get('/sitemap.xml', (_req, res) => {
  res.status(404).type('text/plain').send('Not found');
});

// Serve client static files (production)
const clientDistPath = process.env.CLIENT_DIST_PATH
  ? path.resolve(__dirname, '..', process.env.CLIENT_DIST_PATH)
  : path.resolve(__dirname, '../../client/dist');

// The script sandbox worker (built as assets/worker-*.js, one file) gets its own CSP, appended to helmet's: no network,
// and eval only, so nothing can be import()ed. The dev server keeps script sources: its worker is made of modules.
app.use((req, res, next) => {
  if (/assets[\\/]worker-.*\.js$/.test(req.path)) res.append('Content-Security-Policy', "connect-src 'none'; worker-src 'none'; script-src 'unsafe-eval'");
  next();
});
// Everything under assets/ has the content hash in its name, so it never needs revalidating; index.html and the rest keep the default.
app.use('/assets', express.static(path.join(clientDistPath, 'assets'), { immutable: true, maxAge: '1y' }));
app.use(express.static(clientDistPath));
app.get('*', (_req, res) => {
  res.sendFile(path.join(clientDistPath, 'index.html'));
});

// Error handler ג€” logs the real error server-side but never echoes internal
// messages (DB connection strings, file paths, stack detail) back to the
// client, which is publicly reachable once this is deployed as a SaaS.
app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  // Honour explicit client-error statuses (e.g. 413 payload-too-large, 400) so
  // they aren't masked as 500. Server errors stay generic in production.
  const status = (err as any).status || (err as any).statusCode || 500;
  const message = status < 500
    ? (err.message ?? 'Request error')
    : (process.env.NODE_ENV === 'production' ? 'Internal server error' : (err.message ?? 'Internal server error'));
  if (status >= 500) {
    res.locals.errorRecorded = true;
    void recordError({
      source: 'server',
      kind: 'server-exception',
      message: err.message || 'Internal server error',
      stack: err.stack ?? null,
      route: req.path,
      method: req.method,
      status,
      userId: (req as { user?: { id?: string } }).user?.id ?? null,
      userAgent: req.get('user-agent') ?? null,
    });
  }
  res.status(status).json({ message });
});

const FP_ERROR_RETENTION_DAYS = 30;
function startFpErrorPurge() {
  const purge = () => FpErrorRepository.purgeOlderThan(FP_ERROR_RETENTION_DAYS)
    .catch((err: Error) => { console.error('[fperrors] purge failed:', err.message); recordHandledError('fperrors-purge', err); });
  void purge();
  setInterval(purge, 24 * 60 * 60 * 1000).unref();
}

/** Expired public share links (and the values they carry) are deleted at boot and then hourly. */
function startSharePurge() {
  const purge = () => CascadeRepository.purgeExpiredShareLinks()
    .catch((err: Error) => { console.error('[share] expired-link purge failed:', err.message); recordHandledError('share-purge', err); });
  void purge();
  setInterval(purge, 60 * 60 * 1000).unref();
}

/** Attached files nothing references any more are deleted at boot and then nightly. */
function startFileGc() {
  const gc = () => FileRepository.collectGarbage()
    .catch((err: Error) => { console.error('[files] garbage collection failed:', err.message); recordHandledError('files-gc', err); });
  void gc();
  setInterval(gc, 24 * 60 * 60 * 1000).unref();
}

/** Audit rows older than AUDIT_RETENTION_DAYS (default 365, 0 = keep forever) go at boot and then daily. */
function startAuditPurge() {
  const days = AuditLogRepository.retentionDays();
  if (days === 0) return;
  const purge = () => AuditLogRepository.purgeOlderThan(days)
    .catch((err: Error) => { console.error('[audit] retention purge failed:', err.message); recordHandledError('audit-purge', err); });
  void purge();
  setInterval(purge, 24 * 60 * 60 * 1000).unref();
}

// ג”€ג”€ Start ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
async function bootstrap() {
  const { getDbConfig } = await import('./db/dbConfig');
  const { connectDb } = await import('./db/connect');

  const port = parseInt(process.env.PORT ?? '3005', 10);

  // Start listening first ג€” so the client can load and show errors
  // Offline mode signs in the local user automatically, so never listen beyond this machine.
  const listenHost = process.argv.includes('--offline') ? '127.0.0.1' : (process.env.REQSPACE_LISTEN_HOST || undefined);
  server.listen(port, listenHost as any, () => {
    warnMissingSecrets();
    console.log('נ€ Server running on http://localhost:' + port);
  });

  // "localhost" is ::1 first: with nobody there a browser waits 300 ms on every new connection before it tries 127.0.0.1.
  // So a loopback-only server answers on both. No IPv6 on this computer: nothing to do.
  if (listenHost === '127.0.0.1') {
    net.createServer((socket) => server.emit('connection', socket)).on('error', () => {}).listen(port, '::1');
  }

  const dbConfig = getDbConfig();
  dbType = dbConfig.type;
  console.log(`נ—„ן¸  Connecting to DB: ${dbConfig.type}`);

  try {
    await connectDb(dbConfig);
    console.log(`ג… DB connected (${dbConfig.type})`);

    await SystemConfigRepository.ensure();
    await sealPendingSecretsAtBoot();
    await attachRedisAdapter(io);
    console.log('ג… SystemConfig initialized');

    // The superadmin is created by the first-run setup screen (POST /api/auth/setup), never at boot.
    // Databases created before the bootstrap admin's workspace was flagged personal: without the
    // flag Fork targets and menus misbehave for the admin.
    await SqlWorkspace.update({ isPersonal: true }, { where: { name: "Admin's Workspace", description: 'Personal workspace', isPersonal: false } });

    dbStatus = 'ok';
    startFpErrorPurge();
    startAuditPurge();
    await capFileLimitToPacket();
    startFileGc();
    startSharePurge();
  } catch (err: any) {
    dbStatus = 'error';
    dbError = err?.message ?? String(err);
    recordHandledError('db-connect', err);
    console.error(`ג DB connection failed (${dbConfig.type}):`, dbError);
    console.error('Server is running but DB is unavailable. Check /api/health for details.');
    // Don't exit ג€” the UI will show the error so user can fix config via Admin panel
  }
}

if (require.main === module) {
  // A closed stdout/stderr pipe (e.g. a log consumer exiting) must not take the server down.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE') throw err;
    });
  }

  // Node turns unhandled rejections into uncaught exceptions by default, so this covers both.
  process.on('uncaughtException', async (err) => {
    console.error(err);
    await Promise.race([
      recordError({ source: 'server', kind: 'process', message: err.message, stack: err.stack ?? null }),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
    process.exit(1);
  });

  bootstrap().catch((err) => {
    console.error('Fatal startup error:', err);
    Promise.race([
      recordError({ source: 'server', kind: 'process', message: `Fatal startup error: ${err?.message ?? err}`, stack: err?.stack ?? null }),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]).finally(() => process.exit(1));
  });
}

export { app };

// Test helper to bypass the 503 DB check in tests that don't run bootstrap()
export const _setDbStatusForTest = (status: 'starting' | 'ok' | 'error') => {
  dbStatus = status;
};

