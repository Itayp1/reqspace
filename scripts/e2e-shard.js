// Splits the e2e spec files over N parallel CI jobs so every job takes about the same time.
//   node scripts/e2e-shard.js <browser|electron> <i> <n>    prints the spec files of job i (1-based), space separated
//   node scripts/e2e-shard.js --update <report.json>...     rewrites tests/e2e/shard-durations.json from Playwright JSON reports
// Playwright's own --shard balances by test COUNT, not time, so one job got a 12 min share while another got 2 min.
// Here the files are packed longest-first into the lightest job, from the measured time of each file.
// A new file has no time yet and counts as the median until the next --update (a stale number only costs balance, never a test).
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'tests', 'e2e');
const DURATIONS = path.join(DIR, 'shard-durations.json');
// Same exclusions as the projects in playwright.config.ts.
const SKIP = { browser: /electron-app\.spec\.ts$/, electron: /extension\.spec\.ts$/ };

function specFiles(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return specFiles(dir, p);
    return e.name.endsWith('.spec.ts') ? [p] : [];
  });
}

function update(reports) {
  const out = { browser: {}, electron: {} };
  for (const f of reports) {
    const target = path.basename(f).includes('electron') ? 'electron' : 'browser';
    const report = JSON.parse(fs.readFileSync(f, 'utf8'));
    const walk = (s) => {
      for (const sp of s.specs || []) for (const t of sp.tests || []) {
        out[target][sp.file] = (out[target][sp.file] || 0) + (t.results || []).reduce((a, r) => a + r.duration, 0);
      }
      (s.suites || []).forEach(walk);
    };
    walk({ suites: report.suites });
  }
  for (const t of Object.keys(out)) for (const k of Object.keys(out[t])) out[t][k] = Math.round(out[t][k]);
  fs.writeFileSync(DURATIONS, JSON.stringify(out, null, 1) + '\n');
  console.log(`wrote ${path.relative(ROOT, DURATIONS)}`);
}

function shard(target, i, n) {
  if (!SKIP[target] || !(i >= 1 && i <= n)) { console.error('usage: e2e-shard.js <browser|electron> <i> <n>'); process.exit(2); }
  const known = fs.existsSync(DURATIONS) ? JSON.parse(fs.readFileSync(DURATIONS, 'utf8'))[target] || {} : {};
  const sorted = Object.values(known).sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 1;
  const files = specFiles(DIR).filter((f) => !SKIP[target].test(f)).map((f) => ({ f, ms: known[f] ?? median }));
  files.sort((a, b) => b.ms - a.ms || a.f.localeCompare(b.f)); // longest first, name breaks ties: the same split in every job
  const bins = Array.from({ length: n }, () => ({ ms: 0, files: [] }));
  for (const x of files) {
    const lightest = bins.reduce((m, b) => (b.ms < m.ms ? b : m));
    lightest.ms += x.ms;
    lightest.files.push(x.f);
  }
  const mine = bins[i - 1];
  console.error(`[shard ${target} ${i}/${n}] ${mine.files.length} files, about ${(mine.ms / 60000).toFixed(1)} min (jobs range ${(Math.min(...bins.map((b) => b.ms)) / 60000).toFixed(1)}-${(Math.max(...bins.map((b) => b.ms)) / 60000).toFixed(1)} min)`);
  console.log(mine.files.map((f) => `tests/e2e/${f}`).join(' '));
}

const [a, b, c] = process.argv.slice(2);
if (a === '--update') update(process.argv.slice(3));
else shard(a, parseInt(b, 10), parseInt(c, 10));
