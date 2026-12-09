// Using native Node fetch
export {};
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('E2E Share - SEC-0.6', () => {
  let cookie = '';
  let collectionId = '';
  let workspaceId = '';

  beforeAll(async () => {
    // Wait for health
    let healthy = false;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`${BASE_URL}/api/health`);
        if (res.status === 200) {
          healthy = true;
          break;
        }
      } catch {}
      await new Promise(r => setTimeout(r, 1000));
    }
    if (!healthy) throw new Error('Server not healthy');

    // Login as admin
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' })
    });
    cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    
    // Get personal workspace
    const meRes = await fetch(`${BASE_URL}/api/auth/me`, { headers: { cookie } });
    const me = await meRes.json() as any;
    
    // Own workspace, not a shared one — other e2e files run against the same
    // admin/DB and a shared "first workspace" collides across test files.
    const createWs = await fetch(`${BASE_URL}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: `Share Test Workspace ${Date.now()}` })
    });
    const ws = await createWs.json() as any;
    workspaceId = ws.id || ws._id;

    // Create a collection
    const colRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceId}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Share Test Col' })
    });
    if (colRes.status !== 201) throw new Error(await colRes.text());
    const col = await colRes.json() as any;
    collectionId = col.id || col._id;

    // Create a request with secrets and scripts
    const reqRes = await fetch(`${BASE_URL}/api/collections/${collectionId}/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Secret Req',
        method: 'GET',
        url: 'https://api.example.com',
        auth: { type: 'bearer', bearer: { token: 'SUPER_SECRET_TOKEN' } },
        headers: [{ key: 'Authorization', value: 'Bearer XYZ', enabled: true }],
        testScript: 'console.log("secret script");',
        preRequestScript: 'console.log("pre script");'
      })
    });
    if (reqRes.status !== 201) throw new Error(await reqRes.text());
  }, 35000);

  it('should strip sensitive fields from public share link', async () => {
    // 1. Create a share link
    const shareRes = await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ expiresInDays: 7, accessCode: { enabled: false } })
    });
    expect(shareRes.status).toBe(200);
    const shareData = await shareRes.json() as any;
    expect(shareData.shortId).toBeTruthy();

    // 2. Fetch it anonymously
    const getRes = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`);
    expect(getRes.status).toBe(200);
    const getData = await getRes.json() as any;

    expect(getData.requests.length).toBe(1);
    const req = getData.requests[0];
    
    // Auth should be stripped to type only
    expect(req.auth.type).toBe('bearer');
    expect(req.auth.token).toBeUndefined();

    // Scripts should be entirely omitted
    expect(req.testScript).toBeUndefined();
    expect(req.preRequestScript).toBeUndefined();

    // Sensitive headers should be filtered out
    expect(req.headers.length).toBe(0);
  });

  it('groups requests by folder without exposing folder ids, auth or scripts (UX-023)', async () => {
    const post = (path: string, body: any) => fetch(`${BASE_URL}/api${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
    }).then(r => r.json() as any);
    const parent = await post(`/collections/${collectionId}/folders`, { name: 'Users', preRequestScript: 'secret()' });
    const child = await post(`/collections/${collectionId}/folders`, { name: 'Admin', parentFolderId: parent._id || parent.id });
    await post(`/collections/${collectionId}/requests`, { name: 'List admins', method: 'GET', url: 'https://api.example.com/admins', folderId: child._id || child.id });

    const shareData = await post(`/share/collection/${collectionId}`, { expiresInDays: 7, accessCode: { enabled: false } });
    const getData = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`).then(r => r.json()) as any;

    const users = getData.folders.find((f: any) => f.name === 'Users');
    const admin = getData.folders.find((f: any) => f.name === 'Admin');
    expect(users.parent).toBeNull();
    expect(admin.parent).toBe(users.key);
    expect(Object.keys(users).sort()).toEqual(['key', 'name', 'order', 'parent']);
    expect(JSON.stringify(getData)).not.toContain(String(parent._id || parent.id));
    expect(getData.requests.find((r: any) => r.name === 'List admins').folder).toBe(admin.key);
    expect(getData.requests.find((r: any) => r.name === 'Secret Req').folder).toBeNull();
  });

  it('should allow creator to revoke link', async () => {
    // 1. Create a share link
    const shareRes = await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ expiresInDays: 7 })
    });
    const shareData = await shareRes.json() as any;

    // 2. Revoke it
    const delRes = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`, {
      method: 'DELETE',
      headers: { cookie }
    });
    expect(delRes.status).toBe(200);

    // 3. Fetch it should 404
    const getRes = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`);
    expect(getRes.status).toBe(404);
  });

  it('guards a link with an access code: 3 wrong codes lock it, the creator unlocks it, a new code voids the old one', async () => {
    const mk = async (body: any) => (await (await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ expiresInDays: 1, ...body }),
    })).json()) as any;
    const unlock = (shortId: string, code: string) => fetch(`${BASE_URL}/api/share/${shortId}/unlock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    });
    const reset = (shortId: string, data: any) => fetch(`${BASE_URL}/api/share/${shortId}/reset`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(data),
    });

    const created = await mk({});
    expect(created.accessCode).toMatch(/^\d{6}$/);
    expect(created.url).not.toContain(created.accessCode);
    const id = created.shortId;

    const gate = await (await fetch(`${BASE_URL}/api/share/${id}`)).json() as any;
    expect(gate).toEqual({ requiresCode: true, locked: false, attemptsLeft: 3, attemptsUsed: 0, maxAttempts: 3 });

    const w1 = await unlock(id, '000000x');
    expect(w1.status).toBe(401);
    expect(await w1.json()).toMatchObject({ attemptsUsed: 1, maxAttempts: 3, locked: false });
    expect((await unlock(id, 'nope1')).status).toBe(401);
    const w3 = await unlock(id, 'nope2');
    expect(w3.status).toBe(423);
    expect(await w3.json()).toMatchObject({ locked: true, attemptsUsed: 3 });
    // Locked for everyone, the right code included.
    expect((await unlock(id, created.accessCode)).status).toBe(423);

    // Creator unlocks: the right code now works and returns a token that opens the page.
    expect((await reset(id, { action: 'unlock' })).status).toBe(200);
    const ok = await (await unlock(id, created.accessCode)).json() as any;
    expect(ok.token).toBeTruthy();
    const open = await (await fetch(`${BASE_URL}/api/share/${id}`, { headers: { 'x-share-token': ok.token } })).json() as any;
    expect(open.collection).toBeTruthy();
    expect((await fetch(`${BASE_URL}/api/share/${id}`, { headers: { 'x-share-token': ok.token + 'x' } }).then(r => r.json()) as any).requiresCode).toBe(true);

    // New code: the old code and the old token stop working.
    const fresh = await (await reset(id, { action: 'new-code' })).json() as any;
    expect(fresh.accessCode).toMatch(/^\d{6}$/);
    expect((await fetch(`${BASE_URL}/api/share/${id}`, { headers: { 'x-share-token': ok.token } }).then(r => r.json()) as any).requiresCode).toBe(true);
    if (fresh.accessCode !== created.accessCode) expect((await unlock(id, created.accessCode)).status).toBe(401);
    expect((await unlock(id, fresh.accessCode)).status).toBe(200);

    // Own code, and no code at all.
    const own = await mk({ accessCode: { code: 'abc-1234' } });
    expect(own.accessCode).toBe('abc-1234');
    expect((await unlock(own.shortId, 'abc-1234')).status).toBe(200);
    expect((await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ expiresInDays: 1, accessCode: { code: 'abc' } }),
    })).status).toBe(400);
    const open2 = await mk({ accessCode: { enabled: false } });
    expect(open2.accessCode).toBeNull();
    expect((await (await fetch(`${BASE_URL}/api/share/${open2.shortId}`)).json() as any).collection).toBeTruthy();
  });

  it('a correct code resets the wrong-attempt count; the public view returns the note and who shared it unless hidden', async () => {
    const mk = async (body: any) => (await (await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ expiresInDays: 1, ...body }),
    })).json()) as any;
    const unlock = (shortId: string, code: string) => fetch(`${BASE_URL}/api/share/${shortId}/unlock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    });
    const l = await mk({ label: 'Signup flow for Acme' });
    expect((await unlock(l.shortId, 'wrong1')).status).toBe(401);
    expect((await unlock(l.shortId, 'wrong2')).status).toBe(401);
    expect((await unlock(l.shortId, l.accessCode)).status).toBe(200);
    // Two typos, then a right code: the next fresh visitor sees a clean slate and gets 3 tries again.
    expect(await (await fetch(`${BASE_URL}/api/share/${l.shortId}`)).json()).toEqual({ requiresCode: true, locked: false, attemptsLeft: 3, attemptsUsed: 0, maxAttempts: 3 });
    expect((await unlock(l.shortId, 'wrong3')).status).toBe(401);
    expect((await unlock(l.shortId, 'wrong4')).status).toBe(401);
    expect((await unlock(l.shortId, 'wrong5')).status).toBe(423);

    const open = await mk({ label: 'Signup flow for Acme', accessCode: { enabled: false } });
    const seen = await (await fetch(`${BASE_URL}/api/share/${open.shortId}`)).json() as any;
    expect(seen.note).toBe('Signup flow for Acme');
    expect(typeof seen.sharedBy).toBe('string');
    const hidden = await mk({ showName: false, accessCode: { enabled: false } });
    const seen2 = await (await fetch(`${BASE_URL}/api/share/${hidden.shortId}`)).json() as any;
    expect(seen2.sharedBy).toBeNull();
    expect(seen2.note).toBeNull();
  });

  it('gives each request a stable key that is not its id and differs per link (SHARE-EDIT)', async () => {
    const post = (path: string, body: any) => fetch(`${BASE_URL}/api${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
    }).then(r => r.json() as any);
    const a = await post(`/share/collection/${collectionId}`, { expiresInDays: 7, accessCode: { enabled: false } });
    const b = await post(`/share/collection/${collectionId}`, { expiresInDays: 7, accessCode: { enabled: false } });
    const get = (id: string) => fetch(`${BASE_URL}/api/share/${id}`).then(r => r.json()) as Promise<any>;
    const a1 = await get(a.shortId), a2 = await get(a.shortId), b1 = await get(b.shortId);
    const keys = a1.requests.map((r: any) => r.key);
    expect(keys.every((k: unknown) => typeof k === 'string' && (k as string).length === 12)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(a2.requests.map((r: any) => r.key)).toEqual(keys); // stable
    expect(b1.requests.map((r: any) => r.key)).not.toEqual(keys); // differs per link
    const ids = (await fetch(`${BASE_URL}/api/collections/${collectionId}/requests`, { headers: { cookie } }).then(r => r.json()) as any[]).map(r => String(r._id || r.id));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(JSON.stringify(a1)).not.toContain(id);
  });

  it('lists the variable names the requests of a collection use, for the creator summary', async () => {
    const res = await fetch(`${BASE_URL}/api/share/collection/${collectionId}/used-variables`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
    expect((await fetch(`${BASE_URL}/api/share/collection/${collectionId}/used-variables`)).status).toBe(401);
  });
});
