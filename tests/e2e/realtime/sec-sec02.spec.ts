import { test, expect, API_URL } from '../fixtures';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';

// SEC02: socket handlers in server/src/index.ts destructured or concatenated
// whatever payload a client sent. A payload of `undefined` / `null` or an object
// with a broken toString threw inside the handler, which is an uncaught exception
// and takes the whole server down. Any anonymous socket could do this.

let seq = 0;
const ip = () => `10.${200 + (seq++ % 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

function anon(): Promise<APIRequestContext> {
  return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
}

async function connect(cookie?: string): Promise<Socket> {
  const socket = io(API_URL, {
    path: '/ws',
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: cookie ? { Cookie: cookie } : undefined,
  });
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => resolve());
    socket.on('connect_error', reject);
  });
  return socket;
}

test.describe('SEC02 socket handlers survive malformed payloads', () => {
  // Legitimate case that must keep working: a logged-in member's valid
  // presence event still reaches the other sockets of the workspace room.
  test('a valid presence:open from a member still reaches the other member socket', async () => {
    const ctx = await anon();
    const email = `sec02_${Date.now()}_${seq++}@example.com`;
    const reg = await ctx.post('/api/auth/register', { data: { name: 'SEC02 User', email, password: 'password123' } });
    expect(reg.status(), 'register').toBe(201);
    const login = await ctx.post('/api/auth/login', { data: { email, password: 'password123' } });
    expect(login.ok(), 'login').toBeTruthy();
    const setCookies = (login.headers() as any)['set-cookie'] as string | string[] | undefined;
    const cookie = (Array.isArray(setCookies) ? setCookies : [setCookies ?? ''])
      .map((c) => c.split(';')[0])
      .join('; ');
    const created = await ctx.post('/api/workspaces', { data: { name: `SEC02 WS ${Date.now()}` } });
    expect(created.ok(), 'create workspace').toBeTruthy();
    const body = await created.json();
    const workspaceId = (body.id ?? body._id) as string;

    const sender = await connect(cookie);
    const receiver = await connect(cookie);
    sender.emit('join:workspace', workspaceId);
    receiver.emit('join:workspace', workspaceId);
    await new Promise((r) => setTimeout(r, 500));

    const received = new Promise<any>((resolve) => receiver.on('presence:open', resolve));
    sender.emit('presence:open', { workspaceId, requestId: 'req-sec02', user: { name: 'SEC02 User' } });
    const payload = await Promise.race([received, new Promise((r) => setTimeout(() => r(null), 3000))]);

    sender.disconnect();
    receiver.disconnect();
    await ctx.dispose();
    expect(payload, 'valid presence event relayed to the workspace room').toMatchObject({ requestId: 'req-sec02' });
  });

  // Secure behaviour: an anonymous socket sending malformed payloads must not
  // crash the server.
  test('anonymous socket with malformed payloads does not crash the server', async () => {
    const socket = await connect();
    socket.emit('presence:open');                    // no argument: destructuring undefined
    socket.emit('presence:close', null);             // null: destructuring null
    socket.emit('leave:workspace', { toString: 1 }); // broken toString: string concat throws
    await new Promise((r) => setTimeout(r, 2000));

    const ctx = await anon();
    // A dead server refuses the connection: report that as status 0 so the failure is an assertion.
    const status = await ctx.get('/api/health').then((r) => r.status()).catch(() => 0);
    await ctx.dispose();
    socket.disconnect();
    expect(status, 'server still answers /api/health after malformed socket events').toBe(200);
  });
});
