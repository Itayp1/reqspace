import type { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import { IRedisSettings, SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { resolveRedisConfig, toRedisOptions } from './redisConfig';

/** Connects, PINGs and disconnects. Resolves with the reason on failure, null on success; never throws. */
export async function testRedis(cfg: IRedisSettings): Promise<string | null> {
  const client = new Redis({ ...toRedisOptions(cfg), lazyConnect: true, retryStrategy: () => null, maxRetriesPerRequest: 0 });
  client.on('error', () => { /* surfaced through the rejected connect()/ping() below */ });
  try {
    await client.connect();
    await client.ping();
    return null;
  } catch (e: any) {
    return e?.message || 'unknown error';
  } finally {
    client.disconnect();
  }
}

/** What attachRedisAdapter did at boot, for the admin Server view. */
export const redisState: { source: 'env' | 'settings' | 'none'; adapter: 'off' | 'active' | 'failed'; error?: string } = { source: 'none', adapter: 'off' };

/**
 * Attaches the Redis adapter so emits reach sockets on every pod. Called once at boot and never
 * live: io.adapter() re-creates every namespace's adapter, which would drop the rooms of the
 * sockets already connected. Which Redis is decided by resolveRedisConfig() (REDIS_URL wins, else
 * the admin's saved settings). A failed check is logged and the server keeps Socket.IO's in-memory
 * adapter, so a bad Redis never blocks startup.
 */
export async function attachRedisAdapter(io: Server): Promise<void> {
  await SystemConfigRepository.getConfig(); // primes the settings snapshot the resolver reads
  const resolved = resolveRedisConfig();
  if (!resolved) return;
  redisState.source = resolved.source;

  const failure = await testRedis(resolved.settings);
  redisState.adapter = failure ? 'failed' : 'active';
  redisState.error = failure || undefined;
  if (failure) {
    console.warn(`⚠️  Redis unavailable (${failure}); realtime events stay on this pod only.`);
    return;
  }
  const pub = resolved.url ? new Redis(resolved.url) : new Redis(toRedisOptions(resolved.settings));
  const sub = pub.duplicate();
  for (const c of [pub, sub]) c.on('error', (e) => console.warn('Redis error:', e.message));
  // If Redis drops later, ioredis reconnects by itself. Local delivery is unaffected (the adapter
  // emits locally first); a publish that fails must not become an unhandled rejection.
  const publish = pub.publish.bind(pub) as (...a: any[]) => Promise<number>;
  (pub as any).publish = (...a: any[]) => publish(...a).catch((e: Error) => { console.warn('Redis publish failed:', e.message); return 0; });
  io.adapter(createAdapter(pub, sub));
  console.log('✅ Socket.IO Redis adapter active');
}
