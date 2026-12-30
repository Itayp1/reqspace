import { logAudit } from '../repositories/AuditLogRepository';
import { validate } from '../middleware/validate';
import * as schemas from '../schemas/environments.schemas';
import { Router, Response } from 'express';
import { authenticate, AuthRequest, originOf } from '../middleware/auth';
import { requireWorkspaceRole, getUserWorkspaceRole, canSave } from '../middleware/rbac';
import { EnvironmentRepository, EnvStaleVersionError } from '../repositories/EnvironmentRepository';
import { FileRepository } from '../repositories/FileRepository';
import { UserRepository } from '../repositories/UserRepository';
import { isValidId } from '../utils/ids';
import { pickEnvSettings } from '../utils/envSettings';
import { NextFunction } from "express";
import { emitToWorkspace } from '../socketUtils';
import { readableEnvironmentIds, emitEnvironment, environmentRoom, trackLimitedEnvironments, emitCollection } from '../utils/collectionAccess';
import { CollectionRepository } from '../repositories/CollectionRepository';
const router = Router();

function checkEnvPermission(minRole: 'viewer' | 'editor') {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const item = await EnvironmentRepository.findById(req.params.id);
      if (!item) return res.status(404).json({ message: 'Environment not found' });
      req.params.workspaceId = String(item.workspaceId);
      if (req.user?.isSuperAdmin) return next();
      return requireWorkspaceRole(minRole)(req, res, next);
    } catch(e) { next(e); }
  };
}

// Secret variables keep their values for editors/owners only; read-only members
// still see the variable (key, flags) but not its value.
const SECRET_VALUE_FIELDS = ['value', 'initialValue', 'currentValue'];
export function maskSecretVariables(variables: any, role?: string): any {
  // Limited members read environments like viewers (collection-access-spec, owner decision Q2).
  if ((role !== 'viewer' && role !== 'limited') || !Array.isArray(variables)) return variables;
  return variables.map((v: any) => {
    if (!v || !(v.isSecret === true || v.type === 'secret')) return v;
    const masked = { ...v };
    for (const f of SECRET_VALUE_FIELDS) if (f in masked) masked[f] = '';
    return masked;
  });
}

function blankSecrets<T extends { variables?: any }>(env: T): T {
  if (!Array.isArray(env.variables)) return env;
  return { ...env, variables: maskSecretVariables(env.variables, 'viewer') };
}

function maskSecretsForViewer<T extends { variables?: any }>(env: T, req: AuthRequest): T {
  const role = (req as AuthRequest & { workspaceRole?: string }).workspaceRole;
  return role === 'viewer' || role === 'limited' ? blankSecrets(env) : env;
}

// "X (Copy)", then "X (Copy 2)", ... so repeated copies into one workspace stay distinguishable.
async function uniqueCopyName(workspaceId: string, baseName: string): Promise<string> {
  const taken = new Set((await EnvironmentRepository.findByWorkspace(workspaceId)).map((e) => e.name));
  let name = `${baseName} (Copy)`;
  for (let n = 2; taken.has(name); n++) name = `${baseName} (Copy ${n})`;
  return name;
}

// "X", then "X (2)", "X (3)", ... : two environments of a workspace never share a name.
async function uniqueName(workspaceId: string, name: string): Promise<string> {
  const taken = new Set((await EnvironmentRepository.findByWorkspace(workspaceId)).map((e) => e.name));
  let out = name;
  for (let n = 2; taken.has(out); n++) out = `${name} (${n})`;
  return out;
}

router.use(authenticate);

router.get('/workspaces/:workspaceId/environments',
  requireWorkspaceRole('limited'),
  async (req: AuthRequest, res: Response) => {
    // A limited member reads only the environments attached to the collections they can open (collection-environment-spec).
    const readable = await readableEnvironmentIds(req.user, req.params.workspaceId);
    const envs = (await EnvironmentRepository.findByWorkspace(req.params.workspaceId)).filter((e) => readable === 'all' || !!readable?.has(String(e._id)));
    return res.json(envs.map((e) => maskSecretsForViewer(e, req)));
  }
);

