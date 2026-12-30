import { useEffect, useRef, useState } from 'react';
import { ScriptBlockedNote } from '../components/script/ScriptHostNotes';
import { Loader2 } from 'lucide-react';
import { RequestTabBar } from '../components/request/RequestTabBar';
import { RequestEditor } from '../components/request/RequestEditor';
import { ConnectionEditor } from '../components/request/ConnectionEditor';
import { ResponseViewer } from '../components/response/ResponseViewer';
import { EnvironmentTabEditor } from '../components/environment/EnvironmentTabEditor';
import ProfileVariablesEditor from '../components/environment/ProfileVariablesEditor';
import { useRequestStore } from '../store/requestStore';
import { useSampleStore } from '../store/sampleStore';
import { matchesShortcut } from '../utils/shortcuts';
import { SnapshotRequestPane, SnapshotResponsePane } from '../components/response/SnapshotView';

export default function AppScreen() {
  const { activeRequest, undo, redo } = useRequestStore();
  const activeTabId = useRequestStore(st => st.activeTabId);
  const activeResponse = useRequestStore(st => (st.activeTabId ? st.responsesByTab[st.activeTabId] : null));
  const isEnvTab = activeRequest?.tabType === 'environment';
  const isConnTab = activeRequest?.tabType === 'connection';
  const snapshotId = activeRequest?.tabType === 'snapshot' ? activeRequest.snapshotId : undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const [responseH, setResponseHState] = useState<number | null>(() => Number(localStorage.getItem('responseHeight')) || null);
  const setResponseH = (h: number | null) => {
    setResponseHState(h);
    if (h == null) localStorage.removeItem('responseHeight'); else localStorage.setItem('responseHeight', String(h));
  };
  // A stored height from a bigger window must not squeeze the request pane below its minimum.
  useEffect(() => {
    const root = rootRef.current;
    if (responseH == null || !root) return;
    const max = root.clientHeight - 40 /* tab bar */ - 10 - 220;
    if (max >= 120 && responseH > max) setResponseHState(max);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Below md the request and response panes are a segmented switch instead of a split.
  const [isMobile, setIsMobile] = useState(() => !!window.matchMedia?.('(max-width: 767px)').matches);
  const [mobileView, setMobileView] = useState<'request' | 'response'>('request');
  const lastTab = useRef(activeTabId);
  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 767px)');
    if (!mq) return;
    const f = () => setIsMobile(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  useEffect(() => { setMobileView('request'); }, [activeTabId]);
  // Phone: "Show in Tests" on a toast of the Response view goes to the request.
  useEffect(() => {
    const show = () => setMobileView('request');
    window.addEventListener('reveal-test', show);
    return () => window.removeEventListener('reveal-test', show);
  }, []);
  // Phone: Send shows the Response view at once (its Cancel and waiting counter are there).
  const sendingNow = useRequestStore(st => !!st.sendingTabs[st.activeTabId ?? '']);
  useEffect(() => { if (sendingNow && lastTab.current === activeTabId) setMobileView('response'); }, [sendingNow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (activeResponse && lastTab.current === activeTabId) setMobileView('response');
    lastTab.current = activeTabId;
  }, [activeResponse, activeTabId]);
  const showReq = !isMobile || mobileView === 'request';
  const showRes = !isMobile || mobileView === 'response';

  // Nothing to show yet: on desktop the response pane is one line and the request gets the height.
  const sending = useRequestStore(st => !!st.sendingTabs[st.activeTabId ?? '']);
  const hasSample = useSampleStore(st => !!(activeTabId && st.byTab[activeTabId]?.sample));
  const [savedOpenFor, setSavedOpenFor] = useState<string | null>(null);
  useEffect(() => { setSavedOpenFor(null); }, [activeTabId]);
  const emptyPane = !isMobile && !!activeRequest && !snapshotId && !activeResponse && !sending && !hasSample && savedOpenFor !== activeTabId;

  useEffect(() => {
    // Undo is the request's. While the user works in the sidebar (just dragged a row, types in its search) the key
    // must not change the open request behind their back.
    let inSidebar = false;
    const track = (e: Event) => { inSidebar = e.target instanceof Element && !!e.target.closest('#sidebar-nav'); };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (inSidebar) {
        // A field of the sidebar undoes its own text. Otherwise the browser would undo the last typing anywhere,
        // the URL field included.
        const inField = e.target instanceof Element && !!e.target.closest('#sidebar-nav')?.contains(e.target.closest('input, textarea, [contenteditable="true"]'));
        if (!inField && ['ctrl+z', 'ctrl+shift+z', 'ctrl+y'].some((k) => matchesShortcut(e, k))) e.preventDefault();
        return;
      }
      // Ignore if user is typing in a native input and holding Ctrl+Z (it handles text-level undo).
      // Wait, actually, standard inputs handle their own undo. But if we want Request-level undo,
      // maybe we should intercept it? Yes, we can just intercept if it bubbles.
      // Wait, if it bubbles from an input, we shouldn't prevent default if it's text.
      // Let's just allow it, but we can also trigger our undo. It's safer to only trigger if the target is NOT an input/textarea.
      // Actually, since all our params are inputs, we DO want Ctrl+Z to undo adding rows, changing auth types, etc.
      // matchesShortcut also matches by key code, so a non-Latin layout (Hebrew Z gives 'ז') works.
      if (matchesShortcut(e, 'ctrl+z')) {
        e.preventDefault();
        undo();
      }
      if (matchesShortcut(e, 'ctrl+shift+z') || matchesShortcut(e, 'ctrl+y')) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', track, true);
    window.addEventListener('focusin', track, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', track, true);
      window.removeEventListener('focusin', track, true);
    };
  }, [undo, redo]);

  // Drag the splitter: the response pane grows upwards; the request pane keeps its 220px minimum, the response its 120px.
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault(); // no text selection while dragging
    const root = rootRef.current; if (!root) return;
    const startY = e.clientY;
    const startH = e.currentTarget.nextElementSibling!.getBoundingClientRect().height;
    const max = root.clientHeight - root.firstElementChild!.getBoundingClientRect().height - 10 - 220;
    const grip = e.currentTarget;
    const pane = grip.nextElementSibling as HTMLElement;
    // Capture the pointer so a preview iframe can't swallow the move events, and resize the pane
    // directly (one write per frame) instead of re-rendering both Monaco editors on every event.
    grip.setPointerCapture(e.pointerId);
    let h = startH, frame = 0;
    const move = (ev: PointerEvent) => {
      h = Math.max(120, Math.min(max, startH + startY - ev.clientY));
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; pane.style.flex = `0 0 ${h}px`; });
    };
    const up = () => {
      cancelAnimationFrame(frame);
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
      setResponseH(h);
    };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
  };

  return (
    <div ref={rootRef} className="flex flex-col h-full md:min-h-[440px] bg-background min-w-0">
      <RequestTabBar />
      {isMobile && activeRequest && !isEnvTab && !isConnTab && (
        <div role="tablist" aria-label="Request or response" className="flex shrink-0 h-10 border-b border-border bg-surface">
          {(['request', 'response'] as const).map(v => (
            <button
              key={v}
              role="tab"
              type="button"
              data-testid={`mobile-view-${v}`}
              aria-selected={mobileView === v}
              onClick={() => setMobileView(v)}
              className={`flex-1 text-sm font-medium capitalize border-b-2 ${mobileView === v ? 'border-primary text-text' : 'border-transparent text-text-muted'}`}
            >
              <span className="inline-flex items-center gap-1.5">{v}{v === 'response' && sendingNow && <Loader2 data-testid="mobile-view-response-sending" className="w-3 h-3 animate-spin text-primary-strong dark:text-primary" aria-label="Sending" role="img" />}</span>
            </button>
          ))}
        </div>
      )}
      <div data-testid="reqpart" className={`flex-[1_1_0%] flex md:min-h-[220px] ${showReq ? '' : 'hidden'}`}>
        <div className="flex-1 flex flex-col min-w-0">
          {isEnvTab ? (
            activeRequest?.environmentId === 'profile-variables' ? <ProfileVariablesEditor /> : <EnvironmentTabEditor key={activeRequest?.tabId} />
          ) : isConnTab ? (
            <ConnectionEditor key={activeRequest?.tabId} />
          ) : snapshotId ? <SnapshotRequestPane key={snapshotId} snapshotId={snapshotId} /> : <RequestEditor />}
        </div>
      </div>
      {!isEnvTab && !isConnTab && (
        <>
          <div
            data-testid="splitter"
            role="separator"
            aria-orientation="horizontal"
            aria-valuemin={220}
            aria-label="Resize response panel"
            tabIndex={0}
            onPointerDown={startDrag}
            onDoubleClick={() => { setResponseH(null); const pane = rootRef.current?.querySelector<HTMLElement>('[data-testid="response-pane"]'); if (pane) pane.style.flex = ''; }}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              const h = e.currentTarget.nextElementSibling!.getBoundingClientRect().height;
              const root = rootRef.current!;
              const max = root.clientHeight - root.firstElementChild!.getBoundingClientRect().height - 10 - 220;
              setResponseH(Math.max(120, Math.min(max, h + (e.key === 'ArrowUp' ? 20 : -20))));
            }}
            className={`h-2.5 shrink-0 cursor-row-resize select-none touch-none max-md:hidden bg-surface border-y border-border flex items-center justify-center hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${activeRequest && !emptyPane ? '' : 'hidden'}`}>
            <div className="w-10 h-1 bg-text-muted/40 rounded-full" />
          </div>
          <div data-testid="response-pane" style={emptyPane ? { flex: '0 0 auto' } : responseH == null || isMobile ? undefined : { flex: `0 0 ${responseH}px` }} className={`flex-[1_1_0%] flex ${emptyPane ? 'min-h-10' : 'min-h-[120px]'} bg-background ${activeRequest ? '' : 'hidden'} ${showRes ? '' : 'hidden'}`}>
            {snapshotId ? <SnapshotResponsePane key={snapshotId} snapshotId={snapshotId} /> : (
              <div className="flex-1 min-w-0 min-h-0 flex flex-col">
                <ScriptBlockedNote tabId={activeTabId ?? undefined} />
                <div className="flex-1 min-h-0 flex"><ResponseViewer collapsed={emptyPane} onExpandSaved={() => setSavedOpenFor(activeTabId)} /></div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
