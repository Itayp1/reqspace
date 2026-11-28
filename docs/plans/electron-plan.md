# Electron e2e plan

Goal: get the Playwright suite green inside the real Electron app (`REQSPACE_TARGET=electron`, project `electron`), and understand what works, what does not, and what to improve. The Electron suite had never been run end to end before this work.

**Rules (CLAUDE.md):** Electron e2e never runs by default. Run it only in a major release or on the user's explicit request (this plan is such a request). Run the smallest slice that covers what you are looking at. Never `--project=postgres|mysql`.

## How it works
- `tests/e2e/electron-target.ts` swaps the `page`/`context` fixtures for a real Electron window (`main.js`, throw-away `--user-data-dir`, "remote" mode pointing at the Vite client). One fresh app per test. Default transport is `web` (the preload bridge hidden so `page.route` mocks work); specs that need the real bridge opt in with `test.use({ desktopTransport: 'real' })`.
- Same 85 spec files as the browser run, plus `platform/electron-app.spec.ts` (Electron only) and the `@electron`-tagged test in `platform/transport.spec.ts`. `extension.spec.ts` does not run in Electron.
- Project config: `playwright.config.ts` -> project `electron` (timeout 30 s, from `REQSPACE_ELECTRON_TIMEOUT_MS`).

## How to run (one world, own ports)
```bash
export PORT=3310 CLIENT_PORT=5380 REQSPACE_TARGET=electron REQSPACE_RESULTS_DIR=/tmp/el/<world>
pnpm exec playwright test tests/e2e/<world>/ --reporter=line > /tmp/el/<world>.log 2>&1
```
- Run a whole world in ONE invocation: each invocation pays 3-4 min of stack startup (API migrations + Vite) on a loaded machine.
- The all-in-one runner `node scripts/run-e2e-targets.js --electron-only --shards=2` exists (own ports/DB per shard, re-checks failures alone), but it ran 314 tests with ~150 failures at first and took over an hour; use it only once the worlds are green.
- **Do not run many stacks at once.** 12 parallel agents starved the machine (100% CPU) and the 180 s `webServer` timeout expired before any test ran, so none of their results were usable. Two at a time worked (admin world: 48 passed, 9 failed, 1 skipped in 9 min).
- Fast-fail settings while stabilising (NOT committed; apply locally, restore afterwards) in the `electron` project of `playwright.config.ts`:
  ```ts
  retries: 0,
  timeout: Number(process.env.REQSPACE_ELECTRON_TIMEOUT_MS || 15_000),
  ```
  Originally `timeout: ... || 30_000` and no `retries` key (the config default is 1 retry locally, 2 in CI). Restore that when stable. Do not push the fast-fail values.

## Done so far
1. **Root cause of ~90 of the first 153 failures** (fixed, on dev as 1.6.35): `tests/e2e/global-setup.ts` skipped first-run setup when `REQSPACE_TARGET=electron`, so every Electron stack (own DB) had no admin and the app showed "Create the admin account". Now the admin and test server settings are applied for Electron too.
2. `tests/e2e/electron-target.ts` teardown: `app.close()` raced against 5 s, then `app.process().kill()`; the temp user-data dir is removed with retries (a bare `rmSync` right after `kill()` hit `EPERM` on Windows). This helps but is not proven to cure the teardown hangs.
3. Login works in Electron; `workspace-select` can take ~8 s to appear after login on a loaded machine, so the default 5 s `expect` timeout is the likely cause of several "workspace-select not visible" failures (load, not an app bug; unproven).

## Findings from the first (invalid, overloaded) full run - to re-check
| Area | Symptom |
|---|---|
| `admin/*` | "Create the admin account" screen (fixed by item 1) |
| `realtime/connections-real-servers.spec.ts` | 21 failures + `Worker teardown timeout` (`[O2.2] Socket.IO ...`) |
| `platform/transport.spec.ts` (14) and `platform/electron-app.spec.ts` (10) | Electron-specific specs, mostly failing |
| `auth/auth-forms.spec.ts` | tests stuck ~1 min each |
| `platform/seeded-perf.spec.ts` | 4 failures |

Admin world, second run (2 stacks): 9 failures left - 4 were the `EPERM` above (fixed), 2 `workspace-select` not visible within 5 s, 2 "Target page, context or browser has been closed" + worker teardown timeouts, 1 `toBeVisible` in the workspaces owner/columns table.

## Next steps
Run the worlds two at a time, one invocation per world, own ports (3310+, 5380+), and for each failing test classify it: (a) test bug / browser-only assumption, (b) Electron fixture limitation, (c) real app bug in Electron, (d) load flakiness (re-run that single test alone). Fix (a) in the spec, (b) in `electron-target.ts`, report (c).

