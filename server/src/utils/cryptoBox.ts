import crypto from 'crypto';
import { getCertKey } from './secrets';

const ALGO = 'aes-256-gcm';

export function isEncrypted(value: string): boolean {
  return typeof value === 'string' && value.startsWith('v1.gcm.');
}

export function seal(plaintext: string): string {
  const KEY_HEX = getCertKey() || '';
  if (!KEY_HEX) throw new Error('CERT_ENCRYPTION_KEY is required to seal data');
  if (KEY_HEX.length !== 64) throw new Error('CERT_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  
  const key = Buffer.from(KEY_HEX, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  
  let encrypted = cipher.update(plaintext, 'utf8', 'base64');
  encrypted += cipher.final('base64');
  const authTag = cipher.getAuthTag().toString('base64');
  
  // Format: v1.gcm.IV.AUTHTAG.CIPHERTEXT
  return `v1.gcm.${iv.toString('base64')}.${authTag}.${encrypted}`;
}

function keyFromHex(hex: string): Buffer {
  if (hex.length !== 64) throw new Error('CERT_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  return Buffer.from(hex, 'hex');
}

/** Keys retired by a rotation (CERT_ENCRYPTION_KEY_PREVIOUS, comma separated). Only used to read old values. */
function previousKeys(): string[] {
  return (process.env.CERT_ENCRYPTION_KEY_PREVIOUS || '').split(',').map((k) => k.trim()).filter(Boolean);
}

function openWith(sealed: string, hex: string): string {
  const parts = sealed.split('.');
  if (parts.length !== 5) throw new Error('Invalid encrypted data format');
  const [, , ivB64, authB64, cipherB64] = parts;
  const decipher = crypto.createDecipheriv(ALGO, keyFromHex(hex), Buffer.from(ivB64, 'base64'), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(authB64, 'base64'));
  let decrypted = decipher.update(cipherB64, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

/** Opens with the current key, then with each previous key (key rotation). */
export function open(sealed: string): string {
  if (!isEncrypted(sealed)) return sealed; // Support legacy plaintext
  const current = getCertKey() || '';
  if (!current) throw new Error('CERT_ENCRYPTION_KEY is required to open data');
  let firstError: unknown;
  for (const hex of [current, ...previousKeys()]) {
    try {
      return openWith(sealed, hex);
    } catch (e) {
      firstError ??= e;
    }
  }
  throw firstError;
}

/** True when the value is sealed with a retired key, so it should be sealed again with the current one. */
export function needsReseal(sealed: string): boolean {
  if (!isEncrypted(sealed)) return false;
  try {
    openWith(sealed, getCertKey() || '');
    return false;
  } catch {
    return true;
  }
}
