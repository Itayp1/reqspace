import { validate, hasNul } from '../middleware/validate';
import * as schemas from '../schemas/importExport.schemas';
import express, { Router, Request, Response, NextFunction } from 'express';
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
import { parseRawHttp } from '../utils/rawHttp';
import { effectiveRole, emitCollection, emitToCollection, forClient, readableEnvironmentIds } from '../utils/collectionAccess';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
import { getSequelize } from '../db/sequelize';
import { logAudit } from '../repositories/AuditLogRepository';
import { parsePostmanCollection, toPostmanCollection, ImportError, type ParsedCollection, type ParsedRequest } from '../utils/postmanCollection';
import { maskRowSecrets } from '../utils/fieldSecrets';
import { placeOf, samePlace, type ConnectionPlace } from '../utils/waitConnection';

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
    // The caller's access on this collection (collection-access-spec), set by requireRoleOnCollection.
    const role = req.user!.isSuperAdmin ? null : (req as any).collectionRole as string;
    const includeSecrets = req.query.includeSecrets === 'true' && role !== 'viewer';
    // Saved responses go out as Postman examples; without secrets they are masked like a snapshot saved without them.
    const snapshots = (await SnapshotRepository.listByCollections([req.params.id])).map(sn => {
      if (includeSecrets) return sn;
      const m = maskSnapshot(sn.request, sn.response.headers, sn.response.body);
      return { ...sn, request: m.request, response: { ...sn.response, headers: m.headers, body: m.body } };
    });
    const shown = { ...collection, variables: maskSecretVariables(collection.variables, role ?? undefined) };
    // The WSDL documents the requests link to travel with the file (only this collection's).
    const linked = [...new Set(requests.map(r => r.settings?.schema?.id).filter(Boolean))] as string[];
    const stored = await ApiSchemaRepository.findForExport(req.params.id, linked);
    const documents = includeSecrets ? stored : stored.map(s => maskRowSecrets('api_schemas', s));
    // The names of the attached environments the caller can read (re-attached by name on import).
    const readable = await readableEnvironmentIds(req.user, collection.workspaceId);
    const envNames = collection.environmentIds.length
      ? (await EnvironmentRepository.findByWorkspace(collection.workspaceId)).filter((e) => readable === 'all' || !!readable?.has(String(e._id)))
      : [];
    const environments = collection.environmentIds.map((id) => envNames.find((e) => String(e._id) === id)?.name).filter((n): n is string => !!n);
    // A wait may use a connection saved in another collection: it is named in the file too.
    const connections = requests.some((r) => r.settings?.waitForMessage?.connectionId) ? await kafkaConnections(req, collection.workspaceId) : undefined;
    res.json(toPostmanCollection(shown, folders, requests, { includeSecrets, snapshots, schemas: documents, environments, connections }));
  });

// A collection file with embedded WSDL documents can be larger than MAX_BODY_SIZE (and export must stay importable).
// This route takes up to 50 MB (more if MAX_BODY_SIZE says so), read only once the user is authenticated.
const IMPORT_MIN_LIMIT = 50 * 1024 * 1024;
let importParser: ReturnType<typeof express.json> | undefined;
function importBody(req: Request, res: Response, next: NextFunction) {
  if (!importParser) {
    const m = /^\s*([\d.]+)\s*(b|kb|mb|gb)?\s*$/i.exec(process.env.MAX_BODY_SIZE || '');
    const configured = m ? Number(m[1]) * 1024 ** ['b', 'kb', 'mb', 'gb'].indexOf((m[2] || 'b').toLowerCase()) : 0;
    importParser = express.json({ limit: Math.max(IMPORT_MIN_LIMIT, configured) });
  }
  importParser(req, res, (err?: unknown) => {
    if (err) return next(err);
    // index.ts checks the bodies it parses itself.
    if (hasNul(req.body)) return res.status(400).json({ message: 'Invalid characters in request body' });
    next();
  });
}

const MAX_FILE_SCHEMAS = 20;

/** The saved Kafka connections of a workspace that this user can open, by id. */
async function kafkaConnections(req: AuthRequest, workspaceId: string): Promise<Map<string, ConnectionPlace>> {
  const wsRole = await getUserWorkspaceRole(String(req.user!._id), workspaceId);
  const out = new Map<string, ConnectionPlace>();
  for (const c of await CollectionRepository.findByWorkspace(workspaceId)) {
    if (!effectiveRole(String(req.user!._id), wsRole, c, !!req.user!.isSuperAdmin)) continue;
    const [folders, requests] = await Promise.all([FolderRepository.findByCollection(c._id), RequestRepository.findByCollection(c._id)]);
    for (const r of requests) if (r.method === 'KAFKA') out.set(String(r._id), placeOf(r.name, r.folderId, folders, c.name));
  }
  return out;
}

