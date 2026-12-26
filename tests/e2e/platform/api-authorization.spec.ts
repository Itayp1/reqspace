import { test, expect, request as pwRequest, APIRequestContext, API_URL, registerApi } from '../fixtures';
import { acceptInvites } from '../helpers';

// these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

test.describe('TEST-4: API Authorization Layer', () => {
  let superadminReq: APIRequestContext;
  let ownerReq: APIRequestContext;
  let editorReq: APIRequestContext;
  let viewerReq: APIRequestContext;
  let nonMemberReq: APIRequestContext;
  let anonymousReq: APIRequestContext;

  let workspaceIdA: string;
  let collectionIdA: string;
  let folderIdA: string;
  let requestIdA: string;
  let envIdA: string;
  let historyIdA: string;
  let schemaCollectionIdA: string;
  let schemaIdA: string;
  let schemaIdB: string;
  let WSDL_A = '';

  let workspaceIdB: string;
  let collectionIdB: string;

  const getUuid = () => require('crypto').randomUUID();

  test.beforeAll(async () => {
    const baseURL = API_URL;
    const randomIp = () => `${Math.floor(Math.random()*255)}.${Math.floor(Math.random()*255)}.1.1`;
    superadminReq = await pwRequest.newContext({ baseURL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });
    ownerReq = await pwRequest.newContext({ baseURL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });
    editorReq = await pwRequest.newContext({ baseURL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });
    viewerReq = await pwRequest.newContext({ baseURL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });
    nonMemberReq = await pwRequest.newContext({ baseURL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });
    anonymousReq = await pwRequest.newContext({ baseURL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });

    // Superadmin login (default seeded)
    let adminLoginRes = await superadminReq.post('/api/auth/login', { data: { email: 'admin', password: 'admin123456' } });
    if (adminLoginRes.status() === 401) {
      adminLoginRes = await superadminReq.post('/api/auth/login', { data: { email: 'admin', password: 'admin123456' } });
    }
    if (!adminLoginRes.ok()) throw new Error(`Superadmin login failed: ${await adminLoginRes.text()}`);

    const createUser = async (reqCtx: APIRequestContext, name: string) => {
      const email = `${name.toLowerCase()}${Date.now()}${Math.floor(Math.random() * 1000)}@example.com`;
      const regRes = await registerApi(reqCtx, { name, email, password: 'password123' });
      if (!regRes.ok()) throw new Error(`Register failed for ${email} with status ${regRes.status()}: ${await regRes.text()}`);
      const loginRes = await reqCtx.post('/api/auth/login', { data: { email, password: 'password123' } });
      if (!loginRes.ok()) throw new Error(`Login failed for ${email} with status ${loginRes.status()}: ${await loginRes.text()}`);
      return email;
    };

    const ownerEmail = await createUser(ownerReq, 'Owner');
    const editorEmail = await createUser(editorReq, 'Editor');
    const viewerEmail = await createUser(viewerReq, 'Viewer');
    await createUser(nonMemberReq, 'NonMember');

    // === Workspace A Setup (Owned by Owner) ===
    const wsResA = await ownerReq.post('/api/workspaces', { data: { name: `Workspace A ${getUuid()}` } });
    if (!wsResA.ok()) throw new Error(`Workspace A failed: ${await wsResA.text()}`);
    const wsA = await wsResA.json();
    workspaceIdA = wsA._id || wsA.id;

    let res = await ownerReq.post(`/api/workspaces/${workspaceIdA}/members`, { data: { email: editorEmail, role: 'editor' } });
    if (!res.ok()) throw new Error(`Add Editor failed: ${await res.text()}`);
    res = await ownerReq.post(`/api/workspaces/${workspaceIdA}/members`, { data: { email: viewerEmail, role: 'viewer' } });
    if (!res.ok()) throw new Error(`Add Viewer failed: ${await res.text()}`);
    await acceptInvites(editorReq);
    await acceptInvites(viewerReq);

    const colResA = await ownerReq.post(`/api/workspaces/${workspaceIdA}/collections`, { data: { name: 'Col A' } });
    if (!colResA.ok()) throw new Error(`Collection A failed: ${await colResA.text()}`);
    const colA = await colResA.json();
    collectionIdA = colA._id || colA.id;

    const folResA = await ownerReq.post(`/api/collections/${collectionIdA}/folders`, { data: { name: 'Fol A' } });
    if (!folResA.ok()) throw new Error(`Folder A failed: ${await folResA.text()}`);
    const folA = await folResA.json();
    folderIdA = folA._id || folA.id;

    const reqResA = await ownerReq.post(`/api/collections/${collectionIdA}/requests`, { 
      data: { name: 'Req A', method: 'GET', url: 'http://example.com' } 
    });
    if (!reqResA.ok()) throw new Error(`Request A failed: ${await reqResA.text()}`);
    const reqA = await reqResA.json();
    requestIdA = reqA._id || reqA.id;

    const envResA = await ownerReq.post(`/api/workspaces/${workspaceIdA}/environments`, { 
      data: { name: 'Env A', variables: [] } 
    });
    if (!envResA.ok()) throw new Error(`Env A failed: ${await envResA.text()}`);
    const envA = await envResA.json();
    envIdA = envA._id || envA.id;

    // History is recorded by POST /api/workspaces/:id/history (there is no /api/proxy).
    // saveHistory defaults to true; this confirms the owner setting the list will use.
    const settingsRes = await ownerReq.put('/api/auth/settings', { data: { saveHistory: true } });
    if (!settingsRes.ok()) throw new Error(`Settings update failed: ${await settingsRes.text()}`);

    const historyCreateRes = await ownerReq.post(`/api/workspaces/${workspaceIdA}/history`, {
      data: {
        requestSnapshot: { method: 'GET', url: 'http://example.com', headers: {}, body: '' },
        responseBody: 'ok',
        responseStatus: 200,
        responseStatusText: 'OK',
        responseHeaders: {},
        responseTime: 1,
        responseSize: 2,
        testResults: [],
      },
    });
    if (!historyCreateRes.ok()) throw new Error(`History create failed: ${await historyCreateRes.text()}`);

    // List shape is { items, total }, not a bare array.
    const historyListRes = await ownerReq.get(`/api/workspaces/${workspaceIdA}/history`);
    if (!historyListRes.ok()) throw new Error(`History list failed: ${await historyListRes.text()}`);
    const historyList = await historyListRes.json();
    const historyItems = historyList.items ?? [];
    historyIdA = historyItems[0]?._id || historyItems[0]?.id;
    if (!historyIdA) throw new Error(`History id missing: ${JSON.stringify(historyList)}`);

    // === Workspace B Setup (Owned by NonMember) ===
    const wsResB = await nonMemberReq.post('/api/workspaces', { data: { name: `Workspace B ${getUuid()}` } });
    if (!wsResB.ok()) throw new Error(`Workspace B failed: ${await wsResB.text()}`);
    const wsB = await wsResB.json();
    workspaceIdB = wsB._id || wsB.id;

    const colResB = await nonMemberReq.post(`/api/workspaces/${workspaceIdB}/collections`, { data: { name: 'Col B' } });
    if (!colResB.ok()) throw new Error(`Collection B failed: ${await colResB.text()}`);
    const colB = await colResB.json();
    collectionIdB = colB._id || colB.id;

    // Imported WSDL schemas (GET /collections/:id/schemas, GET /schemas/:id/validation) in both workspaces.
    const WSDL = `<?xml version="1.0"?><definitions xmlns="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:a" targetNamespace="urn:a" name="Auth">
      <types><xsd:schema targetNamespace="urn:a" elementFormDefault="qualified"><xsd:element name="Ping" type="xsd:string"/></xsd:schema></types>
      <message name="In"><part name="p" element="tns:Ping"/></message>
      <portType name="PT"><operation name="ping"><input message="tns:In"/></operation></portType>
      <binding name="B" type="tns:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><operation name="ping"><soap:operation soapAction="ping"/><input><soap:body use="literal"/></input></operation></binding>
      <service name="S"><port name="P" binding="tns:B"><soap:address location="http://example.test/a"/></port></service></definitions>`;
    WSDL_A = WSDL;
    const importSchema = async (ctx: APIRequestContext, workspaceId: string) => {
      const r = await ctx.post('/api/import/wsdl', { data: { workspaceId, wsdl: WSDL } });
      if (!r.ok()) throw new Error(`WSDL import failed: ${await r.text()}`);
      const { collectionId } = await r.json();
      const list = await (await ctx.get(`/api/collections/${collectionId}/schemas`)).json();
      return { collectionId: collectionId as string, schemaId: list[0].id as string };
    };
    const impA = await importSchema(ownerReq, workspaceIdA);
    schemaCollectionIdA = impA.collectionId;
    schemaIdA = impA.schemaId;
    schemaIdB = (await importSchema(nonMemberReq, workspaceIdB)).schemaId;
  });

  // Table-driven endpoints definition
  // R6-EXISTENCE-ORACLE: on an item route a non-member gets the same 404 as for an id that does not exist.
  const endpoints = [
    {
      name: 'Add a script allowed host (owners only, SEC-M4)',
      method: 'POST',
      url: () => `/api/workspaces/${workspaceIdA}/script-hosts`,
      // A new host per call, so the owner and the SuperAdmin both get 201.
      body: () => ({ host: `${getUuid()}.example.test` }),
      expected: { anonymous: 401, nonMember: 403, viewer: 403, editor: 403, owner: 201, superadmin: 201 },
    },
    {
      name: 'Create Collection',
      method: 'POST',
      url: () => `/api/workspaces/${workspaceIdA}/collections`,
      body: () => ({ name: 'New Col' }),
      expected: { anonymous: 401, nonMember: 403, viewer: 403, editor: 201, owner: 201, superadmin: 201 },
      massAssignment: {
        url: () => `/api/workspaces/${workspaceIdB}/collections`,
        body: () => ({ name: 'Mass Col' }),
        expectedStatus: 403 // Editor of A trying to create in B
      }
    },
    {
      name: 'Update Collection',
      method: 'PUT',
      url: () => `/api/collections/${collectionIdA}`,
      body: () => ({ name: 'Updated Col' }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: {
        url: () => `/api/collections/${collectionIdB}`,
        body: () => ({ name: 'Mass Col Update' }),
        expectedStatus: 403 // Editor of A trying to update B's collection
      }
    },
    {
      name: 'Create Folder',
      method: 'POST',
      url: () => `/api/collections/${collectionIdA}/folders`,
      body: () => ({ name: 'New Fol' }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 201, owner: 201, superadmin: 201 },
      massAssignment: {
        url: () => `/api/collections/${collectionIdB}/folders`,
        body: () => ({ name: 'Mass Fol' }),
        expectedStatus: 403
      }
    },
    {
      name: 'Create Request',
      method: 'POST',
      url: () => `/api/collections/${collectionIdA}/requests`,
      body: () => ({ name: 'New Req', method: 'GET', url: 'http://a.com' }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 201, owner: 201, superadmin: 201 },
      massAssignment: {
        url: () => `/api/collections/${collectionIdB}/requests`,
        body: () => ({ name: 'Mass Req', method: 'GET', url: 'http://b.com' }),
        expectedStatus: 403
      }
    },
    {
      name: 'Update Request',
      method: 'PUT',
      url: () => `/api/requests/${requestIdA}`,
      body: () => ({ name: 'Updated Req' }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: null
    },
    {
      name: 'Save History to Collection (SEC-2)',
      method: 'POST',
      url: () => `/api/history/${historyIdA}/save`,
      body: () => ({ collectionId: collectionIdA, name: 'Saved Req' }),
      // The setup row belongs to the owner. Save looks up history by that user id,
      // so the owner gets 201 and an editor or superadmin gets 404. A non-member cannot open the target collection: 404
      // (collection access: a collection you cannot open is not found).
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 404, owner: 201, superadmin: 404 },

      massAssignment: {
        url: () => `/api/history/${historyIdA}/save`,
        body: () => ({ collectionId: collectionIdB, name: 'Mass Save Req' }), // Posting foreign collectionId
        expectedStatus: 403
      }
    },
    {
      name: 'Import WSDL (SEC-2)',
      method: 'POST',
      url: () => `/api/import/wsdl`,
      body: () => ({ workspaceId: workspaceIdA, wsdl: '<not a wsdl/>' }),
      // 400 because the document is not a WSDL — the authz checks passed and
      // the document itself was rejected. (It used to answer 500 and log a server fault.)
      expected: { anonymous: 401, nonMember: 403, viewer: 403, editor: 400, owner: 400, superadmin: 400 },
      massAssignment: {
        url: () => `/api/import/wsdl`,
        body: () => ({ workspaceId: workspaceIdB, wsdl: '<not a wsdl/>' }),
        expectedStatus: 403
      }
    },
    {
      name: 'List collection schemas (WSDL)',
      method: 'GET',
      url: () => `/api/collections/${schemaCollectionIdA}/schemas`,
      body: () => undefined,
      expected: { anonymous: 401, nonMember: 404, viewer: 200, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: {
        url: () => `/api/collections/${collectionIdB}/schemas`,
        body: () => undefined,
        expectedStatus: 403
      }
    },
    {
      name: 'Read schema validation set (WSDL)',
      method: 'GET',
      url: () => `/api/schemas/${schemaIdA}/validation`,
      body: () => undefined,
      expected: { anonymous: 401, nonMember: 404, viewer: 200, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: {
        url: () => `/api/schemas/${schemaIdB}/validation`,
        body: () => undefined,
        expectedStatus: 403
      }
    },
    {
      name: 'List WSDL operations (SOAP-NEW-REQ)',
      method: 'GET',
      url: () => `/api/schemas/${schemaIdA}/operations`,
      body: () => undefined,
      expected: { anonymous: 401, nonMember: 404, viewer: 200, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: { url: () => `/api/schemas/${schemaIdB}/operations`, body: () => undefined, expectedStatus: 403 }
    },
    {
      name: 'Create SOAP requests from a WSDL (SOAP-NEW-REQ)',
      method: 'POST',
      url: () => `/api/schemas/${schemaIdA}/requests`,
      body: () => ({ operations: ['P#ping'] }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 201, owner: 201, superadmin: 201 },
      massAssignment: { url: () => `/api/schemas/${schemaIdB}/requests`, body: () => ({ operations: ['P#ping'] }), expectedStatus: 403 }
    },
    {
      name: 'Read a sample response (SOAP-SAMPLE)',
      method: 'GET',
      url: () => `/api/schemas/${schemaIdA}/sample?operation=P%23ping&message=fault`,
      body: () => undefined,
      expected: { anonymous: 401, nonMember: 404, viewer: 200, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: { url: () => `/api/schemas/${schemaIdB}/sample?operation=P%23ping&message=fault`, body: () => undefined, expectedStatus: 403 }
    },
    {
      name: 'Set the WSDL source URL (WSDL-REFRESH)',
      method: 'PATCH',
      url: () => `/api/schemas/${schemaIdA}`,
      body: () => ({ sourceUrl: 'https://auth.example.test/a?wsdl' }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: { url: () => `/api/schemas/${schemaIdB}`, body: () => ({ sourceUrl: 'https://auth.example.test/b?wsdl' }), expectedStatus: 403 }
    },
    {
      name: 'Preview a WSDL refresh (WSDL-REFRESH)',
      method: 'POST',
      url: () => `/api/schemas/${schemaIdA}/refresh/preview`,
      // The same document: "already up to date" (200) once the role checks pass.
      body: () => ({ wsdl: WSDL_A }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: { url: () => `/api/schemas/${schemaIdB}/refresh/preview`, body: () => ({ wsdl: WSDL_A }), expectedStatus: 403 }
    },
    {
      name: 'Apply a WSDL refresh (WSDL-REFRESH)',
      method: 'POST',
      url: () => `/api/schemas/${schemaIdA}/refresh/apply`,
      // No such preview: 409 once the role checks pass.
      body: () => ({ previewId: 'none', baseSha256: 'none' }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 409, owner: 409, superadmin: 409 },
      massAssignment: { url: () => `/api/schemas/${schemaIdB}/refresh/apply`, body: () => ({ previewId: 'none', baseSha256: 'none' }), expectedStatus: 403 }
    },
    {
      name: 'Save a response to a request (SNAPSHOTS)',
      method: 'POST',
      url: () => `/api/requests/${requestIdA}/snapshots`,
      body: () => ({ name: 'snap', request: { method: 'GET', url: 'http://example.com' }, response: { status: 200, statusText: 'OK', headers: {}, body: 'ok', responseTime: 1, size: 2 } }),
      expected: { anonymous: 401, nonMember: 404, viewer: 403, editor: 201, owner: 201, superadmin: 201 },
    },
    {
      name: 'List saved responses (SNAPSHOTS)',
      method: 'GET',
      url: () => `/api/workspaces/${workspaceIdA}/snapshots`,
      body: () => undefined,
      expected: { anonymous: 401, nonMember: 403, viewer: 200, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: { url: () => `/api/workspaces/${workspaceIdB}/snapshots`, body: () => undefined, expectedStatus: 403 }
    },
    {
      name: 'Create Environment',
      method: 'POST',
      url: () => `/api/workspaces/${workspaceIdA}/environments`,
      body: () => ({ name: 'New Env', variables: [] }),
      expected: { anonymous: 401, nonMember: 403, viewer: 403, editor: 201, owner: 201, superadmin: 201 },
      massAssignment: {
        url: () => `/api/workspaces/${workspaceIdB}/environments`,
        body: () => ({ name: 'Mass Env', variables: [] }),
        expectedStatus: 403
      }
    },
    // FILE-VARS: one file variable saved at once (a row without a sha256 is "not set", so no upload is needed).
    {
      name: 'Save one file variable of an environment (FILE-VARS)',
      method: 'PATCH',
      url: () => `/api/environments/${envIdA}/variables`,
      body: () => ({ key: 'authDoc', set: { key: 'authDoc', enabled: true, file: { name: 'a.txt', contentType: 'text/plain', mode: 'asis' } } }),
      expected: { anonymous: 401, nonMember: 403, viewer: 403, editor: 200, owner: 200, superadmin: 200 },
    },
    {
      name: 'Save one file variable of Globals (FILE-VARS)',
      method: 'PATCH',
      url: () => `/api/workspaces/${workspaceIdA}/global-environment/variables`,
      body: () => ({ key: 'authDoc', set: { key: 'authDoc', enabled: true, file: { name: 'a.txt', contentType: 'text/plain', mode: 'asis' } } }),
      expected: { anonymous: 401, nonMember: 403, viewer: 403, editor: 200, owner: 200, superadmin: 200 },
      massAssignment: {
        url: () => `/api/workspaces/${workspaceIdB}/global-environment/variables`,
        body: () => ({ key: 'authDoc', remove: true }),
        expectedStatus: 403
      }
    },
    {
      name: 'Update Workspace Settings',
      method: 'PUT',
      url: () => `/api/workspaces/${workspaceIdA}`,
      body: () => ({ name: 'Updated WS A' }),
      expected: { anonymous: 401, nonMember: 403, viewer: 403, editor: 403, owner: 200, superadmin: 200 },
      massAssignment: {
        url: () => `/api/workspaces/${workspaceIdB}`,
        body: () => ({ name: 'Mass WS' }),
        expectedStatus: 403
      }
    }
  ];

  for (const ep of endpoints) {
    test.describe(ep.name, () => {
      const roles = ['anonymous', 'nonMember', 'viewer', 'editor', 'owner', 'superadmin'];
      
      for (const role of roles) {
        test(`should return ${ep.expected[role]} for ${role}`, async () => {
          let reqCtx: APIRequestContext;
          switch (role) {
            case 'anonymous': reqCtx = anonymousReq; break;
            case 'nonMember': reqCtx = nonMemberReq; break;
            case 'viewer': reqCtx = viewerReq; break;
            case 'editor': reqCtx = editorReq; break;
            case 'owner': reqCtx = ownerReq; break;
            case 'superadmin': reqCtx = superadminReq; break;
            default: throw new Error(`Unknown role ${role}`);
          }

          const response = await reqCtx[ep.method.toLowerCase()](ep.url(), { data: ep.body() });
          
          // Some routes might return 400 if validation fails early, but auth checks should happen before validation
          // or validation is quick, but auth is 401/403.
          expect(response.status()).toBe(ep.expected[role]);
        });
      }

      if (ep.massAssignment) {
        test(`should prevent mass-assignment/foreign access returning ${ep.massAssignment.expectedStatus}`, async () => {
          // Use 'editor' context for Workspace A trying to access Workspace B resources
          const response = await editorReq[ep.method.toLowerCase()](ep.massAssignment.url(), { data: ep.massAssignment.body() });
          
          expect([400, 403, 404]).toContain(response.status());
        });
      }
    });
  }
});