## Results so far (2 stacks at a time, 15 s timeout, retries 0)

### admin (6 specs): 48 passed, 9 failed, 1 skipped (9.1 min). Re-run of the 9: 1 passed, 6 failed, 2 did not run
| Test | Cause |
|---|---|
| `admin-data-import-export:6` export + import a workspace | 1st run: `EPERM` on temp dir cleanup (fixed in 1.6.36); re-run: test timeout 15 s, then `electronApplication.evaluate: Target page, context or browser has been closed`. Not yet classified (downloads emulation, or load) |
| `admin-settings:15` Admin login and dashboard | `EPERM` (fixed); passed on re-run |
| `admin-settings:70` Q9.6 SMTP double click | re-run: `Process failed to launch!` (Electron could not start) |
| `admin-settings:319` BUG-04 SMTP empty host | re-run: `worker process exited unexpectedly (code=3221225794)` |
| `admin-users:75` Delete removes the user | re-run: same worker crash |
| `admin-workspaces-and-logs:83` Q5.1 Owner/request-count columns | re-run: same worker crash. In run 1 it was a `toBeVisible` failure on the table - this one still needs a real look |
| `admin-workspaces-and-logs:252` singular for a count of 1, `:267` Escape closes Manage Permissions | `EPERM` / teardown in run 1; passed on re-run |
| `system-backup:8` encrypted export/merge | re-run: same worker crash; 1st run failure not read yet |

**Worker crash code 3221225794 = 0xC0000142 (STATUS_DLL_INIT_FAILED)** and "Process failed to launch" are what Windows reports when it cannot start a process (desktop heap / resource exhaustion). Together with the earlier machine-wide 100% CPU these are environment failures, not test or app bugs. Re-run those 5 tests on an idle machine before drawing any conclusion.

### auth (5 specs): 29 passed, 6 failed, 1 skipped, 5 did not run (6.1 min)
| Test | Cause |
|---|---|
| `auth-forms:8`, `auth-forms:38`, `auth-request-types:89`, `auth-request-types:304`, `auth-session:272` | `EPERM, Permission denied` removing the temp user-data dir right after `kill()` - the teardown bug I introduced; fixed in 1.6.36 (`rmSync` with retries, never fails the test). Re-run to confirm |
| `auth-session:48` sign-out | `Test timeout of 15000ms exceeded` then `page.click: Target page ... has been closed`. Not classified |
The 5 that did not run were skipped by the worker restarts after those failures.

An agent also widened one `expect` in `auth/auth-request-types.spec.ts` (`workspace-select` timeout 5 s -> 15 s, in `loginUi`'s local copy). Unreviewed and uncommitted; reasonable for Electron but verify.

### Other worlds
Not run to completion: the first 12-agent attempt overloaded the machine (API never became healthy within 180 s, 0 tests ran), and logs from that attempt (`/tmp/el/*.log`) are not trustworthy. Run them fresh, two at a time.

Worlds and status (`tests/e2e/<world>/`):
- [~] admin (6 specs) - run twice, see above; 5-6 tests to re-run on an idle machine
- [~] auth (5) - run once; re-run after the EPERM fix
- [ ] collections-tree (7)
- [ ] requests (9)
- [ ] realtime (8) - start with `connections-real-servers`
- [ ] platform (11) - start with `electron-app` and `transport`
- [ ] ui (7) - `global-settings-certificates` is Electron-only and its register step (now `registerUser(...)`) was never executed
- [ ] variables-environments (7)
- [ ] workspaces-rbac-share (11) - second users use `context.browser().newContext()`, which the fixture routes to plain Chromium
- [ ] first-run (1) and scripts (1) - first-run may expect a server with no admin; global-setup now creates one in Electron runs
- [ ] history-search (4) + import-export (2) - downloads go through the fixture's `waitForEvent('download')` emulation
- [ ] oauth (3) + runner (3)

Open question: if the stack cannot start in 180 s even with two at a time, check whether the API blocks before `listen` (DB init with `DB_STORAGE_PATH`) rather than just being slow.

When all worlds are green: restore the timeout/retries, run one final `node scripts/run-e2e-targets.js --electron-only --shards=2`, and decide whether Electron e2e belongs in a release workflow (it is not in CI today).

## Uncommitted work at the time of writing (not in this commit)
- `playwright.config.ts`: the TEMP fast-fail values above.
- `tests/e2e/auth/auth-request-types.spec.ts`: an unreviewed edit by the auth-world agent; check `git diff` before keeping it.
