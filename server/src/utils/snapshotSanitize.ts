import { maskRequest, maskResponseHeaders, maskSecretText } from './secretMasks';

/** What a saved response keeps (secrets masked, body capped, binary dropped). No database: the guest-mode browser build runs it too. */

export const MAX_SNAPSHOT_BODY_BYTES = 512 * 1024;
export const MAX_SNAPSHOTS_PER_REQUEST = 50;

export interface SnapshotRequestData {
  method: string; url: string; resolvedUrl?: string;
  params?: { key: string; value: string; enabled?: boolean; [k: string]: unknown }[];
  headers?: { key: string; value: string; enabled?: boolean; [k: string]: unknown }[];
  auth?: any; body?: any;
}

export interface SnapshotInput {
  name: string; description?: string; isSample?: boolean; includeSecrets?: boolean;
  request: SnapshotRequestData;
  response: { status: number; statusText: string; headers: Record<string, string | string[]>; body: string; isBase64?: boolean; bodyTruncated?: boolean; responseTime: number; size: number };
}

/** A saved response as it leaves in an export without secrets: request, response headers and credentials written in the response body. */
export function maskSnapshot(request: SnapshotRequestData, headers: Record<string, string | string[]>, body: string | null) {
  return { request: maskRequest(request), headers: maskResponseHeaders(headers), body: body === null ? null : maskSecretText(body) };
}

/** What is stored: secrets masked unless kept, the body capped at 512 KB, a binary body dropped (headers, size and type stay). */
export function sanitizeSnapshot(input: SnapshotInput) {
  const keep = !!input.includeSecrets;
  const request: SnapshotRequestData = {
    method: String(input.request.method || 'GET').slice(0, 20), url: input.request.url ?? '',
    ...(input.request.resolvedUrl ? { resolvedUrl: input.request.resolvedUrl } : {}),
    params: input.request.params ?? [], headers: input.request.headers ?? [], auth: input.request.auth ?? { type: 'none' }, body: input.request.body ?? { mode: 'none' },
  };
  const binary = !!input.response.isBase64;
  let body: string | null = binary ? null : String(input.response.body ?? '');
  // An imported example that was already cut stays marked as cut.
  let bodyTruncated = !binary && !!input.response.bodyTruncated;
  if (body !== null && new TextEncoder().encode(body).length > MAX_SNAPSHOT_BODY_BYTES) {
    body = new TextDecoder().decode(new TextEncoder().encode(body).subarray(0, MAX_SNAPSHOT_BODY_BYTES)).replace(/�$/, '');
    bodyTruncated = true;
  }
  return {
    request: keep ? request : maskRequest(request),
    responseHeaders: keep ? (input.response.headers ?? {}) : maskResponseHeaders(input.response.headers ?? {}),
    responseBody: body, bodyTruncated, binary, secretsIncluded: keep,
  };
}

