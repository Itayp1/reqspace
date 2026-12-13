import { listVariableNames, fileVariables, variableLookup } from './variables';
import { useSettingsStore } from '../store/settingsStore';
import { base64Size, sizeLabel } from './saveVariable';
import { maskJsonVariables, stripJsonComments, unquotedVariables } from './jsonComments';

const registered = new Set<string>();

/** A value that is plain text: not a number, true/false, null, an object, a list, or a string that already has its quotes. */
export function isTextValue(value: string): boolean {
  try { JSON.parse(value.trim()); return false; } catch { return true; }
}
const LANGS = ['json', 'plaintext', 'text', 'html', 'xml', 'javascript', 'graphql'];

/**
 * Adds `{{` variable completion (environment + dynamic names) and a right-click "Insert variable…" action to a Monaco editor.
 * `monaco` is passed in (typed loosely) so Monaco stays out of the entry bundle.
 */
export function setupVariableCompletion(editor: any, monaco: any) {
  for (const lang of LANGS) {
    if (registered.has(lang)) continue;
    registered.add(lang);
    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['{'],
      provideCompletionItems(model: any, pos: any) {
        const before = model.getLineContent(pos.lineNumber).slice(0, pos.column - 1);
        const m = before.match(/\{\{([^{}]*)$/);
        if (!m) return { suggestions: [] };
        // Replace what was typed after "{{", and a "}}" the editor auto-closed right after the cursor.
        const after = model.getLineContent(pos.lineNumber).slice(pos.column - 1);
        const closed = after.startsWith('}}') ? 2 : 0;
        const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: pos.column - m[1].length, endColumn: pos.column + closed };
        const { env, dynamic } = listVariableNames();
        // In JSON, a variable whose value is text goes in with quotes, unless it is already between quotes (a setting, on by default).
        const line = model.getLineContent(pos.lineNumber);
        const quoted = line[pos.column - m[1].length - 4] === '"' || line[pos.column - 1 + closed] === '"';
        const lookup = model.getLanguageId() === 'json' && !quoted && useSettingsStore.getState().settings.quoteTextVariables !== false ? variableLookup() : null;
        const whole = { ...range, startColumn: range.startColumn - 2 };
        // Environment and global variables first, then temporary files, then the dynamic ones ($guid...).
        let order = 0;
        const item = (name: string, detail: string) => {
          const sortText = String(order++).padStart(5, '0');
          const value = lookup?.(name);
          if (value !== undefined && isTextValue(value)) return { label: name, kind: monaco.languages.CompletionItemKind.Variable, detail, insertText: `"{{${name}}}"`, filterText: `{{${name}`, range: whole, sortText };
          return { label: name, kind: monaco.languages.CompletionItemKind.Variable, detail, insertText: `${name}}}`, filterText: name, range, sortText };
        };
        // A file variable says what it gives in a text body; the temporary files of the window are offered too.
        const files = fileVariables();
        const fileDetail = (n: string) => { const f = files.get(n)!; return `${sizeLabel(f.size)} · ${f.mode === 'asis' ? 'as is' : `${sizeLabel(base64Size(f.size))} as base64`} · ${f.temp ? 'Temporary · this window' : 'File'}`; };
        const temps = [...files.keys()].filter(n => files.get(n)!.temp);
        return { suggestions: [...env.map(n => item(n, files.has(n) ? fileDetail(n) : 'Environment')), ...temps.map(n => item(n, fileDetail(n))), ...dynamic.map(n => item(n, 'Dynamic'))] };
      },
    });
  }
  // A {{variable}} written without quotes (a number, true/false) is valid once sent: JSON errors on it are not shown.
  const markers = monaco.editor.onDidChangeMarkers((uris: any[]) => {
    const m = editor.getModel();
    if (!m || m.getLanguageId() !== 'json' || !uris.some((u) => u.toString() === m.uri.toString())) return;
    const text = m.getValue();
    const vars = unquotedVariables(text);
    const all = monaco.editor.getModelMarkers({ owner: 'json', resource: m.uri });
    if (!vars.length || !all.length) return;
    let keep: any[] = [];
    try { JSON.parse(stripJsonComments(maskJsonVariables(text))); } catch {
      keep = all.filter((k: any) => { const o = m.getOffsetAt({ lineNumber: k.startLineNumber, column: k.startColumn }); return !vars.some(([s, e]) => o >= s && o <= e); });
    }
    // Not inside the event: Monaco's marker emitter drops an event fired while it delivers one, so the squiggles would stay.
    if (keep.length !== all.length) queueMicrotask(() => { if (!m.isDisposed()) monaco.editor.setModelMarkers(m, 'json', keep); });
  });
  editor.onDidDispose(() => markers.dispose());
  editor.addAction({
    id: 'reqspace.addEnv',
    label: 'Insert variable…',
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 2,
    precondition: '!editorReadonly',
    run: (ed: any) => {
      const m0 = ed.getModel();
      const sel = ed.getSelection();
      const before = m0?.getValue() ?? '';
      const from = m0 && sel ? m0.getOffsetAt(sel.getStartPosition()) : 0;
      const picked = m0 && sel ? m0.getOffsetAt(sel.getEndPosition()) - from : 0;
      ed.trigger('keyboard', 'type', { text: '{{' });
      const typed = ed.getModel()?.getValue() ?? '';
      ed.trigger('addEnv', 'editor.action.triggerSuggest', {});
      // The list closed with nothing picked and nothing typed: the "{{" it was opened with goes away again.
      const suggest = ed.getContribution?.('editor.contrib.suggestController')?.model;
      const sub = suggest?.onDidCancel?.((e: any) => {
        if (e?.retrigger) return;
        sub.dispose();
        setTimeout(() => {
          const m = ed.getModel();
          if (!m || m.isDisposed?.() || m.getValue() !== typed) return;
          const a = m.getPositionAt(from), b = m.getPositionAt(from + typed.length - before.length + picked);
          ed.executeEdits('reqspace.addEnv', [{ range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column }, text: before.slice(from, from + picked) }]);
        }, 0);
      });
    },
  });
}
