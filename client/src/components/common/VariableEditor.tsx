import { useEffect, useRef, useState } from 'react';
import type { EditorProps } from '@monaco-editor/react';
import Editor from './LazyEditor';
import { VariablePopover } from './VariablePopover';
import { VariableTooltip } from './VariableTooltip';
import { useAuthStore } from '../../store/authStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useFileStore } from '../../store/fileStore';
import { useRequestStore } from '../../store/requestStore';
import { DYNAMIC_VARS, fileVariables, resolveWithSource } from '../../utils/variables';
import { tokenAt, variableTokens, type VariableToken } from '../../utils/variableTokens';

type Shown = { name: string; at: DOMRect } | null;

/** The app's Monaco editor with live {{variables}}: highlighted, value on hover, `Edit value…` on right-click. */
export default function VariableEditor({ onMount, ...props }: EditorProps & { placeholder?: string }) {
  const [mounted, setMounted] = useState<{ ed: any; monaco: any } | null>(null);
  return (
    <>
      <Editor {...props} onMount={(ed, monaco) => { setMounted({ ed, monaco }); onMount?.(ed, monaco); }} />
      {mounted && <EditorVariables {...mounted} />}
    </>
  );
}

function EditorVariables({ ed, monaco }: { ed: any; monaco: any }) {
  const canWrite = useAuthStore((s) => ['editor', 'owner'].includes(s.activeWorkspace?.myRole || ''));
  const collectionId = useRequestStore((s) => s.activeRequest?.collectionId);
  const environments = useEnvironmentStore((s) => s.environments);
  const activeEnvironmentId = useEnvironmentStore((s) => s.activeEnvironmentId);
  const globals = useEnvironmentStore((s) => s.globalEnvironment);
  const personal = useEnvironmentStore((s) => s.userProfileVariables);
  const collections = useCollectionStore((s) => s.collections);
  const temp = useFileStore((s) => s.temp);
  const [hover, setHover] = useState<Shown>(null);
  const [edit, setEdit] = useState<Shown>(null);
  const refresh = useRef(() => {});

  useEffect(() => {
    const marks = ed.createDecorationsCollection();
    // Which of the two menu entries fits the token in question: 'edit', 'set' (not defined anywhere) or none.
    const entry = ed.createContextKey('reqspaceVariable', '');
    let tokens: VariableToken[] = [];
    let picked: VariableToken | undefined; // the token last clicked, or the one at the caret
    let hovered: VariableToken | undefined;
    let hoverTimer = 0, paintTimer = 0;

    const kind = (name: string): 'dynamic' | 'file' | 'edit' | 'set' => {
      if (name.startsWith('$')) return DYNAMIC_VARS.includes(name) ? 'dynamic' : 'set';
      const { collectionId: col } = useRequestStore.getState().activeRequest ?? {};
      return fileVariables(col).has(name) ? 'file' : resolveWithSource(name, col).length ? 'edit' : 'set';
    };
    const pick = (t: VariableToken | undefined) => {
      picked = t;
      const k = t && !t.name.startsWith('$') ? kind(t.name) : '';
      entry.set(k === 'edit' || k === 'set' ? k : '');
    };
    const at = (pos: any) => (pos && ed.getModel() ? tokenAt(tokens, ed.getModel().getOffsetAt(pos)) : undefined);
    const rangeOf = (t: VariableToken) => { const m = ed.getModel(); return monaco.Range.fromPositions(m.getPositionAt(t.start), m.getPositionAt(t.end)); };
    /** The token's place on screen; a token that wraps to another line is placed at `x`. */
    const boxOf = (t: VariableToken, pos?: any, x?: number): DOMRect => {
      const r = rangeOf(t), dom = ed.getDomNode().getBoundingClientRect();
      const a = ed.getScrolledVisiblePosition(r.getStartPosition());
      const p = pos ? ed.getScrolledVisiblePosition(pos) : a;
      const left = p && a && p.top !== a.top && x !== undefined ? x : dom.left + (a?.left ?? 0);
      return new DOMRect(left, dom.top + (p?.top ?? 0), 0, p?.height ?? 18);
    };
    const hideHover = () => { clearTimeout(hoverTimer); hovered = undefined; setHover(null); };

    const paint = () => {
      const model = ed.getModel();
      if (!model) return;
      tokens = variableTokens(model.getValue(monaco.editor.EndOfLinePreference.TextDefined));
      const kinds = new Map<string, boolean>();
      const known = (n: string) => { if (!kinds.has(n)) kinds.set(n, kind(n) !== 'set'); return kinds.get(n)!; };
      marks.set(tokens.map((t) => ({
        range: rangeOf(t),
        options: {
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          ...(known(t.name) ? { className: 'var-token-bg', inlineClassName: 'var-token' } : { inlineClassName: 'var-token-undefined' }),
        },
      })));
      pick(at(ed.getPosition()));
    };
    refresh.current = paint;

    const edit = () => { if (picked) { hideHover(); ed.focus(); setEdit({ name: picked.name, at: boxOf(picked) }); } };
    const subs = [
      // Typing: the marks already move with the text; a new or changed token is coloured once it pauses.
      ed.onDidChangeModelContent(() => { hideHover(); clearTimeout(paintTimer); paintTimer = window.setTimeout(paint, 80); }),
      ed.onDidChangeModel(paint),
      ed.onDidScrollChange(hideHover),
      // A right-click inside a selection leaves the caret where it was, so the clicked token is taken from the mouse.
      ed.onMouseDown((e: any) => { hideHover(); pick(at(e.target.position)); }),
      ed.onDidChangeCursorPosition((e: any) => pick(at(e.position))),
      ed.onMouseLeave(hideHover),
      ed.onMouseMove((e: any) => {
        const t = e.target.type === monaco.editor.MouseTargetType.CONTENT_TEXT && !e.event.browserEvent.buttons ? at(e.target.position) : undefined;
        if (t?.start === hovered?.start && t?.name === hovered?.name) return;
        hideHover();
        if (!t) return;
        hovered = t;
        const pos = e.target.position, x = e.event.browserEvent.clientX;
        hoverTimer = window.setTimeout(() => setHover({ name: t.name, at: boxOf(t, pos, x) }), 300);
      }),
      // Not `!editorReadonly`: a value can be changed where the text cannot.
      ed.addAction({ id: 'reqspace.editVariable', label: 'Edit value…', contextMenuGroupId: 'navigation', contextMenuOrder: 0, precondition: "reqspaceVariable == 'edit'", run: edit }),
      ed.addAction({ id: 'reqspace.setVariable', label: 'Set value…', contextMenuGroupId: 'navigation', contextMenuOrder: 0, precondition: "reqspaceVariable == 'set'", run: edit }),
    ];
    paint();
    return () => { clearTimeout(hoverTimer); clearTimeout(paintTimer); subs.forEach((s) => s.dispose()); marks.clear(); refresh.current = () => {}; };
  }, [ed, monaco]);

  useEffect(() => { refresh.current(); }, [collectionId, environments, activeEnvironmentId, globals, personal, collections, temp]);

  return (
    <>
      {hover && !edit && <VariableTooltip name={hover.name} anchor={hover.at} />}
      {edit && <VariablePopover key={edit.name} name={edit.name} canWrite={canWrite} anchor={edit.at} onClose={() => setEdit(null)} />}
    </>
  );
}
