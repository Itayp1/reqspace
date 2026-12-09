/**
 * Break-glass admin recovery: `node dist/cli/admin.js` inside the server container/pod.
 *
 * Makes an account a super admin with a password, so someone can sign in again when SSO is broken
 * and nobody remembers an admin password. Runs no migrations; the server must have started once.
 *
 *   node dist/cli/admin.js                       interactive
 *   REQSPACE_ADMIN_PASSWORD=... node dist/cli/admin.js --email a@b.co --yes
 *   echo -n "$PW" | node dist/cli/admin.js --email a@b.co --password-stdin --yes
 *
 * Exit codes: 0 done, 1 error, 2 bad input or the operator said no.
 */
import fs from 'fs';
import readline from 'readline';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../utils/bcryptRounds';
import { UserRepository } from '../repositories/UserRepository';
import { logAudit } from '../repositories/AuditLogRepository';
import { SqlSystemConfig } from '../db/sql-models';

export interface RecoveryIO {
  ask(question: string): Promise<string>;
  /** Reads a secret: nothing (or `*`) is echoed. */
  askHidden(question: string): Promise<string>;
  log(line: string): void;
}

export interface RecoveryOptions {
  email?: string;
  /** Preset password (non-interactive); asked twice and hidden when absent. */
  password?: string;
  /** Answer yes to every question. */
  yes?: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const PASSWORD_TRIES = 3;

class Stop extends Error {
  constructor(public code: number, message: string) { super(message); }
}

/** Core of the CLI; the database must already be connected. Returns the exit code. */
export async function runAdminRecovery(io: RecoveryIO, opts: RecoveryOptions = {}): Promise<number> {
  try {
    return await recover(io, opts);
  } catch (e) {
    if (e instanceof Stop) {
      io.log(e.message);
      return e.code;
    }
    throw e;
  }
}

async function recover(io: RecoveryIO, opts: RecoveryOptions): Promise<number> {
  const confirm = async (question: string, defaultYes: boolean): Promise<boolean> => {
    if (opts.yes) return true;
    const a = (await io.ask(`${question} (${defaultYes ? 'Y/n' : 'y/N'}) `)).trim().toLowerCase();
    return a === '' ? defaultYes : a === 'y' || a === 'yes';
  };

  const typed = (opts.email ?? (await io.ask('Email: '))).trim().toLowerCase();
  // An existing account is accepted as typed (the seeded admin signs in as plain "admin"); a new one needs a real address.
  const existing = typed ? await UserRepository.findByEmail(typed) : null;
  if (!existing && !EMAIL_RE.test(typed)) throw new Stop(2, 'That is not a valid email address.');

  let name = '';
  if (existing) {
    io.log(`User exists (${existing.isSuperAdmin ? 'admin' : 'not admin'}, ${existing.status}, sign-in: ${existing.authType}).`);
    if (!(await confirm('Make this account a super admin and set a new password?', false))) throw new Stop(2, 'Nothing changed.');
  } else {
    const fallback = typed.split('@')[0];
    name = opts.yes ? fallback : (await io.ask(`No such user. Name for the new admin [${fallback}]: `)).trim() || fallback;
  }

  const password = await readPassword(io, opts.password);

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  let userId: string;
  if (existing) {
    userId = existing.id;
    await UserRepository.update(existing.id, {
      passwordHash,
      authType: 'password',
      isSuperAdmin: true,
      status: 'active',
      mustChangePassword: false,
      tokenVersion: (existing.tokenVersion ?? 0) + 1, // signs out every session issued before
    } as any);
  } else {
    const created = await UserRepository.create({
      name, email: typed, passwordHash, authType: 'password', isSuperAdmin: true, status: 'active', mustChangePassword: false,
    });
    userId = created.id;
    const { createPersonalWorkspace } = await import('../middleware/auth');
    await createPersonalWorkspace(created);
  }

  let reEnabled = false;
  const cfg = await SqlSystemConfig.findOne();
  if (cfg) {
    // The raw JSON is edited, not the decrypted settings: it holds sealed secrets that must stay byte for byte.
    const auth = JSON.parse(cfg.auth);
    if (auth.disableAdminLogin === true
      && await confirm('Admin password sign-in is turned off (SSO only). Turn it back on?', true)) {
      auth.disableAdminLogin = false;
      cfg.auth = JSON.stringify(auth);
      await cfg.save();
      reEnabled = true;
    }
  }

  await logAudit(userId, 'admin.cli_recovery', {
    targetType: 'user',
    targetId: userId,
    details: { email: typed, result: existing ? 'updated' : 'created', adminPasswordLoginReEnabled: reEnabled },
  });

  io.log('');
  io.log(`${existing ? 'Updated' : 'Created'} ${typed}: super admin, password sign-in, active.`);
  if (reEnabled) io.log('Admin password sign-in is turned back on.');
  if (existing) io.log('Earlier sessions of this account are signed out.');
  io.log('Takes effect within 30 seconds.');
  return 0;
}

async function readPassword(io: RecoveryIO, preset?: string): Promise<string> {
  if (preset !== undefined) {
    if (preset.length < MIN_PASSWORD) throw new Stop(2, `The password needs at least ${MIN_PASSWORD} characters.`);
    return preset;
  }
  for (let i = 1; i <= PASSWORD_TRIES; i++) {
    const a = await io.askHidden('New password: ');
    const b = await io.askHidden('Repeat password: ');
    if (a.length < MIN_PASSWORD) io.log(`The password needs at least ${MIN_PASSWORD} characters.`);
    else if (a !== b) io.log('The two entries do not match.');
    else return a;
  }
  throw new Stop(2, 'Too many attempts. Nothing changed.');
}

// ── command line wiring ──────────────────────────────────────────────────────

function describeDb(cfg: ReturnType<typeof import('../db/dbConfig').getDbConfig>): string {
  if (cfg.type === 'sqlite') return `sqlite, file ${cfg.storagePath}`;
  let host = cfg.host;
  let port = cfg.port;
  if (cfg.connectionString) {
    try { const u = new URL(cfg.connectionString); host = u.hostname; port = u.port ? Number(u.port) : port; } catch { host = '(from connection string)'; }
  }
  return `${cfg.type}, host ${host}${port ? `:${port}` : ''}`;
}

function parseArgs(argv: string[]): { email?: string; yes: boolean; passwordStdin: boolean } {
  const out = { email: undefined as string | undefined, yes: false, passwordStdin: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes' || a === '-y') out.yes = true;
    else if (a === '--password-stdin') out.passwordStdin = true;
    else if (a === '--email') out.email = argv[++i];
    else if (a.startsWith('--email=')) out.email = a.slice('--email='.length);
    else if (a.startsWith('--password')) throw new Stop(2, 'Never pass the password as an argument. Use REQSPACE_ADMIN_PASSWORD or --password-stdin.');
    else throw new Stop(2, `Unknown argument ${a}. Usage: admin.js [--email <e>] [--yes] [--password-stdin]`);
  }
  if (out.email !== undefined && !out.email.trim()) throw new Stop(2, '--email needs a value.');
  return out;
}

/** Line reader over stdin; the same queue serves visible and hidden questions. */
function terminalIO(): RecoveryIO & { close(): void } {
  const tty = !!process.stdin.isTTY;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
  let muted = false;
  if (tty) { // while muted, readline's own echo of typed characters is dropped
    const rlAny = rl as any;
    const write = rlAny._writeToOutput.bind(rl);
    rlAny._writeToOutput = (s: string) => { if (!muted) write(s); };
  }
  const lines: string[] = [];
  const waiting: Array<(l: string | null) => void> = [];
  let closed = false;
  rl.on('line', (l) => { const w = waiting.shift(); if (w) w(l); else lines.push(l); });
  rl.on('close', () => { closed = true; while (waiting.length) waiting.shift()!(null); });
  const next = (): Promise<string> => new Promise((resolve, reject) => {
    const got = (l: string | null) => (l === null ? reject(new Stop(2, '\nInput ended.')) : resolve(l));
    if (lines.length) got(lines.shift()!);
    else if (closed) got(null);
    else waiting.push(got);
  });
  return {
    log: (l) => console.log(l),
    ask: (q) => { process.stdout.write(q); return next(); },
    askHidden: async (q) => {
      process.stdout.write(q);
      muted = true;
      try { return await next(); } finally { muted = false; if (tty) process.stdout.write('\n'); }
    },
    close: () => rl.close(),
  };
}

async function main(): Promise<number> {
  await import('../loadEnv');
  const { getDbConfig } = await import('../db/dbConfig');
  const { initSequelize } = await import('../db/sequelize');
  const { initSqlModels, SqlUser } = await import('../db/sql-models');

  const args = parseArgs(process.argv.slice(2));
  let password: string | undefined;
  if (args.email !== undefined) {
    if (args.passwordStdin) password = fs.readFileSync(0, 'utf8').split(/\r?\n/)[0];
    else if (process.env.REQSPACE_ADMIN_PASSWORD) password = process.env.REQSPACE_ADMIN_PASSWORD;
  } else if (args.passwordStdin) {
    throw new Stop(2, '--password-stdin needs --email.');
  }

  const config = getDbConfig();
  console.log(`Database: ${describeDb(config)}`);
  if (config.type === 'sqlite' && !fs.existsSync(config.storagePath!)) {
    throw new Stop(1, 'The database file does not exist. Start the server once first.');
  }
  const sq = initSequelize(config);
  initSqlModels();
  try {
    await sq.authenticate();
    try { await SqlUser.count(); } catch { throw new Stop(1, 'The users table does not exist. Start the server once first.'); }
    const io = terminalIO();
    // With a piped password, stdin is spent: any question that still needs an answer ends the run (exit 2).
    try {
      return await runAdminRecovery(io, { email: args.email, password, yes: args.yes });
    } finally {
      io.close();
    }
  } finally {
    await sq.close().catch(() => {});
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      if (e instanceof Stop) { console.error(e.message); process.exit(e.code); }
      console.error(`Failed: ${e instanceof Error ? e.message : e}`);
      process.exit(1);
    },
  );
}
