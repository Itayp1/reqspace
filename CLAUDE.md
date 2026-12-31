# Project Rules & Test-Driven Repair Protocol

## Environment & Commands
- **E2E runs only in GitHub Actions (owner, 2026-12-13; overrides every local e2e run named below).** Never run Playwright e2e (browser or Electron) on the user's machine. Write or update the tests, run unit tests (vitest/jest) and `tsc` locally, then push to `dev` (with the user's approval and a version bump) and let the Actions run be the check; a failure found there is fixed (F2P: the test that failed in CI is the reproduction) and pushed again. Wherever a rule below says to run e2e "locally", it means: in the Actions run.
- **Test Command**: `pnpm exec playwright test` (runs the `sqlite` project; specs live in `tests/e2e/`)
- **Single Test**: `pnpm exec playwright test <path-to-test>`
- **Database**: SQLite, a fresh unique file per run in the OS temp dir (`playwright.config.ts` sets `DB_STORAGE_PATH`). Do NOT use `:memory:` — Sequelize's connection pool gives each connection a private empty DB, which breaks login. Never write SQLite files into the repo.
- **Ports**: The API port is `process.env.PORT` (default 3005) and the Vite client port is `process.env.CLIENT_PORT` (default 5173), both injected by the orchestrator. Never hardcode ports; use `API_URL` from `tests/e2e/fixtures.ts` or `baseURL`.
- **Run the smallest slice that covers the change**: run only the spec(s)/test(s) inside the world that the change touched. If it touched several things in one world, run those several specs. Run a whole world (`tests/e2e/<world>/`) only when that is really needed. Never run more by default.
- **The full suite runs in GitHub Actions on every push to `dev`** (`.github/workflows/docker-publish.yml` calls `e2e.yml`): 18 parallel jobs (7 browser + 9 Electron + perf + `@ratelimit`, about 4.5 min; one retry and a 15 s action timeout in CI so failures show up fast, against a built client), files split by measured time with `scripts/e2e-shard.js` (times in `tests/e2e/shard-durations.json`; refresh with `node scripts/e2e-shard.js --update <results-*.json>`). The Windows and macOS installers are also built (not published; artifacts kept 3 days) on every `dev` push, and the Docker image is built only after all 18 jobs, the 3 database jobs (`test.yml` on Postgres, MySQL and SQL Server: server jest, smoke, upgrade of the released version's database) and the Windows installer are green. The image does not wait for the macOS installer (owner, 2026-12-31: its runners can take 10 minutes to become free), but the macOS job must be green before a promotion to `master`; a newer push to `dev` cancels the running one. `master` does not rerun them. A red job caused by the runner (apt, network) is fixed with "Re-run failed jobs". Locally, still run only the smallest slice.
- **Watching a `dev` run (owner, 2026-12-13):** after every push, check the Actions run every 5 minutes; do not wait for it to end. As soon as a job has failed tests, read its log, fix them right away (F2P: run the failed tests locally, browser and Electron) and commit. Right before pushing the fix, check the run again: if more jobs failed meanwhile, fix those too and repeat. Only then bump the version and push (the push cancels the old run); then keep watching the new run the same way until it is green. A check looks for failed tests, not only for jobs marked failed (a job with a failing test keeps retrying for minutes before it is marked): pull the logs of every finished job and grep the failed-test lines.
- **A change to behaviour many tests rely on** (e.g. tree nodes now stay open after a reload): before pushing, grep all of `tests/e2e` for what relies on it and run those tests locally (browser + Electron), not only the world you worked in.
- **Full e2e suite needs the user's approval, and only with a really justified reason**: do not run it by default. Before running `pnpm exec playwright test` with no path, ask the user with AskUserQuestion, state the reason, and run it only after they approve.
- **E2E runs on sqlite only** (locally and in CI). No bug has ever come from a different DB engine, so the Playwright step in `.github/workflows/test.yml` is skipped for postgres/mysql/mssql; those matrix jobs still run the server jest tests and `scripts/smoke-core.sh`. Never run `--project=postgres|mysql` locally.
- **Electron e2e always runs with the browser e2e** (`REQSPACE_TARGET=electron`, project `electron`, `@electron` tests; owner decision 2026-12-09):
  - Every full browser suite run also runs the full Electron suite.
  - Every promotion to `master` (each one is also an Electron release) needs a green Electron suite first.
  - Run it with `pnpm run test:e2e:electron` (`scripts/run-e2e-targets.js --electron-only`). It uses its own ports and database and re-checks failures alone.
  - Report its pass/fail counts next to the browser counts.
- Headless only. Every test fails if it leaves new rows in the `fperrors` table (see `tests/e2e/fixtures.ts`).

## Worktrees: share `node_modules` with the parent checkout
- A worktree (`.claude/worktrees/<name>`) has no `node_modules`. Never run `pnpm install` in it (native `better-sqlite3` fails to build). Instead, junction the three folders to the parent checkout `C:\projects\reqspace` (PowerShell, from the worktree root):
  ```powershell
  foreach ($d in 'node_modules','server\node_modules','client\node_modules') {
    if (-not (Test-Path $d)) { cmd /c mklink /J $d "C:\projects\reqspace\$d" }
  }
  ```
- Remove a junction with `cmd /c rmdir <path>` (never `rm -rf` / `Remove-Item -Recurse`, which would delete the parent's packages). They are git-ignored, so they are never committed.
- Do this once, right after entering a new worktree, before any `tsc` or test run.

## Mandatory Fail-to-Pass (F2P) Bug-Fixing Cycle
For every assigned bug, you MUST adhere to the following sequence:

1. **Step 1 - Reproducing Test First**:
   - Write a new Playwright test in the matching world folder under `tests/e2e/<world>/` (see `docs/plans/e2e-worlds.md`) reproducing the issue; add it to the existing spec of that area when one fits.
   - **New tests go into existing test files** (the spec of their world in `tests/e2e/<world>/`, the matching server jest file, the matching client vitest file). Never create a new test file per bug or finding. Only when the work is big and it is right to split it out, ask the user with AskUserQuestion and create the file only after they approve. Plans written for sub-agents must name the exact existing file for every test and tell the agent not to create files.
   - Run the test (`pnpm exec playwright test tests/e2e/<world>/<test_name>`).
   - The test **must fail** with an assertion error. If it passes or fails due to syntax/import errors, refine it until it accurately reproduces the bug.
2. **Step 2 - Minimal Root-Cause Patch**:
   - Locate the defect in the source code.
   - Apply the minimal change required to fix the issue.
   - Do NOT perform refactoring or touch unrelated files.
3. **Step 3 - Verify Fix**:
   - Rerun the reproduction test. Confirm that it passes.
4. **Step 4 - Regression Guard**:
   - Run the specs the change touched (a whole world only if needed); the full suite only with the user's approval and a justified reason (see Environment & Commands).
   - Confirm all existing tests in them continue to pass.
5. **Step 5 - Commit**:
   - Stage modified files and the new test only.
   - Commit with message: `fix(<BUG_ID>): <concise description>`.


## Token-saving mode: ponytail
- The `ponytail` skill (project copy in `.claude/skills/`, from github.com/DietrichGebert/ponytail, MIT) makes replies short and prefers the smallest change that fully works: stdlib and existing code first, no unrequested abstractions.
- Use it on coding tasks (`/ponytail`, levels `lite|full|ultra`, `/ponytail off` to stop). Companions: `/ponytail-review`, `/ponytail-audit`, `/ponytail-debt`, `/ponytail-gain`, `/ponytail-help`.
- It never overrides the rules above: the F2P bug-fixing cycle (reproduction test first, minimal patch, full suite, commit message format) still applies in full.
- Only the skills are installed; the plugin hooks (per-prompt injection, ledger, webhook) are deliberately not.

## Docker Hub version tag
- Two Docker Hub repos, one tag per image: the exact `version` of root `package.json` (no `latest`, no `sha-*`, no branch tags; only the `buildcache` tag stays, for build cache). `.github/workflows/docker-publish.yml`: every push to `dev` builds `itayp/reqspacedev:X.Y.Z` (development; push as many as needed). A push to `master` does NOT build: it copies the same version, byte for byte, from `reqspacedev` to `itayp/reqspace:X.Y.Z` (the release repo), and fails if that version does not exist in `reqspacedev`. `.github/workflows/deploy.yml` (master -> GHCR) uses the same `package.json` version. Old `X.Y.Z-dev` tags in `itayp/reqspace` are history.
- **Always bump the tag (the patch of `version` in root `package.json`) before EVERY `git push`** (a push needs the user's approval first, see "Finishing a worktree or branch") (any branch, even a small follow-up or a docs/test-only commit): bump, commit, then push. Check `git show origin/dev:package.json` first so the number is higher than what is already on the remote; afterwards confirm local and `origin/dev` show the same version.
- **When to promote:** `dev` after the green gate run (the full suite runs in Actions; locally only the smallest slice covering the change). `master` only after the user has verified the Electron build AND the browser e2e suite; the user promotes master, never do it on your own.
- **Releasing (the user decides when; never on your own):** on `dev`, bump the middle number (minor) and reset the patch (e.g. `1.12.9` -> `1.13.0`, `chore: release X.Y.0`) with a `## X.Y.0` line in `CHANGELOG.md`, push `dev`, wait for the green run and for `itayp/reqspacedev:X.Y.0`. After the user has verified that build, merge that exact `dev` commit into `master` (fast-forward, so what ships is what was tested). The master run copies the image to `itayp/reqspace`, deploy.yml publishes to GHCR and electron-release.yml builds the desktop release. Every promotion to `master` publishes a desktop release of its version (owner decision 2026-12-13), patch versions too. A hotfix pushed straight to `master` has no image to copy: always go through `dev`. Every other push to `dev` bumps only the last number (patch). For a major, edit the first number the same way.
- After pushing, check the Actions run is green and the expected tag exists on Docker Hub (`itayp/reqspacedev` for `dev`, `itayp/reqspace` after a promotion to `master`).

## Finishing a worktree or branch
- When the user says `master` or `main`, they mean this repo's `master` branch (there is no `main` here).
- Whenever work in a worktree or branch is finished: merge it into `dev` locally. **Do NOT push.** A push (any branch) happens only after the user approves it; ask first, and bump the version before that approved push.
- Before declaring work finished, run locally the tests of whatever you touched (the smallest slice, see Environment & Commands), and confirm nothing broke. Every agent does this for its own change.
- **At the end of development, run only the tests the change touched, in the browser AND on Electron** (`pnpm run test:e2e:electron -- <files>`), before any push: the specs that exercise the change (wherever they live) plus the tests you had to update, not the whole world. Run a whole world only when the change is cross-cutting and touches most of its tests (owner, 2026-12-13). When the change alters behaviour other worlds rely on (e.g. tree nodes now stay open after a reload), grep all of `tests/e2e` for it and run every match too. Never stop such a run and keep only the failures seen so far (2026-12-13: a stopped run hid 7 failing files, which then broke 3 CI runs in a row).
- **"Push to dev and then master" means carry the whole chain through alone, in one go** (owner, 2026-12-13: an hour was lost waiting): push `dev` -> watch its run -> fix failures -> once green and the `reqspacedev` image exists, merge into `master` (`--no-ff`, like the existing history) -> watch the master runs (Docker copy, Build and Deploy, Electron Release) -> fix and repeat until everything is green. Never end the turn while waiting for a run: stay in the turn and check yourself in a foreground loop (`gh run view` every few minutes, Bash timeout up to 10 min, repeat). A background monitor or notification is not enough, since it may never wake you. Stop only when it is all green, or on a failure you cannot fix; then report. "לייצור" / "ליצור" / "to production" means the same: `master`, carried through this same chain. Every failure found on the way (dev or master) is fixed (F2P), bumped and promoted again through `dev` -> `master`, until everything is green (owner, 2026-12-13).
- `master` only when the user asks for it. Never merge or push `master` on your own; if unsure, ask with the AskUserQuestion tool (interactive), not in plain text.
- Before the commit and push that promotes work to `dev`, bump the fix (patch) number of `version` in root `package.json` (e.g. `1.5.0` -> `1.5.1`).

## Chrome Web Store: work through Chrome DevTools
- Chrome blocks extensions on the store's pages ("The extensions gallery cannot be scripted"), so Claude in Chrome cannot use them, and the built-in browser does not open them. Do not retry those, and do not hand the work to the owner: use DevTools (owner, 2026-12-26).
- Chrome ignores `--remote-debugging-port` on the normal profile, so open a separate window with its own profile. Port 0 picks a free port, on this computer only:
  ```bash
  open -na "Google Chrome" --args --remote-debugging-port=0 --user-data-dir="$HOME/.chrome-webstore-profile" --no-first-run --no-default-browser-check https://chrome.google.com/webstore/devconsole
  ```
- Attach with Playwright: `chromium.connectOverCDP('http://127.0.0.1:<port>')`; the port is the first line of `~/.chrome-webstore-profile/DevToolsActivePort`.
- The owner signs in to Google in that window (the profile keeps the sign-in). Never type a password or a code, never copy cookies from the normal profile, and never attach to a Chrome another session opened.
- Item `lbhpofcchokchlobkkelghoehgdpcmhh`; store text in `docs/chrome-web-store.md`; package from `node scripts/build-extension-zip.js`. Submit only when the owner asks for that version. Close the window when done, so the port does not stay open.

## Keep the docs site up to date (reqspaceDocs)
- The public docs site is the sibling repo `reqspaceDocs` (`../reqspaceDocs`, github.com/Itayp1/reqspaceDocs, live at https://reqspace-docs.aidigitalservices.org).
- **Every significant change must be reflected there in the same task**: anything a user or operator sees or does differently, such as install/run commands, environment variables and their defaults, configuration, databases, auth/OAuth, deployment, or a new or removed feature. Bug fixes and internal refactors with no visible change need no docs update.
- Where: the pages in `src/content/docs/en/*.md` (each starts with a `<!-- Source: reference/reqspace-README.md lines ... -->` note: keep the line numbers right), and `reference/reqspace-README.md`, a copy of this repo's `README.md` (refresh it with `cp`).
- Run `npm test` there (Astro build + `tests/*.test.mjs`), commit on `dev` and push `dev`; the `Test` action runs on it.
- The live site deploys only from `main` (`deploy.yml`: tests, then GHCR image and Coolify redeploy). Ask the user before moving `dev` to `main`.

## Changelog and "What's new"
- The repo keeps one update file, `CHANGELOG.md` (repo root, newest version first). **Add a line only for a topic the owner asks to add** (owner, 2026-12-13; one plain-language line under its version, what the user can now do, not how it was built). Do not add lines on your own for other changes.
- The "reqSpace was updated" card shows only after a release (a new middle number, e.g. `1.14.x` -> `1.15.0`), never for a patch, and only once per user and browser: the version counts as seen as soon as the card shows.
- The app shows a "What's new" card the first time a user opens it after an update (design: `docs/plans/whats-new-spec.md`), reading from `CHANGELOG.md`. The docs site changelog page (`reqspaceDocs`) is copied from the same file.
- A feature's UI (including What's new) needs its prototype first, as for every feature.
