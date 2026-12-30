/**
 * "Create a test from the response" (docs/plans/test-from-response-spec.md): the menu on a value, on the status and
 * in the empty Test results, and what adding does. The tests themselves are made in utils/testFromResponse.ts.
 * Nothing here reads the response until a menu opens (or the empty Test results shows).
 */
import { useEffect, useMemo, useRef } from 'react';
import { useContextMenu } from '../common/ContextMenuProvider';
import type { MenuItem } from '../common/Menu';
import { revealInTests } from '../request/ScriptEditor';
import { useRequestStore, type ResponseData } from '../../store/requestStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useToastStore } from '../../store/toastStore';
import { useCanEditCollection } from '../../utils/collectionAccess';
import { copyText } from '../../utils/clipboard';
import { jsPath, singlePath, isMultiPath } from '../../utils/jsonPath';
import { parseXmlDocument } from '../../utils/xmlPath';
import { DEFAULT_SHORTCUTS, matchesShortcut } from '../../utils/shortcuts';
import {
  addToScript, hasTest, jsonSpotAt, jsonTests, statusTests, wholeChoice, xmlSpotAt, xmlTests, xmlValueOf,
  type Choice, type Path, type WholeChoice,
} from '../../utils/testFromResponse';

const GROUP = 'add-test';

export interface AddTestSource {
  response: ResponseData | null;
  /** A saved response or a WSDL sample: only Copy and Find. */
  readOnly: 'saved' | 'sample' | null;
  /** The body as text is on screen (not too large, not a placeholder, not binary). */
  shown: boolean;
  /** What the body is by its type or first character. */
  looks: { json: boolean; xml: boolean };
  /** A filter narrows what is on screen: the JSON path, or an XPath. */
  filter: { json?: string; xpath?: boolean };
}

/** Where the menu hangs: under a button, or at a point over the body (`top`: the upper edge of the line). */
type At = HTMLElement | { x: number; y: number; top?: number };
/** The value a menu is about. */
interface Target { heading: string; tests: Choice[]; copy: string | null; from: number; to: number }

const readJson = (text: string): { data: unknown } | null => { try { return { data: JSON.parse(text) }; } catch { return null; } };

