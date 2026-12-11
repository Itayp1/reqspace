/** Shared by the encrypted exports and imports of the admin page (system backup, workspace export). */
import { apiErrorMessage } from './apiError';

// The password travels in a header (the body is the raw file); base64 keeps non-ASCII passwords intact.
export const pwHeader = (pw: string) => btoa(String.fromCharCode(...new TextEncoder().encode(pw)));

// A failed download comes back as a Blob; read the server's message out of it.
export async function errorText(e: any, fallback: string) {
  const data = e?.response?.data;
  if (data instanceof Blob) {
    try { return JSON.parse(await data.text()).message || fallback; } catch { return fallback; }
  }
  return apiErrorMessage(e, fallback);
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
