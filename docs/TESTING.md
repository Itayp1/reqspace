# Testing notes

Moved out of the README.

## 🧪 Running the Tests

The suite is Playwright (browser + API level) plus Jest for server units and DB repositories.

```bash
# Build client & server, then start the app
npm run build --prefix client
npm run build --prefix server
pm2 restart reqspace          # or: node server/dist/index.js

# Server units + server e2e (starts and stops its own server on :3005)
node scripts/run-server-e2e.js

# Full Playwright suite
npx playwright test

# A single suite (one spec file per world sub-area; a merged file keeps each old file as a `test.describe('<old file name>')` block)
npx playwright test tests/e2e/requests/request-persistence.spec.ts  # core request journey
npx playwright test tests/e2e/workspaces-rbac-share/roles-permissions.spec.ts  # viewer vs editor in the UI
npx playwright test tests/e2e/realtime/realtime-sync.spec.ts  # two-client realtime
npx playwright test tests/e2e/platform/api-authorization.spec.ts  # API-level authz

# Debug visually
npx playwright test --ui
```

Every feature, and the tests that cover it, is listed in [`FEATURES.md`](FEATURES.md); the coverage audits
are in [`TEST_COVERAGE.md`](TEST_COVERAGE.md).

**Every Playwright test also checks the `fperrors` table.** `tests/e2e/fixtures.ts` asks the backend for any
fault recorded while the test ran (`GET /api/admin/errors?since=…`) and fails the test if there is one; at the
end of the run `tests/e2e/global-teardown.ts` reads the table directly and fails the run on anything no test
declared. New specs must import `test` / `expect` from `./fixtures`, not `@playwright/test`, and a test that
causes a fault on purpose declares it with `test.use({ allowFpErrors: [/pattern/] })`.

Locally, `playwright.config.ts`'s `webServer` starts both the API (`:3005`) and the client (`:5173`)
itself, with `reuseExistingServer: false` so a stale dev server from an earlier session is never silently
reused — if either port is still held, the run aborts rather than testing the wrong build. In CI that flag
flips, because the workflow pre-starts and health-checks its own server. CI runs the Jest suite,
`scripts/smoke-core.sh` **and** Playwright, as a matrix over the database backends plus a dedicated `extension`
project (TEST-1 / TEST-2). The rules any new test must follow are in [`TODO.md`](TODO.md).

**Test servers and runtime settings.** Rate limits, trust proxy, allowed origins and error-log options are database
settings, so a test run applies them through the admin API after the server is up: `tests/e2e/global-setup.ts` for
Playwright (limiters off unless `DISABLE_RATE_LIMIT=false`, the `@ratelimit` run, which is a *test-runner* switch and
not a server variable) and `scripts/apply-test-settings.js` for the Jest suite and CI. A server you start by hand for
the Jest suite needs `node scripts/apply-test-settings.js http://localhost:3005` once it is healthy.

## Test-plan fixes

Progress for the failed manual test plan is in [`test_plan_fix/README.md`](test_plan_fix/README.md).
All 32 tracked items are done. See [`test_plan_fix/README.md`](test_plan_fix/README.md).

