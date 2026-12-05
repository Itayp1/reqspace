import { test, expect } from '../fixtures';
import { PASSWORD, newCtx, makeUser, makeWorkspace, createLink, members } from './invite-helpers';

// 4xx answers (410 gone, 403) are the point of these tests; the API context does not report them as page errors.
test.use({ allowFpErrors: [/server-auth|status code 40[13]/] });

/** Registers a user with a known email and returns a logged-in API context. */
async function makeUserWithEmail(email: string) {
  const ctx = await newCtx();
  const reg = await ctx.post('/api/auth/register', { data: { name: 'sec08 invitee', email, password: PASSWORD } });
  expect(reg.ok(), 'register').toBeTruthy();
  const { user } = await reg.json();
  return { ctx, email, id: user.id as string };
}

test.describe('SEC08: invites created by a removed or demoted owner', () => {
  test('removed owner: their link answers 410 and their email invite grants nothing', async () => {
    const owner = await makeUser('sec08_a');
    const second = await makeUser('sec08_b');
    const joiner = await makeUser('sec08_c');
    const ws = await makeWorkspace(owner.ctx, 'SEC08 removed WS');

    // Second owner: promoted, then creates an owner link and a pending email invite.
    expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: second.email, role: 'owner' } })).status()).toBe(201);
    await second.ctx.get('/api/workspaces');
    const { token } = await createLink(second.ctx, ws, { role: 'owner' });
    const pendingEmail = `sec08_pending_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
    const pending = await makeUserWithEmail(pendingEmail); // registered before the invite (SEC15); its first authenticated request comes later
    expect((await second.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: pendingEmail, role: 'editor' } })).status()).toBe(201);

    // First owner removes the second owner.
    expect((await owner.ctx.delete(`/api/workspaces/${ws}/members/${second.id}`)).ok()).toBeTruthy();

    // The old owner link is dead: preview and accept both 410, nothing granted.
    const info = await joiner.ctx.get(`/api/invite-links/${token}`);
    expect(info.status()).toBe(410);
    const acc = await joiner.ctx.post(`/api/invite-links/${token}/accept`);
    expect(acc.status()).toBe(410);
    expect((await members(owner.ctx, ws)).some(m => m.userId._id === joiner.id)).toBe(false);

    // The pending email invite from the removed owner does not turn into a membership.
    await pending.ctx.get('/api/workspaces');
    expect((await members(owner.ctx, ws)).some(m => m.userId._id === pending.id)).toBe(false);
  });

  test('demoted owner: their link answers 410 and their email invite grants nothing', async () => {
    const owner = await makeUser('sec08_d');
    const second = await makeUser('sec08_e');
    const joiner = await makeUser('sec08_f');
    const ws = await makeWorkspace(owner.ctx, 'SEC08 demoted WS');

    expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: second.email, role: 'owner' } })).status()).toBe(201);
    await second.ctx.get('/api/workspaces');
    const { token } = await createLink(second.ctx, ws, { role: 'editor' });
    const pendingEmail = `sec08_dem_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
    const pending = await makeUserWithEmail(pendingEmail); // registered before the invite (SEC15); its first authenticated request comes later
    expect((await second.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: pendingEmail, role: 'editor' } })).status()).toBe(201);

    // First owner demotes the second owner to viewer.
    expect((await owner.ctx.put(`/api/workspaces/${ws}/members/${second.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();

    expect((await joiner.ctx.get(`/api/invite-links/${token}`)).status()).toBe(410);
    expect((await joiner.ctx.post(`/api/invite-links/${token}/accept`)).status()).toBe(410);
    expect((await members(owner.ctx, ws)).some(m => m.userId._id === joiner.id)).toBe(false);

    await pending.ctx.get('/api/workspaces');
    expect((await members(owner.ctx, ws)).some(m => m.userId._id === pending.id)).toBe(false);
  });

  test('legit: a current owner link still works and an invite from a current owner still joins', async () => {
    const owner = await makeUser('sec08_ok');
    const joiner = await makeUser('sec08_ok_j');
    const ws = await makeWorkspace(owner.ctx, 'SEC08 legit WS');

    const { token } = await createLink(owner.ctx, ws, { role: 'editor' });
    const acc = await joiner.ctx.post(`/api/invite-links/${token}/accept`);
    expect(acc.status()).toBe(200);
    expect((await members(owner.ctx, ws)).find(m => m.userId._id === joiner.id)?.role).toBe('editor');

    const pendingEmail = `sec08_ok_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
    const pending = await makeUserWithEmail(pendingEmail); // registered before the invite (SEC15); its first authenticated request comes later
    expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: pendingEmail, role: 'viewer' } })).status()).toBe(201);
    await pending.ctx.get('/api/workspaces');
    expect((await members(owner.ctx, ws)).find(m => m.userId._id === pending.id)?.role).toBe('viewer');
  });
});
