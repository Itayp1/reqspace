# Object to JSON - body editor button

Prototype: `docs/plans/object-to-json-prototype.html` (open it in a browser). It contains a working reference converter, `objectToJson(src, indent)`, which the client can port almost line for line.

Owner request: an "Object to JSON" button in the JSON body. It turns a JavaScript object literal (`{name:"itay"}`) into JSON (`{"name":"itay"}`) at any nesting depth.

**Owner revision:** the button is shown **only** when the screen detects a JS object that is not JSON, and it disappears after a successful conversion.

## 1. Placement and visibility

- File: `client/src/components/request/BodyEditor.tsx`, raw-mode toolbar.
- **Hidden by default.** It is rendered only when **all** of these hold:
  - `body.mode === 'raw'`
  - the raw format is JSON (`rawLanguage === 'json' || !rawLanguage`)
  - the Monaco editor is not read-only
  - detection (section 3) returns `object` or `objectErr`
- **Position: the last item of the row, directly after Beautify.** Why this and not reserved space:
  - Nothing sits to its right in JSON mode (the WSDL link and Validate are XML-only), so appearing or disappearing moves no other control. The format select and Beautify keep their place, and the user's next click lands where it did before.
  - Reserving an empty slot would leave a visible gap in the row most of the time, because most bodies are JSON. Putting the button before Beautify would make Beautify jump each time.
  - Narrow screens (< 640 px, `sm`): the label shortens to the icon plus "JSON" (`aria-label` keeps the full name). The row does not wrap more than it already does, so the editor does not jump down.
- JSON format only. Phase 2 (not in this task): in Text/JavaScript, show it on detection, and have it convert and switch the format to JSON.
- Read-only: no request body editor is read-only today (viewer-role users edit locally but cannot save). The rule covers any future read-only body view. The response viewer is out of scope.
- It is also present on the public share page (`SharedRequestEditor`, controlled BodyEditor), editing the draft through `onChange`.

## 2. Look

- Label **"Object to JSON"**, lucide `Braces` icon (12 px).
- Always in the attention style: `border-primary-strong bg-primary/10 text-primary-strong font-medium` (dark: `text-primary border-primary`), with a 6 px dot after the label.
- When it **appears**: a 150 ms fade/slide-in, then two soft ring pulses. There is no animation with `prefers-reduced-motion`. It does not pulse again while it stays visible.
- `data-testid="body-object-to-json-btn"`, `type="button"`, `aria-keyshortcuts` set to the binding, `aria-description="JavaScript object detected"`.
- Tooltip (`title`, binding shown with `formatShortcut()`):
  - `object`: `This body is a JavaScript object, not JSON. Convert it to JSON (⌥⇧J)`
  - `objectErr`: `This looks like a JavaScript object. Convert it to JSON (⌥⇧J) - some parts need fixing first`
- There is no disabled, normal or "done" state. Success feedback is the toast, because the button disappears.

## 3. Detection

- It runs **300 ms after the last change** (debounced), on tab or body load, and on a format change. It runs only in raw JSON mode.
- One pure parser serves both detection and conversion. `objectToJson(text)` returns `{ ok:true, text, stats, nonJson }` or `{ ok:false, error, nonJson }`. On a failure, `nonJson` means JS-only syntax was seen **before** the error.
- `nonJson` is true if any of these appear: an unquoted or numeric key, a single-quoted string, a double-quoted string with JS-only escapes or a raw control character, a trailing comma, `undefined`, `NaN` or `Infinity`, a non-JSON number (`.5`, `5.`, `+1`, `0x1F`, `1_000`, `10n`), a `const x =` / `let` / `var` / `module.exports =` / `export default` prefix, or a trailing `;`.
  - Comments alone do **not** count: reqSpace strips them on send.
  - Bare `{{var}}` values do not count: they are valid reqSpace JSON.

| Detection state | When | Button |
|---|---|---|
| `empty` | body blank | hidden |
| `json` | `ok && !nonJson` | hidden |
| `invalid` | `!ok && !nonJson` (broken JSON, half-typed JSON) | hidden |
| `object` | `ok && nonJson` | **shown** |
| `objectErr` | `!ok && nonJson` (JS object with an unconvertible part, e.g. `name: userName`, or an object still being typed) | **shown** |
| `unchecked` | body > 256 KB, detection not run | hidden |

