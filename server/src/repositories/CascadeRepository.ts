import { Op, fn, col, Transaction } from 'sequelize';
import {
  SqlUser,
  SqlCollection,
  SqlFolder,
  SqlRequest,
  SqlEnvironment,
  SqlGlobalEnvironment,
  SqlHistory,
  SqlLocalVariable,
  SqlSharedLink,
  SqlWorkspaceInvite,
  SqlInviteMail,
  SqlWorkspaceInviteLink,
  SqlWorkspaceScriptHost,
  SqlCollectionFork,
  SqlApiSchema,
  SqlForkItemHash,
  SqlWorkspace,
  SqlWorkspaceMember,
  SqlRequestSnapshot,
  SqlTrashEntry,
  SqlTrashItem,
} from '../db/sql-models';
import { FileRepository } from './FileRepository';
import { logAudit, withDbLock, SHARE_PURGE_LOCK_ID } from './AuditLogRepository';

/**
 * Deletes that have to reach every descendant row. The per-table repositories
 * only ever deleted one level, so removing a folder left the requests of its
 * subfolders behind (they kept showing up in share links, forks and the
 * runner), and removing a workspace left all of its folders, requests and
 * environments in the database with no way to reach them.
 */

/** Every folder id in the subtree rooted at `rootFolderId`, root included. */
async function folderSubtreeIds(rootFolderId: string, transaction?: Transaction): Promise<string[]> {
  const root = await SqlFolder.findByPk(rootFolderId, { attributes: ['id', 'collectionId'], raw: true, transaction });
  if (!root) return [];
  const all = await SqlFolder.findAll({
    where: { collectionId: (root as any).collectionId },
    attributes: ['id', 'parentFolderId'],
    raw: true,
    transaction,
  }) as Array<{ id: string; parentFolderId: string | null }>;
  const ids: string[] = [];
  const queue = [rootFolderId];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    for (const f of all) if (f.parentFolderId === id) queue.push(f.id);
  }
  return ids;
}

/** A fork link removed because its source went away while the forked collection stays. */
export type DetachedFork = { id: string; sourceCollectionId: string; forkedCollectionId: string; forkedByUserId: string };

/**
 * Removes the fork links of the given (deleted) collections. A fork whose source is deleted keeps its
 * collection and becomes a regular one (FORK-DETACH); those surviving forks are returned for the notice.
 */
async function cleanupForkRows(collectionIds: string[], transaction?: Transaction): Promise<DetachedFork[]> {
  if (!collectionIds.length) return [];
  const forks = await SqlCollectionFork.findAll({
    where: { [Op.or]: [{ sourceCollectionId: { [Op.in]: collectionIds } }, { forkedCollectionId: { [Op.in]: collectionIds } }] },
    attributes: ['id', 'sourceCollectionId', 'forkedCollectionId', 'forkedByUserId'],
    raw: true,
    transaction,
  }) as unknown as DetachedFork[];
  const forkIds = forks.map(f => f.id);
  if (forkIds.length) {
    await SqlForkItemHash.destroy({ where: { forkId: { [Op.in]: forkIds } }, transaction });
    await SqlCollectionFork.destroy({ where: { id: { [Op.in]: forkIds } }, transaction });
  }
  const gone = new Set(collectionIds);
  return forks.filter(f => !gone.has(f.forkedCollectionId));
}

