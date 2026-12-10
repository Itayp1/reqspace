import type { RequestBody } from '../store/requestStore';
import { fileBytes, hasFile, type FileRef } from '../store/fileStore';

/** What the transports take: the bytes stay a Blob/File all the way (never one big base64 string). */
export type FilePart = { type: 'file'; key: string; filename: string; blob: Blob };
export type BinaryBody = { _isBinary: true; blob: Blob; filename: string; contentType: string };

export class FileMissingError extends Error {
  constructor(key: string) {
    super(`The file for "${key}" was not saved. Choose it again, or turn the row off.`);
    this.name = 'FileMissingError';
  }
}

/** The first enabled file row (or the binary body) that has no bytes to send. */
export function missingFileKey(body: RequestBody | undefined | null): string | null {
  if (body?.mode === 'form-data') return body.formData?.find((i) => i.enabled && i.key && i.type === 'file' && !hasFile(i))?.key ?? null;
  if (body?.mode === 'binary') return body.binary && !hasFile(body.binary) ? 'binary body' : null;
  return null;
}

export async function filePart(key: string, row: FileRef & { value: string }): Promise<FilePart> {
  const blob = await fileBytes(row).catch(() => null);
  if (!blob) throw new FileMissingError(key);
  return { type: 'file', key, filename: row.value || 'file', blob };
}

/** The binary body to send, and the Content-Type it carries unless the user set the header. */
export async function binaryBody(body: RequestBody, headers: Record<string, string>): Promise<BinaryBody | undefined> {
  const ref = body.binary;
  if (!ref) return undefined;
  const blob = await fileBytes(ref).catch(() => null);
  if (!blob) throw new FileMissingError('binary body');
  const contentType = ref.contentType || blob.type || 'application/octet-stream';
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = contentType;
  return { _isBinary: true, blob, filename: ref.filename, contentType };
}
