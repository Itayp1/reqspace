import { useEffect, useRef, useState } from 'react';
import Editor from '../common/LazyEditor';
import { useMonacoTheme } from '../../utils/useMonacoTheme';

interface ScriptEditorProps {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
}

const SNIPPETS = [
  { label: 'Get Environment Variable', code: 'pm.environment.get("variable_key");' },
  { label: 'Set Environment Variable', code: 'pm.environment.set("variable_key", "variable_value");' },
  { label: 'Clear Environment Variable', code: 'pm.environment.unset("variable_key");' },
  { label: 'Check Status Code is 200', code: 'pm.test("Status code is 200", function () {\n    pm.expect(pm.response.status).to.equal(200);\n});' },
  { label: 'Response body contains string', code: 'pm.test("Body matches string", function () {\n    pm.expect(pm.response.text()).to.include("string_you_want_to_search");\n});' },
  { label: 'JSON value check', code: 'pm.test("Your test name", function () {\n    var jsonData = pm.response.json();\n    pm.expect(jsonData.value).to.eql(100);\n});' },
  { label: 'XML to JSON', code: 'const xmlJson = xml2Json(pm.response.text());\nconsole.log(xmlJson);' },
  { label: 'XPath value check', code: '// Prefixes are the response\'s own; a default namespace is ns, ns2, ...\npm.test("Your test name", function () {\n    pm.expect(xpath(pm.response.text(), "//*[local-name()=\'Name\']")[0]).to.eql("value");\n});' },
  { label: 'Response time is less than 200ms', code: 'pm.test("Response time is less than 200ms", function () {\n    pm.expect(pm.response.responseTime).to.be.below(200);\n});' },
  { label: 'Set request header (pre-request)', code: '// pm.request.headers is a plain object: use assignment. headers.add() is not supported.\npm.request.headers["X-Header"] = "value";' },
  { label: 'Middleware: change header, body and query (pre-request)', code: '// Express-style middleware: runs before the request is sent. On a collection or folder it runs for every request in it.\nuse((req, res, next) => {\n    req.headers["x-request-id"] = "123";   // add or change a header\n    delete req.headers["x-remove-me"];     // remove a header\n    if (req.body && typeof req.body === "object") {\n        req.body.updatedBy = "reqspace";   // change a field of a JSON body\n    }\n    req.query.debug = "true";              // add a query parameter\n    next();                                // pass on to the next middleware\n});' },
  { label: 'Middleware: get a token with axios (pre-request)', code: '// axios and fetch are sent by reqSpace, like pm.sendRequest: never with your browser\'s cookies.\nuse(async (req, res, next) => {\n    const { data } = await axios.post("https://auth.example.com/token", { user: "me" });\n    req.headers["authorization"] = `Bearer ${data.token}`;\n    next();\n});' },
  { label: 'Middleware: check the response (post-response)', code: '// Express-style middleware: runs after the response arrives.\nuse((req, res, next) => {\n    pm.test(`${req.method} ${req.path} returns 200`, () => {\n        pm.expect(res.statusCode).to.equal(200);\n    });\n    console.log(res.get("content-type"), res.body);\n    next();\n});' },
  { label: 'Send a request', code: 'pm.sendRequest("https://reqspace-echo.com/get", function (err, response) {\n    console.log(response.json());\n});' },
];

export function ScriptEditor({ value, onChange }: ScriptEditorProps) {
  const monacoTheme = useMonacoTheme();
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
    change(local ? local + '\n' + code : code);
  };

  return (
    <div className="flex h-full gap-4 max-sm:flex-col max-sm:gap-2">
      <div data-testid="monaco-editor-container" className="flex-1 h-full min-h-[200px] max-sm:min-h-[220px] border border-border rounded-md overflow-hidden bg-background pt-2">
        <Editor
          height="100%"
          language="javascript"
          placeholder="Write JavaScript to run for this request"
          theme={monacoTheme}
          value={local}
          onChange={(val) => { if ((val || '') !== local) change(val || ''); }}
          options={{
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            lineNumbers: 'on',
          }}
        />
      </div>
      <div className="w-56 max-sm:w-full shrink-0 flex flex-col border border-border rounded-md bg-surface max-sm:max-h-24">
        <div className="p-2 border-b border-border text-sm font-semibold text-text">
          Snippets
        </div>
        <div className="flex-1 overflow-y-auto p-1 scrollbar-hide">
          {SNIPPETS.map((snippet, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => insertSnippet(snippet.code)}
              title="Insert snippet"
              className="block w-full text-left text-xs text-text px-2 py-1.5 max-sm:py-2.5 rounded hover:bg-hover hover:text-primary"
            >
              {snippet.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