export const CascadeRepository = {
  folderSubtreeIds,

  /** Removes a folder, every nested folder, and every request inside any of them. Returns the removed folder ids. */
  async deleteFolderTree(folderId: string, transaction?: Transaction): Promise<string[]> {
    const ids = await folderSubtreeIds(folderId, transaction);
    if (!ids.length) return [];
    const reqIds = (await SqlRequest.findAll({ where: { folderId: { [Op.in]: ids } }, attributes: ['id'], raw: true, transaction }) as Array<{ id: string }>).map(r => r.id);
    if (reqIds.length) await SqlRequestSnapshot.destroy({ where: { requestId: { [Op.in]: reqIds } }, transaction });
    await SqlRequest.destroy({ where: { folderId: { [Op.in]: ids } }, transaction });
    await SqlFolder.destroy({ where: { id: { [Op.in]: ids } }, transaction });
    return ids;
  },

  /** Removes a collection with its folders, requests, share links and fork bookkeeping. Returns the forks of it that were detached. */
  async deleteCollectionTree(collectionId: string, transaction?: Transaction): Promise<DetachedFork[]> {
    await SqlRequestSnapshot.destroy({ where: { collectionId }, transaction });
    await SqlRequest.destroy({ where: { collectionId }, transaction });
    await SqlFolder.destroy({ where: { collectionId }, transaction });
    await SqlSharedLink.destroy({ where: { collectionId }, transaction });
    await SqlApiSchema.destroy({ where: { collectionId }, transaction });
    const detached = await cleanupForkRows([collectionId], transaction);
    await SqlCollection.destroy({ where: { id: collectionId }, transaction });
    return detached;
  },

  /**
   * Deletes share links past their expiry (with the values they carry), in batches, and records `share.expire` for each.
   * One pod runs it at a time (lock id 3 in the shared lock table); another returns 0 and tries again next hour.
   * Reads check `expiresAt` themselves, so correctness never waits for this job.
   */
  async purgeExpiredShareLinks(batchSize = 500): Promise<number> {
    return (await withDbLock(SHARE_PURGE_LOCK_ID, async () => {
      let total = 0;
      for (;;) {
        const rows = await SqlSharedLink.findAll({
          where: { expiresAt: { [Op.lt]: new Date() } },
          attributes: ['id', 'workspaceId', 'collectionId', 'createdBy'], limit: batchSize, raw: true,
        }) as unknown as Array<{ id: string; workspaceId: string; collectionId: string; createdBy: string }>;
        if (rows.length === 0) break;
        total += await SqlSharedLink.destroy({ where: { id: { [Op.in]: rows.map(r => r.id) } } });
        for (const r of rows) {
          logAudit(r.createdBy, 'share.expire', { targetType: 'Workspace', targetId: r.workspaceId, details: { linkId: r.id, collectionId: r.collectionId } }).catch(() => {});
        }
        if (rows.length < batchSize) break;
      }
      return total;
    })) ?? 0;
  },

  /** Removes a workspace and everything that belongs to it. Returns the forks of its collections (in other workspaces) that were detached. */
  async deleteWorkspaceTree(workspaceId: string, transaction?: Transaction): Promise<DetachedFork[]> {
    const collections = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id'], raw: true, transaction }) as Array<{ id: string }>;
    const collectionIds = collections.map(c => c.id);
    let detached: DetachedFork[] = [];
    if (collectionIds.length) {
      await SqlRequestSnapshot.destroy({ where: { collectionId: { [Op.in]: collectionIds } }, transaction });
      await SqlRequest.destroy({ where: { collectionId: { [Op.in]: collectionIds } }, transaction });
      await SqlFolder.destroy({ where: { collectionId: { [Op.in]: collectionIds } }, transaction });
      await SqlApiSchema.destroy({ where: { collectionId: { [Op.in]: collectionIds } }, transaction });
      detached = await cleanupForkRows(collectionIds, transaction);
    }
    const trashed = (await SqlTrashEntry.findAll({ where: { workspaceId }, attributes: ['id'], raw: true, transaction }) as unknown as Array<{ id: string }>).map(e => e.id);
    if (trashed.length) await SqlTrashItem.destroy({ where: { entryId: { [Op.in]: trashed } }, transaction });
    await SqlTrashEntry.destroy({ where: { workspaceId }, transaction });
    await FileRepository.deleteByWorkspace(workspaceId, transaction);
    await SqlSharedLink.destroy({ where: { workspaceId }, transaction });
    await SqlWorkspaceInvite.destroy({ where: { workspaceId }, transaction });
    await SqlInviteMail.destroy({ where: { workspaceId }, transaction });
    await SqlWorkspaceInviteLink.destroy({ where: { workspaceId }, transaction });
    await SqlWorkspaceScriptHost.destroy({ where: { workspaceId }, transaction });
    await SqlCollection.destroy({ where: { workspaceId }, transaction });
    await SqlEnvironment.destroy({ where: { workspaceId }, transaction });
    await SqlGlobalEnvironment.destroy({ where: { workspaceId }, transaction });
    await SqlLocalVariable.destroy({ where: { workspaceId }, transaction });
    // History rows count against each user's quota, so give the bytes back
    // before the rows go.
    const usage = await SqlHistory.findAll({
      where: { workspaceId },
      attributes: ['userId', [fn('SUM', col('responseSizeBytes')), 'bytes']],
      group: ['userId'],
      raw: true,
      transaction,
    }) as unknown as Array<{ userId: string; bytes: number | string | null }>;
    for (const u of usage) {
      const bytes = Number(u.bytes) || 0;
      if (!bytes) continue;
      const user = await SqlUser.findByPk(u.userId, { attributes: ['id', 'historyUsedBytes'], transaction });
      if (user) await SqlUser.update({ historyUsedBytes: Math.max(0, Number(user.historyUsedBytes) - bytes) }, { where: { id: u.userId }, transaction });
    }
    await SqlHistory.destroy({ where: { workspaceId }, transaction });
    await SqlWorkspaceMember.destroy({ where: { workspaceId }, transaction });
    await SqlWorkspace.destroy({ where: { id: workspaceId }, transaction });
    return detached;
  },
};
