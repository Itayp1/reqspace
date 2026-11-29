STATUS: GREEN

# requests world (Electron, 15 s timeout, retries 0)

Run: 73 tests, 71 passed, 2 failed (10.5 min, ports 3311/5381). After the re-runs below all 73 pass. `fperrors`: 0 rows.

| Test | Class | Detail |
|---|---|---|
| `console-drawer.spec.ts:9` Console logs script output... | (a) test too slow for the 15 s fast-fail budget | Register + Monaco script editor + send takes ~25 s in Electron. Failed again alone at 15 s, passed alone at 60 s (27 s). Fix: `test.slow()` in the spec. Passes alone at 15 s base (24 s). |
| `request-body-wire.spec.ts:9` raw JSON body... | (d) load flakiness | First test after the worker restart; timeout while `new-tab-btn` was still not clickable. Passed alone in the re-run. |

## Changed
- `tests/e2e/requests/console-drawer.spec.ts`: `test.slow()` on the first test.

## App bugs
None found. (The earlier `fperrors` rows and the `[D2.6]` Network Error flake from run 3 did not reproduce.)
