import { copyText } from '../../utils/clipboard';
import { CopyButton } from './CopyButton';
import React, { useId, useState, useRef, useLayoutEffect, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useAuthStore } from '../../store/authStore';
import { VariablePopover, useFloating } from './VariablePopover';
import { DYNAMIC_VARS, resolveAllVariables, resolveWithSource, type VarScope } from '../../utils/variables';
import { useRequestStore } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import { Menu } from './Menu';

interface VariableInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: string;
  onChange: (val: string) => void;
  onEnter?: () => void;
  // Single line while idle; while focused, wraps into a two-line box so long values are fully visible.
  multilineOnFocus?: boolean;
  /** Monospace text (URL fields) so {{vars}}, ports and paths line up. */
  mono?: boolean;
  style?: React.CSSProperties;
  /** Address fields: undefined {{variables}} in red with a wavy underline (other fields keep the amber dashes). */
  strongUndefined?: boolean;
  /** Address fields: the part the address check found wrong (host, port, scheme), underlined in the text. */
  badPart?: string;
}

/**
 * Is the mouse button down? A tap sends mousedown, mouseup and click to whatever is under the finger at each step, so
 * a field that shrinks on blur must wait: the button below it would move away and get no click (UX-F-x).
 */
const RELEASES = ['mouseup', 'dragend', 'contextmenu', 'pointercancel'];
let pressed = false;
if (typeof document !== 'undefined') {
  document.addEventListener('mousedown', () => { pressed = true; }, true);
  for (const type of RELEASES) document.addEventListener(type, () => { pressed = false; }, true);
  // Released outside the window: no mouseup comes. A lost window, or a move with no button down, says it is over.
  window.addEventListener('blur', () => { pressed = false; });
  document.addEventListener('mousemove', (e) => { if (!e.buttons) pressed = false; }, true);
}
/** Runs `then` once the current press and its click are over; at once when nothing is pressed. */
function afterPress(then: () => void) {
  if (!pressed) return then();
  const done = () => { RELEASES.forEach((t) => document.removeEventListener(t, done)); setTimeout(then, 0); };
  RELEASES.forEach((t) => document.addEventListener(t, done));
}

