import { lazy, Suspense, useState } from 'react';
import type { EditorProps } from '@monaco-editor/react';

// 'ReqSpace Hebrew' (index.css) covers the Hebrew range only; everything else comes from the fonts after it.
const MONO_FONT = "'ReqSpace Hebrew', 'JetBrains Mono Variable', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const MonacoEditor = lazy(() => import('./monacoEditorImpl'));

/** Drop-in for `@monaco-editor/react`'s Editor that code-splits Monaco out of the entry bundle. */
export default function LazyEditor({ placeholder, onMount, ...props }: EditorProps & { placeholder?: string }) {
  // Where the first character is drawn: it moves with the line-number gutter width, so read it from Monaco.
  const [contentLeft, setContentLeft] = useState(68);
  const editor = (
    <Suspense fallback={<div className="p-2 text-xs text-text-muted">Loading editor…</div>}>
      <MonacoEditor
        {...props}
        onMount={(editor, monaco) => {
          const sync = () => setContentLeft(editor.getLayoutInfo().contentLeft);
          sync();
          editor.onDidLayoutChange(sync);
          onMount?.(editor, monaco);
        }}
        theme={props.theme === 'vs-dark' ? 'reqspace-dark' : !props.theme || props.theme === 'light' || props.theme === 'vs' ? 'reqspace-light' : props.theme}
        // No overview ruler: on an empty editor it only drew a stray mark at the top right (UX-013).
        options={{ fontFamily: MONO_FONT, overviewRulerLanes: 0, overviewRulerBorder: false, hideCursorInOverviewRuler: true, ...props.options }}
      />
    </Suspense>
  );
  if (!placeholder) return editor;
  // Monaco has no placeholder of its own: overlay one while the value is empty.
  return (
    <div className="relative h-full">
      {editor}
      {!props.value && (
        <div data-testid="editor-placeholder" style={{ left: contentLeft }} className="absolute top-0 text-sm text-text-muted pointer-events-none select-none">
          {placeholder}
        </div>
      )}
    </div>
  );
}
