import { test, expect, type APIRequestContext } from '../fixtures';
import { makeUser, makeWorkspace } from './invite-helpers';

const idOf = (o: any) => (o.id ?? o._id) as string;
let seq = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;

async function personalWs(ctx: APIRequestContext): Promise<string> {
  const list = await (await ctx.get('/api/workspaces')).json();
  return idOf(list.find((w: any) => w.isPersonal));
}

async function forkRequestsText(ctx: APIRequestContext, forkColId: string): Promise<string> {
  return (await ctx.get(`/api/collections/${forkColId}/requests`)).text();
}

test.describe('SEC05: a fork stops syncing once its owner lost access to the source', () => {
  test('a removed fork owner gets no new source requests, while a source request reaches the fork before removal', async () => {
    const owner = await makeUser('sec05own');
    const forker = await makeUser('sec05fork');
    const sharedWs = await makeWorkspace(owner.ctx, uniq('sec05 shared'));
    const forkerWs = await personalWs(forker.ctx);

    const col = await (await owner.ctx.post(`/api/workspaces/${sharedWs}/collections`, { data: { name: uniq('src') } })).json();
    const colId = idOf(col);

    // The forker becomes a viewer of the shared workspace, then forks it into their own personal one.
    const invited = await owner.ctx.post(`/api/workspaces/${sharedWs}/members`, { data: { email: forker.email, role: 'viewer' } });
    expect(invited.ok(), await invited.text()).toBeTruthy();
    const fork = await forker.ctx.post(`/api/collections/${colId}/fork`, { data: { targetWorkspaceId: forkerWs, name: uniq('fork') } });
    expect(fork.status(), await fork.text()).toBe(201);
    const forkColId = idOf((await fork.json()).fork.collection);

    // Legit case: while the forker still has access, a new source request reaches the fork.
    const legitName = uniq('legit');
    const r1 = await owner.ctx.post(`/api/collections/${colId}/requests`, { data: { method: 'GET', name: legitName, url: 'http://x.test/legit' } });
    expect(r1.ok(), await r1.text()).toBeTruthy();
    await expect.poll(() => forkRequestsText(forker.ctx, forkColId), { timeout: 15000 }).toContain(legitName);

    // The owner removes the forker from the shared workspace.
    const removed = await owner.ctx.delete(`/api/workspaces/${sharedWs}/members/${forker.id}`);
    expect(removed.ok(), await removed.text()).toBeTruthy();

    // A new source request carrying a token must not be synced into the fork any more.
    const token = uniq('SEC05TOKEN');
    const r2 = await owner.ctx.post(`/api/collections/${colId}/requests`, {
      data: { method: 'GET', name: uniq('secret'), url: `http://x.test/secret?access_token=${token}` },
    });
    expect(r2.ok(), await r2.text()).toBeTruthy();
    await new Promise(r => setTimeout(r, 4000));

    expect(await forkRequestsText(forker.ctx, forkColId)).not.toContain(token);
  });
});