/** The file's WSDL documents, checked and rebuilt like a WSDL import. A broken one is skipped with a warning. */
async function prepareSchemas(entries: unknown[], warnings: string[]) {
  const out = new Map<string, { kind: string; name: string; sourceKind: string | null; plan: Awaited<ReturnType<typeof buildWsdlImport>> }>();
  if (entries.length > MAX_FILE_SCHEMAS) warnings.push(`Only the first ${MAX_FILE_SCHEMAS} WSDL documents of the file were imported`);
  for (const [i, entry] of entries.slice(0, MAX_FILE_SCHEMAS).entries()) {
    const label = String((entry as any)?.name ?? `#${i + 1}`).slice(0, 255);
    const checked = schemas.collectionFileSchemaSchema.safeParse(entry);
    if (!checked.success) {
      warnings.push(`WSDL "${label}" was not imported: it is not a valid WSDL entry (at most 50 files of 5 MB each)`);
      continue;
    }
    const { key, kind, name, sourceUrl, sourceKind, files } = checked.data;
    if (out.has(key)) continue;
    try {
      const plan = await buildWsdlImport(files, files[0].id, { name, sourceUrl: sourceUrl ?? undefined });
      out.set(key, { kind, name, sourceKind: sourceKind ?? null, plan });
    } catch (err: any) {
      warnings.push(`WSDL "${label}" was not imported: ${String(err?.message ?? err).slice(0, 300)}`);
    }
  }
  return out;
}