// The global ("Globals (Common)") environment lives in its own table, one
// row per workspace — lazily created on first read so the client always has
// something to show/edit rather than needing a separate "create" step.
router.get('/workspaces/:workspaceId/global-environment',
  requireWorkspaceRole('limited'),
  async (req: AuthRequest, res: Response) => {
    const existing = await EnvironmentRepository.findGlobal(req.params.workspaceId);
    const global = existing || await EnvironmentRepository.upsertGlobal(req.params.workspaceId, []);
    return res.json(maskSecretsForViewer(global, req));
  }
);

// CONFLICT-SESSION: another user or client session saved since this editor's base version.
async function staleEnv(req: AuthRequest, res: Response, e: EnvStaleVersionError) {
  const by = e.current.updatedBy ? await UserRepository.findById(e.current.updatedBy).catch(() => null) : null;
  return res.status(409).json({ code: 'STALE', message: 'A newer version was saved', current: { ...maskSecretsForViewer(e.current as any, req), updatedByName: by?.name ?? null } });
}

router.put('/workspaces/:workspaceId/global-environment', validate(schemas.updateGlobalEnvironmentSchema),
  requireWorkspaceRole('editor'),
  async (req: AuthRequest, res: Response) => {
    let global;
    try {
      global = await EnvironmentRepository.upsertGlobal(req.params.workspaceId, req.body.variables, { origin: originOf(req), baseVersion: req.body.baseVersion });
    } catch (e) {
      if (e instanceof EnvStaleVersionError) return staleEnv(req, res, e);
      throw e;
    }
    logAudit(String(req.user!._id), 'environment.global.update', { targetType: 'Workspace', targetId: req.params.workspaceId });
    emitToWorkspace(req.params.workspaceId, 'environment:updated', { ...blankSecrets(global), isGlobal: true, updatedByName: req.user!.name });
    return res.json(global);
  }
);

// Saves one file variable at once, on the server's current list: the editor's other unsaved rows never travel.
async function patchVariable(req: AuthRequest, res: Response, scope: { id: string } | { workspaceId: string }) {
  const done = await EnvironmentRepository.patchVariable(scope, req.body.key, req.body, String(req.user!._id));
  if (!done) return res.status(404).json({ message: 'Not found' });
  const { workspaceId } = req.params;
  const isGlobal = 'workspaceId' in scope;
  if (isGlobal) logAudit(String(req.user!._id), 'environment.global.update', { targetType: 'Workspace', targetId: workspaceId });
  else logAudit(String(req.user!._id), 'environment.update', { targetType: 'Workspace', targetId: workspaceId, details: { environmentId: done.record._id, name: (done.record as any).name } });
  const event = { ...blankSecrets(done.record), ...(isGlobal ? { isGlobal: true } : {}), updatedByName: req.user!.name };
  if (isGlobal) emitToWorkspace(workspaceId, 'environment:updated', event);
  else await emitEnvironment(workspaceId, String(done.record._id), 'environment:updated', event);
  return res.json({ variable: done.variable, version: done.record.version, usedBytes: await FileRepository.usedBytes(workspaceId) });
}

router.patch('/workspaces/:workspaceId/global-environment/variables', validate(schemas.patchVariableSchema),
  requireWorkspaceRole('editor'),
  async (req: AuthRequest, res: Response) => {
    const { workspaceId } = req.params;
    if (!(await EnvironmentRepository.findGlobal(workspaceId))) await EnvironmentRepository.upsertGlobal(workspaceId, []);
    return patchVariable(req, res, { workspaceId });
  }
);

router.patch('/environments/:id/variables', validate(schemas.patchVariableSchema),
  checkEnvPermission('editor'),
  (req: AuthRequest, res: Response) => patchVariable(req, res, { id: req.params.id })
);

router.post('/workspaces/:workspaceId/environments', validate(schemas.createEnvironmentSchema),
  requireWorkspaceRole('editor'),
  async (req: AuthRequest, res: Response) => {
    const env = await EnvironmentRepository.create({
      ...req.body,
      name: await uniqueName(req.params.workspaceId, req.body.name.trim() || req.body.name),
      workspaceId: req.params.workspaceId,
      createdBy: req.user!._id
    });
    logAudit(String(req.user!._id), 'environment.create', { targetType: 'Workspace', targetId: req.params.workspaceId, details: { environmentId: env._id, name: env.name } });
    await emitEnvironment(req.params.workspaceId, env._id, 'environment:created', blankSecrets(env));
    return res.status(201).json(env);
  }
);

