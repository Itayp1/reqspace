/**
 * The raw body editor of the open request, for the things that write into it from outside (Insert file, a
 * window drop, "Use the variable"). Edits go through the editor, so Undo / Redo cover them.
 */
import { useRequestStore } from '../store/requestStore';

let editor: any = null;
export const setBodyEditor = (ed: any) => { editor = ed; };
/** The raw body editor, while it is open. */
export const bodyEditor = (): any => (model() ? editor : null);
const model = () => { const m = editor?.getModel?.(); return m && !m.isDisposed?.() ? m : null; };

export interface TextRange { start: number; end: number }
export const lineOf = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

/**
 * SOAP-INSERT-FILE: where an insert goes when there is no caret. XML never gets text after its root element: a SOAP
 * envelope takes it before its closing Body tag (any prefix), other XML before its root's closing tag; else the end.
 */
export function defaultInsertAt(raw: string): number {
  const body = [...raw.matchAll(/<\/(?:[\w.-]+:)?Body\s*>/g)].pop();
  if (body) return body.index!;
  const root = /<\/[\w.:-]+\s*>\s*$/.exec(raw);
  return root && raw.trimStart().startsWith('<') ? root.index : raw.length;
}

/** True when `at` is in the raw XML but outside its root element (before it, or after its closing tag). */
function outsideXmlRoot(raw: string, at: number): boolean {
  if (!raw.trimStart().startsWith('<')) return false;
  const first = /<(?![?!])[\w.:-]/.exec(raw);
  const last = /<\/[\w.:-]+\s*>\s*$/.exec(raw);
  if (!first || !last) return false;
  return at <= first.index || at >= last.index + last[0].trimEnd().length;
}

/** Puts `text` over `range` (offsets in the raw body), else over the selection / at the caret. Returns the line. */
export function insertInBody(text: string, range?: TextRange): number | null {
  const st = useRequestStore.getState();
  const body = st.activeRequest?.body;
  if (!body || body.mode !== 'raw') return null;
  const m = model();
  if (m) {
    let a = range ? m.getPositionAt(range.start) : editor.getSelection().getStartPosition();
    let b = range ? m.getPositionAt(range.end) : editor.getSelection().getEndPosition();
    if (!range && a.lineNumber === b.lineNumber && a.column === b.column) {
      // R5-SOAP-INSERT-CARET: a caret left outside the XML root (the default end / start) goes to the default place
      const raw = m.getValue();
      const o = m.getOffsetAt(a);
      // R6-SOAP-INSERT-CARET: so does a caret inside a tag name (`<soapenv:En|velope`): a token there breaks the tag
      if (outsideXmlRoot(raw, o) || (raw.trimStart().startsWith('<') && /<\/?[\w.:-]*$/.test(raw.slice(0, o)))) a = b = m.getPositionAt(defaultInsertAt(raw));
    }
    editor.pushUndoStop();
    editor.executeEdits('reqspace.insert', [{ range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column }, text, forceMoveMarkers: true }]);
    editor.pushUndoStop();
    return a.lineNumber;
  }
  const raw = body.raw || '';
  const at = range ? range.start : defaultInsertAt(raw);
  const r = range ?? { start: at, end: at };
  st.updateActiveRequest({ body: { ...body, raw: raw.slice(0, r.start) + text + raw.slice(r.end) } });
  return lineOf(raw, r.start);
}

/** Undoes the last body change (the editor's own undo when it is open). */
export function undoBody() {
  if (model()) editor.trigger('reqspace', 'undo', null); else useRequestStore.getState().undo();
}
