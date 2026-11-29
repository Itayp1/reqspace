STATUS: GREEN

# Electron e2e: auth

Full world run (41 tests): 38 passed, 1 failed, 1 skipped, 1 did not run (the serial-chain test after the failure).
After the fix: `auth-request-types.spec.ts` 9/9 passed. Earlier-run flake count: the same spec failed once more at a different test before the fix (same cause).

| Failure | Class | Cause / action |
|---|---|---|
| `auth-request-types:194` inherit (first run) and `:115` API key in query (second run) | (a) test bug (race) | Tests clicked Save, then only checked `dirty-indicator` hidden, then reloaded. On a slow Electron start the `PUT /requests/:id` had not landed, so the reload lost the change (select came back `none` / key empty). Which test failed varied between runs. |

## Change
`tests/e2e/auth/auth-request-types.spec.ts`: new local helper `saveRequest(page)` that waits for the `PUT /requests/:id` response before checking the dirty indicator; replaced the 4 click-save + dirty-hidden pairs with it. The earlier unreviewed widening of the `workspace-select` timeout (15 s) is reasonable and kept.

## App bugs
None found. The 8 fperrors recorded in the full run were all declared by tests; none unexpected.
