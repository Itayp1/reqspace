import { validate } from '../middleware/validate';
import * as schemas from '../schemas/importExport.schemas';
import { Router, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireWorkspaceRole, getUserWorkspaceRole } from '../middleware/rbac';
import { maskSecretVariables } from './environments';
import { requireRoleOnCollection } from '../middleware/resolveWorkspace';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository } from '../repositories/RequestRepository';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { ApiSchemaRepository } from '../repositories/ApiSchemaRepository';
import { SnapshotRepository, maskSnapshot, type SnapshotInput } from '../repositories/SnapshotRepository';
import { buildWsdlImport, WsdlImportError } from '../utils/wsdlImport';
import { generatedMark, plannedAsRequest } from '../utils/wsdlRefresh';
import { noteRouteError } from '../utils/errorReporter';
import { parseCurl } from '../utils/curlParser';
import { emitToWorkspace } from '../socketUtils';
import { logAudit } from '../repositories/AuditLogRepository';
import { parsePostmanCollection, toPostmanCollection, ImportError, type ParsedCollection } from '../utils/postmanCollection';

const router = Router();
router.use(authenticate);

// Postman v2.1 export of the whole tree. Secrets (tokens, passwords, API key
// values) come out as "STRIPPED" unless ?includeSecrets=true. As with a fork, a viewer never gets them.
router.get('/collections/:id/export',
  requireRoleOnCollection('viewer', (req) => req.params.id),
  async (req: AuthRequest, res: Response) => {
    const collection = await CollectionRepository.findById(req.params.id);
    if (!collection) return res.status(404).json({ message: 'Not found' });
    const [folders, requests] = await Promise.all([
      FolderRepository.findByCollection(req.params.id),
      RequestRepository.findByCollection(req.params.id),
    ]);
    const role = req.user!.isSuperAdmin ? null : await getUserWorkspaceRole(String(req.user!._id), collection.workspaceId);
    const includeSecrets = req.query.includeSecrets === 'true' && role !== 'viewer';
    // Saved responses go out as Postman examples; without secrets they are masked like a snapshot saved without them.
    const snapshots = (await SnapshotRepository.listByCollections([req.params.id])).map(sn => {
      if (includeSecrets) return sn;
      const m = maskSnapshot(sn.request, sn.response.headers, sn.response.body);
      return { ...sn, request: m.request, response: { ...sn.response, headers: m.headers, body: m.body } };
    });
    const shown = { ...collection, variables: maskSecretVariables(collection.variables, role ?? undefined) };
    res.json(toPostmanCollection(shown, folders, requests, { includeSecrets, snapshots }));
  });

