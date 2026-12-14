import { useState, useEffect } from 'react';
import { ModalOverlay } from '../common/ModalOverlay';
import { GitFork, X } from 'lucide-react';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { useCollectionStore } from '../../store/collectionStore';

interface Props {
  collectionId: string;
  collectionName: string;
  onClose: () => void;
  onForked?: (forkedCollectionId: string) => void;
}

export function ForkModal({ collectionId, collectionName, onClose, onForked }: Props) {
  const { workspaces, activeWorkspace } = useAuthStore();
  // Forking is restricted server-side to shared workspace → the fork owner's
  // own personal workspace (see routes/forks.ts) — there's exactly one valid
  // target, so there's nothing to pick.
  const personalWorkspace = workspaces?.find((ws: any) => ws.isPersonal);
  const [forkName, setForkName] = useState(`${collectionName} (Fork)`);
  const [environments, setEnvironments] = useState<{ _id: string; name: string }[]>([]);
  const [copyEnvId, setCopyEnvId] = useState('');
  // The collection's attached environments: one checkbox each, all checked; the copies are attached to the fork.
  const attachedIds = useCollectionStore(s => s.collections.find(c => c._id === collectionId)?.environmentIds) ?? [];
  const attached = attachedIds.map(id => environments.find(e => e._id === id)).filter((e): e is { _id: string; name: string } => !!e);
  const [skipEnvs, setSkipEnvs] = useState<Set<string>>(new Set());
  const [copyVars, setCopyVars] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // The collection being forked always lives in the currently active
  // workspace (CollectionExplorer only ever shows that workspace's tree), so
  // that's the workspace whose environments are eligible to copy.
  useEffect(() => {
    if (!activeWorkspace?._id) return;
    api.get(`/workspaces/${activeWorkspace._id}/environments`)
      .then(res => setEnvironments((res.data || []).filter((e: any) => !e.isGlobal)))
      .catch(() => setEnvironments([]));
  }, [activeWorkspace?._id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleFork = async () => {
    if (!personalWorkspace) { setError('Could not find your personal workspace'); return; }
    if (!forkName.trim()) { setError('Please enter a name for the fork'); return; }
    setLoading(true);
    setError('');
    try {
      const res = await api.post(`/collections/${collectionId}/fork`, {
        targetWorkspaceId: personalWorkspace._id,
        name: forkName.trim(),
        ...(attached.length
          ? { copyEnvironmentIds: attached.filter(e => !skipEnvs.has(e._id)).map(e => e._id) }
          : { copyEnvironmentId: copyEnvId || undefined }),
        copyVariables: copyVars,
      });
      // SocketSync only joins the currently-active workspace's room, so a fork
      // created in some other workspace won't refresh that workspace's tree
      // live — the user has to switch to it. Tell them explicitly instead of
      // leaving it looking like nothing happened. (The target is always the
      // personal workspace, and forking is only ever done from a shared one,
      // so this is always true — kept as an explicit check rather than
      // hard-coded in case that invariant ever loosens.)
      if (personalWorkspace._id !== activeWorkspace?._id) {
        useToastStore.getState().addToast('success', `Forked into ${personalWorkspace.name}. Switch workspaces to see it.`);
      }
      onForked?.(res.data.fork.collection._id);
      onClose();
    } catch (e: any) {
      setError(e?.response?.data?.message || 'Fork failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <ModalOverlay onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="fork-title"
        className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-[460px] mx-4 p-6"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2">
            <GitFork className="w-5 h-5 text-primary-strong dark:text-primary" aria-hidden="true" />
            <h2 id="fork-title" className="text-base font-semibold">Fork Collection</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-text-muted hover:text-text rounded focus-visible:ring-2 focus-visible:ring-primary">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <p className="text-sm text-text-muted mb-4">
          Forking <strong className="text-text">{collectionName}</strong> creates a copy you can modify independently.
          Changes to the original will automatically propagate to items you haven&apos;t edited.
        </p>

        {/* Fork name */}
        <div className="mb-4">
          <label htmlFor="fork-name" className="block text-sm font-medium mb-1">Fork name</label>
          <input
            id="fork-name"
            autoComplete="off"
            data-testid="fork-name-input"
            className="w-full bg-background border border-border rounded px-3 py-1.5 text-sm outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40"
            value={forkName}
            onChange={e => setForkName(e.target.value)}
            placeholder="My fork name…"
          />
        </div>

        {/* Target workspace — always the fork owner's personal workspace */}
        <div className="mb-4">
          <label className="block text-sm font-medium mb-1">Target workspace</label>
          <div
            data-testid="fork-target-workspace"
            className="w-full bg-background border border-border rounded px-3 py-1.5 text-sm text-text-muted"
          >
            {personalWorkspace ? personalWorkspace.name : 'Personal workspace not found'}
          </div>
        </div>

        {/* Environment to copy */}
        {attached.length > 0 ? (
          <fieldset className="mb-4">
            <legend className="block text-sm font-medium mb-1">Environments</legend>
            {attached.map(env => (
              <label key={env._id} className="flex items-center gap-2 text-sm cursor-pointer pointer-coarse:min-h-11">
                <input type="checkbox" data-testid={`fork-env-${env.name}`} className="accent-primary" checked={!skipEnvs.has(env._id)}
                  onChange={e => setSkipEnvs(prev => { const n = new Set(prev); if (e.target.checked) n.delete(env._id); else n.add(env._id); return n; })} />
                Copy <bdi>{env.name}</bdi>
              </label>
            ))}
            <p className="text-xs text-text-muted mt-1">The copies are attached to the fork. Secret values are copied only if you can see them.</p>
          </fieldset>
        ) : (
        <div className="mb-4">
          <label htmlFor="fork-env" className="block text-sm font-medium mb-1">Copy environment (optional)</label>
          <select
            id="fork-env"
            data-testid="fork-copy-env-select"
            className="w-full bg-background border border-border rounded px-3 py-1.5 text-sm outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40"
            value={copyEnvId}
            onChange={e => setCopyEnvId(e.target.value)}
          >
            <option value="">None</option>
            {environments.map(env => (
              <option key={env._id} value={env._id}>{env.name}</option>
            ))}
          </select>
          {attachedIds.length === 0 && <p data-testid="fork-no-envs" className="text-xs text-text-muted mt-1">No environments are attached to this collection.</p>}
        </div>
        )}

        {/* Options */}
        <div className="mb-5 space-y-2">
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              data-testid="fork-copy-vars-checkbox"
              type="checkbox"
              checked={copyVars}
              onChange={e => setCopyVars(e.target.checked)}
              className="rounded border-border text-primary-strong dark:text-primary accent-primary"
            />
            Copy Collection Variables
          </label>
        </div>

        {error && (
          <p data-testid="fork-error" role="alert" className="text-danger text-sm mb-3">{error}</p>
        )}

        {/* Actions */}
        <div className="flex justify-end gap-2">
          <button
            data-testid="fork-cancel-btn"
            onClick={onClose}
            className="px-4 py-1.5 text-sm rounded border border-border hover:bg-hover"
          >
            Cancel
          </button>
          <button
            data-testid="fork-submit-btn"
            onClick={handleFork}
            disabled={loading || !personalWorkspace}
            className="flex items-center gap-2 px-4 py-1.5 text-sm rounded bg-primary-strong text-white hover:bg-primary-strong-hover disabled:opacity-50"
          >
            <GitFork className="w-4 h-4" aria-hidden="true" />
            {loading ? 'Forking…' : 'Create Fork'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
