// Ralph for docs/plans/security-fixes.md: one Haiku agent per SECxx finding, all in parallel, each in its own
// worktree/branch with its own ports. After every agent run the script itself verifies fail-to-pass and loops
// with the failure as feedback. Nothing is merged or pushed.
// Usage: node scripts/ralph-security.js [--plan=docs/plans/security-fixes.md] [--only=SEC02,SEC03] [--max=3] [--model=haiku]
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) || '').split('=')[1] || d;
const root = path.resolve(__dirname, '..');
const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
const git = (cwd, ...a) => sh(cwd, 'git', a);
const mainRepo = path.dirname(path.resolve(root, git(root, 'rev-parse', '--git-common-dir')));
const base = git(root, 'rev-parse', 'HEAD');
const logDir = path.join(os.tmpdir(), 'ralph-security');
fs.mkdirSync(logDir, { recursive: true });

const planFile = arg('plan', 'docs/plans/security-fixes.md');
const plan = fs.readFileSync(path.join(root, planFile), 'utf8');
// A section lists its commands: "Check" (must pass), "Repro" (must fail without the fix), "Env" (K=V).
// The first round's "Spec:" line stands for both Check and Repro.
const all = plan.split(/^## /m).slice(1).filter((s) => /^(SEC|FIX)\d\d /.test(s)).map((s) => {
  const list = (k) => [...s.matchAll(new RegExp(`^- ${k}: \`([^\`]+)\``, 'gm'))].map((m) => m[1]);
  const spec = list('Spec').map((f) => `pnpm exec playwright test ${f} --retries=0 --reporter=line --trace off`);
  return { id: s.slice(0, 5), check: [...spec, ...list('Check')], repro: [...spec, ...list('Repro')], env: Object.fromEntries(list('Env').map((e) => e.split('='))) };
});
const isTest = (f) => /^(tests\/|server\/src\/tests\/)|\.test\.tsx?$/.test(f);
const only = arg('only', '');
const tasks = all.filter((t) => !only || only.split(',').includes(t.id));
const MAX = Number(arg('max', 3));
const MODEL = arg('model', 'haiku');

const TOOLS = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash(pnpm exec playwright test:*)', 'Bash(pnpm exec tsc:*)',
  'Bash(pnpm --dir server exec jest:*)', 'Bash(pnpm --dir server exec tsc:*)', 'Bash(pnpm --dir client exec vitest:*)', 'Bash(env CERT_ENCRYPTION_KEY=:*)',
  'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(ls:*)'];

function run(cmd, args, cwd, env, timeoutMs, log) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const on = (d) => { out += d; fs.appendFileSync(log, d); };
    p.stdout.on('data', on); p.stderr.on('data', on);
    const timer = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

/** Worktree on its own branch; node_modules are linked to the main checkout (client/ gets its own folder so Vite caches don't collide). */
function prepare(id) {
  const dir = path.join(mainRepo, '.claude/worktrees', id.toLowerCase());
  if (!fs.existsSync(dir)) git(root, 'worktree', 'add', '-b', `security/${id.toLowerCase()}`, dir, base);
  for (const d of ['node_modules', 'server/node_modules']) {
    if (!fs.existsSync(path.join(dir, d))) fs.symlinkSync(path.join(mainRepo, d), path.join(dir, d));
  }
  const client = path.join(dir, 'client/node_modules');
  if (!fs.existsSync(client)) {
    fs.mkdirSync(client);
    for (const e of fs.readdirSync(path.join(mainRepo, 'client/node_modules'))) {
      if (e !== '.vite' && e !== '.vite-temp') fs.symlinkSync(path.join(mainRepo, 'client/node_modules', e), path.join(client, e));
    }
  }
  return dir;
}

