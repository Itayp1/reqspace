import { SqlCollection, SqlRequest, SqlUser } from '../db/sql-models';
import { readWorkspaceMembers } from '../db/workspaceMembersSync';
import { getUserWorkspaceRole } from '../middleware/rbac';
import { superAdminCache } from './cache';
import { io } from '../index';
import { maskRowSecrets } from './secretMasks';
import { parseEnvironmentIds } from '../repositories/CollectionRepository';

/**
 * Collection access (docs/plans/collection-access-spec.md).
 *
 * Each collection has "Who can open it" (`access`: everyone in the workspace, or only the people in its list) and a
 * list of people (`roles`: [{ userId | email, role: 'viewer' | 'editor' }]). One rule:
 *   workspace owner (or super admin) -> full access; a person in the list -> the access shown there (up or down);
 *   a limited member -> none; a collection open only to the list -> none; else the workspace role.
 * Every route that reads or writes a collection's content goes through `effectiveRole`; every live event about a
 * collection's content goes through `emitToCollection`, so a person who cannot open it never receives it.
 */
export type CollectionRole = 'viewer' | 'editor' | 'owner';
export type AccessEntry = { userId?: string; email?: string; role: 'viewer' | 'editor' };
export type AccessCollection = { _id?: string; id?: string; workspaceId: string; name?: string; access?: string | null; roles?: unknown };

const RANK: Record<CollectionRole, number> = { viewer: 1, editor: 2, owner: 3 };
export const atLeast = (role: CollectionRole | null | undefined, min: CollectionRole) => !!role && RANK[role] >= RANK[min];

/** The people list of a collection, normalized (old rows may hold a JSON string, or role 'owner' from before v1). */
export function peopleOf(c: { roles?: unknown } | null | undefined): AccessEntry[] {
  let list: unknown = c?.roles;
  if (typeof list === 'string') { try { list = JSON.parse(list || '[]'); } catch { list = []; } }
  if (!Array.isArray(list)) return [];
  const out: AccessEntry[] = [];
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const role = e.role === 'editor' || e.role === 'owner' ? 'editor' : 'viewer';
    if (e.userId) out.push({ userId: String(e.userId), role });
    else if (typeof e.email === 'string' && e.email) out.push({ email: e.email.toLowerCase(), role });
  }
  return out;
}

export const isListed = (c: { access?: string | null } | null | undefined) => c?.access === 'listed';

/** The access a user with workspace role `wsRole` has on collection `c`, or null when they cannot open it. */
export function effectiveRole(userId: string, wsRole: string | null | undefined, c: AccessCollection, isSuperAdmin = false): CollectionRole | null {
  if (isSuperAdmin) return 'owner';
  if (!wsRole) return null;
  if (wsRole === 'owner') return 'owner';
  const entry = peopleOf(c).find((e) => e.userId === String(userId));
  if (entry) return entry.role;
  if (wsRole === 'limited' || isListed(c)) return null;
  return wsRole === 'editor' ? 'editor' : 'viewer';
}

/** The caller's access on a collection (workspace role read through the 30 s role cache). */
export async function roleOnCollection(user: { _id?: any; id?: any; isSuperAdmin?: boolean } | undefined, c: AccessCollection | null): Promise<CollectionRole | null> {
  if (!user || !c) return null;
  if (user.isSuperAdmin) return 'owner';
  const userId = String(user._id ?? user.id);
  return effectiveRole(userId, await getUserWorkspaceRole(userId, c.workspaceId), c);
}

/** The access columns of one collection (no variables, scripts or auth). */
export async function accessRow(collectionId: string | null | undefined): Promise<AccessCollection | null> {
  if (!collectionId) return null;
  const c = await SqlCollection.findByPk(collectionId, { attributes: ['id', 'workspaceId', 'name', 'access', 'roles'], raw: true }) as any;
  return c ? { ...c, _id: c.id } : null;
}

/**
 * What a person with Can view gets of a collection's content: secret values blank, as in their export (owner decision:
 * a viewer's fork, tree and live events carry no credential). Other roles get it as stored.
 */