export function useAddTest(source: AddTestSource) {
  const { response, readOnly, shown, looks, filter } = source;
  const { showContextMenu } = useContextMenu();
  const request = useRequestStore((s) => s.activeRequest);
  const canEditCollection = useCanEditCollection(request?.collectionId);
  const canSave = !!request && (!request._id || (canEditCollection && !request.lostAccess));
  /** Nothing to test without an answer (could not send, cancelled). */
  const available = !!response && !!response.status && (!!readOnly || (!!request && (request.tabType ?? 'request') === 'request'));

  const editorRef = useRef<any>(null);
  const marks = useRef<any>(null);
  /** The user put the cursor on a value (the editor always has a cursor somewhere). */
  const chosen = useRef(false);

  /** 'json' or 'xml' when the whole body can be tested; null: the status only. */
  const whole = () => {
    if (!shown || !response?.body || response.isBase64) return null;
    if (looks.json) { const json = readJson(response.body); return json ? { kind: 'json' as const, data: json.data } : null; }
    const xml = looks.xml ? parseXmlDocument(response.body) : null;
    return xml ? { kind: 'xml' as const, xml } : null;
  };

  /** Why no single value can be picked while this filter is on. */
  const filterMessage = (kind: 'json' | 'xml' | undefined): string | null => {
    if (kind === 'xml') return filter.xpath ? 'Clear the filter to test one value.' : null;
    if (kind !== 'json' || !filter.json || singlePathOf(filter.json)) return null;
    return isMultiPath(filter.json) ? 'This filter shows a list of matches. Clear it to test one value.' : 'Clear the filter to test one value.';
  };

  const targetAt = (offset: number): Target | null => {
    const found = whole();
    const model = editorRef.current?.getModel();
    if (!found || !model || filterMessage(found.kind)) return null;
    const text: string = model.getValue();
    if (found.kind === 'json') {
      const view = readJson(text);
      const spot = view && jsonSpotAt(text, offset);
      if (!view || !spot) return null;
      const value = spot.path.reduce<any>((v, k) => v?.[k], view.data);
      const path: Path = [...(filter.json ? singlePathOf(filter.json)! : []), ...spot.path];
      return {
        heading: jsPath(path) || 'the whole response', tests: jsonTests(path, value), from: spot.from, to: spot.to,
        copy: value !== null && typeof value === 'object' ? null : typeof value === 'string' ? value : JSON.stringify(value),
      };
    }
    const spot = xmlSpotAt(text, offset);
    if (!spot) return null;
    const value = xmlValueOf(found.xml.doc, found.xml.namespaces, spot.index, spot.attr);
    return value && { heading: value.name, tests: xmlTests(value), copy: value.text, from: spot.from, to: spot.to };
  };

  /** What adding would use now: read again at the click, the script may have changed since the menu opened. */
  const script = () => useRequestStore.getState().activeRequest?.testScript ?? '';

  const add = (choice: Choice | WholeChoice) => {
    const store = useRequestStore.getState();
    const tabId = store.activeTabId;
    if (!tabId || !store.activeRequest) return;
    const before = script();
    const { old, two } = choice as WholeChoice;
    const after = addToScript(before, choice.code, old);
    store.updateActiveRequest({ testScript: after });
    const title = old ? 'Structure test replaced' : two ? '2 tests added' : 'Test added';
    const [type, heading, message] = canSave
      ? ['success' as const, title, `${choice.name}. ${two ? 'They run' : 'Runs'} on the next Send. Save keeps ${two ? 'them' : 'it'}.`]
      : ['info' as const, `${title} in this tab only`, `${choice.name}. You can view this request, not change it, so ${two ? 'the tests are' : 'the test is'} not saved.`];
    const tabNow = () => useRequestStore.getState().tabs.find((t) => t.tabId === tabId);
    useToastStore.getState().addToast(type, message, old
      ? { label: 'Undo', testId: 'toast-undo', run: () => {
          const now = useRequestStore.getState();
          if (tabNow()?.testScript !== after) { useToastStore.getState().addToast('info', 'Tests was changed since.', undefined, 'Not undone', GROUP); return; }
          if (now.activeTabId === tabId) now.updateActiveRequest({ testScript: before });
          else now.updateTab(tabId, { testScript: before });
        } }
      : { label: 'Show in Tests', testId: 'toast-show-test', run: () => {
          if (!tabNow()) return;
          if (useRequestStore.getState().activeTabId !== tabId) useRequestStore.getState().selectTab(tabId);
          revealInTests(choice.code);
        } },
      heading, GROUP);
  };

  const statusItem = (c: Choice): MenuItem => {
    const have = hasTest(script(), c.code);
    return { label: c.label, testId: `add-test-${c.id}`, disabled: have, kbd: have ? 'Added' : undefined, title: have ? 'This test is already in Tests' : c.name, onClick: () => add(c) };
  };
  const wholeItem = (c: WholeChoice, sub = c.sub): MenuItem => ({
    label: c.label, sub, testId: `add-test-${c.id}`, disabled: c.have, kbd: c.have ? 'Added' : undefined,
    title: c.old ? 'The test in Tests is replaced, with any change you made in it. Undo is offered.' : c.name, onClick: () => add(c),
  });
  const wholeFor = (data: unknown) => wholeChoice(script(), data, response!.status, response!.statusText);

  const mark = (from: number, to: number) => {
    const editor = editorRef.current, model = editor?.getModel();
    if (!model) return;
    const a = model.getPositionAt(from), b = model.getPositionAt(to);
    marks.current = editor.createDecorationsCollection([{
      range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column },
      options: { className: 'add-test-target' },
    }]);
  };
  const unmark = () => { marks.current?.clear(); marks.current = null; };

  /** `offset`: the place in the body the menu is about (none: the status, or nothing chosen). */
  const open = (at: At, offset: number | null, inBody: boolean) => {
    if (!available) return;
    // The last toast must not cover the choices.
    const toasts = useToastStore.getState();
    toasts.toasts.filter((t) => t.group === GROUP).forEach((t) => toasts.removeToast(t.id));
    unmark();
    const editor = editorRef.current;
    const selection = editor?.getSelection();
    const selected: string = selection && !selection.isEmpty() ? editor.getModel().getValueInRange(selection) : '';
    const found = readOnly ? null : whole();
    const target = offset === null || readOnly ? null : targetAt(offset);
    const items: MenuItem[] = [];
    const group = (add_: MenuItem[]) => add_.forEach((item, i) => items.push({ ...item, separator: i === 0 }));
    if (!readOnly) {
      group((target?.tests ?? []).map(statusItem));
      const status = statusTests(response!.status).slice(0, target ? 1 : 2).map(statusItem);
      const structure = found?.kind === 'json' ? wholeFor(found.data) : null;
      const onStatus = at instanceof HTMLElement && at.dataset.testid === 'response-status';
      const extra = structure ? [wholeItem(structure, target && !structure.have && !structure.old ? 'Whole response, never the values.' : structure.sub)] : [];
      // With no value chosen, the whole response comes first.
      group(target || onStatus ? [...status, ...extra] : [...extra, ...status]);
    }
    const copy = selected || target?.copy;
    const tail: MenuItem[] = [];
    if (copy != null && copy !== '' && (inBody || target)) {
      tail.push({ label: 'Copy value', testId: 'add-test-copy', onClick: () => void copyText(copy).then((ok) => { if (ok) useToastStore.getState().addToast('success', 'Value copied'); }) });
    }
    if (inBody) tail.push({ label: 'Find in response', testId: 'add-test-find', kbd: 'Ctrl+F', onClick: () => void editorRef.current?.getAction('actions.find')?.run() });
    group(tail);
    if (!items.length) return;
    const message = readOnly === 'saved' ? 'Saved response. Send the request to add tests.'
      : readOnly === 'sample' ? 'Sample response. Send the request to add tests.'
      : filterMessage(found?.kind) ?? (target ? null : found ? 'Click a value in the body to test that value.' : null);
    const heading = message ?? (target && <>Add a test for<code dir="ltr" className="block font-mono text-text [overflow-wrap:anywhere] whitespace-normal">{target.heading}</code></>);
    if (target) mark(target.from, target.to);
    const rest = { items, heading: heading || undefined, label: target ? `Add a test for ${target.heading}` : 'Add a test', testId: 'value-menu', keepClear: true, onClose: unmark };
    showContextMenu(at instanceof HTMLElement ? { ...rest, at, alignRight: false } : { ...rest, ...at });
  };

  /** A menu at a position of the editor (keyboard, or a right-click). */
  const openAtPosition = (position: any, point?: { x: number; y: number }) => {
    const editor = editorRef.current;
    editor.focus(); // where the menu gives the focus back to, so the arrows and Shift+F10 go on working
    const seen = editor.getScrolledVisiblePosition(position);
    const rect = editor.getDomNode().getBoundingClientRect();
    const top = rect.top + (seen?.top ?? 0), bottom = top + (seen?.height ?? 0);
    open(point ? { ...point, top: point.y - 10 } : { x: rect.left + (seen?.left ?? 0), y: bottom, top }, editor.getModel().getOffsetAt(position), true);
  };
  /** From a button: the value the cursor is on, if the user put it on one. */
  const openButton = (button: HTMLElement) => {
    const editor = editorRef.current;
    const position = chosen.current ? editor?.getPosition() : null;
    open(button, position ? editor.getModel().getOffsetAt(position) : null, false);
  };

  // The editor's listeners are set once; they call into the latest render.
  const latest = useRef({ openAtPosition });
  latest.current = { openAtPosition };
  const onEditorMount = (editor: any) => {
    editorRef.current = editor;
    chosen.current = false;
    editor.onDidDispose(() => { editorRef.current = null; marks.current = null; });
    editor.onDidChangeModelContent(() => { chosen.current = false; });
    editor.onDidChangeCursorPosition((e: any) => { if (e.source === 'keyboard' || e.source === 'mouse') chosen.current = true; });
    editor.onMouseDown((e: any) => { if (e.target.position) chosen.current = true; });
    editor.onContextMenu((e: any) => {
      const node = e.event.browserEvent.target as HTMLElement;
      // The find widget and its fields keep the browser's own menu.
      if (!e.target.position || node.closest?.('.find-widget, input')) return;
      e.event.preventDefault();
      e.event.stopPropagation();
      chosen.current = true;
      latest.current.openAtPosition(e.target.position, { x: e.event.browserEvent.clientX, y: e.event.browserEvent.clientY });
    });
    editor.onKeyDown((e: any) => {
      const key = e.browserEvent.key;
      if (key !== 'ContextMenu' && !(key === 'F10' && e.browserEvent.shiftKey)) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current.openAtPosition(editor.getPosition());
    });
  };

  const statusRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (readOnly === 'saved') return;
    const onKey = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, useSettingsStore.getState().settings.shortcuts?.addTest || DEFAULT_SHORTCUTS.addTest)) return;
      const chip = statusRef.current;
      // Nothing to open behind a dialog, or while the pane is not on screen (phone, request view).
      if (!available || document.querySelector('[data-modal-overlay]') || chip?.closest('.hidden')) return;
      e.preventDefault();
      const editor = editorRef.current;
      if (editor?.getPosition()) latest.current.openAtPosition(editor.getPosition());
      else if (chip) open(chip, null, false);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  });

  return { available, canTest: available && !readOnly, editorRef, statusRef, onEditorMount, openStatus: (at: At) => open(at, null, false), openButton, whole, wholeFor, add };
}

