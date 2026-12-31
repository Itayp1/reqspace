// INVITE-MAIL: the links mailed for a waiting email invite. Like invite links, only the sha256 of a token is kept.
// A link works only while its invite row waits with the same id and role, so anything that removes the invite kills it.
import crypto from 'crypto';
import { Op, Transaction } from 'sequelize';
import { SqlInviteMail, SqlWorkspaceInvite } from '../db/sql-models';

const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const VALID_MS = 7 * 86_400_000;

export const InviteMailRepository = {
  async create(data: { inviteId: string; workspaceId: string; email: string; role: string; collectionId: string | null }) {
    await SqlInviteMail.destroy({ where: { expiresAt: { [Op.lt]: new Date(Date.now() - VALID_MS) } } });
    const token = crypto.randomBytes(32).toString('base64url');
    const row = await SqlInviteMail.create({ ...data, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + VALID_MS) });
    return { token, row };
  },

  findByToken(token: string) {
    return SqlInviteMail.findOne({ where: { tokenHash: hashToken(token) } });
  },

  /** The invite the mail belongs to, if it still waits as it was when the mail went out. */
  inviteOf(m: SqlInviteMail, transaction?: Transaction) {
    return SqlWorkspaceInvite.findOne({ where: { id: m.inviteId, workspaceId: m.workspaceId, email: m.email, role: m.role }, transaction });
  },

  problem(m: SqlInviteMail): 'expired' | 'used' | null {
    if (m.usedAt) return 'used';
    return new Date(m.expiresAt).getTime() <= Date.now() ? 'expired' : null;
  },

  /** Takes the single use: a conditional UPDATE, so only one of two parallel callers gets true. */
  async consume(id: string, transaction: Transaction): Promise<boolean> {
    const [n] = await SqlInviteMail.update({ usedAt: new Date() }, { where: { id, usedAt: null, expiresAt: { [Op.gt]: new Date() } }, transaction });
    return n > 0;
  },

  /** The unused links of an invite, `except` one. */
  async drop(inviteId: string, except?: string): Promise<void> {
    await SqlInviteMail.destroy({ where: { inviteId, usedAt: null, ...(except ? { id: { [Op.ne]: except } } : {}) } });
  },

  async remove(id: string): Promise<void> {
    await SqlInviteMail.destroy({ where: { id } });
  },

  async lastCollectionId(inviteId: string): Promise<string | null> {
    return (await SqlInviteMail.findOne({ where: { inviteId }, order: [['createdAt', 'DESC']] }))?.collectionId ?? null;
  },
};