// Imports a Postman / reqSpace v2.0 or v2.1 collection file with its whole
// tree: folders, requests, auth, bodies, scripts and variables.
router.post('/collections/import',
  validate(schemas.importCollectionSchema),
  requireWorkspaceRole('editor'),
  async (req: AuthRequest, res: Response) => {
    const { workspaceId, collection } = req.body;
    if (!workspaceId || !collection) return res.status(400).json({ message: 'Invalid body' });

    let parsed: ParsedCollection;
    try {
      parsed = parsePostmanCollection(collection);
    } catch (err) {
      if (err instanceof ImportError) return res.status(400).json({ message: err.message });
      throw err;
    }

    const userId = String(req.user!._id);
    // Importing the same file twice must not leave two collections with one name.
    const taken = new Set((await CollectionRepository.findByWorkspace(workspaceId)).map(c => c.name));
    let name = parsed.name;
    for (let n = 2; taken.has(name); n++) name = `${parsed.name} (${n})`;

    const newCol = await CollectionRepository.create({
      name,
      description: parsed.description,
      workspaceId,
      createdBy: userId,
      variables: parsed.variables,
      auth: parsed.auth,
      preRequestScript: parsed.preRequestScript,
      testScript: parsed.testScript,
      order: await CollectionRepository.countByWorkspace(workspaceId),
    });

    let folderCount = 0;
    let requestCount = 0;
    let snapshotCount = 0;
    const createLevel = async (items: ParsedCollection['items'], parentFolderId: string | null) => {
      let folderOrder = 0;
      let requestOrder = 0;
      for (const node of items) {
        if (node.kind === 'folder') {
          const folder = await FolderRepository.create({
            collectionId: newCol._id,
            parentFolderId,
            name: node.name,
            description: node.description,
            auth: node.auth,
            preRequestScript: node.preRequestScript,
            testScript: node.testScript,
            order: folderOrder++,
          });
          folderCount++;
          await createLevel(node.items, folder._id);
        } else {
          const created = await RequestRepository.create({
            collectionId: newCol._id,
            folderId: parentFolderId,
            name: node.name,
            method: node.method,
            url: node.url,
            params: node.params,
            headers: node.headers,
            auth: node.auth,
            body: node.body,
            preRequestScript: node.preRequestScript,
            testScript: node.testScript,
            description: node.description,
            settings: node.settings,
            createdBy: userId,
            order: requestOrder++,
          });
          requestCount++;
          // Postman examples come back as saved responses (secrets masked, body capped at 512 KB, binary bodies dropped).
          for (const ex of node.examples) {
            await SnapshotRepository.create({ requestId: created._id, collectionId: newCol._id, workspaceId, createdBy: userId }, ex as SnapshotInput);
            snapshotCount++;
          }
        }
      }
    };
    await createLevel(parsed.items, null);

    // One summary event for the whole import, not one per folder/request.
    logAudit(userId, 'collection.import', { targetType: 'Workspace', targetId: String(workspaceId), details: { collectionId: newCol._id, name: newCol.name, folders: folderCount, requests: requestCount, snapshots: snapshotCount } }).catch(() => {});
    emitToWorkspace(workspaceId, 'collection:created', newCol);
    res.json({ collectionId: newCol._id, collection: newCol, folders: folderCount, requests: requestCount });
  });

router.post('/requests/import/curl', validate(schemas.importCurlSchema), async (req: AuthRequest, res: Response) => {
  const { curl, workspaceId } = req.body;
  if (!curl) return res.status(400).json({ message: 'curl string required' });

  return res.json({ name: 'Imported cURL', ...parseCurl(curl) });
});

router.post('/requests/import/raw-http', validate(schemas.importRawHttpSchema), async (req: AuthRequest, res: Response) => {
  const { raw, workspaceId } = req.body;
  if (!raw) return res.status(400).json({ message: 'raw HTTP string required' });

  const lines = raw.split(/\r?\n/);
  if (lines.length === 0) return res.status(400).json({ message: 'Empty input' });

  const firstLine = lines[0].split(' ');
  const method = firstLine[0] || 'GET';
  let url = firstLine[1] || '';

  const headers: any[] = [];
  let i = 1;
  let host = '';
  
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      break;
    }
    const splitIdx = line.indexOf(':');
    if (splitIdx > 0) {
      const key = line.substring(0, splitIdx).trim();
      const value = line.substring(splitIdx + 1).trim();
      if (key.toLowerCase() === 'host') host = value;
      headers.push({ key, value, enabled: true });
    }
  }

  let body = lines.slice(i).join('\n');
  // A chunked body is sent un-chunked by the client, so decode it and drop the
  // header that describes framing that no longer exists.
  const chunkedIdx = headers.findIndex(h => h.key.toLowerCase() === 'transfer-encoding' && /chunked/i.test(h.value));
  if (chunkedIdx !== -1) {
    headers.splice(chunkedIdx, 1);
    // Sticky regex + lookahead: the hex run cannot backtrack, so each line is scanned once (linear).
    const sizeLine = /\s*([0-9a-fA-F]+)(?![0-9a-fA-F])[^\n]*\n/y;
    let decoded = '';
    let pos = 0;
    for (;;) {
      sizeLine.lastIndex = pos;
      const m = sizeLine.exec(body);
      if (!m) break;
      const size = parseInt(m[1], 16);
      if (size === 0) break;
      const dataStart = sizeLine.lastIndex;
      decoded += body.substr(dataStart, size);
      pos = dataStart + size;
      if (body.startsWith('\r\n', pos)) pos += 2;
      else if (body[pos] === '\n') pos += 1;
    }
    body = decoded;
  }
  
  if (url.startsWith('/')) {
    if (host) {
      url = `http://${host}${url}`;
    } else {
      url = `http://localhost${url}`;
    }
  }

  return res.json({
    name: 'Imported Raw HTTP',
    method,
    url,
    headers,
    body: { mode: body.trim() ? 'raw' : 'none', raw: body },
  });
});

