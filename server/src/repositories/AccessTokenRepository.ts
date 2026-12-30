import crypto from 'crypto';
import { Op, Transaction } from 'sequelize';
import { SqlAccessToken, SqlUser } from '../db/sql-models';
import { forUpdate } from '../db/dialect';

export const ACCESS_TOKEN_PREFIX = 'rqs_';
/** "Never" is stored as this far-future date (expiresAt stays NOT NULL on every database). */
export const NEVER_EXPIRES = new Date('9999-12-31T00:00:00.000Z');
export const neverExpires = (d: Date | string) => new Date(d).getTime() >= NEVER_EXPIRES.getTime();
const expiryFor = (days: number | null) => (days === null ? NEVER_EXPIRES : new Date(Date.now() + days * 86_400_000));
export const MAX_ACTIVE_TOKENS_PER_USER = 20;
const LAST_USED_INTERVAL_MS = 60_000;

export const hashAccessToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

const sessionLive = async (userId: string, tokenVersion: number, transaction: Transaction) =>
  !!(await SqlUser.findOne({ where: { id: userId, tokenVersion }, attributes: ['id'], ...forUpdate(transaction) }));

export const AccessTokenRepository = {
  /** The token value is returned once; only its sha256 is stored. `days` null = never expires. */
  async create(userId: string, name: string, days: number | null, transaction?: Transaction) {
    const token = ACCESS_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const row = await SqlAccessToken.create({ userId, name, tokenHash: hashAccessToken(token), expiresAt: expiryFor(days) }, { transaction });
    return { token, row };
  },

  /**
   * For a signed-in request: nothing (null) when the session it was authenticated with has ended meanwhile. The user
   * row is locked, so a takeover (INVITE-SIGNUP) either sees this token and revokes it, or refuses it here.
   */
  async createForSession(userId: string, tokenVersion: number, name: string, days: number | null) {
    return SqlAccessToken.sequelize!.transaction(async (transaction) =>
      (await sessionLive(userId, tokenVersion, transaction)) ? AccessTokenRepository.create(userId, name, days, transaction) : null);
  },

  findByToken(token: string) {
    return SqlAccessToken.findOne({ where: { tokenHash: hashAccessToken(token) } });
  },

  /** Tokens that can still be used. */
  listActive(userId: string) {
    return SqlAccessToken.findAll({
      where: { userId, revokedAt: null, expiresAt: { [Op.gt]: new Date() } }, order: [['createdAt', 'ASC']],
    });
  },

  countActive(userId: string) {
    return SqlAccessToken.count({ where: { userId, revokedAt: null, expiresAt: { [Op.gt]: new Date() } } });
  },

  /** Only the owner's own token can be revoked. */
  async revoke(userId: string, id: string, reason = 'user'): Promise<boolean> {
    const [n] = await SqlAccessToken.update({ revokedAt: new Date(), revokedReason: reason }, { where: { id, userId, revokedAt: null } });
    return n > 0;
  },

  async revokeAllForUser(userId: string, reason: string, transaction?: Transaction): Promise<number> {
    const [n] = await SqlAccessToken.update({ revokedAt: new Date(), revokedReason: reason }, { where: { userId, revokedAt: null }, transaction });
    return n;
  },

  /** At most one write a minute per token. */
  async touch(row: SqlAccessToken): Promise<void> {
    if (row.lastUsedAt && Date.now() - new Date(row.lastUsedAt).getTime() < LAST_USED_INTERVAL_MS) return;
    const now = new Date();
    row.lastUsedAt = now;
    await SqlAccessToken.update({ lastUsedAt: now }, { where: { id: row.id } });
  },

  /**
   * Replaces the owner's active token `id` with a new one of the same name, in one transaction: the old one is
   * revoked ('rotated') first, so two parallel rotations cannot both succeed. `days` undefined keeps the old duration.
   */
  async rotate(userId: string, id: string, days?: number | null, tokenVersion?: number) {
    return SqlAccessToken.sequelize!.transaction(async (transaction) => {
      if (tokenVersion !== undefined && !(await sessionLive(userId, tokenVersion, transaction))) return null;
      const old = await SqlAccessToken.findOne({ where: { id, userId, revokedAt: null, expiresAt: { [Op.gt]: new Date() } }, transaction });
      if (!old) return null;
      const [n] = await SqlAccessToken.update({ revokedAt: new Date(), revokedReason: 'rotated' }, { where: { id, revokedAt: null }, transaction });
      if (!n) return null;
      const keep = neverExpires(old.expiresAt) ? null
        : Math.max(1, Math.round((new Date(old.expiresAt).getTime() - new Date(old.createdAt).getTime()) / 86_400_000));
      return AccessTokenRepository.create(userId, old.name, days === undefined ? keep : days, transaction);
    });
  },

  deleteForUser(userId: string, transaction?: Transaction) {
    return SqlAccessToken.destroy({ where: { userId }, transaction });
  },
};
