import { QueryInterface } from 'sequelize';
import { isEncrypted, needsReseal } from './cryptoBox';
import { sealValue, sealJson, countJsonSecrets, emptyCounts, secretState, SecretCounts, SECRET_COLUMNS } from './fieldSecrets';
import { getCertKey } from './secrets';
import { sealConfigSecrets, mapSecrets } from '../repositories/SystemConfigRepository';
import { getSequelize } from '../db/sequelize';

const CERT_KEY_RE = /^[0-9a-fA-F]{64}$/;

function hasUsableKey(): boolean {
  const key = getCertKey();
  return !!key && CERT_KEY_RE.test(key);
}

/** Seals client-certificate keys and passphrases still stored in plaintext. Safe to run repeatedly. */
export async function sealClientCertificates(qi: QueryInterface): Promise<void> {
  if (!hasUsableKey()) return;
  const col = qi.quoteIdentifier('clientCertificates');
  const [users] = await qi.sequelize.query(`SELECT id, ${col} FROM users WHERE ${col} IS NOT NULL`);

  for (const user of users as any[]) {
    if (!user.clientCertificates) continue;
    let certs;
    try {
      certs = typeof user.clientCertificates === 'string' ? JSON.parse(user.clientCertificates) : user.clientCertificates;
    } catch {
      continue;
    }
    let changed = false;
    for (const cert of certs) {
      if (cert.key && (!isEncrypted(cert.key) || needsReseal(cert.key))) {
        cert.key = sealValue(cert.key);
        changed = true;
      }
      if (cert.passphrase && (!isEncrypted(cert.passphrase) || needsReseal(cert.passphrase))) {
        cert.passphrase = sealValue(cert.passphrase);
        changed = true;
      }
    }
    if (changed) {
      await qi.sequelize.query(`UPDATE users SET ${col} = :certs WHERE id = :id`, {
        replacements: { certs: JSON.stringify(certs), id: user.id },
      });
    }
  }
}

/**
 * Seals the credentials stored in system_config (OAuth client secrets, SMTP password, proxy
 * password) that were written as plaintext. It works on the raw stored rows and never decrypts,
 * so a wrong key cannot turn existing ciphertext into empty values. Already sealed values are left alone.
 */
export async function sealSystemConfig(qi: QueryInterface): Promise<void> {
  if (!hasUsableKey()) return;
  const [rows] = await qi.sequelize.query('SELECT id, auth, proxy, server FROM system_config');
  for (const row of rows as any[]) {
    let auth: any;
    let proxy: any;
    let server: any = null;
    try {
      auth = JSON.parse(row.auth);
      proxy = JSON.parse(row.proxy);
      server = row.server ? JSON.parse(row.server) : null;
    } catch {
      continue;
    }
    const before = JSON.stringify([auth, proxy, server]);
    sealConfigSecrets(auth, proxy, server);
    if (JSON.stringify([auth, proxy, server]) === before) continue;
    await qi.sequelize.query('UPDATE system_config SET auth = :auth, proxy = :proxy, server = :server WHERE id = :id', {
      replacements: { auth: JSON.stringify(auth), proxy: JSON.stringify(proxy), server: server ? JSON.stringify(server) : null, id: row.id },
    });
  }
}

/** The rows of one secret column as { id, v }, a few hundred at a time: history can be far larger than memory. */
async function* columnRows(qi: QueryInterface, table: string, column: string): AsyncGenerator<{ id: string; v: any }> {
  const t = qi.quoteIdentifier(table);
  const c = qi.quoteIdentifier(column);
  const [ids] = await qi.sequelize.query(`SELECT id FROM ${t} WHERE ${c} IS NOT NULL`);
  for (let i = 0; i < ids.length; i += 200) {
    const [rows] = await qi.sequelize.query(`SELECT id, ${c} AS v FROM ${t} WHERE id IN (:ids)`, { replacements: { ids: (ids as any[]).slice(i, i + 200).map((r) => r.id) } });
    yield* rows as { id: string; v: any }[];
  }
}

