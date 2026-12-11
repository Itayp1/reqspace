import type { RequestBody } from '../store/requestStore';
import { fileBytes, hasFile, useFileStore, type FileRef } from '../store/fileStore';
import { useEnvironmentStore } from '../store/environmentStore';
import { fileVariables } from './variables';
import type { FileValue } from './varScopes';

/** What the transports take: the bytes stay a Blob/File all the way (never one big base64 string). */
export type FilePart = { type: 'file'; key: string; filename: string; blob: Blob; var?: string };
export type BinaryBody = { _isBinary: true; blob: Blob; filename: string; contentType: string; var?: string };

export class FileMissingError extends Error {
  constructor(key: string, message = `The file for "${key}" was not saved. Choose it again, or turn the row off.`) {
    super(message);
    this.name = 'FileMissingError';
  }
}

const envLabel = () => {
  const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
  return environments.find((e) => e._id === activeEnvironmentId)?.name ?? 'Global (no environment chosen)';
};
export const tempGoneText = (name: string) => `{{${name}}} was a temporary file of a window that was closed or reloaded. Choose the file again.`;

/** Why the file variable `name` cannot give a file now, or null. `files` = the file variables in force. */
export function variableProblem(name: string, key: string, files: Map<string, FileValue> = fileVariables()): string | null {
  const f = files.get(name);
  if (f?.temp || f?.sha256) return null;
  return name.startsWith('temp.') ? tempGoneText(name) : `The file for "${key}" comes from {{${name}}}, which is not set in ${envLabel()}.`;
}

/** Why the body's files cannot be sent (the first enabled file row, or the binary body, with nothing to send), or null. */
export function fileProblem(body: RequestBody | undefined | null): string | null {
  const entries: [string, FileRef & { var?: string }][] = body?.mode === 'form-data' ? (body.formData ?? []).filter((i) => i.enabled && i.key && i.type === 'file').map((i) => [i.key, i])
    : body?.mode === 'binary' && body.binary ? [['binary body', body.binary]] : [];
  if (!entries.length) return null;
  let files: Map<string, FileValue> | undefined;
  for (const [key, e] of entries) {
    const why = e.var ? variableProblem(e.var, key, files ??= fileVariables()) : hasFile(e) ? null : new FileMissingError(key).message;
    if (why) return why;
  }
  return null;
}

/** The bytes and description of the file variable a row names. The temporary one is the picked File itself. */
async function variableFile(name: string, key: string): Promise<{ blob: Blob; value: FileValue }> {
  const value = fileVariables().get(name);
  const why = variableProblem(name, key, new Map(value ? [[name, value]] : []));
  if (why || !value) throw new FileMissingError(key, why ?? '');
  const blob = value.temp ? useFileStore.getState().temp[value.temp]?.file : await fileBytes(value).catch(() => null);
  if (!blob) throw new FileMissingError(key, `The file of {{${name}}} is no longer stored. Choose it again.`);
  return { blob, value };
}

export async function filePart(key: string, row: FileRef & { value: string; var?: string }): Promise<FilePart> {
  if (row.var) {
    const { blob, value } = await variableFile(row.var, key);
    return { type: 'file', key, filename: value.name || 'file', blob, var: row.var };
  }
  const blob = await fileBytes(row).catch(() => null);
  if (!blob) throw new FileMissingError(key);
  return { type: 'file', key, filename: row.value || 'file', blob };
}

/** The binary body to send, and the Content-Type it carries unless the user set the header. */
export async function binaryBody(body: RequestBody, headers: Record<string, string>): Promise<BinaryBody | undefined> {
  const ref = body.binary;
  if (!ref) return undefined;
  const fromVar = ref.var ? await variableFile(ref.var, 'binary body') : null;
  const blob = fromVar ? fromVar.blob : await fileBytes(ref).catch(() => null);
  if (!blob) throw new FileMissingError('binary body');
  const contentType = (fromVar ? fromVar.value.contentType : ref.contentType) || blob.type || 'application/octet-stream';
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = contentType;
  return { _isBinary: true, blob, filename: fromVar ? fromVar.value.name : ref.filename ?? 'file', contentType, ...(ref.var ? { var: ref.var } : {}) };
}
