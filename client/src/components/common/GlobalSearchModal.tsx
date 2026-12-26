import { useNavigate, useLocation } from 'react-router-dom';
import { useEscape } from '../../hooks/useEscape';
import { useState, useEffect, useRef } from 'react';
import { ModalOverlay } from './ModalOverlay';
import { useCollectionStore, useLoadedTree } from '../../store/collectionStore';
import { useRequestStore } from '../../store/requestStore';
import { revealState, getMethodColor } from '../collection/CollectionExplorer';
import { Search, X, Folder, FileJson, Replace } from 'lucide-react';
import { useFindReplace, useCanBulkEdit } from '../collection/FindReplaceDialog';

/** Wraps the first match of `q` in a <mark> (UX-063); text content stays the same. */
function highlight(text: string, q: string) {
  const i = q ? text.toLowerCase().indexOf(q) : -1;
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark className="bg-primary/25 text-text rounded-sm">{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

interface GlobalSearchModalProps {
  onClose: () => void;
}

export default function GlobalSearchModal({ onClose }: GlobalSearchModalProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const navigate = useNavigate();
  const onAdmin = useLocation().pathname.startsWith('/admin');
  // A result opens in the app, so leave the admin page first (UX-E6).
  const leaveAdmin = () => { if (onAdmin) navigate('/'); };
  const { collections, openCollectionIds, toggleCollectionOpen } = useCollectionStore();
  const { folders, requests } = useLoadedTree();
  const setActiveRequest = useRequestStore(s => s.setActiveRequest);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleOpenRequest = (reqId: string) => {
    const req = requests.find(r => r._id === reqId);
    if (req) {
      if (!openCollectionIds.has(req.collectionId)) {
        toggleCollectionOpen(req.collectionId);
      }
      setActiveRequest(req as any);
      onClose();
    }
  };

  // Open the collection and every folder on the way, then scroll the node into view.
  const handleReveal = (item: any) => {
    const ids = new Set<string>();
    let fid = item.type === 'folder' ? item._id : null;
    for (let guard = 0; fid && guard < 50; guard++) {
      ids.add(fid);
      fid = folders.find(x => x._id === fid)?.parentFolderId ?? null;
    }
    revealState.open = ids;
    useCollectionStore.getState().openCollection(item.type === 'folder' ? item.collectionId : item._id);
    window.dispatchEvent(new Event('reveal-in-tree'));
    // Children mount level by level, so retry until the node exists.
    let tries = 0;
    const timer = setInterval(() => {
      const el = document.querySelector(`[data-node-id="${item._id}"]`);
      if (el) { el.scrollIntoView({ block: 'center' }); clearInterval(timer); }
      else if (++tries > 20) clearInterval(timer);
    }, 100);
    onClose();
  };

  // "Collection › Folder › Sub" breadcrumb for an item (P1.2), so identically
  // named items in different places can be told apart.
  const pathOf = (item: { collectionId?: string; folderId?: string | null; parentFolderId?: string | null; type: string }) => {
    const parts: string[] = [];
    let folderId = item.type === 'folder' ? item.parentFolderId : item.folderId;
    for (let guard = 0; folderId && guard < 50; guard++) {
      const f = folders.find(x => x._id === folderId);
      if (!f) break;
      parts.unshift(f.name);
      folderId = f.parentFolderId;
    }
    const col = collections.find(c => c._id === item.collectionId);
    if (col && item.type !== 'collection') parts.unshift(col.name);
    return parts.join(' › ');
  };

  const q = query.trim().toLowerCase();
  const canBulkEdit = useCanBulkEdit();
  // U-3: actions on the collections / folders whose name matches, for editors.
  const actions = !q ? [] : [
    ...collections.filter(c => c.name.toLowerCase().includes(q) && canBulkEdit(c)).map(c => ({ collectionId: c._id, folderId: null as string | null, label: c.name })),
    ...folders.filter(f => f.name.toLowerCase().includes(q) && canBulkEdit(collections.find(c => c._id === f.collectionId)))
      .map(f => ({ collectionId: f.collectionId, folderId: f._id as string | null, label: `${collections.find(c => c._id === f.collectionId)?.name} › ${f.name}` })),
  ].slice(0, 5).flatMap(s => (['text', 'bulk'] as const).map(mode => ({
    ...s, mode, type: 'action' as const, _id: `action-${mode}-${s.folderId ?? s.collectionId}`,
    name: mode === 'text' ? `Find and replace in ${s.label}…` : `Find and replace in ${s.label}: set, add or remove…`,
  })));
  const found = !q ? [] : [
    ...collections.filter(c => c.name.toLowerCase().includes(q)).map(c => ({ ...c, type: 'collection' })),
    ...folders.filter(f => f.name.toLowerCase().includes(q)).map(f => ({ ...f, type: 'folder' })),
    ...requests.filter(r => r.name.toLowerCase().includes(q) || r.url?.toLowerCase().includes(q) || r.method?.toLowerCase() === q).map(r => ({ ...r, type: 'request' }))
  ].slice(0, 50); // limit to 50 results
  const results = [...found, ...actions];

  const pick = (item: any) => {
    leaveAdmin();
    if (item.type === 'request') handleOpenRequest(item._id);
    else if (item.type === 'action') {
      onClose();
      useFindReplace.getState().open({ collectionId: item.collectionId, folderId: item.folderId, mode: item.mode });
    } else handleReveal(item);
  };

  useEffect(() => {
    // The first result is ready for Enter.
    setActiveIndex(0);
  }, [query]);

  useEscape(onClose);

  // Keyboard navigation for result list
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (results.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(prev => {
        const next = prev < results.length - 1 ? prev + 1 : 0;
        scrollItemIntoView(next);
        return next;
      });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(prev => {
        const next = prev > 0 ? prev - 1 : results.length - 1;
        scrollItemIntoView(next);
        return next;
      });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIndex >= 0 && activeIndex < results.length) {
        const item = results[activeIndex] as any;
        pick(item);
      }
    }
  };

  const scrollItemIntoView = (index: number) => {
    const list = listRef.current;
    if (!list) return;
    const item = list.querySelector(`[data-index="${index}"]`) as HTMLElement;
    item?.scrollIntoView({ block: 'nearest' });
  };

  const resultsId = 'global-search-results';

  // Portal: rendered inside the TopBar the backdrop sat under the sidebar's stacking context.
  return (
    <ModalOverlay
      outsideAlways
      top
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Global search"
        className="bg-background text-text border border-border rounded-lg shadow-xl w-full max-w-2xl flex flex-col max-h-[80vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-4 border-b border-border flex items-center relative">
          <Search className="w-5 h-5 text-text-muted absolute left-6" aria-hidden="true" />
          <input dir="auto"
            ref={inputRef}
            autoFocus
            type="text" autoComplete="off" spellCheck={false}
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={resultsId}
            aria-activedescendant={activeIndex < results.length ? `search-result-${activeIndex}` : undefined}
            aria-autocomplete="list"
            aria-label="Search collections, folders, requests, or URLs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search collections, folders, requests, or URLs…"
            className="w-full pl-10 pr-12 py-3 bg-surface text-text border-none rounded-md focus:ring-2 focus:ring-focus text-lg outline-none"
          />
          <button
            onClick={onClose}
            className="absolute right-4 p-2 text-text-muted hover:text-text rounded focus-visible:ring-2 focus-visible:ring-focus"
            aria-label="Close search"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        
        <div id={resultsId} ref={listRef} className="flex-1 overflow-y-auto p-2" role="listbox" aria-label="Search results">
          {query.trim() && results.length === 0 && (
            <div className="text-center text-text-muted py-8" aria-live="polite">No results found for “{query}”</div>
          )}
          {!query.trim() && (
            <div className="text-center text-text-muted py-8 text-sm">Type to search. <kbd className="font-mono">↑</kbd> <kbd className="font-mono">↓</kbd> to move, <kbd className="font-mono">Enter</kbd> to open, <kbd className="font-mono">Esc</kbd> to close.</div>
          )}
          
          {results.map((item: any, index) => (
            <div
              key={item._id}
              id={`search-result-${index}`}
              data-index={index}
              role="option"
              aria-selected={index === activeIndex}
              onClick={() => pick(item)}
              data-testid={item.type === 'action' ? 'gs-action' : undefined}
              className={`p-3 mx-2 my-1 rounded-md flex items-center gap-3 cursor-pointer ${index === activeIndex ? 'bg-primary/15 ring-2 ring-focus' : 'hover:bg-surface'}`}
              aria-label={`${item.type}: ${item.name}${item.url ? ` — ${item.url}` : ''}`}
            >
              {item.type === 'action' && <Replace className="text-text-muted w-5 h-5" aria-hidden="true" />}
              {item.type === 'collection' && <Folder className="text-primary-strong dark:text-primary w-5 h-5" aria-hidden="true" />}
              {item.type === 'folder' && <Folder className="text-text-muted w-5 h-5" aria-hidden="true" />}
              {item.type === 'request' && <FileJson className="text-text-muted w-5 h-5" aria-hidden="true" />}
              
              <div className="flex-1 overflow-hidden">
                <div className="font-medium flex items-center min-w-0 text-text">
                  <span dir="auto" className="min-w-0 truncate text-left">{highlight(item.name, q)}</span>
                  {item.type === 'request' && item.method && (
                    <span className={`shrink-0 ml-2 text-xs font-semibold px-2 py-0.5 bg-surface border border-border rounded ${getMethodColor(item.method)}`} aria-label={item.method}>
                      {item.method}
                    </span>
                  )}
                </div>
                {item.type !== 'collection' && item.type !== 'action' && pathOf(item) && (
                  <div data-testid="search-result-path" dir="auto" className="text-xs text-text-muted truncate text-left mt-0.5">{pathOf(item)}</div>
                )}
                {item.type === 'request' && item.url && (
                  <div className="text-xs text-text-muted truncate mt-0.5">{highlight(item.url, q)}</div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </ModalOverlay>
  );
}
