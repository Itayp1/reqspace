import crypto from 'crypto';
import { Op, Transaction } from 'sequelize';
import { SqlAccessToken } from '../db/sql-models';

export const ACCESS_TOKEN_PREFIX = 'rqs_';
export const ACCESS_TOKEN_DAYS = [7, 30, 90] as const;
export const MAX_ACTIVE_TOKENS_PER_USER = 20;
const LAST_USED_INTERVAL_MS = 60_000;

export const hashAccessToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export const AccessTokenRepository = {
  /** The token value is returned once; only its sha256 is stored. */
  async create(userId: string, name: string, days: number) {
    const token = ACCESS_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const row = await SqlAccessToken.create({
      userId, name, tokenHash: hashAccessToken(token),
      expiresAt: new Date(Date.now() + days * 86_400_000),
    });
    return { token, row };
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

  deleteForUser(userId: string, transaction?: Transaction) {
    return SqlAccessToken.destroy({ where: { userId }, transaction });
  },
};