- `objectErr` shows the button on purpose. A user pasting code is the one most likely to have a variable reference or `new Date()` in it. The click is then how they learn exactly what to fix.
- Never `eval`, `new Function`, or a JS engine. Detection is synchronous and linear; it takes under 2 ms for typical bodies.

## 3a. Ways to convert without the button

- **Shortcut `Alt+Shift+J` (⌥⇧J)** and the **editor right-click entry "Convert JS object to JSON"** both work in raw JSON mode at any time, whatever the detection state, including bodies over 256 KB.
- Recommendation: implement both through one `editor.addAction({ id: 'reqspace.objectToJson', label: 'Convert JS object to JSON', contextMenuGroupId: '1_modification', run })`. The global rebindable shortcut (section 5) calls the same `run`.
  - The context-menu entry is the discoverable route for a large body, where no button appears. The shortcut is the fast route.
  - `addAction` also puts it in Monaco's F1 command palette at no extra cost.
  - No toolbar placeholder or "too large" notice: big pasted bodies are rare, and a permanent hint would add noise for everyone.
- Only these two routes can be used on a body that is already JSON. They show the info toast `The body is already valid JSON - nothing to convert` (no edit, no undo step). The button never needs that toast, because it is never shown for JSON.

## 4. Click (button, shortcut or menu)

1. Run `objectToJson(raw, indent)`. `indent` comes from the Monaco model options: `tabSize` spaces, or `\t` when `insertSpaces` is false. The default is 2.
2. **Success with changes:**
   - Replace the whole text as **one undo step**: `editor.pushUndoStop(); editor.executeEdits('objectToJson', [{ range: model.getFullModelRange(), text }]); editor.pushUndoStop();`. Never use `setValue` or a store-only update, because that clears the undo stack.
   - Cursor at 1:1, scrolled to the top.
   - Detection runs **at once** (no debounce): the body is JSON now, so **the button disappears**.
   - Focus moves to the editor, so it is not lost with the removed button.
   - Toast `success`: `Converted to JSON - 17 keys quoted, 3 strings re-quoted, 5 trailing commas removed, 1 comment removed`. Only non-zero parts are listed.
   - If `undefined` or `NaN`/`Infinity` were changed, the toast is `warning`: `Converted to JSON. Check: 1 undefined removed, 1 NaN/Infinity changed to null`.
   - Both toasts have an **Undo** action (`editor.trigger('objectToJson', 'undo')`). The toast (`role=status`) is also the screen-reader announcement.
