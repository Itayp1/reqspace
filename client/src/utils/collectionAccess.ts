import { useAuthStore } from '../store/authStore';
import { useCollectionStore, NAMELESS_COLLECTION } from '../store/collectionStore';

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

/** The caller's access on a collection that is loaded here; undefined while that cannot be known (not loaded yet,
 *  or a collection of another workspace). */
export const loadedRole = (collectionId?: string | null) =>
  (useCollectionStore.getState().collections.some((c) => c._id === collectionId) ? collectionRole(collectionId) : undefined);

/** UX-G5: `viewerEdit` marks changes made by a known viewer. They are never saved, so the tab is not "Unsaved" and
 *  they end with the page. A tab of lost access keeps its changes behind the banner instead. */
type MarkedTab = { viewerEdit?: boolean; lostAccess?: string; isDirty?: boolean };
export const isViewerEdit = (t: MarkedTab) => !!t.isDirty && !!t.viewerEdit && !t.lostAccess;
/** Whether to mark the tab "Unsaved" and ask before closing it. */
export const isUnsavedTab = (t: MarkedTab) => !!t.isDirty && !isViewerEdit(t);

/** React: whether the caller can change this collection (and what is in it). */
export function useCanEditCollection(collectionId?: string | null): boolean {
  const activeWorkspace = useAuthStore((s) => s.activeWorkspace);
  const user = useAuthStore((s) => s.user);
  const role = useCollectionStore((s) => roleIn({ activeWorkspace, user }, s.collections, collectionId));
  return EDIT.includes(role);
}

/** A role by its one name: Viewer, Limited, Editor, Owner (the collection People tab has its own, longer labels). */
export const roleLabel = (role?: string | null) => (role ? role.charAt(0).toUpperCase() + role.slice(1) : '');

/**
 * R4-DENY-TEXT: why Save is refused. The workspace text only for a workspace viewer; anyone else is held back by the
 * collection (Can view, or no access any more).
 */
/** R5-TOAST-NO-NAME: a collection whose name is unknown (it left the tree before the name was read) has no quotes to put it in. */
export const quotedName = (name?: string) => (!name || name === NAMELESS_COLLECTION ? 'a collection' : `“${name}”`);

export function saveDeniedText(workspaceRole: string | undefined, collectionName?: string, lostAccess?: string): string {
  if (lostAccess) return `You no longer have access to ${quotedName(lostAccess)}. Copy this request to a collection you can edit?`;
  if (workspaceRole === 'viewer' || !collectionName) return 'You can only view this workspace. Copy this request to your own workspace?';
  return `You can only view “${collectionName}”. Copy this request to a collection you can edit?`;
}