// ──────── POST /api/import/wsdl ────────────────────────────────────────────────────
// requireWorkspaceRole falls back to req.body.workspaceId, which is where this
// route takes it from — without the guard it creates a collection in any
// workspace the caller names.
// The client collects the WSDL and every file it imports; the server only reads that bundle (SEC10: no network, no paths).
router.post('/import/wsdl', validate(schemas.importWsdlSchema), requireWorkspaceRole('editor'), async (req: AuthRequest, res: Response) => {
  const { wsdl: wsdlText, workspaceId, files, main, name, sourceUrl } = req.body;
  if (!workspaceId || (!wsdlText && !files?.length)) {
    return res.status(400).json({ message: 'wsdl and workspaceId are required' });
  }
  const bundle = files?.length ? files : [{ id: 'f0', name: 'service.wsdl', content: wsdlText }];

  let plan;
  try {
    plan = await buildWsdlImport(bundle, main ?? bundle[0].id, { name, sourceUrl });
  } catch (error: any) {
    // An unreachable, blocked or malformed WSDL is a problem with the document the
    // user gave, not a server fault.
    const message = error instanceof WsdlImportError ? error.message : 'Failed to parse WSDL: ' + error.message;
    return res.status(400).json({ message, ...(error?.missingImports ? { missingImports: error.missingImports } : {}) });
  }

  const collection = await CollectionRepository.create({ name: plan.name, workspaceId, createdBy: req.user!._id });
  const schema = await ApiSchemaRepository.create({
    collectionId: collection._id,
    kind: 'wsdl',
    name: plan.name,
    sourceUrl: plan.sourceUrl,
    sourceKind: sourceUrl ? 'url' : 'file',
    files: JSON.stringify(plan.storedFiles),
    validation: plan.validationJson,
    sha256: plan.sha256,
    sizeBytes: plan.sizeBytes,
    createdBy: req.user!._id,
  });

  let requestCount = 0;
  let folderCount = 0;
  const ports: { name: string; soapVersion: string }[] = [];
  for (const service of plan.services) {
    folderCount++;
    const serviceFolder = await FolderRepository.create({ name: service.name, collectionId: collection._id });
    for (const port of service.ports) {
      folderCount++;
      ports.push({ name: port.name, soapVersion: plan.validation.operations[port.requests[0]?.operationKey]?.soapVersion ?? '1.1' });
      const portFolder = await FolderRepository.create({ name: port.name, collectionId: collection._id, parentFolderId: serviceFolder._id });
      for (const r of port.requests) {
        await RequestRepository.create({
          name: r.name,
          collectionId: collection._id,
          folderId: portFolder._id,
          method: 'POST',
          url: r.url,
          headers: r.headers,
          body: { mode: 'raw', raw: r.body, rawLanguage: 'xml' },
          // The hash of what was generated: Refresh WSDL tells an edited request from an untouched one by it.
          settings: { schema: { id: schema.id, operation: r.operationKey, generated: generatedMark(plannedAsRequest(r)) } },
          createdBy: req.user!._id,
          params: [],
          auth: { type: 'none' },
          preRequestScript: '',
          testScript: '',
          order: 0,
          comments: [],
          description: ''
        });
        requestCount++;
      }
    }
  }

  res.json({ message: 'WSDL Imported Successfully', collectionId: collection._id, schemaId: schema.id, name: plan.name, requestCount, folderCount, ports, warnings: plan.warnings });
});

export default router;
