import { test, expect, API_URL } from '../fixtures';
import { io, Socket } from 'socket.io-client';

// SEC07: environment socket events must not carry secret values to viewers.
// The owner creates and updates an environment with a secret; a viewer joined
// to the workspace room must receive the events, but never the secret value.

const SECRET_CREATE = 'SEC07-SECRET-CREATED-9f3a';
const SECRET_UPDATE = 'SEC07-SECRET-UPDATED-7c1e';

async function newUser(request: any, prefix: string) {
  const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
  const forwarded = { 'X-Forwarded-For': `10.251.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` };
  const res = await request.post(`${API_URL}/api/auth/register`, {
    data: { name: prefix, email, password: 'password123' },
    headers: forwarded,
  });
  expect(res.ok(), `register ${email}: ${res.status()} ${await res.text()}`).toBeTruthy();
  const cookie = res.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie').map(h => h.value.split(';')[0]).join('; ');
  const wsRes = await request.get(`${API_URL}/api/workspaces`, { headers: { Cookie: cookie, ...forwarded } });
  const wsId = (await wsRes.json())[0]._id as string;
  return { email, cookie, wsId, forwarded };
}

test('secret values are not broadcast to a viewer on environment events', async ({ request }) => {
  const owner = await newUser(request, 'sec07owner');
  const viewer = await newUser(request, 'sec07viewer');

  const add = await request.post(`${API_URL}/api/workspaces/${owner.wsId}/members`, {
    data: { email: viewer.email, role: 'viewer' },
    headers: { Cookie: owner.cookie, ...owner.forwarded },
  });
  expect(add.ok(), `add viewer: ${add.status()} ${await add.text()}`).toBeTruthy();
  // A pending invite becomes a membership on the invitee's next authenticated request.
  const accept = await request.get(`${API_URL}/api/workspaces`, { headers: { Cookie: viewer.cookie, ...viewer.forwarded } });
  expect(accept.ok()).toBeTruthy();

  const received: { event: string; payload: unknown }[] = [];
  const socket: Socket = io(API_URL, {
    path: '/ws',
    extraHeaders: { Cookie: viewer.cookie },
    transports: ['websocket'],
  });
  for (const evt of ['environment:created', 'environment:updated', 'environment:deleted']) {
    socket.on(evt, (payload: unknown) => received.push({ event: evt, payload }));
  }
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => {
      socket.emit('join:workspace', owner.wsId);
      setTimeout(resolve, 500); // join is checked server-side before the room is entered
    });
    socket.on('connect_error', reject);
  });

  const ownerHeaders = { Cookie: owner.cookie, ...owner.forwarded };
  const created = await request.post(`${API_URL}/api/workspaces/${owner.wsId}/environments`, {
    data: { name: 'SEC07 Env', variables: [{ key: 'token', value: SECRET_CREATE, isSecret: true, enabled: true }] },
    headers: ownerHeaders,
  });
  expect(created.status()).toBe(201);
  const envId = (await created.json())._id as string;

  const updated = await request.put(`${API_URL}/api/environments/${envId}`, {
    data: { name: 'SEC07 Env renamed', variables: [{ key: 'token', value: SECRET_UPDATE, isSecret: true, enabled: true }] },
    headers: ownerHeaders,
  });
  expect(updated.status()).toBe(200);

  // Legit case: the viewer still receives both events.
  await expect.poll(() => received.filter(r => r.event.startsWith('environment:')).length, { timeout: 5000 })
    .toBeGreaterThanOrEqual(2);

  // Secure case: no event the viewer received contains either secret value.
  const wire = JSON.stringify(received);
  expect(wire).not.toContain(SECRET_CREATE);
  expect(wire).not.toContain(SECRET_UPDATE);

  // Legit case: the owner's own GET still returns the real value.
  const got = await request.get(`${API_URL}/api/workspaces/${owner.wsId}/environments`, { headers: ownerHeaders });
  const env = (await got.json()).find((e: any) => e._id === envId);
  expect(env.variables[0].value).toBe(SECRET_UPDATE);

  socket.disconnect();
});
