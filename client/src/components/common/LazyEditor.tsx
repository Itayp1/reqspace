import { lazy, Suspense } from 'react';
import type { EditorProps } from '@monaco-editor/react';

const MonacoEditor = lazy(() => import('./monacoEditorImpl'));

/** Drop-in for `@monaco-editor/react`'s Editor that code-splits Monaco out of the entry bundle. */
export default function LazyEditor({ placeholder, ...props }: EditorProps & { placeholder?: string }) {
  const editor = (
    <Suspense fallback={<div className="p-2 text-xs text-text-muted">Loading editor…</div>}>
      <MonacoEditor
        {...props}
        theme={props.theme === 'vs-dark' ? 'reqspace-dark' : !props.theme || props.theme === 'light' || props.theme === 'vs' ? 'reqspace-light' : props.theme}
        // No overview ruler: on an empty editor it only drew a stray mark at the top right (UX-013).
        options={{ overviewRulerLanes: 0, overviewRulerBorder: false, hideCursorInOverviewRuler: true, ...props.options }}
      />
    </Suspense>
  );
  if (!placeholder) return editor;
  // Monaco has no placeholder of its own: overlay one while the value is empty.
  return (
    <div className="relative h-full">
      {editor}
      {!props.value && (
        <div data-testid="editor-placeholder" className="absolute left-14 top-0 text-sm text-text-muted pointer-events-none select-none">
          {placeholder}
        </div>
      )}
    </div>
  );
}