/**
 * Seals the secrets inside the JSON columns (secret variables, auth blocks, personal proxy password)
 * that are still plaintext, and re-seals those sealed with a retired key (rotation). Works on raw rows
 * and never opens a value that is already sealed with the current key.
 */
export async function sealJsonColumnSecrets(qi: QueryInterface): Promise<void> {
  if (!hasUsableKey()) return;
  for (const [table, columns] of Object.entries(SECRET_COLUMNS)) {
    const t = qi.quoteIdentifier(table);
    // Migration 030 runs this before later migrations add newer columns (031: shared_links.variables), and some
    // tables may not exist yet; skip what is missing - the boot pass seals it once the column exists.
    const existing = await qi.describeTable(table).catch(() => null);
    if (!existing) continue;
    for (const [column, kind] of Object.entries(columns)) {
      if (!(column in existing)) continue;
      const c = qi.quoteIdentifier(column);
      for await (const row of columnRows(qi, table, column)) {
        const next = sealJson(kind, row.v);
        if (next === row.v) continue;
        // Only if the value is still what was read: a save made meanwhile wins, and the next run picks the row up.
        await qi.sequelize.query(`UPDATE ${t} SET ${c} = :v WHERE id = :id AND ${c} = :old`, { replacements: { v: next, id: row.id, old: row.v } });
      }
    }
  }
}

/** Seals whatever the configured key allows. Runs at every boot, so plaintext left behind gets sealed once a key exists. */
export async function sealPendingSecrets(): Promise<void> {
  const qi = getSequelize().getQueryInterface();
  await sealClientCertificates(qi);
  await sealSystemConfig(qi);
  await sealJsonColumnSecrets(qi);
}

/** Boot-time sealing: a failure is logged and never blocks or crashes startup; the next boot retries. */
export async function sealPendingSecretsAtBoot(): Promise<void> {
  try {
    await sealPendingSecrets();
  } catch (err: any) {
    console.error('Sealing stored secrets at boot failed:', err?.message ?? err);
  }
}

export interface SecretsStatus extends SecretCounts {
  keyConfigured: boolean;
  /** Values that still need the action: plaintext or sealed with a retired key. */
  pending: number;
}

/** Counts every stored secret by state. Read-only. */
export async function secretsStatus(): Promise<SecretsStatus> {
  const qi = getSequelize().getQueryInterface();
  const counts = emptyCounts();
  const tally = (v: string) => { counts[secretState(v)]++; return v; };

  for (const [table, columns] of Object.entries(SECRET_COLUMNS)) {
    for (const [column, kind] of Object.entries(columns)) {
      for await (const row of columnRows(qi, table, column)) countJsonSecrets(kind, row.v, counts);
    }
  }
  const certCol = qi.quoteIdentifier('clientCertificates');
  const [certRows] = await qi.sequelize.query(`SELECT ${certCol} AS v FROM users WHERE ${certCol} IS NOT NULL`);
  for (const row of certRows as any[]) {
    try {
      const certs = typeof row.v === 'string' ? JSON.parse(row.v) : row.v;
      for (const cert of certs) for (const f of ['key', 'passphrase']) if (cert?.[f]) tally(cert[f]);
    } catch { /* not a certificate list */ }
  }
  const [cfgRows] = await qi.sequelize.query('SELECT auth, proxy, server FROM system_config');
  for (const row of cfgRows as any[]) {
    try {
      mapSecrets(JSON.parse(row.auth), JSON.parse(row.proxy), tally, row.server ? JSON.parse(row.server) : undefined);
    } catch { /* unreadable row */ }
  }
  return { ...counts, keyConfigured: hasUsableKey(), pending: counts.plaintext + counts.previousKey };
}

/** The admin action: seals plaintext and re-seals values sealed with a retired key. Returns the state before and after. */
export async function resealAllSecrets(): Promise<{ before: SecretsStatus; after: SecretsStatus }> {
  const before = await secretsStatus();
  if (before.keyConfigured) await sealPendingSecrets();
  return { before, after: await secretsStatus() };
}
