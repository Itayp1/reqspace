import { QueryInterface } from 'sequelize';
import { isEncrypted, needsReseal } from './cryptoBox';
import { sealValue, sealJson, SECRET_COLUMNS } from './fieldSecrets';
import { getCertKey } from './secrets';
import { sealConfigSecrets } from '../repositories/SystemConfigRepository';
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
  const [rows] = await qi.sequelize.query('SELECT id, auth, proxy FROM system_config');
  for (const row of rows as any[]) {
    let auth: any;
    let proxy: any;
    try {
      auth = JSON.parse(row.auth);
      proxy = JSON.parse(row.proxy);
    } catch {
      continue;
    }
    const before = JSON.stringify([auth, proxy]);
    sealConfigSecrets(auth, proxy);
    if (JSON.stringify([auth, proxy]) === before) continue;
    await qi.sequelize.query('UPDATE system_config SET auth = :auth, proxy = :proxy WHERE id = :id', {
      replacements: { auth: JSON.stringify(auth), proxy: JSON.stringify(proxy), id: row.id },
    });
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
    for (const [column, kind] of Object.entries(columns)) {
      const c = qi.quoteIdentifier(column);
      const [rows] = await qi.sequelize.query(`SELECT id, ${c} AS v FROM ${t} WHERE ${c} IS NOT NULL`);
      for (const row of rows as any[]) {
        const next = sealJson(kind, row.v);
        if (next === row.v) continue;
        await qi.sequelize.query(`UPDATE ${t} SET ${c} = :v WHERE id = :id`, { replacements: { v: next, id: row.id } });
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
