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

/** Puts `text` over `range` (offsets in the raw body), else over the selection / at the caret. Returns the line. */
export function insertInBody(text: string, range?: TextRange): number | null {
  const st = useRequestStore.getState();
  const body = st.activeRequest?.body;
  if (!body || body.mode !== 'raw') return null;
  const m = model();
  if (m) {
    const a = range ? m.getPositionAt(range.start) : editor.getSelection().getStartPosition();
    const b = range ? m.getPositionAt(range.end) : editor.getSelection().getEndPosition();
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
