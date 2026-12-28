import http from 'http';
import { loopbackServer } from './setupEnv';
import request from 'supertest';
import { app } from '../index';
import express from 'express';
import { SqlFpError } from '../db/sql-models';
import { counters, rateLimit } from '../middleware/rateLimit';

const server = loopbackServer(app);

jest.mock('../db/sql-models', () => {
  const actual = jest.requireActual('../db/sql-models');
  return { ...actual, SqlFpError: { create: jest.fn().mockResolvedValue({}) } };
});

// Fake ioredis: records instances so tests can drive 'ready' / 'error' and see which store counted.
jest.mock('ioredis', () => {
  const instances: any[] = [];
  class Redis {
    handlers: Record<string, Array<(...a: any[]) => void>> = {};
    counts = new Map<string, number>();
    failing = false;
    incr = jest.fn(async (k: string) => {
      if (this.failing) throw new Error('ECONNRESET');
      const n = (this.counts.get(k) ?? 0) + 1;
      this.counts.set(k, n);
      return n;
    });
    pexpire = jest.fn(async () => 1);
    pttl = jest.fn(async () => 30000);
    get = jest.fn(async (k: string) => { if (this.failing) throw new Error('ECONNRESET'); return this.counts.get(k) ?? null; });
    disconnect = jest.fn();
    constructor(public arg?: any) { instances.push(this); }
    on(ev: string, fn: (...a: any[]) => void) { (this.handlers[ev] ||= []).push(fn); return this; }
    removeAllListeners() { this.handlers = {}; return this; }
    fire(ev: string, ...a: any[]) { (this.handlers[ev] || []).forEach(f => f(...a)); }
  }
  return { Redis, __instances: instances };
});

const create = SqlFpError.create as unknown as jest.Mock;

let forwardedFor = 0;
const nextIp = () => `10.42.0.${++forwardedFor}`;

describe('POST /api/errors', () => {
  beforeEach(() => create.mockClear());

  it('stores a client report and answers 204', async () => {
    const res = await request(server)
      .post('/api/errors')
      .set('X-Forwarded-For', nextIp())
      .set('User-Agent', 'jest-agent')
      .send({ kind: 'react-boundary', message: 'boom', componentStack: 'in App', route: '/collections' });

    expect(res.status).toBe(204);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      source: 'client',
      kind: 'react-boundary',
      message: 'boom',
      componentStack: 'in App',
      route: '/collections',
      userAgent: 'jest-agent',
    }));
  });

  it('accepts reports while the main DB is not initialised (no DB gate)', async () => {
    const res = await request(server)
      .post('/api/errors')
      .set('X-Forwarded-For', nextIp())
      .send({ kind: 'api', message: 'Network Error', status: 503 });

    expect(res.status).toBe(204);
  });

  it('rejects a body with an unknown kind', async () => {
    const res = await request(server)
      .post('/api/errors')
      .set('X-Forwarded-For', nextIp())
      .send({ kind: 'made-up', message: 'x' });

    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects an unknown field so clients cannot set server-only columns', async () => {
    const res = await request(server)
      .post('/api/errors')
      .set('X-Forwarded-For', nextIp())
      .send({ kind: 'api', message: 'x', source: 'server' });

    expect(res.status).toBe(400);
  });

  it('rate limits a single address to 60 reports per minute', async () => {
    const ip = nextIp();
    let last = 0;
    for (let i = 0; i < 61; i++) {
      const res = await request(server)
        .post('/api/errors')
        .set('X-Forwarded-For', ip)
        .send({ kind: 'api', message: `burst ${i}` });
      last = res.status;
    }
    expect(last).toBe(429);
  });
});

describe('rate limiter store', () => {
  const instances: any[] = require('ioredis').__instances;
  const makeApp = (name = 'store-test') => {
    const a = express();
    a.use(rateLimit({ name, windowMs: 60_000, max: 2, message: 'store-test' }), (_req, res) => { res.sendStatus(200); });
    return a;
  };
  let dbNo = 0; // a new URL per test = a new Redis config, so each test gets a fresh client
  const hit = async (a: express.Express) => {
    const s = http.createServer(a);
    await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
    try { return (await request(s).get('/')).status; } finally { await new Promise(resolve => s.close(resolve)); }
  };

  beforeEach(() => { instances.length = 0; delete process.env.REDIS_URL; });
  afterAll(() => { delete process.env.REDIS_URL; });

  it('counts in memory when Redis is not configured', async () => {
    const a = makeApp();
    expect([await hit(a), await hit(a), await hit(a)]).toEqual([200, 200, 429]);
    expect(instances).toHaveLength(0);
  });

  it('moves to Redis live once REDIS_URL appears and the connection is ready', async () => {
    const a = makeApp();
    expect(await hit(a)).toBe(200); // memory
    process.env.REDIS_URL = `redis://redis:6379/${++dbNo}`;
    expect(await hit(a)).toBe(200); // client created but not ready yet: still memory
    expect(instances).toHaveLength(1);
    instances[instances.length - 1].fire('ready');
    expect([await hit(a), await hit(a), await hit(a)]).toEqual([200, 200, 429]); // fresh Redis counter
    expect(instances[instances.length - 1].incr).toHaveBeenCalledTimes(3);
  });

  it('falls back to memory when Redis errors, and logs only once', async () => {
    process.env.REDIS_URL = `redis://redis:6379/${++dbNo}`;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const a = makeApp();
    await hit(a); // memory 1, creates the client
    instances[instances.length - 1].fire('ready');
    instances[instances.length - 1].failing = true;
    expect(await hit(a)).toBe(200); // Redis throws -> memory 2, request still served
    instances[instances.length - 1].fire('error', new Error('boom'));
    expect(await hit(a)).toBe(429); // memory 3
    expect(warn.mock.calls.filter(c => String(c[0]).includes('Rate limit store'))).toHaveLength(1);
    warn.mockRestore();
  });

  it('two limiters with the same window and message count apart, by name', async () => {
    process.env.REDIS_URL = `redis://redis:6379/${++dbNo}`;
    const first = makeApp('first');
    const second = makeApp('second');
    await hit(first);
    instances[instances.length - 1].fire('ready');
    expect([await hit(first), await hit(first), await hit(first)]).toEqual([200, 200, 429]);
    expect(await hit(second)).toBe(200);
  });

  it('[SEC-L2] the abuse counters live in the same Redis, and in memory while it is down', async () => {
    process.env.REDIS_URL = `redis://redis:6379/${++dbNo}`;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await counters.get('k'); // creates the client
    const redis = instances[instances.length - 1];
    redis.fire('ready');
    expect([await counters.incr('login-fail:a', 60_000), await counters.incr('login-fail:a', 60_000), await counters.get('login-fail:a')]).toEqual([1, 2, 2]);
    expect(redis.incr).toHaveBeenCalledWith('count:login-fail:a');
    expect(redis.pexpire).toHaveBeenCalledWith('count:login-fail:a', 60_000);
    redis.failing = true;
    expect([await counters.incr('login-fail:a', 60_000), await counters.get('login-fail:a')]).toEqual([1, 1]);
    warn.mockRestore();
  });

  it('goes back to memory when Redis is no longer configured', async () => {
    process.env.REDIS_URL = `redis://redis:6379/${++dbNo}`;
    const a = makeApp();
    await hit(a);
    instances[instances.length - 1].fire('ready');
    delete process.env.REDIS_URL;
    expect(await hit(a)).toBe(200);
    expect(instances[instances.length - 1].disconnect).toHaveBeenCalled();
    expect(instances[instances.length - 1].incr).not.toHaveBeenCalled();
  });
});
