# UI fixes and three new surfaces: developer spec

Prototype: `docs/plans/ui-fixes-prototype.html` (has a "390px width" switch). Source: the UI/UX section of `audit-2026-12-10.md`.
Paths are under `client/src/`. Use existing tokens only. Escape all user text. Tests go into the existing spec of each world; create no test files.

## The 10 fixes

### 1. Hebrew names cut from the wrong side
Every element that truncates a **user-given name** gets `dir="auto"` and `text-left`. Never on URLs, paths or hosts.
- `components/request/RequestTabBar.tsx`: the tab name span and the `OpenTabsList` row name.
- `components/common/GlobalSearchModal.tsx`: the title row truncates name and method badge together. Make it `flex`; the name is its own `<span dir="auto" className="min-w-0 truncate text-left">`, the badge `shrink-0`. The path line gets `dir="auto"`.
- Same attribute: tree rows and favorites (`collection/CollectionExplorer.tsx`), breadcrumb (`request/UrlBar.tsx`), `request/TabLimitDialog.tsx`, runner rows and title (`collection/CollectionRunnerModal.tsx`).

Done when: a long Hebrew name shows its first word and ends with an ellipsis; short Hebrew names stay left aligned.

### 2. Names scrambled in confirm dialogs
- `common/ConfirmModal.tsx`: `message: string` becomes `React.ReactNode`.
- Wrap every interpolated name in `<bdi className="font-semibold text-text">`. Text stays the same: `Delete "<name>"? All folders and requests inside will be permanently removed.`
- Callers: `CollectionExplorer.tsx` (collection, folder, request), `response/SnapshotView.tsx`, environment delete, and any other `"${...name}"` in a dialog or toast.

### 3. Network error panel
- `response/ResponseViewer.tsx`: when `status === 0`, `statusText` is `Network Error`, and the response is not from a sample, render an HTML panel (`data-testid="network-error"`) instead of Monaco.
- Content comes from the existing `describeNetworkError` body (`UrlBar.tsx`), split on blank lines, so History keeps working:
  - Heading: `Could not reach the server`, or `Blocked by CORS` when the first line starts with that.
  - The URL from line 1 in a mono, `dir="ltr"`, `overflow-wrap:anywhere` box.
  - The other paragraphs, wrapped; the first one bold.
- Buttons: `Try again` (primary, same as Send), `Copy details` (copies the whole body; toast `Error details copied`).
- Status chip text: `Network Error` (drop the `0`). Hide the Pretty/Raw/Preview row, `Save response`, time/size and download.
- `Canceled` and `Invalid request` are unchanged.
- Existing tests that read this text from `.view-lines` must read the panel.