3. **Undo** (Ctrl/⌘+Z or the toast's Undo): the body returns to the JS object. That is a content change, so detection runs 300 ms later and **the button reappears**, with its entrance pulse. Redo converts again and hides it again. Nothing special is needed: the button simply follows detection.
4. **Already JSON** (`ok && !nonJson && comments === 0`, shortcut or menu only): the info toast from section 3a.
   - JSON with comments is converted (comments dropped), the same as Beautify.
5. **Cannot convert** (`ok:false`):
   - Toast `error`: `Cannot convert to JSON - line 4, column 11: "userName" is a JavaScript variable - write a value or {{userName}}`.
   - A Monaco marker (severity Error, owner `objectToJson`, separate from the validation markers) at that line and column. The editor reveals the line in the centre and puts the cursor there.
   - The marker is removed on the next content change. The body is not touched.
   - **The button stays.** The body still looks like a JS object (`objectErr`), and the user's next step is to fix that spot and convert again, so the same button in the same place is the shortest path. Hiding it would make them hunt for the shortcut.
   - It disappears only once the body stops looking like a JS object: after conversion, or if they rewrite it as JSON by hand.

### Conversion rules

| Input | Output |
|---|---|
| `name:` / `$id:` / `_x:` / `תז:` (identifier key, Unicode allowed) | `"name":` |
| `1:` / `0x10:` numeric key | `"1":` / `"16":` |
| `'text'`, `"te\'xt"`, `'a\x41\u{1F600}'` | `"text"`, `"te'xt"`, `"aA😀"` (decoded, then re-escaped with `JSON.stringify`) |
| trailing comma in an object or array | removed |
| `//` and `/* */` comments | removed |
| `{{var}}` as a value (bare) | kept bare: `"id": {{var}}` |
| `'{{var}}'` / `"{{var}}"` | `"{{var}}"` |
| `{{var}}` as a key | `"{{var}}"` |
| `undefined` (object property / array item / top level) | property removed / `null` / error |
| `NaN`, `Infinity`, `-Infinity` | `null` (warning) |
| `.5`, `5.`, `+1`, `1_000`, `0x0A`, `0o17`, `0b11`, `10n` | `0.5`, `5`, `1`, `1000`, `10`, `15`, `3`, `10` |
| `12345678901234567890`, `1.50`, `1E5` | **unchanged text** (numbers never go through `Number()`, so no precision loss) |
| `const body = { … };`, `module.exports = …`, `export default …` | prefix and `;` removed |
| duplicate keys | kept in source order, as written |
| empty `{}` / `[]` | inline `{}` / `[]` |

### Errors (out of scope, never evaluated)

Each error gives a message and a position: functions (`function`, `async`, `=>`, methods `a() {}`), calls `f(1)`, `new Date()`, variable references `userName` (the message suggests `{{userName}}`), member access `a.b`, operators and expressions `1 + 2`, `a ? b : c`, template literals `` `x` `` (even without `${}`), regex `/x/`, spread `...a`, computed keys `[k]: 1`, shorthand `{ a }`, holes `[1,,2]`, octal `07` and `\07`, unterminated strings or comments, missing `}` or `]` (it points at the opening bracket), text after the root, a body that does not start with `{` or `[`, and nesting deeper than 500 levels.

## 5. Keyboard shortcut

- Add `objectToJson: 'alt+shift+j'` to `ShortcutName` and `DEFAULT_SHORTCUTS` in `client/src/utils/shortcuts.ts`. It is rebindable in `GlobalSettingsModal`, like the others.
- It does not clash with: `ctrl+k`, `ctrl+s`, `ctrl+enter`, `alt+shift+enter`, `alt+shift+r`, `alt+shift+s`, the browser-reserved list, or Monaco's ⇧⌥F (Format Document).
- On macOS, ⌥⇧J produces a composed character. `matchesShortcut` already matches by `e.code` (`KeyJ`).
- It is active only while the Body tab is shown with raw JSON and the editor is writable, so it does nothing elsewhere. The listener is `window` capture, like `validateResponse`.

## 6. Acceptance criteria

1. In raw JSON mode with a JSON, empty or broken-JSON body, the button is **not in the DOM**.
2. Typing `{name:"itay"}` makes the button appear, after Beautify, within about 300 ms of the last keystroke, with the entrance pulse. Beautify and the format select do not move: their bounding box is unchanged.
3. Clicking it gives exactly `{\n  "name": "itay"\n}`. The button disappears at once, focus is in the editor, and a success toast with Undo appears.
4. One Ctrl/⌘+Z (or the toast's Undo) restores the exact original text, and the button reappears within about 300 ms.
5. `{"id": {{id}}, "n": "{{n}}"}` and JSON with only comments never show the button.
6. Variables survive: `{id: {{id}}, name: '{{name}}'}` becomes `"id": {{id}}` and `"name": "{{name}}"`. Send still substitutes them.
7. A JS-like body with an unconvertible part (e.g. `name: userName`) shows the button. Clicking it gives an error toast with the line and column and an editor marker there. The body is unchanged and **the button stays**. After fixing the value, a click converts and the button disappears.
8. `undefined` and `NaN` produce a warning toast that names them.
9. The button is never shown in Text, HTML, XML or JavaScript formats, non-raw modes, or a read-only editor.
10. Bodies over 256 KB: no detection while typing and no button. Alt+Shift+J and the right-click entry still convert.
11. Alt+Shift+J or the right-click entry on a JSON body shows the info toast "already valid JSON" and creates no undo entry. The button never shows that toast.
12. Alt+Shift+J is rebindable in settings and does nothing outside raw JSON.
13. No `eval` or `Function` in the code path (`{a: alert(1)}` gives an error and `alert` is never called).
14. No new `fperrors` rows.

## 7. Test cases

Put the converter in `client/src/utils/objectToJson.ts`. Following the project rule (no new test files without approval), add its vitest cases to the **existing** client vitest file closest to it. If that file is not a good fit, ask the owner before creating `objectToJson.test.ts`. The e2e cases go in the existing body spec of the request world under `tests/e2e/<world>/` (see `docs/plans/e2e-worlds.md`).

### Unit (converter): output equals `JSON.stringify(JSON.parse(expected), null, 2)` unless noted

| # | Input | Expect |
|---|---|---|
| U1 | `{name:"itay"}` | `{"name":"itay"}`, nonJson |
| U2 | `{a:{b:{c:1}}}` (3 levels) | nested objects |
| U3 | `{a:[{b:[{c:[1,2,{d:'x'}]}]}]}` (object, array, object, array, object, array, object) | correct |
| U4 | `{a:{b:{c:{d:{e:{f:{g:{h:[[[{i:'deep'}]]]}}}}}}}}` (12 levels) | correct |
| U5 | 500 levels of `{a:` … `1` … `}` | ok; 501 levels: error "Nested more than 500 levels deep" |
| U6 | `[[[[[[[[[[1]]]]]]]]]]` | correct |
| U7 | `[{a:1,},{b:[2,3,],},]` | trailing commas removed at each level |
| U8 | `{id: {{id}}, name: '{{name}}', nested: {list: [{{a}}, '{{b}}', {k: {{c}}}]}}` | bare variables stay bare and quoted ones stay quoted, at depth 3 (compare text, not JSON.parse) |
| U9 | `{{{key}}: 1}` | `"{{key}}": 1` |
| U10 | `{"id": {{id}}}` | ok, **not** nonJson |
| U11 | `// c\n{"a":1 /* x */}` | ok, not nonJson, comments = 2 |
| U12 | `{a:'it\'s', b:"say \"hi\"", c:'\x41B\u{1F600}', d:'tab\there'}` | decoded and re-escaped correctly |
| U13 | `{a:'line1\\\nline2'}` (line continuation) | `"line1line2"` |
| U14 | `{a:.5, b:5., c:+1, d:1_000, e:0x0A, f:0o17, g:0b11, h:10n, i:-0}` | `0.5, 5, 1, 1000, 10, 15, 3, 10, -0` |
| U15 | `{big:12345678901234567890, f:1.50, e:1E5}` | exact source text kept |
| U16 | `{a:undefined, b:[undefined, 1], c:{d:{e:undefined}}}` | `{"b":[null,1],"c":{"d":{}}}`, undef = 3 |
| U17 | `{a:NaN, b:[Infinity, -Infinity]}` | nulls, nan = 3 |
| U18 | `const payload = {a:1};` / `module.exports = [1]` / `export default {a:1}` | prefix and `;` removed |
| U19 | `{1:'a', 0x10:'b'}` | `{"1":"a","16":"b"}` |
| U20 | `{$id:1, _x:2, תז:3, ünï:4}` | keys quoted |
| U21 | `{a:1, a:2}` | both kept in order |
| U22 | `{}` / `[]` / `{a:{}, b:[]}` | inline empties |
| U23 | indent `'\t'` and `'    '` | output indented with that |
| U24 | `{"a": "x // not a comment", "b": "/* nor this */"}` | strings untouched |

### Unit (errors): exact line and column

| # | Input | Error at |
|---|---|---|
| E1 | `{\n  user: {\n    id: 7,\n    name: userName,\n  }\n}` | 4:11 "userName" is a JavaScript variable |
| E2 | `{a: new Date()}` | 1:5 new |
| E3 | `{a: f(1)}` / `{a: Math.max(1)}` | 1:5 call / expression |
| E4 | `{a: () => 1}` / `{a: function(){}}` / `{a(){}}` | functions / methods |
| E5 | `{a: 1 + 2}` / `{a: b ? 1 : 2}` | expression |
| E6 | ``{a: `x`}`` | 1:5 template literal |
| E7 | `{a: /x/}` | regex |
| E8 | `{...b}` / `{[k]: 1}` / `{a}` | spread / computed / shorthand |
| E9 | `[1,,2]` | empty slot at 1:4 |
| E10 | `{a: 07}` / `{a: '\07'}` | leading zero / octal escape |
| E11 | `{a: 'x}` / `{a: 1 /* x}` | unterminated string / comment |
| E12 | `{a: {b: [1, 2}` | `Expected "," or "]"` at 1:14 |
| E13 | `{a: 1` | missing `}` (points at 1:1) |
| E14 | `{a:1} x` / `hello` / `{{payload}}` | trailing text / must start with `{` or `[` |
| E15 | `{a: alert(1)}` with `window.alert` spied | error; spy not called |

### Unit (detection state): `detectState(text)`

| # | Input | State / button |
|---|---|---|
| D1 | `` / `   ` | `empty` / hidden |
| D2 | `{"a":1}` / `{"a": {{x}}}` / `// c\n{"a":1}` | `json` / hidden |
| D3 | `{"a": tru}` / `{"a": 1,` | `invalid` / hidden |
| D4 | `{a:1}` / `{"a":'x'}` / `{"a":1,}` / `[1,2,]` / `{"a":undefined}` | `object` / shown |
| D5 | `{a: userName}` / `{a: 1, b: new Date()}` / `{name: 'it` (still typing) | `objectErr` / shown |
| D6 | `{"a": userName}` (no JS syntax before the error) | `invalid` / hidden |
| D7 | 300 KB object literal | `unchecked` / hidden, parser not called |

### E2E (Playwright, existing request body spec)

| # | Scenario |
|---|---|
| P1 | Raw JSON with `{"a":1}`: `body-object-to-json-btn` has count 0. Replace it with `{a:1}`: it becomes visible. Record Beautify's bounding box before and after: it is equal. |
| P2 | Body `{name:'itay', tags:['a',], address:{geo:{lat:1,}}}`: click the button. The editor holds the expected pretty JSON, the button has count 0, a success toast appears, and the focused element is inside the Monaco editor. |
| P3 | After P2, Ctrl+Z (Meta+Z on macOS, by OS condition) restores the original text in one step, and the button is visible again. The toast's Undo does the same. |
| P4 | `{id: {{id}}, user: {name: '{{name}}', roles: [{r: {{role}}}]}}`: after converting, the text contains `"id": {{id}}` and `"r": {{role}}`. Sending to the echo endpoint with an environment substitutes them (the echo body is valid JSON). |
| P5 | Body `{"a": {{x}}}`: no button. Alt+Shift+J shows the "already valid JSON" toast and the text is unchanged. |
| P6 | Body with `name: userName` on line 4: the button is visible. Click: the error toast contains `line 4, column 11`, and a Monaco marker with owner `objectToJson` exists at 4:11. The button is still visible. Change `userName` to `'x'` and click again: converted, button gone, marker gone. |
| P7 | Switch the format to XML, Text or JavaScript while a JS object is in the body: no button. Switch back to JSON: the button appears. |
| P8 | 300 KB object literal (generated in the test): no button. Right-click in the editor, choose "Convert JS object to JSON": converted. Alt+Shift+J on a fresh large object also converts. |
| P9 | Shared request page (`SharedRequestEditor`): typing `{a:1}` shows the button; clicking converts the draft body. |

## 8. Notes for the developer

- `handleBeautifyJson` currently goes through the store (and so breaks undo), and it fails on bare `{{var}}`. Leave it alone in this task (no unrelated changes), but it could later reuse `objectToJson` with `nonJson` ignored.
- Keep the converter pure (string in, result out) so detection, the click and tests share it. Add a small `detectState(text)` next to it (the table in section 3; it returns `unchecked` without parsing over 256 KB). BodyEditor keeps the state from a debounced effect and renders the button only for `object` / `objectErr`.
- Run detection immediately (not debounced) after a conversion, so the button is gone in the same frame as the new text. The undo path uses the normal debounced change.
- Docs: this is a visible feature, so add a line to the README body-editor section and the matching `reqspaceDocs` page in the same task (CLAUDE.md rule).