export const VariableInput: React.FC<VariableInputProps> = ({ value, onChange, onEnter, multilineOnFocus, mono, className, style, strongUndefined, badPart, onBlur, ...props }) => {
  const { environments, activeEnvironmentId, globalEnvironment, userProfileVariables } = useEnvironmentStore();
  const canWrite = ['editor', 'owner'].includes(useAuthStore(s => s.activeWorkspace?.myRole) || '');
  const [popoverVar, setPopoverVar] = useState<string | null>(null);
  const [popoverAt, setPopoverAt] = useState<DOMRect | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [varFilter, setVarFilter] = useState('');
  const [cursorPos, setCursorPos] = useState<number>(0);
  const [focused, setFocused] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<any>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useLayoutEffect(() => {
    if (!multilineOnFocus || !inputRef.current || !measureRef.current) return;
    const cs = getComputedStyle(inputRef.current);
    const avail = inputRef.current.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0');
    setOverflowing(measureRef.current.offsetWidth > avail);
  }, [value, multilineOnFocus, focused]);

  // The visible text is the overlay; the real <input> text is transparent. When a
  // long value scrolls inside the input, the overlay has to follow or it looks stuck.
  const syncScroll = () => {
    if (inputRef.current && overlayRef.current) {
      overlayRef.current.scrollLeft = inputRef.current.scrollLeft;
      overlayRef.current.scrollTop = inputRef.current.scrollTop;
    }
  };
  const syncScrollSoon = () => requestAnimationFrame(syncScroll);

  const activeEnv = environments.find(e => e._id === activeEnvironmentId);
  const activeCollectionId = useRequestStore(s => s.activeRequest?.collectionId);
  const activeCollection = useCollectionStore(s => s.collections.find(c => c._id === activeCollectionId));
  const allVars = [
    ...(globalEnvironment?.variables || []),
    ...(activeEnv?.variables || []),
    ...userProfileVariables.map(v => ({ ...v, currentValue: String(v.value ?? v.currentValue ?? '') })),
    // The active request's collection variables resolve on Send, so they are not "undefined" here either.
    ...((activeCollection as any)?.variables ?? []).map((v: any) => ({ ...v, currentValue: String(v.value ?? '') })),
  ].filter(v => v.enabled);

  // Right-click on a {{variable}} opens its source/edit popover; elsewhere the Insert-variable menu opens.
  const handleContextMenu = (e: React.MouseEvent<any>) => {
    const pos = e.currentTarget.selectionStart ?? 0;
    const hit = Array.from(value.matchAll(/\{\{([^{}]+)\}\}/g)).find(m => pos >= m.index! && pos <= m.index! + m[0].length);
    const name = hit?.[1].trim();
    e.preventDefault();
    if (!name || name.startsWith('$')) setMenu({ x: e.clientX, y: e.clientY });
    else {
      // The popover opens at the click point, below the field.
      const box = e.currentTarget.getBoundingClientRect();
      setPopoverAt(new DOMRect(e.clientX, box.top, 0, box.height));
      setPopoverVar(name);
    }
  };

  // Hover tooltip: the real input covers the overlay, so hit-test the highlighted spans by pointer position.
  const [hoverVar, setHoverVar] = useState<string | null>(null);
  const hoverName = useRef<string | null>(null);
  const hoverTimer = useRef<number>(0);
  const hideHover = () => { clearTimeout(hoverTimer.current); hoverName.current = null; setHoverVar(null); };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const handleMouseMove = (e: React.MouseEvent<any>) => {
    let name: string | null = null;
    let at: DOMRect | null = null;
    overlayRef.current?.querySelectorAll<HTMLElement>('[data-var]').forEach((el) => {
      for (const r of Array.from(el.getClientRects())) {
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { name = el.dataset.var!; at = r; }
      }
    });
    if (name === hoverName.current) return;
    hideHover();
    if (!name) return;
    hoverName.current = name;
    hoverTimer.current = window.setTimeout(() => { setHoverAt(at); setHoverVar(name); }, 300);
  };
  const hoverColId = activeCollectionId;
  const hoverHits = hoverVar && !hoverVar.startsWith('$') ? resolveWithSource(hoverVar, hoverColId) : [];
  // The fully resolved value (nested {{variables}}, secrets inside it stay {{name}}), shown only when it differs
  // from the raw value, plus warnings: a cycle or too-deep nesting, and nested names no scope defines.
  let hoverResolved: string | null = null;
  const hoverWarnings: string[] = [];
  if (hoverVar && hoverHits[0] && !hoverHits[0].secret) {
    const isSecret = (n: string) => !!resolveWithSource(n, hoverColId)[0]?.secret;
    const token = `{{${hoverVar}}}`;
    const r = resolveAllVariables(token, hoverColId, undefined, undefined, { keep: isSecret, onWarn: (m) => hoverWarnings.push(m) });
    if (r !== hoverHits[0].value && r !== token) hoverResolved = r;
    for (const m of r.matchAll(/\{\{([^{}]+)\}\}/g)) {
      const n = m[1].trim();
      if (!n.startsWith('$') && resolveWithSource(n, hoverColId).length === 0) hoverWarnings.push(`${n} is not defined in any scope`);
    }
  }
  const hoverWarningList = Array.from(new Set(hoverWarnings));
  // The tooltip is portalled to <body> with position: fixed, placed from the token's box: below it, or above it when
  // there is no room below, and always kept inside the viewport (a pane's overflow or a later sibling cannot hide it).
  const [hoverAt, setHoverAt] = useState<DOMRect | null>(null);
  const tip = useFloating(hoverVar ? hoverAt : null, [hoverVar]);
  const hoverEnvName = activeEnv?.name || 'environment';
  const scopeLabel = (s: VarScope) => (s === 'environment' ? `Environment ${hoverEnvName}` : s === 'profile' ? 'Personal' : s === 'collection' ? 'Collection' : 'Global');

  // Parse text to highlight {{var}}
  const renderHighlighted = () => {
    const parts = value.split(/(\{\{[^{}]+\}\})/g);
    return parts.map((part, i) => {
      if (part.startsWith('{{') && part.endsWith('}}')) {
        const varName = part.slice(2, -2);
        const exists = allVars.some(v => v.key === varName) || DYNAMIC_VARS.includes(varName);
        return (
          <span key={i} data-var={varName} {...(!exists && strongUndefined ? { 'data-testid': 'url-undefined-var' } : {})}
            className={exists ? "text-primary-strong dark:text-primary" : strongUndefined ? "text-danger underline decoration-wavy decoration-danger underline-offset-2" : "text-warning underline decoration-dashed decoration-1 underline-offset-2"}>
            {part}
          </span>
        );
      }
      const at = badPart ? part.toLowerCase().indexOf(badPart.toLowerCase()) : -1;
      if (at >= 0) {
        return (
          <span key={i} className="text-text">
            {part.slice(0, at)}
            <span data-testid="url-bad-part" className="underline decoration-wavy decoration-danger underline-offset-4">{part.slice(at, at + badPart!.length)}</span>
            {part.slice(at + badPart!.length)}
          </span>
        );
      }
      return <span key={i} className="text-text">{part}</span>;
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<any>) => {
    if (showSuggestions && filteredVars.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = filteredVars.length;
        setSelectedIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        insertVariable(filteredVars[Math.min(selectedIdx, filteredVars.length - 1)]);
        return;
      }
    }
    if (e.key === 'Escape') {
      setShowSuggestions(false);
      return;
    }
    if (e.key === 'Enter') {
      // A global shortcut (Ctrl+Enter = Send) already handled and cancelled this key.
      const handledElsewhere = e.defaultPrevented;
      if (multilineOnFocus) e.preventDefault();
      if (showSuggestions) {
        e.preventDefault();
      } else if (onEnter && !handledElsewhere) {
        onEnter();
      }
    }
    if (props.onKeyDown) props.onKeyDown(e);
  };

  const handleChange = (e: React.ChangeEvent<any>) => {
    const val = multilineOnFocus ? e.target.value.replace(/[\r\n]+/g, '') : e.target.value;
    onChange(val);
    syncScrollSoon();

    const cursor = e.target.selectionStart || 0;
    setCursorPos(cursor);
    const beforeCursor = val.slice(0, cursor);
    const match = beforeCursor.match(/\{\{([^{}]*)$/);
    if (match) {
      setShowSuggestions(true);
      setVarFilter(match[1]);
      setSelectedIdx(0);
    } else {
      setShowSuggestions(false);
    }
  };

  const insertVariable = (varKey: string) => {
    if (!inputRef.current) return;
    const val = value;
    const match = val.slice(0, cursorPos).match(/\{\{([^{}]*)$/);
    if (match) {
      const start = cursorPos - match[0].length;
      const newVal = val.slice(0, start) + `{{${varKey}}}` + val.slice(cursorPos);
      onChange(newVal);
      setShowSuggestions(false);
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          const newCursor = start + varKey.length + 4;
          inputRef.current.setSelectionRange(newCursor, newCursor);
        }
      }, 0);
    }
  };

  const filteredVars = Array.from(new Set([...allVars.map(v => v.key), ...DYNAMIC_VARS]))
    .filter(k => k.toLowerCase().includes(varFilter.toLowerCase()));

  // Right-click > "Insert <name>": insert {{name}} at the caret (or over the selection).
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const addEnv = (name: string) => {
    const el = inputRef.current;
    const s = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? s;
    onChange(value.slice(0, s) + `{{${name}}}` + value.slice(end));
    setTimeout(() => { el?.focus(); const c = s + name.length + 4; el?.setSelectionRange(c, c); }, 0);
  };

  // Right-click edit actions. Without a selection, Cut and Copy take the whole value.
  const replaceRange = (text: string, s: number, end: number) => {
    const el = inputRef.current;
    onChange(value.slice(0, s) + text + value.slice(end));
    setTimeout(() => { el?.focus(); const c = s + text.length; el?.setSelectionRange(c, c); }, 0);
  };
  const range = () => {
    const el = inputRef.current;
    const s = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? s;
    return s === end ? [0, value.length] : [s, end];
  };
  const pasteClipboard = async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { return; }
    if (!text) return;
    const el = inputRef.current;
    const s = el?.selectionStart ?? value.length;
    replaceRange(text, s, el?.selectionEnd ?? s);
  };
  const copySelection = async (cut: boolean) => {
    const [s, end] = range();
    if (!(await copyText(value.slice(s, end)))) return;
    if (cut) replaceRange('', s, end);
  };
  const editItems = [
    { label: 'Paste', onClick: pasteClipboard },
    { label: 'Cut', onClick: () => copySelection(true) },
    { label: 'Copy', onClick: () => copySelection(false) },
    { label: 'Select all', onClick: () => setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 0) },
    { label: 'Clear', onClick: () => replaceRange('', 0, value.length) },
  ];

  // Determine if caret is inside a variable to show its value
  let activeVarVal = null;
  let activeVarName = null;
  let activeVarSecret = false;
  const beforeCursor = value.slice(0, cursorPos);
  const afterCursor = value.slice(cursorPos);
  const openMatch = beforeCursor.match(/\{\{([^{}]*)$/);
  const closeMatch = afterCursor.match(/^([^{}]*)\}\}/);
  if (openMatch && closeMatch && !showSuggestions) {
    const varName = openMatch[1] + closeMatch[1];
    const winner = resolveWithSource(varName, activeCollectionId)[0];
    if (winner) {
      activeVarName = varName;
      activeVarVal = winner.value;
      activeVarSecret = !!winner.secret;
    }
  }

  const unresolvedNames = Array.from(value.matchAll(/\{\{([^{}]+)\}\}/g), (m) => m[1])
    .filter((n) => !allVars.some((v) => v.key === n) && !DYNAMIC_VARS.includes(n));
  const wrapped = !!multilineOnFocus && focused && overflowing;
  const listId = useId();
  const listOpen = showSuggestions && filteredVars.length > 0;
  const activeOption = Math.min(selectedIdx, filteredVars.length - 1);
  // type="password": the dots are the input's own; the highlighted copy of the text must not be drawn over them.
  const masked = props.type === 'password';
  const Field: any = multilineOnFocus ? 'textarea' : 'input';

  return (
    <div className={`relative flex items-center ${className || ''}`} style={{ ...style, padding: undefined, paddingLeft: undefined, paddingRight: undefined, paddingTop: undefined, paddingBottom: undefined }}>
      <div 
        ref={overlayRef}
        className={`absolute inset-0 px-4 py-2 pointer-events-none ${mono ? 'font-mono' : 'font-sans'} text-sm overflow-hidden ${multilineOnFocus ? 'leading-5' : ''} ${wrapped ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}`}
        style={{ padding: style?.padding, paddingLeft: style?.paddingLeft, paddingRight: style?.paddingRight, paddingTop: style?.paddingTop, paddingBottom: style?.paddingBottom }}
      >
        {!masked && renderHighlighted()}
      </div>
      
      {multilineOnFocus && (
        <span ref={measureRef} aria-hidden className={`absolute invisible whitespace-pre text-sm ${mono ? 'font-mono' : 'font-sans'} pointer-events-none`}>{value}</span>
      )}

      <Field
        ref={inputRef}
        title={unresolvedNames.length ? `Undefined variable: ${unresolvedNames.join(', ')}. Select an environment or define it.` : undefined}
        {...(multilineOnFocus ? { rows: wrapped ? 2 : 1, wrap: wrapped ? 'soft' : 'off' } : { type: 'text' })}
        value={value}
        // Only while the list shows: the field stays a plain textbox otherwise.
        {...(listOpen ? { 'aria-autocomplete': 'list' as const, 'aria-expanded': true, 'aria-controls': listId, 'aria-activedescendant': `${listId}-${activeOption}` } : {})}
        onChange={(e: React.ChangeEvent<any>) => { hideHover(); handleChange(e); }}
        onMouseMove={handleMouseMove}
        onMouseLeave={hideHover}
        onKeyDown={handleKeyDown}
        onClick={(e: React.SyntheticEvent<any>) => { setCursorPos(e.currentTarget.selectionStart || 0); syncScrollSoon(); }}
        onKeyUp={(e: React.SyntheticEvent<any>) => { setCursorPos(e.currentTarget.selectionStart || 0); syncScrollSoon(); }}
        onContextMenu={handleContextMenu}
        onScroll={syncScroll}
        onSelect={syncScrollSoon}
        onFocus={() => { setFocused(true); syncScrollSoon(); }}
        onBlur={(e: React.FocusEvent<any>) => {
          // Only a field that changes height waits; one that was focused again meanwhile stays open.
          if (multilineOnFocus) afterPress(() => { if (document.activeElement !== inputRef.current) { setFocused(false); syncScrollSoon(); } });
          else setFocused(false);
          syncScrollSoon(); onBlur?.(e);
        }}
        className={`relative z-10 bg-transparent ${masked ? 'text-text' : 'text-transparent'} caret-text outline-none w-full px-4 py-2 text-sm ${mono ? 'font-mono' : 'font-sans'} placeholder-text-muted focus:placeholder-transparent ${multilineOnFocus ? 'resize-none leading-5 block' : ''} ${wrapped ? 'break-all' : ''}`}
        {...props}
        style={{ ...style }}
      />

      {popoverVar && <VariablePopover name={popoverVar} canWrite={canWrite} anchor={popoverAt} onClose={() => setPopoverVar(null)} />}

      {hoverVar && !popoverVar && !menu && createPortal(
        <div ref={tip.ref} role="tooltip" data-testid="variable-hover" style={tip.style}
          className="z-[9999] pointer-events-none bg-background text-text border border-border rounded-lg shadow-2xl px-3 py-2 text-xs flex flex-col gap-1">
          <div className="font-mono font-semibold break-all">{hoverVar}</div>
          {hoverVar.startsWith('$') ? (
            <div data-testid="variable-hover-source" className="text-text-muted">Dynamic value</div>
          ) : hoverHits.length === 0 ? (
            <div data-testid="variable-hover-source" className="text-text-muted">Not defined in any scope</div>
          ) : (
            <>
              <div data-testid="variable-hover-value" className="font-mono break-all line-clamp-3">{hoverHits[0].secret ? '••••' : (hoverHits[0].value || '(empty)')}</div>
              {hoverResolved !== null && (
                <div className="font-mono break-all line-clamp-3"><span className="text-text-muted">Resolves to </span><span data-testid="variable-hover-resolved">{hoverResolved}</span></div>
              )}
              {hoverWarningList.map((w) => <div key={w} data-testid="variable-hover-warning" className="text-warning break-all">{w}</div>)}
              <div data-testid="variable-hover-source" className="text-text-muted">
                Source: <b>{scopeLabel(hoverHits[0].scope)}</b>
                {hoverHits.length > 1 && ` · overrides ${hoverHits.slice(1).map(h => scopeLabel(h.scope)).join(', ')}`}
              </div>
            </>
          )}
        </div>,
        document.body,
      )}

      {activeVarVal !== null && activeVarName !== null && !popoverVar && (
        <div className="absolute left-0 bottom-full mb-1 z-50 bg-background text-text border border-border rounded-lg shadow-2xl px-3 py-2 text-xs font-mono max-w-sm break-all flex flex-col gap-1">
          <div className="text-2xs uppercase font-semibold text-text-muted">Value of {activeVarName}</div>
          {/* Masked like the hover tooltip; Copy still gives the value. */}
          <div className="text-text">{activeVarSecret ? '••••' : activeVarVal}</div>
          <CopyButton
            text={activeVarVal}
            label="Copy to clipboard"
            className="text-2xs text-primary-strong dark:text-primary hover:underline self-start mt-1 cursor-pointer"
          />
        </div>
      )}

      {menu && (
        <Menu
          at={menu}
          label="Edit and insert variable"
          separatorTestId="context-menu-separator"
          onClose={() => setMenu(null)}
          items={[...editItems, ...[...Array.from(new Set(allVars.map(v => v.key))), ...DYNAMIC_VARS].map((k, i) => ({ label: `Insert ${k}`, onClick: () => addEnv(k), separator: i === 0 }))].map((i) => ({ testId: 'context-menu-item', ...i }))}
        />
      )}

      {listOpen && (
        <div id={listId} role="listbox" aria-label="Variable suggestions" className="absolute left-0 top-full mt-1 z-50 bg-background border border-border rounded-lg shadow-2xl w-64 max-h-52 overflow-y-auto py-1 text-xs select-none font-sans">
          <div role="presentation" className="px-2.5 py-1 text-2xs uppercase font-semibold text-text-muted bg-surface">
            Variables
          </div>
          {filteredVars.map((v, idx) => (
            <div
              key={v}
              id={`${listId}-${idx}`}
              role="option"
              aria-selected={idx === activeOption}
              onMouseDown={(e) => { e.preventDefault(); insertVariable(v); }}
              className={`${idx === selectedIdx ? 'bg-surface ' : ''}px-3 py-1.5 hover:bg-surface cursor-pointer flex items-center justify-between text-primary-strong dark:text-primary font-mono`}
            >
              <span>{`{{${v}}}`}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