### 4. Request name in History
- `history/HistorySidebar.tsx`: the snapshot already has `name`. A row has a name when `name` is set and is not `New Request` (use the store's default name).
  - With name: line 1 method + name (`dir="auto"`, sans, truncate); line 2 the path (mono, muted, 11px); line 3 status, host, time.
  - Without: as today.
- Search also matches `requestSnapshot.name`.
- `CollectionRunnerModal.tsx` `recordRunnerHistory`: add `name` and `requestId` to both snapshots.

### 5. Filter clear button over the sort menu
- `CollectionExplorer.tsx`, `TreeFilterInput`: add `min-w-0 w-0` to the input, `shrink-0` to the clear button.

### 6. Empty response pane
- `pages/AppScreen.tsx`, desktop (`>= md`) only: with no response, not loading, no sample and not a snapshot tab, the response pane is `flex: 0 0 40px` (ignore the 120px minimum) and the splitter is hidden. The stored `responseHeight` is kept and applies again once there is a response or loading starts.
- `ResponseViewer.tsx` renders a one-line bar (wraps if narrow): `Response`, `Hit Send to get a response · <send shortcut>`, then on the right:
  - `Saved responses (N)` when N > 0. It expands the pane to the saved list.
  - `Show a sample response` (existing button and test id) when WSDL-linked. Its title: `Built from the WSDL; nothing is sent`.
- Below `md`: unchanged.

### 7. Save and close
- `RequestTabBar.tsx` `closeOne`: title `Unsaved Changes`, message `"<name>" has changes that are not saved.` (name in `<bdi>`).
- Buttons: `Close without saving` (left, danger outline, **keeps `data-testid="confirm-btn"`**), `Cancel`, `Save and close` (primary, `confirm-save-btn`, Enter runs it). Dialog width `max-w-md`; below `md` stacked with save on top.
- `ConfirmModal` needs this third primary action; its Enter handler must run save, not discard.
- Save and close: select the tab, run the normal save path (`UrlBar.handleSaveClick`, or the environment editor's save), close **only after success**.
  - Never-saved request: open `SaveRequestModal`; close the tab after saving; cancelling keeps it.
  - Failure or conflict: the tab stays, existing messages show.
- Viewer, or a tab type with no save: omit `Save and close`.
- Bulk close dialogs are unchanged.

### 8. Active tab clipped
- `RequestTabBar.tsx`: add `scroll-mx-8` to each tab. The active-tab `scrollIntoView` effect depends on `[activeTabId, tabs.length, overflow.any]`, so it runs again after the arrows take width.

### 9. Hebrew in editors
- `index.css`:
  ```css
  @font-face { font-family: "ReqSpace Hebrew"; src: local("Arial Hebrew"), local("ArialHebrew"), local("Arial"), local("Segoe UI"); unicode-range: U+0590-05FF, U+FB1D-FB4F; size-adjust: 106%; }
  ```
- Put `'ReqSpace Hebrew'` first in the Monaco font stack: `common/LazyEditor.tsx` `MONO_FONT`, and use that constant in `ResponseViewer.tsx` instead of its own copy.
- Verify by hand: cursor and selection land correctly inside a Hebrew string, in Chrome and Electron. If they drift, drop `size-adjust` first.

### 10. Environment toolbar order
- `environment/EnvironmentTabEditor.tsx`: reorder only: `Save`, `Persist all`, `Export`, divider, `Copy to workspace…` + `Copy`. The divider moves to the left of the copy group (`border-l pl-3`; none below `sm`). Test ids unchanged.
- I read "the environment bar starts with the rare action" as this toolbar (screenshots 32, 33).

## New: XPath filter (XML and SOAP)
- Same slot as the JSON filter, shown when the response is XML and format is Auto or XML. New `utils/xmlPath.ts` using the browser's `document.evaluate` (XPath 1.0); no new dependency.
- Placeholder `Filter XML (XPath)...`, aria-label `Filter XML by XPath`. Width about 340px; below 560px of pane width it takes a full row. Clear button aria-label `Clear filter`. Keep one filter value per type, so a JSON path is never run on XML.
- Namespaces: collect every `xmlns:p`; give default namespaces the prefixes `ns`, `ns2`, ... See the prototype script for the resolver.
- Results: matched nodes serialized and formatted with `formatXml`, one after another; attributes and text as plain values; `count()`, `string()`, boolean results as the value. Node results show a chip `1 match` / `N matches`. Copy copies what is shown.
- No match: editor shows `<!-- No match for XPath "<expr>" -->` (as JSON does). If the document has namespaces, hint: `This response uses namespaces. Use a prefix from the ? list, or //*[local-name()='Name'].`
- Invalid expression: keep the full body and show in red `Invalid XPath. Check brackets, quotes and namespace prefixes.`
- Unparseable XML: show the body and `This response is not well-formed XML, so it cannot be filtered.`
- `?` button (aria-label `XPath help`) opens a popover: `Examples` (`//ns:Item`, `//ns:Item[1]/ns:Name`, `count(//ns:Item)`, `//*[local-name()='Name']`, with the document's first prefix; click fills the filter) and `Namespaces in this response` (prefix, URI). Esc and outside click close it.
- README "Productivity" line: `JSON path and XPath filtering of responses`.

## New: runner report export
- `CollectionRunnerModal.tsx`: `Export results` (same test id) becomes a menu button `Export results ▾`, opening upward; full width of the dialog footer on mobile. Items:

| Label | Second line | File |
|---|---|---|
| `HTML report` | `A page to read or send to someone (.html)` | `<collection>-run-report.html` |
| `JUnit XML` | `For CI tools such as Jenkins or GitHub Actions (.xml)` | `<collection>-run-junit.xml` |
| `JSON` | `Raw results (.json)` | `<collection>-run-results.json` (as today) |

- Keep the file-name sanitizer, but allow Unicode letters (`/[^\p{L}\p{N}._-]+/gu`), or a Hebrew name becomes `_`.
- Keep each request's test results in `RunResult` (`tests: {name, passed, error?}[]`); today they are dropped. JSON gains the field.
- HTML: one self-contained file, no scripts or external assets. Title `Run report: <collection>`; date, iterations, total time; chips `N failed`, `N passed`, `N not run`; table `Request | Status | Time | Result` (`Passed` / `Failed` / `Not run`), failed rows first, tests and errors under the request. Names in `<bdi>`. Escape everything.
- JUnit: `<testsuites name="<collection>">`, one `<testsuite>` per executed request, one `<testcase>` per test. No tests: one testcase `HTTP status is 2xx or 3xx`. Failed assertion `<failure message>`; network or script error `<error message>`; not run `<skipped/>`. `time` is in seconds. Strip characters XML 1.0 forbids.
- Reports use the saved URL (with `{{variables}}`), never resolved headers, bodies or auth.

## New: learning about the command-line runner
**The runner does not exist yet. Ship this only together with it.** Command, flags and exit codes below are placeholders: copy the real ones from the implementation.
- One entry point in the app: a link at the left of the runner footer, `Run in CI from the command line`. It is always visible (also before a run) and expands a panel inside the dialog (`aria-expanded`; the panel scrolls with the dialog).
- Panel text:
  - Heading `Run this collection without the browser`
  - `1. Export the collection. 2. Export the environment. 3. Run the command.`
  - Buttons `Export collection`, `Export environment` (existing export functions; environment button disabled with title `Select an environment first` when none)
  - Command box with `Copy` (toast `Command copied`): `reqspace run collection.json -e environment.json --reporter junit --out results.xml`
  - `The exit code is 0 when every request passes and 1 when any fails.`
  - Link `Command-line runner docs` (new tab) to the new page on the docs site.
- Also: a README section `Command-line runner` and the matching reqspaceDocs page (install, every flag, a GitHub Actions example).