function singlePathOf(filter: string): Path | null {
  try { return singlePath(filter); } catch { return null; }
}

/** Test results before anything ran: what is missing, and the two tests that need no value. */
export function EmptyTests({ api, readOnly, response }: { api: ReturnType<typeof useAddTest>; readOnly: AddTestSource['readOnly']; response: ResponseData }) {
  const script = useRequestStore((s) => s.activeRequest?.testScript ?? '');
  // Read once per response: parsing a big body again on every keystroke in Tests would be felt.
  const found = useMemo(() => api.whole(), [response]); // eslint-disable-line react-hooks/exhaustive-deps
  const whole = useMemo(() => (!readOnly && found?.kind === 'json' ? api.wholeFor(found.data) : null), [found, script]); // eslint-disable-line react-hooks/exhaustive-deps
  const [status] = statusTests(response.status);
  const waiting = !!script.trim();
  const hint = readOnly === 'saved' ? 'Saved response. Send the request to add tests.'
    : readOnly === 'sample' ? 'Sample response. Send the request to add tests.'
    : waiting ? 'Send the request to run your tests.'
    : found?.kind === 'json' ? 'Check the whole response in one click, or right-click a value in the body.'
    : found?.kind === 'xml' ? 'Right-click a value in the response body, or start with the status.'
    : 'Start with the status.';
  const button = 'px-3 py-1.5 rounded-md border border-border text-sm text-text hover:bg-hover pointer-coarse:min-h-11 disabled:opacity-50 disabled:pointer-events-none';
  return (
    <div data-testid="tests-empty" className="flex flex-col items-center justify-center gap-2 text-center text-text-muted h-full py-6">
      <p className="text-sm font-semibold text-text">{waiting ? 'No results yet' : 'No tests yet'}</p>
      <p className="text-xs">{hint}</p>
      {!readOnly && (
        <div className="flex flex-wrap justify-center gap-2">
          {whole && <button type="button" data-testid="empty-add-schema" title={whole.sub} disabled={whole.have || !!whole.old} onClick={() => api.add(whole)} className={button}>Test the status and structure</button>}
          <button type="button" data-testid="empty-add-status" disabled={hasTest(script, status.code)} onClick={() => api.add(status)} className={button}>{status.label}</button>
        </div>
      )}
      {whole && <p className="text-xs">The structure is the fields and their types, never the values.</p>}
    </div>
  );
}
