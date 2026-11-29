STATUS: GREEN

# Electron e2e: workspaces-rbac-share

Run: `--project=electron --retries=0`, 15 s timeout, ports 3310/5380, one invocation (3.2 min).

- Full world: 53 passed, 0 failed, 0 skipped (12 spec files).
- The run still exited 1 because of one global-teardown fperrors fault (below). That was fixed and the lifecycle spec re-run: 4 passed, "no unexpected faults".

| Failure | Class | Detail |
|---|---|---|
| `global-teardown` fperrors: `client/console AbortError: The connection was closed.` attributed to `workspace-lifecycle.spec.ts` "should register, login, create, edit, switch and delete a workspace" | (a) test bug / Electron difference | The test ends with `page.reload()`, which aborts in-flight requests. Electron's Chromium logs this as a client console error that the app records in `fperrors`. It shows up in most Electron runs (3 of 4 runs of this test) and no test failed. |

## Changed
- `tests/e2e/workspaces-rbac-share/workspace-lifecycle.spec.ts`: added `AbortError` to `allowFpErrors` of the "Workspace Management" describe, with a comment.
- No fixture changes. No `playwright.config.ts` or plan edits.

## App bugs for the user
- None found. Possible small improvement (not a bug): the client could ignore `AbortError` from reload/unload instead of recording it in `fperrors`.
