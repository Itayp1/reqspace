import { validate } from '../middleware/validate';
import { Router, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { UserRepository } from '../repositories/UserRepository';
import { MAX_SEARCH_LENGTH } from '../utils/escapeLike';
import { SqlUser } from '../db/sql-models';
import { SystemConfigRepository, userDirectoryGlobalOf } from '../repositories/SystemConfigRepository';

const router = Router();

router.get('/search', authenticate, async (req: AuthRequest, res: Response) => {
  // `?q[]=a&q[]=b` makes req.query.q an array — the old `as string` cast then
  // read .length off it and stringified it straight into the LIKE pattern.
  const raw = req.query.q;
  const q = (typeof raw === 'string' ? raw : '').trim().slice(0, MAX_SEARCH_LENGTH);
  if (q.length < 2) {
    return res.json([]);
  }
  // The admin setting "Global user search" (e.g. a company-internal server) lets everyone find everyone.
  // Otherwise only people who share a workspace with the caller are searchable; super admins
  // already see every account in the admin panel.
  const global = userDirectoryGlobalOf(await SystemConfigRepository.getConfig()) || req.user!.isSuperAdmin;
  const users = await UserRepository.search(q, global ? undefined : await UserRepository.coMemberIds(String(req.user!._id)));
  if (!req.user!.isSuperAdmin || !users.length) return res.json(users);
  // Only a super admin is told who else is one (the admin dialog marks them).
  const admins = await SqlUser.findAll({ where: { id: users.map(u => u._id), isSuperAdmin: true }, attributes: ['id'], raw: true }) as any[];
  const adminIds = new Set(admins.map(a => String(a.id)));
  res.json(users.map(u => ({ ...u, isSuperAdmin: adminIds.has(String(u._id)) })));
});

export default router;
