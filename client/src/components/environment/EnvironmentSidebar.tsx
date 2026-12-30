import { toastError } from '../../utils/apiError';

import { useEffect, useState } from 'react';
import { NEW_ENV_EVENT, takeNewEnvironmentRequest } from '../../utils/newEnvironment';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { Plus, MoreVertical, Globe, Braces, Layers, Upload } from 'lucide-react';
import { importEnvironmentFile } from './EnvTransfer';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useAuthStore } from '../../store/authStore';
import { useContextMenu } from '../common/ContextMenuProvider';
import { InlineNameInput } from '../common/InlineNameInput';
import { CopyToWorkspaceModal } from '../collection/CopyToWorkspaceModal';
import ConfirmModal from '../common/ConfirmModal';
import { useCollectionStore } from '../../store/collectionStore';
import { collectionsOfEnvironment } from '../../utils/collectionEnvironments';
import { AskShield, EnvDot } from './EnvMark';
import { EnvColorDialog } from './EnvColorDialog';

export default function EnvironmentSidebar() {
  const { environments } = useEnvironmentStore();
  // Apply results to the *current* list: the closure's `environments` is from before the awaited prompt/confirm/request, so writing it back dropped envs added meanwhile (QA-73).
  const { applyEnvironmentUpserted, applyEnvironmentDeleted } = useEnvironmentStore.getState();
  const openEnvironmentTab = useRequestStore(s => s.openEnvironmentTab);
  const closeEnvironmentTab = useRequestStore(s => s.closeEnvironmentTab);
  const { activeWorkspace } = useAuthStore();
  // Viewers can read shared environments but not change them (the server answers 403).
  const canWrite = useAuthStore(s => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);
  const { showContextMenu } = useContextMenu();
  const [colorFor, setColorFor] = useState<string | null>(null);
  const [copyEnv, setCopyEnv] = useState<{ id: string, name: string } | null>(null);
  // Deleting an environment attached to collections asks first, naming them (collection-environment-spec).
  const [deleting, setDeleting] = useState<{ id: string; name: string; collections: string[] } | null>(null);
  const isLimited = activeWorkspace?.myRole === 'limited';

  // "New environment…" in the top bar's menu opens this panel with the name field ready.
  const [creating, setCreating] = useState(() => canWrite && takeNewEnvironmentRequest());
  useEffect(() => {
    const create = () => { if (takeNewEnvironmentRequest() && canWrite) setCreating(true); };
    window.addEventListener(NEW_ENV_EVENT, create);
    return () => window.removeEventListener(NEW_ENV_EVENT, create);
  }, [canWrite]);

  const handleCreateEnv = async (envName: string) => {
    try {
      const res = await api.post(`/workspaces/${activeWorkspace?._id}/environments`, {
        name: envName,
        variables: [],
      });
      applyEnvironmentUpserted(res.data);
      openEnvironmentTab(res.data._id, res.data.name);
      // Only when nothing is active: never override the user's choice.
      const store = useEnvironmentStore.getState();
      if (!store.activeEnvironmentId) {
        store.setActiveEnvironmentId(res.data._id);
        useToastStore.getState().addToast('success', `${res.data.name} is now active`);
      }
    } catch (e) {
      toastError('Could not create the environment', e);
    }
  };

  const handleDuplicate = async (env: any) => {
    try {
      const res = await api.post(`/environments/${env._id}/duplicate`);
      applyEnvironmentUpserted(res.data);
    } catch (e) {
      toastError(`Could not duplicate ${env.name}`, e);
    }
  };

  const handleDelete = async (id: string, confirmed = false) => {
    const env = useEnvironmentStore.getState().environments.find((e) => e._id === id);
    const attachedTo = collectionsOfEnvironment(id, useCollectionStore.getState().collections).map((x) => x.collection.name);
    if (!confirmed && env && attachedTo.length) { setDeleting({ id, name: env.name, collections: attachedTo }); return; }
    const { customConfirm } = await import('../../utils/dialog');
    if (!confirmed && !(await customConfirm(`Delete ${env?.name || 'this environment'}?`, 'It is deleted for good: it does not go to the recycle bin.', 'Delete'))) return;
    try {
      await api.delete(`/environments/${id}`);
      applyEnvironmentDeleted(id);
      closeEnvironmentTab(id);
    } catch (e) {
      toastError(`Could not delete ${env?.name || 'the environment'}`, e);
    }
  };

  const [renamingId, setRenamingId] = useState<string | null>(null);

  const handleRename = async (env: any, newName: string) => {
    setRenamingId(null);
    if (newName === env.name) return;
    try {
      const res = await api.put(`/environments/${env._id}`, { name: newName, variables: env.variables });
      applyEnvironmentUpserted(res.data);
    } catch (e: any) {
      toastError('Could not rename the environment', e);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-surface">
      {/* Same header style as the Collections panel (UX-033). */}
      <div className="p-3 flex justify-between items-center border-b border-border font-semibold text-sm text-text">
        <span>Environments</span>
        {canWrite && <label data-testid="env-import" title="Import environment" className="ml-auto p-1 pointer-coarse:p-2.5 hover:bg-hover rounded text-text-muted hover:text-text transition-colors cursor-pointer focus-within:outline-2 focus-within:outline-focus">
          <Upload size={16} aria-hidden="true" />
          <input type="file" accept=".json,application/json" data-testid="env-import-input" aria-label="Import environment" title="Import an environment" className="sr-only"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importEnvironmentFile(f); }} />
        </label>}
        {canWrite && <button
          data-testid="new-env-btn"
          className="p-1 pointer-coarse:p-2.5 hover:bg-hover rounded text-text-muted hover:text-text transition-colors"
          onClick={() => setCreating(true)}
          aria-label="New environment"
          title="New environment"
        >
          <Plus size={16} aria-hidden="true" />
        </button>}
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {(
          <button type="button"
            data-testid="env-globals-btn"
            className="w-full text-left p-2 text-sm rounded cursor-pointer hover:bg-hover transition flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
            onClick={() => openEnvironmentTab('global', 'Global')}
          >
            <Globe size={14} className="mr-2 shrink-0 text-text-muted" aria-hidden="true" />
            <span className="truncate flex-1 font-medium">Global</span>
          </button>
        )}
        
        <button type="button"
          data-testid="env-profile-variables-btn"
          className="w-full text-left p-2 text-sm rounded cursor-pointer hover:bg-hover transition flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
          onClick={() => openEnvironmentTab('profile-variables', 'Personal')}
        >
          <Braces size={14} className="mr-2 shrink-0 text-text-muted" aria-hidden="true" />
          <span className="truncate flex-1 font-medium">Personal</span>
        </button>
        
          {environments.map(env => {
            const menuOptions = canWrite ? [
              { label: 'Rename', onClick: () => setRenamingId(env._id) },
              { label: 'Duplicate', onClick: () => handleDuplicate(env) },
              { label: 'Color and confirmation…', testId: 'env-color-open', onClick: () => setColorFor(env._id) },
              { label: 'Copy to workspace…', onClick: () => setCopyEnv({ id: env._id, name: env.name }) },
              { label: 'Delete', onClick: () => handleDelete(env._id), danger: true, separator: true },
            ] : [{ label: 'Copy to workspace…', onClick: () => setCopyEnv({ id: env._id, name: env.name }) }];
            if (renamingId === env._id) {
              return (
                <div key={env._id} className="p-2 rounded bg-border flex items-center">
                  <InlineNameInput
                    testId="prompt-input"
                    label="Environment name"
                    value={env.name}
                    onCancel={() => setRenamingId(null)}
                    onSave={(name) => void handleRename(env, name)}
                  />
                </div>
              );
            }
            return (
              <div
                key={env._id}
                className="group p-2 text-sm rounded cursor-pointer hover:bg-hover transition flex justify-between items-center"
                onClick={() => openEnvironmentTab(env._id, env.name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  showContextMenu({ x: e.clientX, y: e.clientY, items: menuOptions, label: `Actions for ${env.name}` });
                }}
              >
                {/* The click reaches the row's handler; the button is what the keyboard can press. */}
                <button type="button" className="flex flex-1 min-w-0 items-center text-left rounded cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                  <EnvDot env={env} className="mr-2" />
                  <span data-testid={`env-node-${env.name}`} title={env.name} dir="auto" className="truncate flex-1 text-left">{env.name}</span>
                  <AskShield env={env} testId={`env-node-asks-${env.name}`} />
                </button>
                <div className="flex opacity-80 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 items-center gap-1 shrink-0">
                  <button
                    aria-label={`Actions for ${env.name}`}
                    aria-haspopup="menu"
                    className="hit -my-0.5 pointer-coarse:-my-2 text-text-muted hover:text-text rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                    onClick={(e) => {
                      e.stopPropagation();
                      showContextMenu({ at: e.currentTarget, items: menuOptions, label: `Actions for ${env.name}` });
                    }}
                  >
                    <MoreVertical size={16} />
                  </button>
                </div>
              </div>
            );
          })}
          {environments.length === 0 && !creating && isLimited && (
            <div data-testid="side-env-empty" className="text-center mt-6 px-4">
              <Layers size={28} className="mx-auto text-text-muted/50 mb-2" aria-hidden="true" />
              <p className="text-xs font-semibold text-text mb-1">No environments shared with you</p>
              <p className="text-xs text-text-muted">Environments appear here when a collection shared with you has one attached.</p>
            </div>
          )}
          {environments.length === 0 && !creating && !isLimited && (
            <div data-testid="env-empty-state" className="text-center mt-6 px-4">
              <Layers size={28} className="mx-auto text-text-muted/50 mb-2" aria-hidden="true" />
              <p className="text-xs text-text-muted mb-3">No environments yet. Use one to switch values like base URLs and tokens.</p>
              {canWrite && <button
                onClick={() => setCreating(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded bg-primary-strong hover:bg-primary-strong-hover text-white"
              >
                <Plus size={12} aria-hidden="true" /> Create environment
              </button>}
            </div>
          )}
          {creating && (
            <div className="p-2 rounded bg-border flex items-center">
              <InlineNameInput
                testId="prompt-input"
                label="Environment name"
                placeholder="Environment name"
                onCancel={() => setCreating(false)}
                onSave={(name) => { setCreating(false); void handleCreateEnv(name); }}
              />
            </div>
          )}
        </div>
        
        {deleting && (
          <ConfirmModal
            testId="env-delete-dialog"
            title={`Delete ${deleting.name}?`}
            message={<>
              <span data-testid="env-delete-attached" className="block"><bdi>{deleting.name}</bdi> is attached to <bdi>{deleting.collections.join(', ')}</bdi>. It will be removed from {deleting.collections.length > 1 ? 'those collections' : 'that collection'}, and limited members who saw it only there lose it.</span>
              <span className="block mt-2">This can't be undone.</span>
            </>}
            confirmLabel="Delete"
            confirmTestId="env-delete-confirm"
            enterConfirms={false}
            onCancel={() => setDeleting(null)}
            onConfirm={() => { const id = deleting.id; setDeleting(null); void handleDelete(id, true); }}
          />
        )}
        {colorFor && <EnvColorDialog envId={colorFor} onClose={() => setColorFor(null)} />}
        {copyEnv && (
          <CopyToWorkspaceModal
            type="environment"
            sourceId={copyEnv.id}
            sourceName={copyEnv.name}
            onClose={() => setCopyEnv(null)}
          />
        )}
      </div>
    );
}
