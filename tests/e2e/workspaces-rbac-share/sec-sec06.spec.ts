import { test, expect, type APIRequestContext } from '../fixtures';
import { makeUser, makeWorkspace } from './invite-helpers';

// SEC06: forking a collection with copyEnvironmentId copied the source
// environment's variables raw, so a viewer of the source workspace received
// the secret values in the fork they own.
test.describe('SEC06: fork with an environment masks secrets for viewers', () => {
  const idOf = (o: any) => (o.id ?? o._id) as string;

  const VARIABLES = [
    { key: 'API_TOKEN', initialValue: 'SEC06SECRET', currentValue: 'SEC06SECRET', isSecret: true, enabled: true },
    { key: 'BASE_URL', initialValue: 'https://plain.test', currentValue: 'https://plain.test', isSecret: false, enabled: true },
  ];

  /** Owner of a team workspace with one collection, one environment, and a viewer and personal workspace of their own. */
  async function setup(prefix: string) {
    const owner = await makeUser(`${prefix}o`);
    const viewer = await makeUser(`${prefix}v`);
    const wsId = idOf(await (await owner.ctx.post('/api/workspaces', { data: { name: `SEC06 ${prefix} ${Date.now()}` } })).json());
    const addViewer = await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } });
    expect(addViewer.status(), await addViewer.text()).toBe(201);

    const colRes = await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'SEC06 source' } });
    expect(colRes.ok(), await colRes.text()).toBeTruthy();
    const colId = idOf(await colRes.json());

    const envRes = await owner.ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'SEC06 env', variables: VARIABLES } });
    expect(envRes.ok(), await envRes.text()).toBeTruthy();
    const envId = idOf(await envRes.json());

    const wsList = await (await viewer.ctx.get('/api/workspaces')).json();
    const viewerPersonalId = idOf(wsList.find((w: any) => w.isPersonal));
    return { owner, viewer, wsId, colId, envId, viewerPersonalId };
  }

  /** Reads the environment copy created by the fork, from the target workspace. */
  async function forkedEnvVariables(ctx: APIRequestContext, wsId: string) {
    const envs = await (await ctx.get(`/api/workspaces/${wsId}/environments`)).json();
    const copy = envs.find((e: any) => e.name === 'SEC06 env (Fork)');
    expect(copy, 'environment copy exists in the fork target').toBeTruthy();
    return copy.variables as Array<Record<string, any>>;
  }

  test('a viewer who forks with an environment gets empty secret values, not the stored secret', async () => {
    const { viewer, colId, envId, viewerPersonalId } = await setup('sec06a');
    const res = await viewer.ctx.post(`/api/collections/${colId}/fork`, {
      data: { targetWorkspaceId: viewerPersonalId, name: 'SEC06 viewer fork', copyEnvironmentId: envId },
    });
    expect(res.status(), await res.text()).toBe(201);

    const vars = await forkedEnvVariables(viewer.ctx, viewerPersonalId);
    const secret = vars.find((v) => v.key === 'API_TOKEN');
    expect(secret, 'secret variable is still listed').toBeTruthy();
    for (const f of ['initialValue', 'currentValue']) expect(secret![f], f).toBe('');
    expect(JSON.stringify(vars)).not.toContain('SEC06SECRET');
  });

  test('a viewer who forks with an environment still gets the non-secret values', async () => {
    const { viewer, colId, envId, viewerPersonalId } = await setup('sec06b');
    const res = await viewer.ctx.post(`/api/collections/${colId}/fork`, {
      data: { targetWorkspaceId: viewerPersonalId, name: 'SEC06 viewer plain', copyEnvironmentId: envId },
    });
    expect(res.status(), await res.text()).toBe(201);

    const vars = await forkedEnvVariables(viewer.ctx, viewerPersonalId);
    const plain = vars.find((v) => v.key === 'BASE_URL');
    expect(plain?.initialValue).toBe('https://plain.test');
    expect(plain?.currentValue).toBe('https://plain.test');
  });

  test('the owner of the source workspace keeps the secret values in the fork', async () => {
    const { owner, colId, envId } = await setup('sec06c');
    const personal = idOf((await (await owner.ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal));
    const res = await owner.ctx.post(`/api/collections/${colId}/fork`, {
      data: { targetWorkspaceId: personal, name: 'SEC06 owner fork', copyEnvironmentId: envId },
    });
    expect(res.status(), await res.text()).toBe(201);

    const vars = await forkedEnvVariables(owner.ctx, personal);
    const secret = vars.find((v) => v.key === 'API_TOKEN');
    expect(secret?.initialValue).toBe('SEC06SECRET');
    expect(secret?.currentValue).toBe('SEC06SECRET');
  });
});