export function viewOfCollection<T extends { variables?: unknown }>(c: T, role: CollectionRole | null | undefined): T {
  return role === 'viewer' && c.variables !== undefined ? { ...c, variables: maskRowSecrets('collections', { variables: c.variables }).variables } : c;
}
export function viewOfRequest<T extends Record<string, any>>(r: T, role: CollectionRole | null | undefined): T {
  if (role !== 'viewer') return r;
  const { url, params, headers, auth, body } = r;
  return { ...r, ...maskRowSecrets('requests', { url, params, headers, auth, body }) };
}

/** A collection as clients get it: the people list stays on the server (GET /collections/:id/access shows it). */
export function forClient<T extends { roles?: unknown }>(c: T, myRole?: CollectionRole | null): Omit<T, 'roles'> & { myRole?: CollectionRole } {
  const { roles: _roles, ...rest } = c;
  return (myRole ? { ...rest, myRole } : rest) as any;
}

/**
 * What the user can open in a workspace: `all` (owner, super admin) or the ids, each with the user's access, plus the
 * names of every collection (for "No access to <collection>" in History).
 */
export async function visibleCollections(user: { _id?: any; id?: any; isSuperAdmin?: boolean }, workspaceId: string) {
  const userId = String(user._id ?? user.id);
  const wsRole = user.isSuperAdmin ? 'owner' : await getUserWorkspaceRole(userId, workspaceId);
  const rows = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id', 'workspaceId', 'name', 'access', 'roles'], raw: true }) as any[];
  const roles = new Map<string, CollectionRole>();
  const names = new Map<string, string>();
  for (const c of rows) {
    names.set(String(c.id), c.name);
    const r = effectiveRole(userId, wsRole, c, !!user.isSuperAdmin);
    if (r) roles.set(String(c.id), r);
  }
  return { roles, names, can: (collectionId: string | null | undefined) => !!collectionId && roles.has(String(collectionId)) };
}

async function isSuperAdmin(userId: string): Promise<boolean> {
  const cached = superAdminCache.get(userId);
  if (cached !== undefined) return cached;
  const u = await SqlUser.findByPk(userId, { attributes: ['isSuperAdmin'], raw: true }) as any;
  const v = !!u?.isSuperAdmin;
  superAdminCache.set(userId, v);
  return v;
}

type Room = { emit: (event: string, data: unknown) => void; except: (rooms: string | string[]) => Room };
const nowhere: Room = { emit: () => {}, except: () => nowhere };

/**
 * The sockets of a workspace room that may receive events about collection `c`. A collection open to everyone goes to
 * the room minus the limited members not in its list; a collection open only to the list goes to the sockets of the
 * people who can open it (and super admins), so a public workspace's visitors never receive it either.
 */
export async function collectionRoom(workspaceId: string, collection: AccessCollection | string | null | undefined): Promise<Room> {
  if (!workspaceId) return nowhere;
  const c = typeof collection === 'string' ? await accessRow(collection) : collection;
  if (!c) return nowhere; // fail closed: who may receive it cannot be worked out
  return roomWhere(workspaceId, (uid, wsRole) => !!effectiveRole(uid, wsRole, c), !isListed(c), true);
}

/**
 * The sockets of people who could open `from` and cannot open `to` (an item moved between them): they get a delete
 * instead of the update, so the item leaves their tree and its content never reaches them.
 */
export async function movedAwayRoom(workspaceId: string, from: AccessCollection | null, to: AccessCollection | null): Promise<Room> {
  if (!from || !to) return nowhere;
  return roomWhere(workspaceId, (uid, wsRole) => !!effectiveRole(uid, wsRole, from) && !effectiveRole(uid, wsRole, to), false, false);
}

/**
 * The sockets in a workspace room whose member passes `test`. `visitors`: sockets of non-members (a public workspace's
 * visitors, super admins) get it too; otherwise only super admins among them.
 */
async function roomWhere(workspaceId: string, test: (userId: string, wsRole: string) => boolean, visitors: boolean, admins: boolean): Promise<Room> {
  const room = 'workspace:' + workspaceId;
  const members = (await readWorkspaceMembers([workspaceId])).get(workspaceId) ?? [];
  if (visitors) {
    const hidden = members.filter((m) => !test(String(m.userId), m.role)).map((m) => 'user:' + m.userId);
    return hidden.length ? io.to(room).except(hidden) : io.to(room);
  }
  const ids = await socketIdsWhere(workspaceId, test, admins, members);
  return ids.length ? io.to(ids) : nowhere;
}

