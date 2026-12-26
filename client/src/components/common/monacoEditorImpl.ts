// Everything Monaco lives behind this module so it is split into its own chunk
// (R6.6) and only downloaded when an editor is first rendered.
import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';

// Bundled workers served from our own origin. Without this Monaco falls back to
// a data: URL worker, which the CSP (worker-src 'self' blob:) refuses, and every
// editor logged "Failed to fetch dynamically imported module: data:text/javascript"
// into fperrors in production.
(self as any).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

// Dark theme on the app's own tokens (UX-013), read from the dark block of index.css (also while the app is light).
const probe = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'dark-tokens', hidden: true }));
const style = getComputedStyle(probe);
const [background, surface, border] = ['background', 'surface', 'border'].map((n) => style.getPropertyValue(`--color-${n}`).trim());
probe.remove();
// Base 'vs-dark' keeps Monaco's `vs-dark` class on the editor. LazyEditor maps 'vs-dark' to it.
monaco.editor.defineTheme('reqspace-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': background,
    'editorGutter.background': background,
    'editor.lineHighlightBackground': surface,
    'editor.lineHighlightBorder': surface,
    'editorWidget.background': surface,
    'editorWidget.border': border,
    'editorSuggestWidget.background': surface,
    'editorSuggestWidget.border': border,
  },
});

// Light theme: Monaco's 'vs' bracket-pair colour 2 (#319331) is 3.9:1 on white; these keep
// all three bracket levels >= 4.5:1 (UX-211). LazyEditor maps 'light' / 'vs' to it.
monaco.editor.defineTheme('reqspace-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editorBracketHighlight.foreground1': '#0431fa',
    'editorBracketHighlight.foreground2': '#267326',
    'editorBracketHighlight.foreground3': '#7b3814',
  },
});

// Monaco measures its font once when an editor opens; if the web font arrives later the
// cursor/selection would be positioned for the fallback font. Load it, then re-measure.
if (typeof document !== 'undefined' && document.fonts) {
  Promise.all([document.fonts.load('13px "JetBrains Mono Variable"'), document.fonts.load('13px "ReqSpace Hebrew"', 'א'), document.fonts.ready])
    .then(() => monaco.editor.remeasureFonts())
    .catch(() => {});
}

export { default } from '@monaco-editor/react';
