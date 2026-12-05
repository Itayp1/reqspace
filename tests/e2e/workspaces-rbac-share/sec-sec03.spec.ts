import { test, expect } from '../fixtures';
import { makeUser } from './invite-helpers';

// SEC03: GET /api/collections/:collectionId/requests?folderId=X never checked that folder X
// belongs to the collection, so a viewer of their own collection could read another workspace's requests.
test.describe('SEC03: request listing of a folder from another collection', () => {
  test.use({ allowFpErrors: [/status code 404/] });

  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function personalCollection(prefix: string) {
    const u = await makeUser(prefix);
    const wsList = await (await u.ctx.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    const col = await (await u.ctx.post(`/api/workspaces/${idOf(ws)}/collections`, { data: { name: `${prefix} col` } })).json();
    return { ...u, colId: idOf(col) };
  }

  test('a folder id from another workspace answers 404 and leaks no request or token', async () => {
    const a = await personalCollection('sec03a');
    const b = await personalCollection('sec03b');

    const folder = await (await b.ctx.post(`/api/collections/${b.colId}/folders`, { data: { name: 'B secret folder' } })).json();
    const secretReq = await b.ctx.post(`/api/collections/${b.colId}/requests`, {
      data: { name: 'B secret', method: 'GET', url: 'http://x.test/?token=SEC03SECRETTOKEN', folderId: idOf(folder) },
    });
    expect(secretReq.ok(), await secretReq.text()).toBeTruthy();

    const res = await a.ctx.get(`/api/collections/${a.colId}/requests`, { params: { folderId: idOf(folder) } });
    expect(res.status()).toBe(404);
    expect(await res.text()).not.toContain('SEC03SECRETTOKEN');
  });

  test('the owner still lists requests of their own folder', async () => {
    const b = await personalCollection('sec03ok');
    const folder = await (await b.ctx.post(`/api/collections/${b.colId}/folders`, { data: { name: 'B folder' } })).json();
    const req = await (await b.ctx.post(`/api/collections/${b.colId}/requests`, {
      data: { name: 'B own', method: 'GET', url: 'http://x.test/own', folderId: idOf(folder) },
    })).json();

    const res = await b.ctx.get(`/api/collections/${b.colId}/requests`, { params: { folderId: idOf(folder) } });
    expect(res.status()).toBe(200);
    const ids = (await res.json()).map((r: any) => idOf(r));
    expect(ids).toContain(idOf(req));
  });
});
