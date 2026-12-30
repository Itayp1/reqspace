// INVITE-MAIL: sends the mail of a waiting email invite, within the limits.
import { counters } from '../middleware/rateLimit';
import { SqlCollection, SqlWorkspace, SqlWorkspaceInvite } from '../db/sql-models';
import { InviteMailRepository } from '../repositories/InviteMailRepository';
import { getServerSettings, publicUrlOf, SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { UserRepository } from '../repositories/UserRepository';
import { logAudit } from '../repositories/AuditLogRepository';
import { inviteMail, sendMail, smtpReady } from './mailer';

const HOUR = 3600_000;

/** Counts one mail against every limit; false (and nothing counted) when any of them is reached. */
async function withinLimits(email: string, userId: string): Promise<boolean> {
  const limits: Array<[string, number, number]> = [
    [`invite-mail:addr10:${email}`, 1, HOUR / 6],
    [`invite-mail:addr-day:${email}`, 3, 24 * HOUR],
    [`invite-mail:user-hour:${userId}`, 20, HOUR],
    [`invite-mail:user-day:${userId}`, 50, 24 * HOUR],
    ['invite-mail:server-day', getServerSettings().rateLimit.inviteMailMax, 24 * HOUR],
  ];
  const counted: string[] = [];
  for (const [key, max, windowMs] of limits) {
    counted.push(key);
    if ((await counters.incr(key, windowMs)) > max) {
      for (const k of counted) await counters.decr(k);
      return false;
    }
  }
  return true;
}

/** The collection a mail for this invite names: the asked one, else the last mailed one, among those listing the address. */
async function collectionOf(invite: SqlWorkspaceInvite, asked?: string) {
  if (invite.role !== 'limited') return null;
  const rows = await SqlCollection.findAll({ where: { workspaceId: invite.workspaceId }, attributes: ['id', 'name', 'roles'], raw: true }) as any[];
  const listed = rows.flatMap((r) => {
    let list: any[] = [];
    try { list = JSON.parse(r.roles || '[]'); } catch { /* unreadable: lists nobody */ }
    const entry = Array.isArray(list) ? list.find((x) => x?.email === invite.email) : null;
    return entry ? [{ id: String(r.id), name: String(r.name), access: String(entry.role) }] : [];
  });
  const want = asked ?? (await InviteMailRepository.lastCollectionId(invite.id));
  return listed.find((c) => c.id === want) ?? listed[0] ?? null;
}

/**
 * The result of mailing the waiting invite of `email`: what the inviter may be told. 'off' = email is not set up.
 * A new link replaces the older ones only when the mail server took the mail. Neither the answer nor the time it
 * takes depends on whether the address has an account.
 */
export async function sendInviteMail(o: { workspaceId: string; email: string; by: string; ip?: string; collectionId?: string }): Promise<'sent' | 'failed' | 'off'> {
  try {
    const config = await SystemConfigRepository.ensure();
    const origin = publicUrlOf(config);
    const smtp = config.auth.smtp;
    if (!smtpReady(smtp) || !origin) return 'off';
    const invite = await SqlWorkspaceInvite.findOne({ where: { workspaceId: o.workspaceId, email: o.email } });
    if (!invite || !(await withinLimits(o.email, o.by))) return 'failed';
    const [ws, inviter, collection] = await Promise.all([
      SqlWorkspace.findByPk(o.workspaceId), UserRepository.findById(invite.invitedBy), collectionOf(invite, o.collectionId),
    ]);
    const { token, row } = await InviteMailRepository.create({
      inviteId: invite.id, workspaceId: o.workspaceId, email: o.email, role: invite.role, collectionId: collection?.id ?? null,
    });
    let sent = false;
    try {
      await sendMail(smtp, {
        to: o.email,
        ...inviteMail({
          origin, link: `${origin}/invite/${token}`, inviterName: inviter?.name, inviterEmail: inviter?.email,
          workspaceName: ws?.name, role: invite.role, collection,
        }),
      });
      sent = true;
      await InviteMailRepository.drop(invite.id, row.id);
    } catch (e: any) {
      console.error('invite mail:', e?.message);
      await InviteMailRepository.remove(row.id);
    }
    await logAudit(o.by, 'workspace.invite.email', { targetType: 'Workspace', targetId: o.workspaceId, ip: o.ip, details: { email: o.email, sent } });
    return sent ? 'sent' : 'failed';
  } catch (e: any) {
    // The invite is saved either way: the inviter is told to send a link.
    console.error('invite mail:', e?.message);
    return 'failed';
  }
}

/** The two fields of an invite reply. `emailFailed` only when a mail should have gone out and did not. */
export const mailReply = (r: 'sent' | 'failed' | 'off') => ({ emailSent: r === 'sent', ...(r === 'failed' ? { emailFailed: true } : {}) });
