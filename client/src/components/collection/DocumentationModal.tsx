import { useEscape } from '../../hooks/useEscape';
import { ModalOverlay } from '../common/ModalOverlay';
import React, { useEffect, useState } from 'react';
import { X, BookOpen, Folder as FolderIcon, Eye, EyeOff, Download, Link2 } from 'lucide-react';
import { useCollectionStore, useLoadedTree } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useToastStore } from '../../store/toastStore';
import { downloadDocsHtml } from '../../utils/docsHtml';
import { expandVariables } from '../../utils/dynamicVars';
import { scopeValues, varMap } from '../../utils/varScopes';
import { scopeLists } from '../../utils/variables';
import { Markdown } from '../common/Description';
import { useCanEditCollection } from '../../utils/collectionAccess';

interface DocumentationModalProps {
  collectionId: string;
  collectionName: string;
  onClose: () => void;
  /** Editors only: opens the existing Share dialog for this collection. */
  onShare?: () => void;
  /** Only this folder and what is under it. */
  folderId?: string;
  folderName?: string;
}

/** A description drawn with the safe Markdown subset (DESCRIPTIONS). */
const Description: React.FC<{ text?: string | null; testId: string; className?: string }> = ({ text, testId, className = '' }) =>
  text?.trim() ? <Markdown text={text} testId={testId} className={className} /> : null;

const SENSITIVE_KEY = /authorization|cookie|token|secret|password|passwd|api[-_]?key|apikey|auth/i;

// Secrets in the generated docs stay masked until the reader asks for them.
const MaskedValue: React.FC<{ name: string; value: string }> = ({ name, value }) => {
  const [shown, setShown] = useState(false);
  if (!value || !SENSITIVE_KEY.test(name)) return <>{value}</>;
  return (
    <span className="inline-flex items-center gap-2">
      <span data-testid="doc-masked-value">{shown ? value : '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'}</span>
      <button
        type="button"
        data-testid="doc-reveal-btn"
        aria-label={shown ? 'Hide value' : 'Reveal value'}
        onClick={() => setShown(v => !v)}
        className="hit text-text-muted hover:text-text outline-none focus-visible:ring-2 focus-visible:ring-focus rounded"
      >
        {shown ? <EyeOff size={12} /> : <Eye size={12} />}
      </button>
    </span>
  );
};