/** The ids of the sockets in a workspace room whose member passes `test` (and of super admins who are not members, if `admins`). */
async function socketIdsWhere(workspaceId: string, test: (userId: string, wsRole: string) => boolean, admins: boolean, known?: Array<{ userId: unknown; role: string }>): Promise<string[]> {
  const members = known ?? (await readWorkspaceMembers([workspaceId])).get(workspaceId) ?? [];
  const memberIds = new Set(members.map((m) => String(m.userId)));
  const allowed = new Set(members.filter((m) => test(String(m.userId), m.role)).map((m) => String(m.userId)));
  const ids: string[] = [];
  for (const s of await io.in('workspace:' + workspaceId).fetchSockets()) {
    const uid = s.data?.userId as string | undefined;
    if (uid && (allowed.has(uid) || (admins && !memberIds.has(uid) && await isSuperAdmin(uid)))) ids.push(s.id);
  }
  return ids;
}

/**
 * collection:created / collection:updated, which carry the collection's variables: the people who can edit it get them
 * as stored, everyone else who can open it gets the secret values blank (R4-TREE-SECRETS, like the tree).
 */
export async function emitCollection(workspaceId: string, c: AccessCollection & { variables?: unknown }, event: string, extra: Record<string, unknown> = {}): Promise<void> {
  const room = await collectionRoom(workspaceId, c);
  const editors = await socketIdsWhere(workspaceId, (uid, wsRole) => atLeast(effectiveRole(uid, wsRole, c), 'editor'), true);
  if (editors.length) io.to(editors).emit(event, { ...forClient(c), ...extra });
  (editors.length ? room.except(editors) : room).emit(event, { ...forClient(viewOfCollection(c, 'viewer')), ...extra });
}

/** Emits one event about collection `c` to the people who can open it. */
export async function emitToCollection(workspaceId: string, collection: AccessCollection | string | null | undefined, event: string, data: unknown): Promise<void> {
  (await collectionRoom(workspaceId, collection)).emit(event, data);
}

/** Fire-and-forget form for routes: a failed emit never fails the write that caused it. */
export function emitToCollectionAsync(workspaceId: string, collection: AccessCollection | string | null | undefined, event: string, data: unknown): void {
  emitToCollection(workspaceId, collection, event, data).catch(() => {});
}

/**
 * Where "who has this request open" goes: the people who can open the request's collection, and only when the sender
 * can open it too (an unknown request, or one in another workspace, goes nowhere).
 */
export async function presenceRoom(userId: string, workspaceId: string, requestId: string): Promise<Room> {
  const r = await SqlRequest.findByPk(requestId, { attributes: ['collectionId'], raw: true }).catch(() => null) as any;
  const c = r ? await accessRow(r.collectionId) : null;
  if (!c || String(c.workspaceId) !== workspaceId) return nowhere;
  if (!(await isSuperAdmin(userId)) && !effectiveRole(userId, await getUserWorkspaceRole(userId, workspaceId), c)) return nowhere;
  return collectionRoom(workspaceId, c);
}

// ── Environments attached to collections (docs/plans/collection-environment-spec.md) ──
// Full members (and super admins) read every environment of the workspace. A limited member reads only the environments
// attached to the collections they can open: an environment never reaches them any other way (API, socket, export).

const ENV_COLUMNS = ['id', 'workspaceId', 'name', 'access', 'roles', 'environmentIds'];

/** The environment ids a limited member `userId` reads, from the workspace's collection rows. */
function attachedFor(userId: string, rows: any[]): Set<string> {
  const out = new Set<string>();
  for (const c of rows) if (effectiveRole(userId, 'limited', c)) for (const id of parseEnvironmentIds(c.environmentIds)) out.add(id);
  return out;
}

const envRows = (workspaceId: string) => SqlCollection.findAll({ where: { workspaceId }, attributes: ENV_COLUMNS, raw: true }) as Promise<any[]>;

