import { useState, useEffect, type ReactNode } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import api from '../api/axios';
import { Play, GitFork, Folder as FolderIcon } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { useToastStore } from '../store/toastStore';
import { sendRequest, EXTENSION_NOT_INSTALLED_ERROR } from '../transport';
import { useExtensionStore } from '../store/extensionStore';

const METHOD_STYLE: Record<string, string> = {
  GET: 'bg-get/15 text-get', POST: 'bg-post/15 text-post', PUT: 'bg-put/15 text-put',
  PATCH: 'bg-patch/15 text-patch dark:bg-text/15 dark:text-text', DELETE: 'bg-delete/15 text-delete',
};

export default function SharedCollectionPage() {
  const { shortId } = useParams();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  // Keyed by list index, not by `req._id`: the share endpoint deliberately
  // projects a safe view with no internal ids, so every row's `_id` was
  // undefined. React warned about duplicate keys, and because all rows shared
  // the one `undefined` key, running a single request showed its result under
  // every row and disabled every Play button at once.
  const [executing, setExecuting] = useState<number | null>(null);
  const [results, setResults] = useState<Record<number, any>>({});
  const { setShowDownloadModal } = useExtensionStore();
  const navigate = useNavigate();
  const { isAuthenticated, activeWorkspace } = useAuthStore();
  const [forking, setForking] = useState(false);

  // A signed-in viewer can take a copy into the workspace they are working in.
  const forkToWorkspace = async () => {
    if (!activeWorkspace) return;
    setForking(true);
    try {
      await api.post('/share/' + shortId + '/fork', { workspaceId: activeWorkspace._id });
      useToastStore.getState().addToast('success', 'Collection forked to your workspace');
      navigate('/');
    } catch (err: any) {
      useToastStore.getState().addToast('error', err.response?.data?.message || 'Fork failed');
    }
    setForking(false);
  };

  useEffect(() => {
    api.get('/share/' + shortId)
      .then(res => setData(res.data))
      .catch(err => setError(err.response?.data?.message || 'Failed to load shared collection'));
  }, [shortId]);

  const executeRequest = async (req: any, index: number) => {
    setExecuting(index);
    try {
      const response = await sendRequest({
        method: req.method,
        url: req.url,
        // The safe view returns headers as a key/value list; the transport
        // wants a plain object.
        headers: Array.isArray(req.headers)
          ? req.headers.reduce((acc: Record<string, string>, h: any) => {
              if (h?.key && h.enabled !== false) acc[h.key] = h.value ?? '';
              return acc;
            }, {})
          : (req.headers || {}),
        body: req.body
      });
      setResults(prev => ({ ...prev, [index]: response }));
    } catch (err: any) {
      if ((err as any).code === EXTENSION_NOT_INSTALLED_ERROR) {
        setShowDownloadModal(true);
      } else {
        setResults(prev => ({ ...prev, [index]: err.response?.data || err.message }));
      }
    }
    setExecuting(null);
  };

  if (error) {
    return (
      <div className="flex h-screen items-center justify-center bg-surface">
        <div className="bg-background p-8 rounded-lg shadow-md w-96 max-w-[calc(100vw-2rem)] border border-border text-center">
          <div className="flex flex-col items-center mb-4">
            <img src="/reqspace-logo.jpg" alt="reqSpace Logo" className="h-16 w-16 rounded-xl object-cover border border-border shadow-sm mb-3" />
            <h1 className="text-2xl font-bold text-balance">This link does not work</h1>
          </div>
          <p data-testid="shared-collection-error" role="alert" className="text-text-muted mb-6 break-words">{error}</p>
          <Link to={isAuthenticated ? '/' : '/login'} className="inline-block py-2 text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">{isAuthenticated ? 'Back to reqSpace' : 'Back to login'}</Link>
        </div>
      </div>
    );
  }

  if (!data) {
    return <div role="status" className="flex h-screen items-center justify-center bg-background text-text-muted">Loading shared collection…</div>;
  }

  const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 0) - (b.order ?? 0);
  const folders: { key: number; name: string; parent: number | null; order?: number }[] = data.folders ?? [];

  const renderRequest = (req: any, index: number) => (
      <div key={index} data-testid="shared-request-row" className="border border-border rounded-lg bg-surface overflow-hidden">
        {/* Only a row with a result needs the divider: otherwise it doubled the card's own bottom edge (UX-026). */}
        <div className={'p-4 flex items-center justify-between bg-background' + (results[index] ? ' border-b border-border' : '')}>
          <div className="flex flex-1 items-center gap-3 min-w-0">
            <span className={'text-xs font-bold px-2 py-1 rounded shrink-0 ' + (METHOD_STYLE[req.method] ?? 'bg-text-muted/20 text-text-muted')}>
              {req.method}
            </span>
            {/* Below sm the URL goes under the name, so neither is squeezed to a single letter (UX-024). */}
            <div className="flex flex-1 flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-3 min-w-0">
              <span data-testid="shared-request-name" title={req.name} className="font-medium truncate sm:shrink-0 sm:max-w-[65%]">{req.name}</span>
              <span data-testid="shared-request-url" title={req.url} className="text-text-muted text-sm font-mono truncate sm:flex-1 sm:min-w-0">{req.url}</span>
            </div>
          </div>
          <button
            data-testid="shared-request-run-btn"
            aria-label={`Run ${req.name}`}
            onClick={() => executeRequest(req, index)}
            disabled={executing === index}
            className="bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover disabled:opacity-50 shrink-0 ml-3 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
          >
            <Play size={16} aria-hidden="true" />
          </button>
        </div>
        
        {results[index] && (
          <div className="p-4 bg-surface">
            <pre data-testid="shared-request-result" className="text-xs font-mono text-text overflow-x-auto">
              {JSON.stringify(results[index], null, 2)}
            </pre>
          </div>
        )}
      </div>
  );

  // Same order as the sidebar tree: at each level the folders first, then the
  // requests, each by their manual order; nested folders are indented (UX-023).
  const renderLevel = (parent: number | null, depth: number): ReactNode => {
    const subFolders = folders.filter(f => (f.parent ?? null) === parent).sort(byOrder);
    const reqs = data.requests
      .map((req: any, index: number) => ({ req, index }))
      .filter(({ req }: any) => (req.folder ?? null) === parent)
      .sort((a: any, b: any) => byOrder(a.req, b.req));
    return (
      <>
        {subFolders.map(f => (
          <section key={'f' + f.key} data-testid="shared-folder" data-depth={depth} aria-label={f.name}>
            <h2 data-testid="shared-folder-name" className="flex items-center gap-2 text-sm font-semibold text-text mb-3 min-w-0 break-words">
              <FolderIcon size={16} className="text-text-muted shrink-0" aria-hidden="true" />
              {f.name}
            </h2>
            <div className="space-y-4 ml-1 sm:ml-2 pl-3 sm:pl-4 border-l border-border">{renderLevel(f.key, depth + 1)}</div>
          </section>
        ))}
        {reqs.map(({ req, index }: any) => renderRequest(req, index))}
      </>
    );
  };

  return (
    <div className="min-h-screen bg-background text-text p-4 sm:p-8">
      <div className="max-w-4xl mx-auto">
        <div className="mb-6">
          <h1 data-testid="shared-collection-name" className="text-2xl font-bold mb-1 break-words">{data.collection.name}</h1>
          <p className="text-sm text-text-muted">Shared Collection (Expires {new Date(data.expiresAt).toLocaleString()})</p>
          {isAuthenticated && activeWorkspace && (
            <button
              data-testid="share-page-fork"
              onClick={forkToWorkspace}
              disabled={forking}
              className="mt-3 inline-flex items-center gap-2 bg-primary-strong text-white px-3 py-1.5 rounded text-sm font-medium hover:bg-primary-strong-hover disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
            >
              <GitFork size={16} aria-hidden="true" /> Fork to my workspace
            </button>
          )}
        </div>

        <div className="space-y-4">
          {renderLevel(null, 0)}
          {data.requests.length === 0 && (
            <div className="text-center text-text-muted p-8">This collection has no requests.</div>
          )}
        </div>
      </div>
    </div>
  );
}