router.put('/environments/:id', validate(schemas.updateEnvironmentSchema),
  checkEnvPermission('editor'),
  async (req: AuthRequest, res: Response) => {
    const { baseVersion, ...data } = req.body;
    if (typeof data.name === 'string') {
      data.name = data.name.trim() || data.name;
      const taken = (await EnvironmentRepository.findByWorkspace(req.params.workspaceId)).some((e) => e.name === data.name && String(e._id) !== req.params.id);
      if (taken) return res.status(409).json({ message: `An environment named "${data.name}" already exists. Pick another name.` });
    }
    let env;
    try {
      env = await EnvironmentRepository.update(req.params.id, data, { origin: originOf(req), baseVersion });
    } catch (e) {
      if (e instanceof EnvStaleVersionError) return staleEnv(req, res, e);
      throw e;
    }
    if (!env) return res.status(404).json({ message: 'Not found' });
    logAudit(String(req.user!._id), 'environment.update', { targetType: 'Workspace', targetId: req.params.workspaceId, details: { environmentId: req.params.id, name: env.name } });
    // `settingsOnly`: color / ask before sending only, so open editors of the variables have nothing to resolve.
    const settingsOnly = data.name === undefined && !data.variables;
    await emitEnvironment(req.params.workspaceId, String(env._id), 'environment:updated', { ...blankSecrets(env), updatedByName: req.user!.name, ...(settingsOnly ? { settingsOnly } : {}) });
    return res.json(env);
  }
);

// Copies an environment — into its own workspace ("Duplicate") or into another
// one the caller can edit ("Copy to Workspace"). The sidebar has always called
// this; the route itself was missing, so both actions 404'd.
router.post('/environments/:id/duplicate', validate(schemas.duplicateEnvironmentSchema),
  checkEnvPermission('viewer'),
  async (req: AuthRequest, res: Response) => {
    const source = await EnvironmentRepository.findById(req.params.id);
    if (!source) return res.status(404).json({ message: 'Environment not found' });
    const targetWorkspaceId: string = req.body.workspaceId || source.workspaceId;
    if (!isValidId(targetWorkspaceId)) return res.status(400).json({ message: 'Invalid workspace ID' });
    if (!req.user!.isSuperAdmin) {
      const role = await getUserWorkspaceRole(String(req.user!._id), targetWorkspaceId);
      if (!canSave(role)) {
        return res.status(403).json({ message: 'Editor role required in the target workspace' });
      }
    }
    const env = await EnvironmentRepository.create({
      workspaceId: targetWorkspaceId,
      name: await uniqueCopyName(targetWorkspaceId, source.name),
      variables: maskSecretsForViewer(source, req).variables || [],
      ...pickEnvSettings(source),
      createdBy: String(req.user!._id),
    }, { from: source.workspaceId });
    await emitEnvironment(targetWorkspaceId, env._id, 'environment:created', blankSecrets(env));
    return res.status(201).json(env);
  }
);

router.delete('/environments/:id',
  checkEnvPermission('editor'),
  async (req: AuthRequest, res: Response) => {
    const { workspaceId } = req.params;
    // Who may hear about it, and which limited members lose it, are worked out while it is still attached.
    const [room, after] = await Promise.all([
      environmentRoom(workspaceId, req.params.id),
      trackLimitedEnvironments(workspaceId),
    ]);
    const gone = await EnvironmentRepository.findById(req.params.id).catch(() => null);
    const detachedFrom = await EnvironmentRepository.delete(req.params.id);
    logAudit(String(req.user!._id), 'environment.delete', { targetType: 'Workspace', targetId: workspaceId, details: { environmentId: req.params.id, ...(gone?.name ? { name: gone.name } : {}),...(detachedFrom.length ? { detachedFrom } : {}) } });
    room.emit('environment:deleted', req.params.id);
    // The collections it was attached to change for everyone who can open them.
    for (const id of detachedFrom) {
      const c = await CollectionRepository.findById(id);
      if (c) await emitCollection(workspaceId, c, 'collection:updated').catch(() => {});
    }
    await after({ reason: 'deleted' });
    return res.status(204).end();
  }
);

export default router;