/** What each limited member of a workspace reads: their environment ids, by user id (one query for the collections). */
export async function limitedEnvironmentSets(workspaceId: string): Promise<Map<string, Set<string>>> {
  const members = ((await readWorkspaceMembers([workspaceId])).get(workspaceId) ?? []).filter((m) => m.role === 'limited');
  const out = new Map<string, Set<string>>();
  if (!members.length) return out;
  const rows = await envRows(workspaceId);
  for (const m of members) out.set(String(m.userId), attachedFor(String(m.userId), rows));
  return out;
}

/** The environments of a workspace a user reads: `all`, or (a limited member) the attached ids; null when not a member. */
export async function readableEnvironmentIds(user: { _id?: any; id?: any; isSuperAdmin?: boolean } | undefined, workspaceId: string): Promise<'all' | Set<string> | null> {
  if (!user) return null;
  if (user.isSuperAdmin) return 'all';
  const userId = String(user._id ?? user.id);
  const role = await getUserWorkspaceRole(userId, workspaceId);
  if (!role) return null;
  if (role !== 'limited') return 'all';
  return attachedFor(userId, await envRows(workspaceId));
}

/** Whether the user may read environment `env` (of its workspace) under the rule above. */
export async function canReadEnvironment(user: { _id?: any; id?: any; isSuperAdmin?: boolean } | undefined, env: { _id?: any; id?: any; workspaceId: string }): Promise<boolean> {
  const ids = await readableEnvironmentIds(user, String(env.workspaceId));
  return ids === 'all' || (!!ids && ids.has(String(env._id ?? env.id)));
}

/** The sockets of a workspace room that may receive an event about environment `envId` (limited members only when it is attached to a collection they can open). */
export async function environmentRoom(workspaceId: string, envId: string): Promise<Room> {
  if (!workspaceId) return nowhere;
  const sets = await limitedEnvironmentSets(workspaceId);
  if (!sets.size) return io.to('workspace:' + workspaceId);
  return roomWhere(workspaceId, (uid, wsRole) => wsRole !== 'limited' || !!sets.get(uid)?.has(String(envId)), true, true);
}

/** Emits an event about one environment to the people who may read it. Never fails the write that caused it. */
export async function emitEnvironment(workspaceId: string, envId: string, event: string, data: unknown): Promise<void> {
  try { (await environmentRoom(workspaceId, envId)).emit(event, data); } catch { /* a failed emit never fails the write */ }
}

export type EnvChangeReason = { reason: 'attached' | 'detached' | 'deleted' | 'access'; collectionId?: string; collectionName?: string };

/**
 * Call before a change that can move environments in or out of a limited member's reach (attach, detach, delete, access,
 * a collection deleted or restored); call the returned function after it. Each limited member whose set changed gets
 * `environments:changed` ({ workspaceId, gained, lost, reason }) on their own sockets, so their app refetches the list.
 */
export async function trackLimitedEnvironments(workspaceId: string): Promise<(why: EnvChangeReason) => Promise<void>> {
  const before = await limitedEnvironmentSets(workspaceId).catch(() => new Map<string, Set<string>>());
  return async (why) => {
    try {
      const after = await limitedEnvironmentSets(workspaceId);
      for (const userId of new Set([...before.keys(), ...after.keys()])) {
        const b = before.get(userId) ?? new Set<string>();
        const a = after.get(userId) ?? new Set<string>();
        const gained = [...a].filter((id) => !b.has(id));
        const lost = [...b].filter((id) => !a.has(id));
        if (gained.length || lost.length) io.to('user:' + userId).emit('environments:changed', { workspaceId, gained, lost, ...why });
      }
    } catch { /* their next load reads the list anyway */ }
  };
}

/** Each member's access on a collection, by user id (null: cannot open it). Owners included. */
export async function memberAccess(workspaceId: string, c: AccessCollection) {
  const members = (await readWorkspaceMembers([workspaceId])).get(workspaceId) ?? [];
  return new Map(members.map((m) => [String(m.userId), { wsRole: m.role, role: effectiveRole(String(m.userId), m.role, c) }]));
}
