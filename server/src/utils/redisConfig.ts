import type { RedisOptions } from 'ioredis';
import { getServerSettings, IRedisSettings } from '../repositories/SystemConfigRepository';

export function toRedisOptions(cfg: IRedisSettings): RedisOptions {
  return {
    host: cfg.host,
    port: cfg.port,
    username: cfg.username || undefined,
    password: cfg.password || undefined,
    db: cfg.db || 0,
    tls: cfg.tls ? {} : undefined,
    connectTimeout: 3000,
  };
}

export function urlToSettings(url: string): IRedisSettings {
  const u = new URL(url);
  return {
    enabled: true,
    host: u.hostname,
    port: Number(u.port) || 6379,
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    tls: u.protocol === 'rediss:',
    db: Number(u.pathname.slice(1)) || 0,
  };
}

export interface ResolvedRedis {
  source: 'env' | 'settings';
  settings: IRedisSettings;
  /** REDIS_URL when it is the source (used verbatim to connect). */
  url?: string;
}

/**
 * The one place that decides which Redis to use: the REDIS_URL env var wins, else the admin's
 * saved settings when enabled with a host. Synchronous (reads the cached settings snapshot),
 * so it is cheap enough to call per request. Null means "no Redis configured".
 */
export function resolveRedisConfig(): ResolvedRedis | null {
  const url = process.env.REDIS_URL;
  if (url) return { source: 'env', settings: urlToSettings(url), url };
  const cfg = getServerSettings().redis;
  if (cfg?.enabled && cfg.host) return { source: 'settings', settings: cfg };
  return null;
}
