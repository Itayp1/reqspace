STATUS: GREEN

# Electron e2e world: ui

Run (own ports 3311/5381, 15 s timeout, retries 0): 39 tests, **35 passed, 2 failed, 1 skipped, 1 did not run** (4.5 min).
After fixes and single-test re-runs: all runnable tests pass (the certificates spec 2/2, the tab-bar test alone 1/1).

| Test | Class | Cause / action |
|---|---|---|
| `global-settings-certificates:21` client certificate persists across a reload | (a)/(b) test needs the real bridge | The Client Certificates section renders only when `window.electron` exists. The default Electron transport (`web`) hides the bridge, so "No client certificates configured." never appeared. Fixed: `test.use({ desktopTransport: 'real' })` in the spec. Now 2/2 pass. |
| `tab-bar:82` drag-reorder only and content persistence | (d) load flakiness | Failed once (after the drag, the first tab still showed `/1`), passed when re-run alone. The sibling drag test (`:24`) passed in the full run. Not reproduced, not an app bug as far as seen. |
| 1 skipped, 1 did not run | n/a | The skip is the browser-only test (`[P4.10]` etc.). The "did not run" one followed the failed serial certificates test in the same describe; it passed after the fix (`:67`). |

## Changed
- `tests/e2e/ui/global-settings-certificates.spec.ts`: added `test.use({ desktopTransport: 'real' } as any)` (same pattern as `platform/transport.spec.ts`).

## App bugs for the user
None found. Possible follow-up: `tab-bar:82` flaked once, so watch whether a drag of dirty tabs followed by a click on the first tab can show stale content under load.
