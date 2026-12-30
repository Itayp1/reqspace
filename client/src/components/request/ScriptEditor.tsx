import { useEffect, useRef, useState } from 'react';
import Editor from '../common/LazyEditor';
import { useMonacoTheme } from '../../utils/useMonacoTheme';

interface ScriptEditorProps {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  /** Which script this is: only snippets that work there are offered. */
  phase: 'pre' | 'test';
}

const SNIPPETS: { label: string; code: string; only?: 'pre' | 'test' }[] = [
  { label: 'Get Environment Variable', code: 'pm.environment.get("variable_key");' },
  { label: 'Set Environment Variable', code: 'pm.environment.set("variable_key", "variable_value");' },
  { label: 'Clear Environment Variable', code: 'pm.environment.unset("variable_key");' },
  { label: 'Check Status Code is 200', only: 'test', code: 'pm.test("Status code is 200", function () {\n    pm.response.to.have.status(200);\n});' },
  { label: 'Response body contains string', only: 'test', code: 'pm.test("Body matches string", function () {\n    pm.expect(pm.response.text()).to.include("string_you_want_to_search");\n});' },
  { label: 'JSON value check', only: 'test', code: 'pm.test("Your test name", function () {\n    var jsonData = pm.response.json();\n    pm.expect(jsonData.value).to.eql(100);\n});' },
  { label: 'XML to JSON', only: 'test', code: 'const xmlJson = xml2Json(pm.response.text());\nconsole.log(xmlJson);' },
  { label: 'XPath value check', only: 'test', code: '// Prefixes are the response\'s own; a default namespace is ns, ns2, ...\npm.test("Your test name", function () {\n    pm.expect(xpath(pm.response.text(), "//*[local-name()=\'Name\']")[0]).to.eql("value");\n});' },
  { label: 'Response time is less than 200ms', only: 'test', code: 'pm.test("Response time is less than 200ms", function () {\n    pm.expect(pm.response.responseTime).to.be.below(200);\n});' },
  { label: 'Set request header (pre-request)', only: 'pre', code: '// pm.request.headers is a plain object: use assignment. headers.add() is not supported.\npm.request.headers["X-Header"] = "value";' },
  { label: 'Middleware: change header, body and query (pre-request)', only: 'pre', code: '// Express-style middleware: runs before the request is sent. On a collection or folder it runs for every request in it.\nuse((req, res, next) => {\n    req.headers["x-request-id"] = "123";   // add or change a header\n    delete req.headers["x-remove-me"];     // remove a header\n    if (req.body && typeof req.body === "object") {\n        req.body.updatedBy = "reqspace";   // change a field of a JSON body\n    }\n    req.query.debug = "true";              // add a query parameter\n    next();                                // pass on to the next middleware\n});' },
  { label: 'Middleware: get a token with axios (pre-request)', only: 'pre', code: '// axios and fetch are sent by reqSpace, like pm.sendRequest: never with your browser\'s cookies.\nuse(async (req, res, next) => {\n    const { data } = await axios.post("https://auth.example.com/token", { user: "me" });\n    req.headers["authorization"] = `Bearer ${data.token}`;\n    next();\n});' },
  { label: 'Middleware: check the response (post-response)', only: 'test', code: '// Express-style middleware: runs after the response arrives.\nuse((req, res, next) => {\n    pm.test(`${req.method} ${req.path} returns 200`, () => {\n        pm.expect(res.statusCode).to.equal(200);\n    });\n    console.log(res.get("content-type"), res.body);\n    next();\n});' },
  { label: 'Send a request', code: 'pm.sendRequest("https://reqspace-echo.com/get", function (err, response) {\n    console.log(response.json());\n});' },
];

export const snippetsFor = (phase: 'pre' | 'test') => SNIPPETS.filter((s) => !s.only || s.only === phase);

/** The snippet on its own lines: a line break before or after only where the cursor's line has other text. */
export const snippetText = (before: string, code: string, after: string) => (before.trim() ? '\n' : '') + code + (after.trim() ? '\n' : '');