/** Independent check: committed, no new test files, checks pass, and (SEC) the repro fails with the sources of `base`. Returns null when good. */
async function verify(t, dir, env, log) {
  if (!git(dir, 'log', '--format=%s', `${base}..HEAD`).includes(`fix(${t.id}):`)) return `No commit with message "fix(${t.id}): ..." on this branch.`;
  const dirty = git(dir, 'status', '--porcelain', '--untracked-files=no');
  if (dirty) return `Uncommitted changes:\n${dirty}`;
  const files = (filter) => git(dir, 'diff', '--name-only', `--diff-filter=${filter}`, base, 'HEAD').split('\n').filter(Boolean);
  // The first round's plan asked for a new spec per finding; later plans forbid new test files.
  const added = files('A').filter(isTest);
  if (planFile !== 'docs/plans/security-fixes.md' && added.length) return `Do not create new test files, put the test in the existing one: ${added.join(', ')}`;
  const test = (cmd) => run('sh', ['-c', cmd], dir, env, 10 * 60_000, log);
  for (const cmd of t.check) {
    const r = await test(cmd);
    if (r.code !== 0) return `"${cmd}" does not pass:\n${r.out.slice(-3000)}`;
  }
  const source = files('M').filter((f) => !isTest(f));
  if (t.id.startsWith('FIX')) return source.length ? `This section changes tests only, revert: ${source.join(', ')}` : null;
  if (!source.length) return 'No source file was changed.';
  if (!git(dir, 'diff', base, 'HEAD').includes(t.id) && planFile !== 'docs/plans/security-fixes.md') return `No test mentioning ${t.id} was added.`;
  git(dir, 'checkout', base, '--', ...source);
  const results = [];
  try { for (const cmd of t.repro) results.push(await test(cmd)); } finally { git(dir, 'checkout', 'HEAD', '--', ...source); }
  if (results.some((r) => r.code === 0)) return 'Your test also passes WITHOUT your fix, so it does not reproduce the vulnerability.';
  return null;
}

async function worker(t, i) {
  const log = path.join(logDir, `${t.id}.log`);
  fs.writeFileSync(log, '');
  const dir = prepare(t.id);
  const env = { ...process.env, ...t.env, PORT: String(3400 + i), CLIENT_PORT: String(5500 + i), REQSPACE_PERF_SEED: 'off', PLAYWRIGHT_HTML_OPEN: 'never' };
  delete env.CERT_ENCRYPTION_KEY; delete env.REQSPACE_API_URL; delete env.REQSPACE_WEB_URL; delete env.REQSPACE_E2E_DB_PATH; delete env.CLAUDECODE;
  let feedback = '';
  for (let n = 1; n <= MAX; n++) {
    console.log(`[${t.id}] agent run ${n}/${MAX}`);
    const prompt = `Your finding is ${t.id}. Read CLAUDE.md and ${planFile} (section "Rules for every agent" and "## ${t.id}") and do it completely, including running your own tests and committing.${feedback ? `\n\nA previous attempt was rejected by the verifier. Fix this:\n${feedback}` : ''}`;
    const a = await run('claude', ['-p', prompt, '--model', MODEL, '--permission-mode', 'acceptEdits', '--allowedTools', ...TOOLS], dir, env, 30 * 60_000, log);
    if (a.code !== 0) console.log(`[${t.id}] claude exited ${a.code}`);
    console.log(`[${t.id}] verifying`);
    feedback = await verify(t, dir, env, log).catch((e) => `Verifier error: ${e.message}`);
    if (!feedback) { console.log(`[${t.id}] DONE`); return { ...t, ok: true, runs: n, dir }; }
    console.log(`[${t.id}] rejected: ${feedback.split('\n')[0]}`);
  }
  return { ...t, ok: false, runs: MAX, dir, why: feedback };
}

(async () => {
  console.log(`Ralph security: ${tasks.length} agents (${MODEL}), base ${base.slice(0, 8)}, logs in ${logDir}`);
  // Worktrees are created one after another (git locks), the agents then run in parallel.
  tasks.forEach((t) => prepare(t.id));
  const results = await Promise.all(tasks.map((t) => worker(t, all.findIndex((x) => x.id === t.id))));
  fs.writeFileSync(path.join(logDir, 'summary.json'), JSON.stringify(results, null, 2));
  console.log('\n=== Summary ===');
  for (const r of results) console.log(`${r.id} ${r.ok ? 'OK  ' : 'FAIL'} runs=${r.runs} ${r.ok ? '' : r.why.split('\n')[0]}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})();
