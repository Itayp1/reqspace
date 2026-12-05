import { test, expect, API_URL } from '../fixtures';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';

// SEC04: POST /api/history/:id/save accepted any folderId, so a request could be written into a folder of another collection.

let seq = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
const ip = () => `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const idOf = (o: any) => (o.id ?? o._id) as string;

async function newUser(prefix: string) {
  const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  const res = await ctx.post('/api/auth/register', { data: { name: 'QA User', email: `${uniq(prefix)}@example.com`, password: 'password123' } });
  expect(res.status(), 'register').toBe(201);
  const wsList = await (await ctx.get('/api/workspaces')).json();
  const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
  const ws = list.find((w: any) => w.isPersonal) ?? list[0];
  return { ctx: ctx as APIRequestContext, wsId: idOf(ws) };
}

const entry = {
  requestSnapshot: { method: 'GET', url: 'http://sec04.test/x', headers: [], params: [], body: { mode: 'none' } },
  responseBody: 'ok', responseStatus: 200, responseStatusText: 'OK', responseHeaders: {}, responseTime: 5, responseSize: 2,
};

test.describe('SEC04 history save into a folder', () => {
  // the 404 below is a deliberate, handled refusal; the app records 4xx on the client as fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('SEC04: saving history into another collection\'s folder is refused and writes nothing', async () => {
    const a = await newUser('sec04a');
    const b = await newUser('sec04b');

    // B owns a collection with a folder holding one request
    const colB = idOf(await (await b.ctx.post(`/api/workspaces/${b.wsId}/collections`, { data: { name: 'B col' } })).json());
    const folderB = idOf(await (await b.ctx.post(`/api/collections/${colB}/folders`, { data: { name: 'B folder' } })).json());
    expect((await b.ctx.post(`/api/collections/${colB}/requests`, { data: { name: 'B own', method: 'GET', url: 'http://b.test/own', folderId: folderB } })).ok()).toBeTruthy();

    // A owns its own collection and history entry
    const colA = idOf(await (await a.ctx.post(`/api/workspaces/${a.wsId}/collections`, { data: { name: 'A col' } })).json());
    await a.ctx.post(`/api/workspaces/${a.wsId}/history`, { data: entry });
    const historyId = idOf((await (await a.ctx.get(`/api/workspaces/${a.wsId}/history`)).json()).items[0]);

    // A's history saved into A's collection but with B's folder id: must be refused
    const attack = await a.ctx.post(`/api/history/${historyId}/save`, { data: { collectionId: colA, folderId: folderB, name: 'SEC04 intruder' } });
    expect(attack.status(), await attack.text()).toBe(404);

    // B's folder listing is unchanged
    const bList = await (await b.ctx.get(`/api/collections/${colB}/requests?folderId=${folderB}`)).json();
    expect(bList.map((r: any) => r.name)).toEqual(['B own']);
    // and nothing was created in A's collection
    const aList = await (await a.ctx.get(`/api/collections/${colA}/requests`)).json();
    expect(aList.map((r: any) => r.name)).not.toContain('SEC04 intruder');

    // Legit: saving into A's own folder still works
    const folderA = idOf(await (await a.ctx.post(`/api/collections/${colA}/folders`, { data: { name: 'A folder' } })).json());
    const ok = await a.ctx.post(`/api/history/${historyId}/save`, { data: { collectionId: colA, folderId: folderA, name: 'SEC04 ok' } });
    expect(ok.status(), await ok.text()).toBe(201);
    const aFolder = await (await a.ctx.get(`/api/collections/${colA}/requests?folderId=${folderA}`)).json();
    expect(aFolder.map((r: any) => r.name)).toEqual(['SEC04 ok']);

    await a.ctx.dispose();
    await b.ctx.dispose();
  });
});