/** A test just added from the response, to be selected when the Tests editor shows (or at once, when it does). */
let toReveal: string | null = null;
const reveal = (editor: any) => {
  if (!toReveal) return;
  const model = editor.getModel();
  const found = model?.findMatches(toReveal, false, false, true, null, false).at(-1);
  toReveal = null;
  if (!found) return;
  editor.setSelection(found.range);
  editor.revealRangeInCenter(found.range);
  editor.focus();
};
/** The request's Tests editor selects `code`; when it is no longer there, the editor just opens. */
export function revealInTests(code: string) {
  toReveal = code;
  window.dispatchEvent(new CustomEvent('reveal-test'));
  window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Tests' }));
}

export function ScriptEditor({ value, onChange, phase }: ScriptEditorProps) {
  // Set once the user has put the cursor in the editor; until then a snippet goes to the end.
  const cursor = useRef<any>(null);
  const monacoTheme = useMonacoTheme();
  const shownEditor = useRef<any>(null);
  useEffect(() => {
    if (phase !== 'test') return;
    // After the tab switch and the editor's own value update have run.
    const h = () => setTimeout(() => { if (shownEditor.current) reveal(shownEditor.current); }, 50);
    window.addEventListener('reveal-test', h);
    return () => window.removeEventListener('reveal-test', h);
  }, [phase]);
  // Monaco keeps its own text; feeding it the store's (a render behind) value on fast typing made it
  // revert and re-emit, looping into "Maximum update depth exceeded". So Monaco gets a local value that
  // moves with every keystroke, and the prop only wins when it changed from outside (snippet, tab switch).
  const [local, setLocal] = useState(value);
  const emitted = useRef(value);
  useEffect(() => {
    if (value !== emitted.current) { emitted.current = value; setLocal(value); }
  }, [value]);
  const change = (v: string) => { emitted.current = v; setLocal(v); onChange(v); };
  const insertSnippet = (code: string) => {
    const editor = cursor.current;
    const model = editor?.getModel();
    const at = editor?.getSelection();
    if (!model || !at) { change(local ? local + '\n' + code : code); return; }
    const before = model.getLineContent(at.startLineNumber).slice(0, at.startColumn - 1);
    const after = model.getLineContent(at.endLineNumber).slice(at.endColumn - 1);
    editor.executeEdits('snippet', [{ range: at, text: snippetText(before, code, after), forceMoveMarkers: true }]);
    editor.focus();
  };
  const snippets = snippetsFor(phase);

  return (
    <div className="flex flex-1 min-h-0 h-full gap-4 max-sm:flex-col max-sm:gap-2">
      <div data-testid="monaco-editor-container" className="flex-1 h-full min-h-[200px] max-sm:min-h-[220px] border border-border rounded-md overflow-hidden bg-background pt-2">
        <Editor
          height="100%"
          language="javascript"
          placeholder="Write JavaScript to run for this request"
          theme={monacoTheme}
          value={local}
          onMount={(editor) => {
            shownEditor.current = editor;
            editor.onDidFocusEditorText(() => { cursor.current = editor; });
            editor.onDidDispose(() => { cursor.current = null; shownEditor.current = null; });
            if (phase === 'test') reveal(editor);
          }}
          onChange={(val) => { if ((val || '') !== local) change(val || ''); }}
          options={{
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            lineNumbers: 'on',
          }}
        />
      </div>
      {/* A list of 10 does not fit under the editor on a phone: a select does. */}
      <select data-testid="snippet-select" aria-label="Snippets" value="" onChange={(e) => { if (e.target.value) insertSnippet(snippets[Number(e.target.value)].code); }}
        className="sm:hidden w-full shrink-0 border border-border rounded-md px-3 py-2 text-sm bg-background text-text focus-visible:border-focus">
        <option value="">Snippets</option>
        {snippets.map((snippet, idx) => <option key={snippet.label} value={idx}>{snippet.label}</option>)}
      </select>
      <div className="w-56 max-sm:hidden shrink-0 flex flex-col border border-border rounded-md bg-surface">
        <div className="p-2 border-b border-border text-sm font-semibold text-text">
          Snippets
        </div>
        <div className="flex-1 overflow-y-auto p-1 scrollbar-hide">
          {snippets.map((snippet) => (
            <button
              key={snippet.label}
              type="button"
              onClick={() => insertSnippet(snippet.code)}
              title="Insert snippet"
              className="block w-full text-left text-xs text-text px-2 py-1.5 rounded hover:bg-hover hover:text-primary"
            >
              {snippet.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
