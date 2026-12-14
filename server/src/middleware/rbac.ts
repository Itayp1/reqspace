import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth';
/** `limited`: a member with no default access, who sees only the collections shared with them (collection-access-spec). */
export type UserRole = 'limited' | 'viewer' | 'editor' | 'owner';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { isValidId } from '../utils/ids';
import { workspaceRoleCache } from '../utils/cache';

export const ROLE_RANK: Record<UserRole, number> = {
  limited: 0,
  viewer: 1,
  editor: 2,
  owner: 3,
};

/** Get user's role in a workspace */
export async function getUserWorkspaceRole(
  userId: string,
  workspaceId: string
): Promise<UserRole | null> {
  const cacheKey = `${userId}:${workspaceId}`;
  const cached = workspaceRoleCache.get(cacheKey);
  if (cached !== undefined) return cached as UserRole | null;
  

  // One workspace row and one workspace_members row by primary key; the member list is not loaded.
  const found = await WorkspaceRepository.roleOf(workspaceId, userId);
  if (!found.exists) return null;

  let role: UserRole | null = null;
  if (found.role) role = found.role as UserRole;
  else if (found.isPublic) role = 'viewer';

  workspaceRoleCache.set(cacheKey, role);
  return role;
}

/**
 * Middleware factory: requires at least `minRole` in the workspace. `limited` = any member, a limited one included;
 * such a route filters collection content by collection access itself (utils/collectionAccess.ts).
 * workspaceId is read from req.params.workspaceId or req.params.id
 */
export function requireWorkspaceRole(minRole: UserRole) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) return res.status(401).json({ message: 'Not authenticated' });

      // SuperAdmin bypasses all workspace role checks
      if (req.user.isSuperAdmin) return next();

      const workspaceId =
        req.params.workspaceId || req.params.id || req.body.workspaceId;

      // Dialect-agnostic: IDs are SQL UUIDs (CR#1).
      if (!workspaceId || !isValidId(workspaceId)) {
        return res.status(400).json({ message: 'Invalid workspace ID' });
      }

      const role = await getUserWorkspaceRole(String(req.user._id), workspaceId);
      if (!role) {
        return res.status(403).json({ message: 'Access denied: not a workspace member' });
      }

      if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
        return res.status(403).json({
          message: `Requires ${minRole} role (your role: ${role})`,
        });
      }

      // Attach role to request for downstream use
      (req as AuthRequest & { workspaceRole?: UserRole }).workspaceRole = role;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function canSave(role: UserRole | string | null | undefined): boolean {
  return !!role && (ROLE_RANK[role as UserRole] ?? -1) >= ROLE_RANK['editor'];
}

export function canRun(role: UserRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK['viewer'];
}

export function canManageMembers(role: UserRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK['owner'];
}
