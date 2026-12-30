import { decodeCursor, encodeCursor, getCursorWhere } from '../utils/pagination';
import { SqlUser, SqlWorkspaceMember } from '../db/sql-models';
import { getSequelize } from '../db/sequelize';
import { isMssql, selectFirst } from '../db/dialect';
import { QueryTypes, Op, Transaction } from 'sequelize';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { AccessTokenRepository } from './AccessTokenRepository';
import { escapeLike, MAX_SEARCH_LENGTH } from '../utils/escapeLike';

export interface IUserRecord {
  _id: string;
  id: string;
  name: string;
  email: string;
  passwordHash: string | null;
  authType: string;
  isSuperAdmin: boolean;
  status: string;
  avatar?: string | null;
  settings: any;
  clientCertificates: any[];
  historyUsedBytes: number;
  mustChangePassword?: boolean;
  tempPasswordExpiresAt?: Date | null;
  lastLoginAt?: Date | null;
  tokenVersion: number;
  selfRegistered?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function sqlToRecord(u: SqlUser): IUserRecord {
  return {
    _id: u.id,
    id: u.id,
    name: u.name,
    email: u.email,
    passwordHash: u.passwordHash,
    authType: u.authType,
    isSuperAdmin: u.isSuperAdmin,
    status: u.status,
    avatar: u.avatar,
    settings: typeof u.settings === 'string' ? JSON.parse(u.settings) : u.settings,
      clientCertificates: typeof u.clientCertificates === 'string' ? JSON.parse(u.clientCertificates) : (u.clientCertificates || []),
    historyUsedBytes: Number(u.historyUsedBytes),
    mustChangePassword: u.mustChangePassword,
    tempPasswordExpiresAt: u.tempPasswordExpiresAt,
    lastLoginAt: u.lastLoginAt,
    tokenVersion: u.tokenVersion ?? 0,
    selfRegistered: !!u.selfRegistered,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export const UserRepository = {
  async findById(id: string, transaction?: Transaction): Promise<IUserRecord | null> {
    const u = await SqlUser.findByPk(id, { transaction });
    return u ? sqlToRecord(u) : null;
  },

  async findByEmail(email: string): Promise<IUserRecord | null> {
    const u = await SqlUser.findOne({ where: { email: email.toLowerCase() } });
    return u ? sqlToRecord(u) : null;
  },

  async create(data: {
    name: string;
    email: string;
    passwordHash?: string | null;
    authType?: string;
    isSuperAdmin?: boolean;
    status?: string;
    mustChangePassword?: boolean;
    selfRegistered?: boolean;
    lastLoginAt?: Date;
  }, transaction?: Transaction): Promise<IUserRecord> {
    const u = await SqlUser.create({
      id: uuidv4(),
      ...data,
      email: data.email.toLowerCase(),
      settings: JSON.stringify({ followRedirects: true, verifySsl: false, encodeUrl: true, timeout: 0, proxyEnabled: false, proxyUrl: 'http://127.0.0.1:8080', proxyAuthEnabled: false, proxyUsername: '', proxyPassword: '', saveHistory: true, shortcuts: { search: 'ctrl+k', save: 'ctrl+s', send: 'ctrl+enter' } }),
        clientCertificates: '[]',
    }, { transaction });
    return sqlToRecord(u);
  },

  async update(id: string, data: Partial<IUserRecord & { passwordHash: string }>): Promise<IUserRecord | null> {
    await SqlUser.update({
      ...data,
      settings: data.settings ? JSON.stringify(data.settings) : undefined,
        clientCertificates: data.clientCertificates ? JSON.stringify(data.clientCertificates) : undefined,
    }, { where: { id } });
    return this.findById(id);
  },

  /**
   * INVITE-SIGNUP: the first SSO sign-in to an account whose email was never proven. Whoever made it may not own the
   * address, so its password, sessions, access tokens, settings (a proxy sees the traffic), client certificates and
   * the other ways into its personal workspace go before the flag does, all or nothing. Null when another sign-in got
   * there first, or the email was already proven. `passwordHash`: the claim is a password reset by mail
   * (INVITE-MAIL), so the mail owner's new password takes the place of the old one.
   */
  async claimUnproven(id: string, passwordHash?: string) {
    const { WorkspaceRepository } = await import('./WorkspaceRepository');
    const sq = SqlUser.sequelize!;
    return sq.transaction(async (transaction) => {
      const [n] = await SqlUser.update(
        {
          passwordHash: passwordHash ?? '', authType: passwordHash ? 'password' : 'sso', mustChangePassword: false, tempPasswordExpiresAt: null, selfRegistered: false,
          settings: '{}', clientCertificates: '[]',
          tokenVersion: sq.literal(`${sq.getQueryInterface().quoteIdentifier('tokenVersion')} + 1`),
        } as any,
        { where: { id, selfRegistered: true }, transaction },
      );
      if (!n) return null;
      await AccessTokenRepository.revokeAllForUser(id, passwordHash ? 'password_reset' : 'sso_claim', transaction);
      return WorkspaceRepository.closePersonalWorkspaces(id, transaction);
    });
  },

  async delete(id: string): Promise<void> {
    await SqlUser.destroy({ where: { id } });
  },

  async list(filter: Record<string, any> = {}, options?: { limit?: number, cursor?: string }): Promise<{ items: IUserRecord[], nextCursor: string | null }> {
    const limit = (options && options.limit && options.limit <= 200) ? options.limit : 200;
    const cursorObj = decodeCursor(options?.cursor);
    const cursorWhere = getCursorWhere(cursorObj, 'createdAt', true); // DESC
    
    const users = await SqlUser.findAll({ 
      where: (Object.keys(cursorWhere).length || Object.getOwnPropertySymbols(cursorWhere).length ? { [Op.and]: [filter, cursorWhere] } : filter) as any,
      order: [['createdAt', 'DESC'], ['id', 'DESC']],
      limit: limit + 1
    });

    let nextCursor = null;
    if (users.length > limit) {
      users.pop();
      const lastItem = users[users.length - 1];
      nextCursor = encodeCursor(lastItem.createdAt, lastItem.id);
    }

    return { items: users.map(sqlToRecord), nextCursor };
  },

  async count(): Promise<number> {
    return SqlUser.count();
  },

  async countSuperAdmins(): Promise<number> {
    return SqlUser.count({ where: { isSuperAdmin: true } });
  },

  async existsByEmail(email: string): Promise<boolean> {
    const u = await this.findByEmail(email);
    return !!u;
  },

  /** Ids of everyone who shares a workspace (as a member, not via a public workspace) with the user. */
  async coMemberIds(userId: string): Promise<string[]> {
    const mine = await SqlWorkspaceMember.findAll({ where: { userId }, attributes: ['workspaceId'], raw: true });
    const ids = new Set<string>([userId]);
    const wsIds = mine.map(m => m.workspaceId);
    for (let i = 0; i < wsIds.length; i += 500) {
      const rows = await SqlWorkspaceMember.findAll({ where: { workspaceId: wsIds.slice(i, i + 500) }, attributes: ['userId'], raw: true });
      for (const r of rows) ids.add(String(r.userId));
    }
    return [...ids];
  },

  /**
   * Prefix search on name or email. With `withinIds`, only those users are searched; the
   * route passes the caller's co-members so the directory can't be harvested by strangers.
   */
  async search(query: string, withinIds?: string[]): Promise<Pick<IUserRecord, '_id' | 'name' | 'email' | 'avatar'>[]> {
    // Escaped here as well as at the route, so a second caller cannot skip it.
    const term = escapeLike(String(query).slice(0, MAX_SEARCH_LENGTH));
    if (!term) return [];
    if (withinIds && !withinIds.length) return [];
    const pattern = `${term}%`;
    // Sequelize's `{ [Op.like]: pattern }` doesn't add an ESCAPE clause, and
    // sqlite (unlike postgres/mysql) has no implicit default escape
    // character for LIKE — without it, escapeLike's backslashes are just
    // literal characters and every escaped `_`/`%` stops matching at all
    // (e.g. searching a real email containing '_' returned zero results).
    // A raw, parameterized query lets us say ESCAPE explicitly for all three.
    // LOWER() on both sides: Postgres LIKE is case-sensitive, and emails are stored lowercased at registration.
    // MySQL reads a backslash inside a string literal as an escape, so its ESCAPE literal needs two.
    // SQL Server needs none: there escapeLike puts the wildcards in brackets.
    const sq = getSequelize();
    const escape = isMssql(sq) ? '' : ` ESCAPE '${sq.getDialect() === 'mysql' ? '\\\\' : '\\'}'`;
    const users = await sq.query(
      selectFirst(sq, 10, `id, name, email, avatar FROM users WHERE (LOWER(name) LIKE LOWER(:pattern)${escape} OR LOWER(email) LIKE LOWER(:pattern)${escape})${withinIds ? ' AND id IN (:withinIds)' : ''}`),
      { replacements: withinIds ? { pattern, withinIds } : { pattern }, type: QueryTypes.SELECT }
    ) as Array<{ id: string; name: string; email: string; avatar: string | null }>;
    return users.map(u => ({
      _id: u.id,
      name: u.name,
      email: u.email,
      avatar: u.avatar
    }));
  }
};
