import { useEffect, useState } from 'react';
import { Info, X } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { useToastStore } from '../../store/toastStore';
import { attachedEnvironments, chooseEnvironment, hasChosenEnvironment, namesOr } from '../../utils/collectionEnvironments';

// Environments attached to a collection (docs/plans/collection-environment-spec.md), in the request editor:
// the collection's default is picked for someone with no environment yet (never over a choice), and a request on an
// environment its collection does not run on gets a hint under the URL (owner decision: option A).

const DISMISSED_KEY = 'reqspace-env-hint-dismissed';
const readDismissed = (): string[] => { try { const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/** The collection of the request in front, and its attached environments this user can read (default first). */
function useFrontCollection() {
  const collectionId = useRequestStore((s) => (s.activeRequest?.tabType === 'environment' ? undefined : s.activeRequest?.collectionId));
  const collection = useCollectionStore((s) => (collectionId ? s.collections.find((c) => c._id === collectionId) : undefined));
  const environments = useEnvironmentStore((s) => s.environments);
  return { collection, attached: attachedEnvironments(collection, environments) };
}

/** Picks the collection's default when the person has no environment and has not chosen one (this session). */
export function useCollectionDefaultEnvironment() {
  const { collection, attached } = useFrontCollection();
  const workspaceId = useAuthStore((s) => s.activeWorkspace?._id);
  const active = useEnvironmentStore((s) => s.activeEnvironmentId);
  const restored = useEnvironmentStore((s) => s.restoredWorkspaceId);
  const def = attached[0];
  useEffect(() => {
    if (!def || !collection || active || !workspaceId || restored !== workspaceId || hasChosenEnvironment(workspaceId)) return;
    useEnvironmentStore.getState().setActiveEnvironmentId(def._id);
    useToastStore.getState().addToast('info', `The default environment of ${collection.name}.`, undefined, `Environment: ${def.name}`);
  }, [def, collection, active, workspaceId, restored]);
}

/** Option A: `Orders API runs on dev or staging. You're on prod.` + Switch to <default> + Don't show again. */
export function EnvMismatchHint() {
  const { collection, attached } = useFrontCollection();
  const activeId = useEnvironmentStore((s) => s.activeEnvironmentId);
  const activeEnv = useEnvironmentStore((s) => s.environments.find((e) => e._id === s.activeEnvironmentId));
  const [dismissed, setDismissed] = useState(readDismissed);
  useCollectionDefaultEnvironment();
  if (!collection || !attached.length || attached.some((e) => e._id === activeId)) return null;
  const key = `${collection._id}:${activeEnv?._id ?? 'none'}`;
  if (dismissed.includes(key)) return null;
  const def = attached[0];
  const dismiss = () => {
    const next = [...readDismissed().filter((k) => k !== key), key].slice(-200);
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(next)); } catch { /* shown again after a reload */ }
    setDismissed(next);
  };
  return (
    <div role="status" data-testid="env-mismatch-hint" className="px-4 py-1.5 text-xs bg-primary/5 text-text border-b border-border flex flex-wrap items-center gap-2">
      <Info size={14} aria-hidden="true" className="shrink-0 text-text-muted" />
      <span className="mr-auto min-w-0">
        <bdi>{collection.name}</bdi> runs on <b><bdi>{namesOr(attached.map((e) => e.name))}</bdi></b>.{' '}
        {activeEnv ? <>You're on <b><bdi>{activeEnv.name}</bdi></b>.</> : 'No environment is selected.'}
      </span>
      <button type="button" data-testid="env-mismatch-switch" onClick={() => chooseEnvironment(def._id)}
        className="h-7 px-2.5 rounded border border-border bg-background hover:bg-hover pointer-coarse:min-h-11">Switch to <bdi>{def.name}</bdi></button>
      <button type="button" data-testid="env-mismatch-dismiss" onClick={dismiss} aria-label="Don't show again for this environment" title="Don't show again for this environment"
        className="p-1 rounded text-text-muted hover:text-text hover:bg-hover pointer-coarse:min-w-11 pointer-coarse:min-h-11 inline-flex items-center justify-center"><X size={14} aria-hidden="true" /></button>
    </div>
  );
}
