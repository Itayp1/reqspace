STATUS: GREEN

# admin world, Electron

Run: `tests/e2e/admin/ --project=electron --retries=0`, 15 s timeout, ports 3310/5380.
Result: 56 passed, 1 failed, 1 skipped (4.1 min). After re-running the failure alone: 57 passed, 0 failed, 1 skipped.

| Test | Class | Detail |
|---|---|---|
| `admin-data-import-export.spec.ts:6` export workspace data and import it | (d) load flakiness | Hit the 15 s test timeout at `waitForTimeout(2000)` (the long multi-step test sits near the limit; the closed-target error is just the timeout teardown). Re-run alone: passed (22 s including stack start). |

Changes: none (no spec or fixture edits).

App bugs for the user: none found. Note: this test is close to the 15 s fast-fail limit in Electron; it will pass under the normal 30 s timeout.
