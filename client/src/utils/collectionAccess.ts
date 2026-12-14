import { useAuthStore } from '../store/authStore';
import { useCollectionStore } from '../store/collectionStore';

// Collection access (docs/plans/collection-access-spec.md). The tree sends each collection with `myRole`, the caller's
// access on it ('viewer' | 'editor' | 'owner'); a collection without it (a socket event) follows the workspace role.

const EDIT = ['editor', 'owner'];

function roleIn(
  auth: Pick<ReturnType<typeof useAuthStore.getState>, 'activeWorkspace' | 'user'>,
  collections: Array<{ _id: string; myRole?: string }>,
  collectionId?: string | null,
): string {
  if (!auth.activeWorkspace || auth.user?.isSuperAdmin) return 'owner';
  const c = collectionId ? collections.find((x) => x._id === collectionId) : undefined;
  return c?.myRole ?? auth.activeWorkspace.myRole;
}

/** The caller's access on a collection (no collection: the workspace role). */
export function collectionRole(collectionId?: string | null): string {
  return roleIn(useAuthStore.getState(), useCollectionStore.getState().collections, collectionId);
}

export const canEditCollection = (collectionId?: string | null) => EDIT.includes(collectionRole(collectionId));

/** React: whether the caller can change this collection (and what is in it). */
export function useCanEditCollection(collectionId?: string | null): boolean {
  const activeWorkspace = useAuthStore((s) => s.activeWorkspace);
  const user = useAuthStore((s) => s.user);
  const role = useCollectionStore((s) => roleIn({ activeWorkspace, user }, s.collections, collectionId));
  return EDIT.includes(role);
}

/** The sidebar footer and member lines: `Workspace owner|editor|viewer` or `Limited member`. */
export const workspaceRoleLabel = (role?: string | null) => (role === 'limited' ? 'Limited member' : `Workspace ${role ?? ''}`);
