import { Request, Response, NextFunction } from 'express';
import { recordHandledError } from '../utils/errorReporter';
import { getServerSettings } from '../repositories/SystemConfigRepository';
import { resolveRedisConfig, toRedisOptions } from '../utils/redisConfig';

interface Bucket {
  count: number;
  resetAt: number;
}

interface Shared {
  key: string;
  client: any;
  /** True between the client's 'ready' and its first error/close; only then is Redis used. */
  healthy: boolean;
  warned: boolean;
}

let shared: Shared | null = null;

function closeShared() {
  if (!shared) return;
  shared.client.removeAllListeners?.();
  shared.client.on?.('error', () => { /* ignore teardown noise */ });
  shared.client.disconnect?.();
  shared = null;
}

/** Marks Redis unhealthy and logs once per outage; requests then use the in-memory store. */
function markDown(s: Shared, e: unknown) {
  s.healthy = false;
  if (s.warned) return;
  s.warned = true;
  console.warn('Rate limit store: Redis unavailable, using memory until it recovers:', (e as any)?.message ?? e);
  recordHandledError('rate-limit', e);
}

/**
 * The Redis store the limiters share, or null while the in-memory store applies: no Redis
 * configured (REDIS_URL, else the admin's enabled settings), not connected yet, or down.
 * Re-evaluated per request, so saving or disabling Redis in the admin takes effect without a restart.
 */
function redisStore(): Shared | null {
  const resolved = resolveRedisConfig();
  if (!resolved) { closeShared(); return null; }
  const key = resolved.url ?? JSON.stringify(resolved.settings);
  if (shared?.key !== key) {
    closeShared();
    const { Redis } = require('ioredis');
    const opts = { enableOfflineQueue: false, maxRetriesPerRequest: 1 };
    const client = resolved.url ? new Redis(resolved.url, opts) : new Redis({ ...toRedisOptions(resolved.settings), ...opts });
    const s: Shared = { key, client, healthy: false, warned: false };
    client.on('ready', () => { s.healthy = true; s.warned = false; });
    client.on('error', (e: unknown) => markDown(s, e));
    client.on('close', () => { s.healthy = false; });
    shared = s;
  }
  return shared.healthy ? shared : null;
}

/**
 * Minimal fixed-window rate limiter for a handful of sensitive routes (login/register/OAuth
 * exchange): an internet-facing login form with unlimited attempts is a password-brute-force
 * oracle. Counts live in memory (per process) by default; as soon as Redis is configured, by
 * REDIS_URL or the admin settings, they move to Redis so every instance shares them. If Redis
 * errors the limiter falls back to memory (logged once) and never blocks a request.
 */
export function rateLimit(options: { /** The limiter's own counter in Redis; unique per limiter. */ name: string; windowMs: number; max: number | (() => number); message?: string; keyBy?: (req: Request) => string }) {
  const maxOf = () => (typeof options.max === 'function' ? options.max() : options.max);
  const buckets = new Map<string, Bucket>();
  // Opportunistic cleanup so the map doesn't grow unboundedly across many
  // distinct IPs over a long-running process.
  setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, options.windowMs).unref();

  return async (req: Request, res: Response, next: NextFunction) => {
    // Admin > Settings > Server turns throttling off (e.g. local PM2, test runs).
    if (!getServerSettings().rateLimit.enabled) return next();
    const max = maxOf();
    const key = options.keyBy ? options.keyBy(req) : (req.ip ?? 'unknown');
    const now = Date.now();

    const store = redisStore();
    if (store) {
      const redisKey = `ratelimit:${options.name}:${key}`;
      try {
        const count = await store.client.incr(redisKey);
        if (count === 1) {
          await store.client.pexpire(redisKey, options.windowMs);
        }
        if (count > max) {
          const ttl = await store.client.pttl(redisKey);
          res.setHeader('Retry-After', String(Math.ceil(ttl / 1000)));
          return res.status(429).json({ message: options.message ?? 'Too many requests — please try again later.' });
        }
        return next();
      } catch (e) {
        markDown(store, e); // fall through to the in-memory store
      }
    }

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count++;
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({ message: options.message ?? 'Too many requests — please try again later.' });
    }
    next();
  };
}

// ── Abuse counters (failed logins, reset mails, share codes) ────────────────
// Kept where the limiters keep theirs: Redis when it is up, so every instance shares them and they survive a
// restart; else (not configured, or down) in this process. An error never blocks anyone.
const memory = new Map<string, Bucket>();
const live = (key: string): Bucket | undefined => {
  const b = memory.get(key);
  if (b && b.resetAt <= Date.now()) { memory.delete(key); return undefined; }
  return b;
};
function remember(key: string, b: Bucket) {
  if (memory.size > 10_000) for (const [k, v] of memory) if (v.resetAt <= Date.now()) memory.delete(k);
  if (memory.size > 100_000) memory.delete(memory.keys().next().value as string);
  memory.set(key, b);
}
async function inStore<T>(redis: (client: any) => Promise<T>, local: () => T): Promise<T> {
  const store = redisStore();
  if (store) {
    try { return await redis(store.client); } catch (e) { markDown(store, e); }
  }
  return local();
}

export const counters = {
  /** Adds one; the count expires `windowMs` after it started. */
  incr: (key: string, windowMs: number): Promise<number> => inStore(async (c) => {
    const n = await c.incr(`count:${key}`);
    if (n === 1) await c.pexpire(`count:${key}`, windowMs);
    return n;
  }, () => {
    const b = live(key);
    if (b) return ++b.count;
    remember(key, { count: 1, resetAt: Date.now() + windowMs });
    return 1;
  }),
  /** Takes back one incr. */
  decr: (key: string): Promise<void> => inStore(async (c) => {
    if ((await c.decr(`count:${key}`)) <= 0) await c.del(`count:${key}`);
  }, () => {
    const b = live(key);
    if (b && --b.count <= 0) memory.delete(key);
  }),
  get: (key: string): Promise<number> => inStore(async (c) => Number(await c.get(`count:${key}`)) || 0, () => live(key)?.count ?? 0),
  /** Milliseconds until the key expires; 0 = not there. */
  ttl: (key: string): Promise<number> => inStore(async (c) => Math.max(0, await c.pttl(`count:${key}`)), () => Math.max(0, (live(key)?.resetAt ?? 0) - Date.now())),
  /** Sets the key for `ms` unless it is there already; true when this call set it. */
  take: (key: string, ms: number): Promise<boolean> => inStore(async (c) => (await c.set(`count:${key}`, 1, 'PX', ms, 'NX')) === 'OK', () => {
    if (live(key)) return false;
    remember(key, { count: 1, resetAt: Date.now() + ms });
    return true;
  }),
  del: (...keys: string[]): Promise<void> => inStore(async (c) => { await c.del(...keys.map((k) => `count:${k}`)); }, () => { keys.forEach((k) => memory.delete(k)); }),
};
