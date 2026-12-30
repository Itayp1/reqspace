import React, { useState } from 'react';
import { useConsoleStore } from '../../store/consoleStore';
import { Terminal, Trash2, X, ChevronDown, ChevronRight } from 'lucide-react';
import { CopyButton } from '../common/CopyButton';
import { maskWssePassword } from '../../utils/wsse';

const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'cookie', 'set-cookie']);

/** Masks credential-bearing header values unless the user chose to reveal them. */
function maskHeaders(headers: Record<string, string>, reveal: boolean) {
  if (reveal) return headers;
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k, SENSITIVE_HEADERS.has(k.toLowerCase()) ? '••••••••' : v]),
  );
}

const UNRESOLVED_VAR = /\{\{[^}]+\}\}/;

export const ConsoleDrawer: React.FC = () => {
  const { isOpen, logs, setIsOpen, clearLogs } = useConsoleStore();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [height, setHeight] = useState(() => Number(localStorage.getItem('consoleHeight')) || 192);

  if (!isOpen) return null;

  const clamp = (h: number) => Math.min(Math.max(h, 80), window.innerHeight * 0.8);
  const resize = (h: number) => { const v = Math.round(clamp(h)); setHeight(v); localStorage.setItem('consoleHeight', String(v)); };
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const startY = e.clientY, startH = height;
    const move = (ev: PointerEvent) => resize(startH + startY - ev.clientY);
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    e.preventDefault();
  };

  const toggleExpand = (id: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const getMethodColor = (method?: string) => {
    switch (method?.toUpperCase()) {
      case 'GET': return 'text-get';
      case 'POST': return 'text-post';
      case 'PUT': return 'text-put';
      case 'PATCH': return 'text-patch';
      case 'DELETE': return 'text-delete';
      default: return 'text-text-muted';
    }
  };

  return (
    <div id="console-drawer" data-testid="console-drawer" style={{ height: clamp(height) }} className="shrink-0 border-t border-border bg-background flex flex-col text-xs font-mono">
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize console"
        aria-valuenow={Math.round(clamp(height))}
        aria-valuemin={80}
        aria-valuemax={Math.round(window.innerHeight * 0.8)}
        tabIndex={0}
        data-testid="console-resize-handle"
        onPointerDown={startDrag}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') { e.preventDefault(); resize(height + 20); }
          if (e.key === 'ArrowDown') { e.preventDefault(); resize(height - 20); }
        }}
        className="relative before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-[''] h-1.5 -mt-0.5 shrink-0 cursor-row-resize hover:bg-primary/40 focus-visible:bg-primary/60 focus-visible:outline-none touch-none"
      />
      {/* Console Header */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-surface border-b border-border select-none">
        <div className="flex items-center gap-2 text-text font-semibold text-2xs">
          <Terminal size={13} className="text-text-muted" aria-hidden="true" />
          <span>Console ({logs.length})</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            data-testid="console-reveal-btn"
            onClick={() => setRevealSecrets(v => !v)}
            className="px-1.5 py-0.5 pointer-coarse:px-2.5 pointer-coarse:py-2 max-sm:px-2.5 max-sm:py-2 text-2xs text-text-muted hover:text-text hover:bg-border rounded transition-colors focus-visible:ring-2 focus-visible:ring-focus"
            title="Toggle masking of Authorization / API key / Cookie headers"
          >
            {revealSecrets ? 'Hide secrets' : 'Show secrets'}
          </button>
          <button
            data-testid="console-clear-btn"
            onClick={clearLogs}
            className="p-1 pointer-coarse:p-2 max-sm:p-2 pointer-coarse:min-w-8 pointer-coarse:min-h-8 max-sm:min-w-8 max-sm:min-h-8 inline-flex items-center justify-center text-text-muted hover:text-text hover:bg-border rounded transition-colors"
            title="Clear console"
            aria-label="Clear console"
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
          <button
            data-testid="console-close-btn"
            onClick={() => setIsOpen(false)}
            className="p-1 pointer-coarse:p-2 max-sm:p-2 pointer-coarse:min-w-8 pointer-coarse:min-h-8 max-sm:min-w-8 max-sm:min-h-8 inline-flex items-center justify-center text-text-muted hover:text-text hover:bg-border rounded transition-colors"
            title="Close console"
            aria-label="Close console"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Logs List */}
      <div data-testid="console-list" className="flex-1 overflow-y-auto divide-y divide-border p-1 select-text">
        {logs.length === 0 ? (
          <div className="p-6 text-center text-text-muted text-xs font-sans">
            No logs yet. Network requests and script logs will appear here.
          </div>
        ) : (
          logs.map(log => {
            const isExpanded = expandedIds.has(log.id);
            const isRequest = log.type === 'request';
            // Only a request has more to show; a message is plain text, so it can be selected.
            const Row = isRequest ? 'button' : 'div';
            const line = isRequest ? [log.method, log.url, log.status, log.time !== undefined ? `${log.time} ms` : ''].filter(Boolean).join(' ') : String(log.message ?? '');
            return (
              <div key={log.id} data-testid={`console-log-${log.type}`} className="py-1 px-2 hover:bg-surface rounded">
                <div className="flex items-start gap-2">
                <Row
                  {...(isRequest ? { type: 'button' as const, 'aria-expanded': isExpanded, onClick: () => { if (!window.getSelection()?.toString()) toggleExpand(log.id); } } : {})}
                  className={`flex flex-1 min-w-0 items-center gap-2 text-left select-text rounded ${isRequest ? 'cursor-pointer focus-visible:ring-2 focus-visible:ring-focus' : ''}`}
                >
                  <span className="text-text-muted shrink-0 w-3" aria-hidden="true">
                    {isRequest && (isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
                  </span>
                  <span className="text-text-muted shrink-0">{log.timestamp}</span>

                  {log.type === 'request' && (
                    <>
                      <span className={`font-bold shrink-0 ${getMethodColor(log.method)}`}>
                        {log.method}
                      </span>
                      <span className="text-text truncate flex-1">{log.url}</span>
                      {log.url && UNRESOLVED_VAR.test(log.url) && (
                        <span data-testid="console-unresolved-var" className="shrink-0 text-warning" title="This URL still contains an undefined {{variable}}">
                          ⚠ unresolved variable
                        </span>
                      )}
                      {log.status !== undefined && (
                        <span className={`font-semibold shrink-0 ${log.status >= 200 && log.status < 400 ? 'text-get' : 'text-danger'}`}>
                          {log.status}
                        </span>
                      )}
                      {log.time !== undefined && (
                        <span className="text-text-muted shrink-0">{log.time} ms</span>
                      )}
                    </>
                  )}

                  {log.type !== 'request' && (
                    <span className={`flex-1 min-w-0 break-words ${
                      log.type === 'error' ? 'text-danger' :
                      log.type === 'warn' ? 'text-warning' : 'text-text'
                    }`}>
                      {log.message}
                    </span>
                  )}
                </Row>
                <CopyButton text={line} className="shrink-0 px-1.5 rounded text-2xs text-text-muted hover:text-text hover:bg-border select-none max-sm:py-2 pointer-coarse:py-2 focus-visible:ring-2 focus-visible:ring-focus" />
                </div>

                {/* Expanded Details */}
                {isExpanded && log.type === 'request' && (
                  <div data-testid="console-log-details" className="mt-2 ml-4 p-2 bg-surface rounded border border-border space-y-2 text-2xs">
                    {log.requestHeaders && Object.keys(log.requestHeaders).length > 0 && (
                      <div>
                        <div className="text-text-muted font-semibold mb-0.5">Request headers:</div>
                        <pre className="text-text-muted font-mono whitespace-pre-wrap">
                          {JSON.stringify(maskHeaders(log.requestHeaders, revealSecrets), null, 2)}
                        </pre>
                      </div>
                    )}
                    {log.requestBody && (
                      <div>
                        <div className="text-text-muted font-semibold mb-0.5">Request body:</div>
                        <pre className="text-text-muted font-mono whitespace-pre-wrap">{revealSecrets ? log.requestBody : maskWssePassword(log.requestBody)}</pre>
                      </div>
                    )}
                    {log.responseHeaders && Object.keys(log.responseHeaders).length > 0 && (
                      <div>
                        <div className="text-text-muted font-semibold mb-0.5">Response headers:</div>
                        <pre className="text-text-muted font-mono whitespace-pre-wrap">
                          {JSON.stringify(maskHeaders(log.responseHeaders, revealSecrets), null, 2)}
                        </pre>
                      </div>
                    )}
                    {log.responseBody && (
                      <div>
                        <div className="text-text-muted font-semibold mb-0.5">Response body:</div>
                        <pre className="text-text-muted font-mono whitespace-pre-wrap max-h-32 overflow-y-auto">
                          {log.responseBody}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default ConsoleDrawer;
