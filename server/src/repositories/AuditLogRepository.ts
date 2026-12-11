import { Op } from 'sequelize';
import { SqlAuditLog } from '../db/sql-models';
import { getSequelize } from '../db/sequelize';
import { v4 as uuidv4 } from 'uuid';
import { recordHandledError } from '../utils/errorReporter';

export interface IAuditLogRecord {
  _id: string;
  id: string;
  userId: string;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  ip?: string | null;
  details?: Record<string, unknown> | null;
  createdAt: Date;
}

function sqlToRecord(a: SqlAuditLog): IAuditLogRecord {
  return {
    _id: a.id,
    id: a.id,
    userId: a.userId,
    action: a.action,
    targetType: a.targetType,
    targetId: a.targetId,
    ip: a.ip,
    details: a.details ? JSON.parse(a.details) : null,
    createdAt: a.createdAt,
  };
}

const DEFAULT_RETENTION_DAYS = 365;
// Shares the migration lock table (id 1 is the migration lock); id 2 is the audit retention run, id 3 the expired share-link purge.
const LOCK_TABLE = 'reqspace_migration_lock';
const LOCK_ID = 2;
export const SHARE_PURGE_LOCK_ID = 3;
export const FILE_GC_LOCK_ID = 4;
export const FOLDER_MOVE_LOCK_ID = 5;
const LOCK_STALE_MS = 30 * 60 * 1000;

/**
 * Runs `fn` only if this process wins the row lock `lockId` in the shared lock table (stale after 30 minutes):
 * the primary key makes the INSERT the arbiter, so one pod runs a job and the others skip it. Returns null when
 * another run holds the lock.
 */
export async function withDbLock<T>(lockId: number, fn: () => Promise<T>): Promise<T | null> {
  const sq = getSequelize();
  await sq.query(`CREATE TABLE IF NOT EXISTS ${LOCK_TABLE} (id INTEGER PRIMARY KEY, locked_at BIGINT NOT NULL)`).catch(() => {});
  try {
    await sq.query(`DELETE FROM ${LOCK_TABLE} WHERE id = ${lockId} AND locked_at < :stale`, { replacements: { stale: Date.now() - LOCK_STALE_MS } });
    await sq.query(`INSERT INTO ${LOCK_TABLE} (id, locked_at) VALUES (${lockId}, :now)`, { replacements: { now: Date.now() } });
  } catch {
    return null; // another run holds the lock
  }
  try {
    return await fn();
  } finally {
    await sq.query(`DELETE FROM ${LOCK_TABLE} WHERE id = ${lockId}`).catch(() => {});
  }
}

export const AuditLogRepository = {
  async log(data: Omit<IAuditLogRecord, '_id' | 'id' | 'createdAt'>): Promise<void> {
    await SqlAuditLog.create({
      id: uuidv4(),
      ...data,
      details: data.details ? JSON.stringify(data.details) : null,
    });
  },

  async findByUser(userId: string, limit = 100): Promise<IAuditLogRecord[]> {
    return (await SqlAuditLog.findAll({ where: { userId }, order: [['createdAt', 'DESC']], limit })).map(sqlToRecord);
  },

  async list(filter: Record<string, any> = {}, limit = 100, skip = 0): Promise<IAuditLogRecord[]> {
    return (await SqlAuditLog.findAll({ where: filter, order: [['createdAt', 'DESC']], limit, offset: skip })).map(sqlToRecord);
  },

  async count(filter: Record<string, any> = {}): Promise<number> {
    return SqlAuditLog.count({ where: filter });
  },

  /** AUDIT_RETENTION_DAYS: days to keep audit rows. Default 365; 0 keeps them forever; junk or negative falls back to 365. */
  retentionDays(): number {
    const raw = process.env.AUDIT_RETENTION_DAYS;
    if (raw === undefined || raw.trim() === '') return DEFAULT_RETENTION_DAYS;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : DEFAULT_RETENTION_DAYS;
  },

  /**
   * Deletes audit rows older than `days` (0 = no-op) in batches, so one huge DELETE never locks the table.
   * A row in the shared lock table keeps concurrent runs (pods, PM2 workers) from colliding: a run that
   * cannot take it returns 0 and the next daily run catches up. Returns the number of rows deleted.
   */
  async purgeOlderThan(days: number, batchSize = 1000): Promise<number> {
    if (!(days > 0)) return 0;
    return (await withDbLock(LOCK_ID, async () => {
      const cutoff = new Date(Date.now() - days * 86_400_000);
      let total = 0;
      for (;;) {
        const rows = await SqlAuditLog.findAll({ where: { createdAt: { [Op.lt]: cutoff } }, attributes: ['id'], limit: batchSize, raw: true });
        if (rows.length === 0) break;
        total += await SqlAuditLog.destroy({ where: { id: rows.map((r: any) => r.id) } });
        if (rows.length < batchSize) break;
      }
      return total;
    })) ?? 0;
  },
};

export async function logAudit(
  userId: string,
  action: string,
  opts?: {
    targetType?: string;
    targetId?: string;
    ip?: string;
    details?: Record<string, unknown>;
  }
) {
  try {
    await AuditLogRepository.log({
      userId: userId.toString(),
      action,
      targetType: opts?.targetType,
      targetId: opts?.targetId?.toString(),
      ip: opts?.ip,
      details: opts?.details,
    });
  } catch (err) {
    console.error('AuditLog Error:', err);
    recordHandledError('audit-log', err);
  }
}
