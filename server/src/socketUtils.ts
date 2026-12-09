import { io } from './index';
import { UserRepository } from './repositories/UserRepository';
import { applyCacheInvalidation, CacheInvalidation } from './utils/cache';
import { redisState } from './utils/redisAdapter';

/**
 * Invalidates a permission cache on this pod and, with the Redis adapter, on every other pod
 * (each pod's 30 s role / super-admin cache would otherwise keep serving the old answer, RT-H1).
 */
export function invalidateCache(inv: CacheInvalidation) {
  applyCacheInvalidation(inv);
  if (redisState.adapter !== 'active') return;
  try { io.serverSideEmit('cache:invalidate' as any, inv as any); } catch { /* peers fall back to the 30 s TTL */ }
}

/**
 * Broadcasts a workspace-scoped event to everyone in that workspace's room.
 *
 * The previous implementation guarded the emit behind
 * `io.sockets.adapter.rooms.get(room)?.size > 1`. That count reflects only
 * sockets connected to the *local* node, so under a Redis adapter with two
 * replicas each holding one member, both nodes see `size === 1` and nothing
 * is broadcast — precisely the case horizontal scaling is meant to solve.
 *
 * `io.to(room).emit()` is already a no-op when the room is empty and is
 * adapter-aware (it fans out across nodes with the Redis adapter), so no
 * local size check is needed. Suppressing redundant self-echo for a solo
 * user is handled client-side via optimistic updates / delta application
 * (see SocketSync), not here.
 */
export function emitToWorkspace(workspaceId: string | string[] | undefined, event: string, data: unknown) {
  if (!workspaceId) return;
  const room = 'workspace:' + workspaceId;
  io.to(room).emit(event, data);
}

/** Pushes an event to every socket (tab/device) of one user. */
export function emitToUser(userId: string, event: string, data: unknown) {
  io.to('user:' + userId).emit(event, data);
}

/**
 * Removes all of a user's sockets from a workspace room so they stop receiving
 * live events (B6.6), and tells the user's clients their access is gone (B6.2).
 */
export function revokeWorkspaceAccess(userId: string, workspaceId: string) {
  io.in('user:' + userId).socketsLeave('workspace:' + workspaceId);
  emitToUser(userId, 'workspace:access_revoked', { workspaceId });
}

/** Removes sockets of users who are neither members nor super admins, e.g. after a workspace stops being public. */
export async function dropNonMemberSockets(workspaceId: string, memberIds: string[]) {
  const room = 'workspace:' + workspaceId;
  for (const s of await io.in(room).fetchSockets()) {
    const uid = s.data.userId as string | undefined;
    if (uid && memberIds.includes(uid)) continue;
    if (uid && (await UserRepository.findById(uid))?.isSuperAdmin) continue;
    s.leave(room);
  }
}

/** Closes every live socket (tab/device) of a user, e.g. when suspended (A9.3). */
export function disconnectUserSockets(userId: string) {
  io.in('user:' + userId).disconnectSockets(true);
}

/** Drops the transport of every socket of a user; a legitimate tab reconnects with its new cookie (SEC12). */
export async function closeUserTransports(userId: string) {
  for (const s of await io.in('user:' + userId).fetchSockets()) (s as any).conn?.close();
}
