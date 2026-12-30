import { copyText } from '../../utils/clipboard';
import { useEscape } from '../../hooks/useEscape';
import React, { useState, useMemo } from 'react';
import { X, Copy, Check } from 'lucide-react';
import { useRequestStore } from '../../store/requestStore';
import { ModalOverlay } from '../common/ModalOverlay';

interface CodeGenModalProps {
  onClose: () => void;
}

import { resolveAllVariables } from '../../utils/variables';
import { applyRequestAuth, folderChainClosestFirst, resolveInheritedAuth } from '../../utils/requestAuth';
import { useCollectionStore, type Folder } from '../../store/collectionStore';
import { bodyForCode, generateSnippet, type Language } from '../../utils/codegen';
import { buildWsse, wsseReason, wsseTtlProblem } from '../../utils/wsse';

const LANGUAGES: { id: Language; label: string }[] = [
  { id: 'curl', label: 'cURL' },
  { id: 'fetch', label: 'JavaScript (fetch)' },
  { id: 'axios', label: 'JavaScript (axios)' },
  { id: 'python-requests', label: 'Python (requests)' },
  { id: 'python-httpx', label: 'Python (httpx)' },
  { id: 'go', label: 'Go' },
  { id: 'csharp', label: 'C# (HttpClient)' },
];

// Resolves the tab the same way Send does (variables, inherited auth, the
// body as it would be sent), then renders it for the chosen language.
function generateCode(language: Language, req: ReturnType<typeof useRequestStore.getState>['activeRequest']): { code: string; wsse?: boolean } {
  if (!req) return { code: '' };

  const { collectionId } = req;
  const { collections, foldersByCollection } = useCollectionStore.getState();
  const allFolders = Object.values(foldersByCollection).filter((v): v is Folder[] => Array.isArray(v)).flat();
  const collection = collections.find(c => c._id === collectionId);
  const resolve = (value: string) => resolveAllVariables(value, collectionId);

  const baseHeaders: Record<string, string> = {};
  for (const h of req.headers || []) {
    if (h.enabled && h.key.trim()) baseHeaders[h.key] = resolve(h.value);
  }
  const auth = resolveInheritedAuth(req.auth, folderChainClosestFirst(req.folderId, allFolders), collection);
  const applied = applyRequestAuth({
    auth,
    headers: baseHeaders,
    url: resolveAllVariables(req.url || '', collectionId, undefined, undefined, { url: true }),
    resolve,
  });

  let body = bodyForCode(req.body as any, resolve);
  // WS-Security: the message with a header made now.
  let wsse = false;
  if (auth?.type === 'wsse' && (body.kind === 'json' || body.kind === 'text')) {
    const creds = { ...auth.wsse, username: resolve(auth.wsse?.username || ''), password: resolve(auth.wsse?.password || '') };
    if (!wsseTtlProblem(creds) && !wsseReason(req.body?.mode, body.text, creds.username)) {
      wsse = true;
      body = { kind: 'text', text: buildWsse(body.text, creds).xml, contentType: body.kind === 'text' ? body.contentType : 'application/json' };
    }
  }

  return { wsse, code: generateSnippet(language, {
    method: (req.method || 'GET').toUpperCase(),
    url: applied.url,
    headers: Object.entries(applied.headers),
    body,
  }) };
}

export const CodeGenModal: React.FC<CodeGenModalProps> = ({ onClose }) => {
  useEscape(onClose);
  const { activeRequest } = useRequestStore();
  const [language, setLanguage] = useState<Language>('curl');
  const [copied, setCopied] = useState(false);

  const { code, wsse } = useMemo(() => generateCode(language, activeRequest), [language, activeRequest]);

  const handleCopy = async () => {
    if (!(await copyText(code))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <ModalOverlay onClick={onClose}>
      <div
        data-testid="codegen-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Code"
        className="bg-background text-text border border-border rounded-lg shadow-2xl w-full max-w-2xl flex flex-col max-h-[80vh] overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
          <h2 className="text-base font-semibold">Code</h2>
          <button aria-label="Close" onClick={onClose} className="p-1 rounded text-text-muted hover:text-text hover:bg-surface outline-none focus-visible:ring-2 focus-visible:ring-focus"><X size={16} aria-hidden="true" /></button>
        </div>

        {/* Language: one native select for the list (the grid of buttons was too busy). */}
        <div className="flex items-center gap-3 px-5 py-3 border-b border-border flex-shrink-0">
          <label htmlFor="snippet-lang" className="text-sm text-text-muted">Language</label>
          <select
            id="snippet-lang"
            data-testid="snippet-lang"
            value={language}
            onChange={e => setLanguage(e.target.value as Language)}
            className="h-8 px-2 text-sm rounded border border-border bg-surface text-text outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {LANGUAGES.map(lang => (
              <option key={lang.id} value={lang.id}>{lang.label}</option>
            ))}
          </select>
        </div>

        <p data-testid="snippet-note" className="px-4 py-2 text-xs text-text-muted border-b border-border">Includes the current values of your variables.</p>

        {wsse && <p data-testid="codegen-wsse-note" className="px-4 py-2 text-xs bg-warning-subtle text-warning border-b border-border">The WS-Security header below was made just now. Most services accept it once, and only for a few minutes.</p>}

        {/* Code Block */}
        <div className="flex-1 overflow-y-auto relative">
          <pre data-testid="snippet-code" className="p-4 text-xs text-text bg-surface font-mono whitespace-pre-wrap break-words leading-relaxed">
            {code}
          </pre>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-border flex justify-end gap-2">
          <button
            data-testid="snippet-copy"
            onClick={handleCopy}
            aria-label={copied ? 'Copied' : 'Copy'}
            className="flex items-center gap-2 px-4 py-2 text-sm rounded border border-border text-text hover:bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span role="status">{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button onClick={onClose} className="px-4 py-2 text-sm rounded bg-primary-strong hover:bg-primary/90 text-white transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus">
            Done
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
};

export default CodeGenModal;