export const DocumentationModal: React.FC<DocumentationModalProps> = ({ collectionId, collectionName, onClose, onShare, folderId, folderName }) => {
  useEscape(onClose);
  const environments = useEnvironmentStore(s => s.environments);
  const activeEnvironmentId = useEnvironmentStore(s => s.activeEnvironmentId);
  const [envId, setEnvId] = useState(activeEnvironmentId || '');
  const [downloading, setDownloading] = useState(false);
  const chosenEnv = environments.find(e => e._id === envId);
  // EXPLORE-R3-DOCSENV: the URLs show what would be sent with the chosen environment: the same scopes in the same
  // order, collection variables included. A secret (by type or name) stays masked.
  useEnvironmentStore(s => s.globalEnvironment);
  useEnvironmentStore(s => s.userProfileVariables);
  useCollectionStore(s => s.collections);
  const lists = { ...scopeLists(collectionId), environment: chosenEnv?.variables };
  const values = varMap(scopeValues(lists));
  const isSecret = (name: string) => SENSITIVE_KEY.test(name) || Object.values(lists).some(list => list?.some((v: any) => v.key === name && (v.type === 'secret' || v.isSecret === true)));
  const envValue = (name: string): string | undefined => {
    const value = values.get(name);
    if (!value) return undefined;
    return isSecret(name) ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' : value;
  };
  const shownUrl = (url: string) => expandVariables(url, envValue, { keep: n => n.startsWith('$') });
  const localEnv = chosenEnv && chosenEnv.variables?.some((v: any) => /(^|\/\/)(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(String(v.currentValue || v.initialValue || v.value || ''))) ? chosenEnv.name : null;
  const download = async () => {
    setDownloading(true);
    try {
      await downloadDocsHtml(collectionId, folderName ? `${collectionName} ${folderName}` : collectionName, envId || undefined, folderId);
      useToastStore.getState().addToast('success', `Downloaded the documentation of “${folderName || collectionName}”`);
    } catch (err: any) {
      useToastStore.getState().addToast('error', err?.response?.data?.message || 'Download failed');
    } finally { setDownloading(false); }
  };
  const { collections, loadCollectionChildren, loadFolderChildren } = useCollectionStore();
  const { folders, requests } = useLoadedTree();

  // The tree is lazy-loaded: pull in this collection's folders and every
  // folder's requests so the generated docs are complete, not just what the
  // sidebar happens to have expanded.
  useEffect(() => { loadCollectionChildren(collectionId); }, [collectionId, loadCollectionChildren]);
  const folderIds = folders.filter(f => f.collectionId === collectionId).map(f => f._id).join(',');
  useEffect(() => {
    if (folderIds) folderIds.split(',').forEach(id => loadFolderChildren(collectionId, id));
  }, [collectionId, folderIds, loadFolderChildren]);
  // Until everything arrived this is not an empty collection (UX-J8).
  const loading = useCollectionStore(s => [s.foldersByCollection[collectionId], s.requestsByFolder[collectionId], ...folderIds.split(',').map(id => s.requestsByFolder[id])].includes('loading' as never));
  const collection = collections.find(c => c._id === collectionId);
  const canEdit = useCanEditCollection(collectionId);
  // An editor sees where a collection or folder has no description, with a way to write one (Edit settings > Description).
  const GroupDescription = ({ kind, id, name, text, testId, className = '' }: { kind: 'collection' | 'folder'; id: string; name: string; text?: string | null; testId: string; className?: string }) => {
    if (text?.trim()) return <Description text={text} testId={testId} className={className} />;
    if (!canEdit) return null;
    return (
      <div data-testid={`docs-empty-${id}`} className={`flex items-center gap-2 text-sm text-text-muted ${className}`}>
        No description yet.
        <button type="button" data-testid={`docs-add-${id}`}
          onClick={() => { onClose(); window.dispatchEvent(new CustomEvent('edit-group', { detail: { type: kind, id, name, tab: 'description' } })); }}
          className="hit text-primary-strong dark:text-primary hover:underline rounded outline-none focus-visible:ring-2 focus-visible:ring-focus">
          Add a description
        </button>
      </div>
    );
  };

  // Key / value / description table for params and headers (enabled rows with a key only).
  const renderKeyTable = (title: string, items: any[] | undefined, testId: string) => {
    const rows = (items || []).filter((h: any) => h.enabled !== false && h.key);
    if (!rows.length) return null;
    return (
      <div className="mb-4" data-testid={testId}>
        <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">{title}</h4>
        <table className="w-full text-sm text-left">
          <thead className="text-xs text-text-muted bg-surface">
            <tr>
              <th className="px-3 py-2 font-medium">Key</th>
              <th className="px-3 py-2 font-medium">Value</th>
              <th className="px-3 py-2 font-medium">Description</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-text">
            {rows.map((h: any, i: number) => (
              <tr key={i}>
                <td className="px-3 py-2 font-mono text-xs">{h.key}</td>
                <td className="px-3 py-2 font-mono text-xs break-all"><MaskedValue name={h.key} value={h.value} /></td>
                <td className="px-3 py-2 text-text-muted">{h.description || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const renderRequestDocs = (request: any, level: number = 0) => {
    return (
      <div key={request._id} data-testid={`doc-request-${request.name}`} className={`mb-8 ${level > 0 ? 'ml-3 sm:ml-6 border-l border-border pl-3 sm:pl-4' : ''}`}>
        <h3 className="text-base font-semibold text-text flex items-start sm:items-center gap-2 mb-2 min-w-0 break-words">
          <span className={`shrink-0 font-mono text-xs font-semibold px-2 py-0.5 rounded bg-surface border border-border ${
            request.method === 'GET' ? 'text-get' :
            request.method === 'POST' ? 'text-post' :
            request.method === 'PUT' ? 'text-put' :
            request.method === 'DELETE' ? 'text-delete' : 'text-text-muted'
          }`}>{request.method || 'GET'}</span>
          <bdi>{request.name}</bdi>
        </h3>
        <Description text={request.description} testId="doc-request-description" className="mb-3" />

        <div data-testid="doc-request-url" className="bg-surface border border-border rounded p-3 mb-4 font-mono text-xs text-text whitespace-nowrap overflow-x-auto sm:whitespace-normal sm:break-all">
          {request.url ? shownUrl(request.url) : 'No URL specified'}
        </div>

        {renderKeyTable('Query params', request.params, 'doc-params')}
        {renderKeyTable('Headers', request.headers, 'doc-headers')}

        {request.body && request.body.mode !== 'none' && (
          <div className="mb-4">
            <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">Body · {request.body.mode === 'raw' ? ({ json: 'JSON', xml: 'XML', html: 'HTML', javascript: 'JavaScript', text: 'Text' } as Record<string, string>)[request.body.rawLanguage || 'json'] ?? 'raw'
              : request.body.mode === 'urlencoded' ? 'x-www-form-urlencoded' : request.body.mode === 'graphql' ? 'GraphQL' : request.body.mode}</h4>
            
            {request.body.mode === 'raw' && request.body.raw && (
              <pre className="bg-surface border border-border p-3 rounded text-xs font-mono text-text overflow-x-auto">
                {request.body.raw}
              </pre>
            )}

            {request.body.mode === 'form-data' && request.body.formData && request.body.formData.filter((i: any) => i.enabled && i.key).length > 0 && (
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-text-muted bg-surface">
                  <tr><th className="px-3 py-2">Key</th><th className="px-3 py-2">Value</th><th className="px-3 py-2">Description</th></tr>
                </thead>
                <tbody className="divide-y divide-border text-text">
                  {request.body.formData.filter((i: any) => i.enabled && i.key).map((item: any, i: number) => (
                    <tr key={i}>
                      <td className="px-3 py-2 font-mono text-xs">{item.key}</td>
                      <td className="px-3 py-2 font-mono text-xs">{item.type === 'file' ? '(File)' : <MaskedValue name={item.key} value={item.value} />}</td>
                      <td className="px-3 py-2 text-text-muted">{item.description || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            
            {request.body.mode === 'urlencoded' && request.body.urlencoded && request.body.urlencoded.filter((i: any) => i.enabled && i.key).length > 0 && (
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-text-muted bg-surface">
                  <tr><th className="px-3 py-2">Key</th><th className="px-3 py-2">Value</th><th className="px-3 py-2">Description</th></tr>
                </thead>
                <tbody className="divide-y divide-border text-text">
                  {request.body.urlencoded.filter((i: any) => i.enabled && i.key).map((item: any, i: number) => (
                    <tr key={i}>
                      <td className="px-3 py-2 font-mono text-xs">{item.key}</td>
                      <td className="px-3 py-2 font-mono text-xs"><MaskedValue name={item.key} value={item.value} /></td>
                      <td className="px-3 py-2 text-text-muted">{item.description || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderFolderDocs = (folderId: string, level: number = 0) => {
    const folder = folders.find(f => f._id === folderId);
    if (!folder) return null;
    
    const childFolders = folders.filter(f => f.parentFolderId === folderId);
    const childRequests = requests.filter(r => r.folderId === folderId);

    return (
      <div key={folderId} data-testid={`doc-folder-${folder.name}`} className={`mb-10 ${level > 0 ? 'ml-3 sm:ml-6 border-l border-border pl-3 sm:pl-4' : ''}`}>
        <h2 className="text-lg font-semibold text-text mb-4 pb-2 border-b border-border flex items-center gap-2 min-w-0 break-words">
          <FolderIcon size={18} className="text-text-muted shrink-0" aria-hidden="true" />
          <bdi>{folder.name}</bdi>
        </h2>
        <GroupDescription kind="folder" id={folder._id} name={folder.name} text={(folder as { description?: string }).description} testId="doc-folder-description" className="-mt-2 mb-4" />
        {childFolders.map(f => renderFolderDocs(f._id, level + 1))}
        {childRequests.map(r => renderRequestDocs(r, level + 1))}
      </div>
    );
  };

  if (!collection) return null;

  const rootFolders = folderId ? folders.filter(f => f.parentFolderId === folderId) : folders.filter(f => f.collectionId === collectionId && !f.parentFolderId);
  const rootRequests = folderId ? requests.filter(r => r.folderId === folderId) : requests.filter(r => r.collectionId === collectionId && !r.folderId);
  const title = folderName ? `${collectionName} / ${folderName}` : collectionName;

  return (
    <ModalOverlay data-testid="documentation-modal" onClick={onClose}>
      <div 
        role="dialog"
        aria-modal="true"
        aria-label={`${title} documentation`}
        className="bg-background text-text border border-border rounded-lg shadow-2xl w-full max-w-4xl flex flex-col h-[90vh] overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border shrink-0">
          <h2 className="text-base font-semibold text-text flex items-center gap-2 min-w-0">
            <BookOpen className="text-text-muted shrink-0" size={18} aria-hidden="true" />
            <span className="truncate" title={title}>{title} Documentation</span>
          </h2>
          <button data-testid="documentation-close-btn" aria-label="Close" onClick={onClose} className="hit rounded text-text-muted hover:text-text hover:bg-surface transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        
        <div className="flex flex-wrap items-center gap-2 px-5 py-2.5 border-b border-border bg-surface shrink-0 text-xs">
          <label htmlFor="docs-env" className="text-text-muted">Variable values from</label>
          <select
            id="docs-env"
            data-testid="docs-env-select"
            value={envId}
            onChange={e => setEnvId(e.target.value)}
            className="bg-background border border-border rounded px-2 py-1 text-xs text-text outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <option value="">No environment</option>
            {environments.map(e => <option key={e._id} value={e._id} dir="auto">{e.name}</option>)}
          </select>
          <span className="text-text-muted basis-full sm:basis-auto order-last sm:order-none" data-testid="docs-download-note">
            The file leaves out secret variables, auth, credential headers, card numbers and secret-looking values in URLs and bodies (this preview still shows them).
          </span>
          {localEnv && (
            <span role="note" data-testid="docs-local-warning" className="text-warning basis-full order-last">
              “{localEnv}” points to this computer (localhost), so Try it will not reach it from the reader’s computer. Pick an environment with a public address.
            </span>
          )}
          <div className="flex items-center gap-2 ml-auto">
            {onShare && (
              <button type="button" data-testid="docs-share-link-btn" onClick={onShare} className="pointer-coarse:min-h-11 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-border text-text hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-focus">
                <Link2 size={14} aria-hidden="true" /> Public link…
              </button>
            )}
            <button type="button" data-testid="docs-download-html-btn" onClick={download} disabled={downloading} title="One HTML file people can open in a browser, read and try the requests, without reqspace" className="pointer-coarse:min-h-11 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-primary-strong hover:bg-primary-strong-hover text-white disabled:opacity-60 outline-none focus-visible:ring-2 focus-visible:ring-focus">
              <Download size={14} aria-hidden="true" /> {downloading ? 'Preparing…' : 'Download HTML'}
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-8 overflow-y-auto flex-1 bg-background">
          <div className="max-w-3xl mx-auto">
            <GroupDescription kind={folderId ? 'folder' : 'collection'} id={folderId || collectionId} name={folderName || collectionName}
              text={(folderId ? folders.find(f => f._id === folderId) as { description?: string } | undefined : collection as { description?: string })?.description} testId="doc-description" className="mb-6" />
            {rootFolders.map(f => renderFolderDocs(f._id, 0))}
            {rootRequests.map(r => renderRequestDocs(r, 0))}
            
            {loading && <div role="status" className="text-center text-text-muted text-sm mt-6">Loading…</div>}
            {!loading && rootFolders.length === 0 && rootRequests.length === 0 && (
              <div className="text-center text-text-muted text-sm mt-20">
                This {folderId ? 'folder' : 'collection'} is empty. Add a request or folder to it and the documentation appears here.
              </div>
            )}
          </div>
        </div>
      </div>
    </ModalOverlay>
  );
};
