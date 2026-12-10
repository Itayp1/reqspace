// An editor registers itself here so a validation run can underline issues and jump to a line.
// Two bridges: the request body editor (owner "wsdl-validate") and the response body viewer ("wsdl-validate-response").
import type { ValidationIssue } from './soap';

function createEditorBridge(owner: string) {
  let ed: any = null;
  let mon: any = null;
  let tabOfEditor = '';
  let flash: string[] = [];
  return {
    register(editor: any, monaco: any) { ed = editor; mon = monaco; flash = []; },
    setTab(tabId: string) { tabOfEditor = tabId; },
    tab() { return tabOfEditor; },
    clear() {
      const model = ed?.getModel?.();
      if (model && mon) mon.editor.setModelMarkers(model, owner, []);
    },
    /** Underlines the issues that have a line. */
    apply(issues: ValidationIssue[]) {
      const model = ed?.getModel?.();
      if (!model || !mon) return;
      const markers = issues.filter((i) => i.line && i.line <= model.getLineCount() && i.severity !== 'info').map((i) => {
        const text: string = model.getLineContent(i.line!);
        let start = text.search(/\S/) + 1 || 1;
        let end = text.length + 1;
        if (i.column && i.token) {
          start = i.code === 'unresolved-variable' ? i.column : i.column + 1;
          end = start + i.token.length;
        } else if (i.column) { start = i.column; end = Math.max(end, start + 1); }
        return {
          severity: i.severity === 'error' ? mon.MarkerSeverity.Error : mon.MarkerSeverity.Warning,
          message: i.message, startLineNumber: i.line!, endLineNumber: i.line!, startColumn: start, endColumn: Math.max(end, start + 1), source: 'WSDL',
        };
      });
      mon.editor.setModelMarkers(model, owner, markers);
    },
    /** Moves the cursor to the line and highlights it for 1.2 s. */
    reveal(line: number, column = 1) {
      if (!ed || !mon) return;
      ed.revealLineInCenter(line);
      ed.setPosition({ lineNumber: line, column });
      ed.focus();
      flash = ed.deltaDecorations(flash, [{ range: new mon.Range(line, 1, line, 1), options: { isWholeLine: true, className: 'wsdl-validate-flash' } }]);
      setTimeout(() => { if (ed) flash = ed.deltaDecorations(flash, []); }, 1200);
    },
  };
}

const body = createEditorBridge('wsdl-validate');
export const responseEditor = createEditorBridge('wsdl-validate-response');

export const registerBodyEditor = body.register;
export const setEditorTab = body.setTab;
export const editorTab = body.tab;
export const clearMarkers = body.clear;
export const applyMarkers = body.apply;
export const revealLine = body.reveal;