// Imports a Postman / reqSpace v2.0 or v2.1 collection file with its whole
// tree: folders, requests, auth, bodies, scripts, variables and the linked WSDL documents.
router.post('/collections/import',
  importBody,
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
    const warnings: string[] = [];
    // Parsing WSDLs is slow: done before the transaction.
    const documents = await prepareSchemas(parsed.schemas ?? [], warnings);
    const schemaIds = new Map([...documents.keys()].map(key => [key, uuidv4()]));

    // Importing the same file twice must not leave two collections with one name.
    const taken = new Set((await CollectionRepository.findByWorkspace(workspaceId)).map(c => c.name));
    let name = parsed.name;
    for (let n = 2; taken.has(name); n++) name = `${parsed.name} (${n})`;
    const order = await CollectionRepository.countByWorkspace(workspaceId);
    // A reqSpace file names its attached environments: those that exist here by that name are attached (else nothing).
    const workspaceEnvs = parsed.environments?.length ? await EnvironmentRepository.findByWorkspace(workspaceId) : [];
    const environmentIds = [...new Set((parsed.environments ?? []).map((n) => workspaceEnvs.find((e) => e.name === n)?._id).filter((id): id is string => !!id))];

    let unlinked = 0;
    const settingsOf = ({ settings, schemaLink }: ParsedRequest) => {
      if (!schemaLink) return settings;
      const { ref, ...link } = schemaLink;
      const id = schemaIds.get(ref);
      if (!id) unlinked++;
      return id ? { ...settings, schema: { id, ...link } } : settings;
    };

    const { newCol, folderCount, requestCount, snapshotCount } = await getSequelize().transaction(async (transaction) => {
      const newCol = await CollectionRepository.create({
        name,
        description: parsed.description,
        workspaceId,
        createdBy: userId,
        variables: parsed.variables,
        auth: parsed.auth,
        preRequestScript: parsed.preRequestScript,
        testScript: parsed.testScript,
        order,
        environmentIds,
      }, transaction);

      // The rows are built in memory (parents before children), then inserted in bulk.
      const folders: Parameters<typeof FolderRepository.bulkCreate>[0] = [];
      const requests: Parameters<typeof RequestRepository.bulkCreate>[0] = [];
      const snapshots: Parameters<typeof SnapshotRepository.bulkCreate>[0] = [];
      // Waits and where the file's own Kafka connections ended up, to link them once everything has its id.
      const waits: Array<{ settings: Record<string, any>; connection: ConnectionPlace }> = [];
      const inFile: Array<{ id: string; place: ConnectionPlace }> = [];
      const addLevel = (items: ParsedCollection['items'], parentFolderId: string | null, path: string[] = [parsed.name]) => {
        let folderOrder = 0;
        let requestOrder = 0;
        for (const node of items) {
          const id = uuidv4();
          if (node.kind === 'folder') {
            folders.push({
              id,
              collectionId: newCol._id,
              parentFolderId,
              name: node.name,
              description: node.description,
              auth: node.auth,
              preRequestScript: node.preRequestScript,
              testScript: node.testScript,
              order: folderOrder++,
            });
            addLevel(node.items, id, [...path, node.name]);
          } else {
            const settings = settingsOf(node);
            if (node.waitConnection) waits.push({ settings, connection: node.waitConnection });
            if (node.method === 'KAFKA') inFile.push({ id, place: { name: node.name, path } });
            requests.push({
              id,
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
              settings,
              createdBy: userId,
              order: requestOrder++,
            });
            // Postman examples come back as saved responses (secrets masked, body capped at 512 KB, binary bodies dropped).
            for (const ex of node.examples) snapshots.push({ where: { requestId: id, collectionId: newCol._id, workspaceId, createdBy: userId }, input: ex as SnapshotInput });
          }
        }
      };
      addLevel(parsed.items, null);
      // The connection from the file first, else one of the same name and place already in the workspace.
      let here: Map<string, ConnectionPlace> | undefined;
      for (const { settings, connection } of waits) {
        let id = inFile.find((c) => samePlace(c.place, connection))?.id;
        if (!id) {
          here ??= await kafkaConnections(req, workspaceId);
          id = [...here].find(([, place]) => samePlace(place, connection))?.[0];
        }
        if (id) settings.waitForMessage.connectionId = id;
      }

      await ApiSchemaRepository.bulkCreate([...documents].map(([key, d]) => ({
        id: schemaIds.get(key)!,
        collectionId: newCol._id,
        kind: d.kind,
        name: d.name,
        sourceUrl: d.plan.sourceUrl,
        sourceKind: d.sourceKind,
        files: JSON.stringify(d.plan.storedFiles),
        validation: d.plan.validationJson,
        sha256: d.plan.sha256,
        sizeBytes: d.plan.sizeBytes,
        createdBy: userId,
      })), transaction);
      await FolderRepository.bulkCreate(folders, transaction);
      await RequestRepository.bulkCreate(requests, transaction);
      await SnapshotRepository.bulkCreate(snapshots, transaction);
      return { newCol, folderCount: folders.length, requestCount: requests.length, snapshotCount: snapshots.length };
    });
    if (unlinked) warnings.push(`${unlinked} request(s) were imported without their WSDL link`);

    // One summary event for the whole import, not one per folder/request.
    logAudit(userId, 'collection.import', { targetType: 'Workspace', targetId: String(workspaceId), details: { collectionId: newCol._id, name: newCol.name, folders: folderCount, requests: requestCount, snapshots: snapshotCount } }).catch(() => {});
    // New collections are open to everyone in the workspace: not to its limited members (collection-access-spec).
    await emitCollection(workspaceId, newCol, 'collection:created');
    res.json({ collectionId: newCol._id, collection: forClient(newCol), folders: folderCount, requests: requestCount, warnings });
  });

router.post('/requests/import/curl', validate(schemas.importCurlSchema), async (req: AuthRequest, res: Response) => {
  const { curl, workspaceId } = req.body;
  if (!curl) return res.status(400).json({ message: 'curl string required' });

  return res.json({ name: 'Imported cURL', ...parseCurl(curl) });
});

router.post('/requests/import/raw-http', validate(schemas.importRawHttpSchema), async (req: AuthRequest, res: Response) => {
  const { raw, workspaceId } = req.body;
  if (!raw) return res.status(400).json({ message: 'raw HTTP string required' });

  const parsed = parseRawHttp(raw);
  if (!parsed) return res.status(400).json({ message: 'Empty input' });
  return res.json({ name: 'Imported raw HTTP', ...parsed });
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

  // At the end of the tree, like every other import.
  const order = await CollectionRepository.countByWorkspace(workspaceId);
  const collection = await CollectionRepository.create({ name: plan.name, workspaceId, createdBy: req.user!._id, order });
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
    // EXPLORE-R3-WSDL-4: the import fetched it now, so it is as fresh as a refresh ("Last refreshed" is not "Never").
    refreshedAt: new Date(),
    refreshedBy: req.user!._id,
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
