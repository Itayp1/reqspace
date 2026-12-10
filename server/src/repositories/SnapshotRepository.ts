import { Op, type Transaction } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';
import { SqlRequestSnapshot, SqlUser } from '../db/sql-models';
import { SECRET_HEADER } from '../utils/fieldSecrets';
import { FileRepository, bodyHashes, withoutHashes } from './FileRepository';

/** A request snapshot ("Save to request"): the request as written plus the response it got. */

export const SNAPSHOT_MASK = '••••••';
export const MAX_SNAPSHOTS_PER_REQUEST = 50;
export const MAX_SNAPSHOT_BODY_BYTES = 512 * 1024;

const AUTH_SECRET_FIELDS: Record<string, string[]> = {
  bearer: ['token'], basic: ['password'], apikey: ['value'], oauth2: ['token', 'accessToken', 'refreshToken', 'clientSecret', 'password', 'codeVerifier'], ntlm: ['password'],
  header: ['value'],
};
const SECRET_NAME = '(?:password|passwd|pwd|secret|client_?secret|token|access_?token|refresh_?token|id_?token|api_?key|binarysecuritytoken|signature)';
const XML_SECRET = new RegExp(`(<(?:[\\w.-]+:)?${SECRET_NAME}(?:\\s[^<>]*)?>)([^<]+)(</)`, 'gi');
const JSON_SECRET = new RegExp(`("${SECRET_NAME}"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`, 'gi');
const isVar = (v: string) => /^\s*\{\{[^}]+\}\}\s*$/.test(v);

/** Credentials written out in a body: the text of <wsse:Password>, <token> ... and JSON "password" / "access_token" ... values. */
export function maskSecretText(text: string): string {
  return String(text ?? '').replace(XML_SECRET, (m, open, v, close) => (isVar(v) ? m : `${open}${SNAPSHOT_MASK}${close}`))
    .replace(JSON_SECRET, (m, open, v, close) => (isVar(v) ? m : `${open}${SNAPSHOT_MASK}${close}`));
}

/** user:password@ in a URL is a credential. */
export const stripUserinfo = (url: string): string => String(url ?? '').replace(/^([a-z][\w+.-]*:\/\/)[^/?#@]*@/i, '$1');
// Query and form fields whose value is a credential by its name.
const SECRET_FIELD = /^(api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|client[-_]?secret|password|passwd|pwd|signature|sig)$/i;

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

export interface ISnapshotSummary {
  _id: string; id: string; requestId: string; collectionId: string; workspaceId: string;
  name: string; description: string | null; status: number; statusText: string | null;
  isSample: boolean; secretsIncluded: boolean; bodyTruncated: boolean; binary: boolean;
  responseTime: number; responseSize: number;
  createdBy: string; createdByName: string | null; createdAt: Date; updatedAt: Date;
}

export interface ISnapshotRecord extends ISnapshotSummary {
  request: SnapshotRequestData;
  response: { status: number; statusText: string | null; headers: Record<string, string | string[]>; body: string | null; responseTime: number; size: number; bodyTruncated: boolean; binary: boolean };
}

const maskQuery = (url: string): string => url.replace(/([?&])([^=&#]+)=([^&#]*)/g, (m, sep, k, v) => (SECRET_FIELD.test(decodeSafe(k)) && v && !/^\{\{[^}]+\}\}$/.test(v) ? `${sep}${k}=${SNAPSHOT_MASK}` : m));
const decodeSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** The request without credentials: auth secrets, credential headers, query/form fields named like a secret. */
export function maskRequest(r: SnapshotRequestData): SnapshotRequestData {
  const out: SnapshotRequestData = JSON.parse(JSON.stringify(r));
  if (out.auth && typeof out.auth === 'object') {
    for (const [type, fields] of Object.entries(AUTH_SECRET_FIELDS)) for (const f of fields) if (out.auth[type] && out.auth[type][f]) out.auth[type][f] = SNAPSHOT_MASK;
  }
  out.headers = (out.headers ?? []).map((h) => (SECRET_HEADER.test(String(h.key ?? '')) && h.value && !isVar(h.value) ? { ...h, value: SNAPSHOT_MASK } : h));
  out.params = (out.params ?? []).map((p) => (SECRET_FIELD.test(String(p.key ?? '')) && p.value && !/^\{\{[^}]+\}\}$/.test(p.value) ? { ...p, value: SNAPSHOT_MASK } : p));
  out.url = maskQuery(stripUserinfo(out.url ?? ''));
  if (out.resolvedUrl) out.resolvedUrl = maskQuery(stripUserinfo(out.resolvedUrl));
  if (out.body?.mode === 'raw' && typeof out.body.raw === 'string') out.body.raw = maskSecretText(out.body.raw);
  for (const list of ['formData', 'urlencoded'] as const) {
    if (Array.isArray(out.body?.[list])) out.body[list] = out.body[list].map((f: any) => (SECRET_FIELD.test(String(f?.key ?? '')) && f?.value ? { ...f, value: SNAPSHOT_MASK } : f));
  }
  return out;
}

export function maskResponseHeaders(h: Record<string, string | string[]>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k] = SECRET_HEADER.test(k) ? (Array.isArray(v) ? v.map(() => SNAPSHOT_MASK) : SNAPSHOT_MASK) : v;
  return out;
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
  if (body !== null && Buffer.byteLength(body) > MAX_SNAPSHOT_BODY_BYTES) {
    body = Buffer.from(body).subarray(0, MAX_SNAPSHOT_BODY_BYTES).toString('utf8').replace(/�$/, '');
    bodyTruncated = true;
  }
  return {
    request: keep ? request : maskRequest(request),
    responseHeaders: keep ? (input.response.headers ?? {}) : maskResponseHeaders(input.response.headers ?? {}),
    responseBody: body, bodyTruncated, binary, secretsIncluded: keep,
  };
}

function summary(s: any, names: Map<string, string>): ISnapshotSummary {
  return {
    _id: s.id, id: s.id, requestId: s.requestId, collectionId: s.collectionId, workspaceId: s.workspaceId,
    name: s.name, description: s.description ?? null, status: s.responseStatus, statusText: s.responseStatusText ?? null,
    isSample: !!s.isSample, secretsIncluded: !!s.secretsIncluded, bodyTruncated: !!s.bodyTruncated, binary: !!s.binary,
    responseTime: s.responseTime, responseSize: s.responseSize,
    createdBy: s.createdBy, createdByName: names.get(s.createdBy) ?? null, createdAt: s.createdAt, updatedAt: s.updatedAt,
  };
}

async function authorNames(ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Map();
  const users = await SqlUser.findAll({ where: { id: { [Op.in]: uniq } }, attributes: ['id', 'name', 'email'], raw: true }) as any[];
  // Shown by name, the email when there is none.
  return new Map(users.map((u) => [String(u.id), u.name || u.email]));
}

function record(row: SqlRequestSnapshot, names: Map<string, string>): ISnapshotRecord {
  let request: SnapshotRequestData = { method: 'GET', url: '' };
  let headers: Record<string, string | string[]> = {};
  try { request = JSON.parse(row.request); } catch { /* keep the empty shape */ }
  try { headers = JSON.parse(row.responseHeaders); } catch { /* none */ }
  return {
    ...summary(row.get({ plain: true }), names),
    request,
    response: { status: row.responseStatus, statusText: row.responseStatusText ?? null, headers, body: row.responseBody ?? null, responseTime: row.responseTime, size: row.responseSize, bodyTruncated: !!row.bodyTruncated, binary: !!row.binary },
  };
}

const SUMMARY_ATTRS = ['id', 'requestId', 'collectionId', 'workspaceId', 'name', 'description', 'responseStatus', 'responseStatusText', 'isSample', 'secretsIncluded', 'bodyTruncated', 'binary', 'responseTime', 'responseSize', 'createdBy', 'createdAt', 'updatedAt'];

export const SnapshotRepository = {
  async listByWorkspace(workspaceId: string): Promise<ISnapshotSummary[]> {
    const rows = await SqlRequestSnapshot.findAll({ where: { workspaceId }, attributes: SUMMARY_ATTRS, order: [['createdAt', 'DESC']], raw: true }) as any[];
    const names = await authorNames(rows.map((r) => r.createdBy));
    return rows.map((r) => summary(r, names));
  },

  async listByCollections(collectionIds: string[]): Promise<ISnapshotRecord[]> {
    if (!collectionIds.length) return [];
    const rows = await SqlRequestSnapshot.findAll({ where: { collectionId: { [Op.in]: collectionIds } }, order: [['createdAt', 'ASC']] });
    const names = await authorNames(rows.map((r) => r.createdBy));
    return rows.map((r) => record(r, names));
  },

  async findById(id: string): Promise<ISnapshotRecord | null> {
    const row = await SqlRequestSnapshot.findByPk(id);
    if (!row) return null;
    return record(row, await authorNames([row.createdBy]));
  },

  async countByRequest(requestId: string): Promise<number> {
    return SqlRequestSnapshot.count({ where: { requestId } });
  },

  async create(where: { requestId: string; collectionId: string; workspaceId: string; createdBy: string }, input: SnapshotInput, opts: { createdAt?: Date; transaction?: Transaction } = {}): Promise<ISnapshotRecord> {
    const s = sanitizeSnapshot(input);
    const row = await SqlRequestSnapshot.create({
      id: uuidv4(), ...where,
      name: String(input.name).trim().slice(0, 120) || 'Snapshot', description: input.description?.trim() || null,
      request: JSON.stringify(s.request),
      responseStatus: Math.trunc(Number(input.response.status) || 0), responseStatusText: String(input.response.statusText ?? '').slice(0, 200),
      responseHeaders: JSON.stringify(s.responseHeaders), responseBody: s.responseBody,
      responseTime: Math.max(0, Math.round(Number(input.response.responseTime) || 0)), responseSize: Math.max(0, Math.round(Number(input.response.size) || 0)),
      bodyTruncated: s.bodyTruncated, binary: s.binary, isSample: !!input.isSample, secretsIncluded: s.secretsIncluded,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    }, { transaction: opts.transaction });
    // A saved response keeps its attached files alive; a hash this workspace does not hold is not kept.
    if (bodyHashes(s.request.body).length) {
      const have = await FileRepository.existing(where.workspaceId, bodyHashes(s.request.body), opts.transaction);
      const body = withoutHashes(s.request.body, new Set(bodyHashes(s.request.body).filter((h) => !have.has(h))));
      if (body !== s.request.body) await row.update({ request: JSON.stringify({ ...s.request, body }) }, { transaction: opts.transaction });
      await FileRepository.setRefs(where.workspaceId, 'snapshot', row.id, body, opts.transaction);
    }
    return record(row, await authorNames([where.createdBy]));
  },

  async update(id: string, patch: { name?: string; description?: string | null }): Promise<ISnapshotRecord | null> {
    const row = await SqlRequestSnapshot.findByPk(id);
    if (!row) return null;
    if (patch.name !== undefined) row.name = patch.name.trim().slice(0, 120) || row.name;
    if (patch.description !== undefined) row.description = patch.description?.trim() || null;
    await row.save();
    return record(row, await authorNames([row.createdBy]));
  },

  async delete(id: string): Promise<void> {
    await SqlRequestSnapshot.destroy({ where: { id } });
  },

  async deleteByRequests(requestIds: string[]): Promise<void> {
    if (requestIds.length) await SqlRequestSnapshot.destroy({ where: { requestId: { [Op.in]: requestIds } } });
  },

  async listSummariesByCollection(collectionId: string): Promise<ISnapshotSummary[]> {
    const rows = await SqlRequestSnapshot.findAll({ where: { collectionId }, attributes: SUMMARY_ATTRS, order: [['createdAt', 'DESC']], raw: true }) as any[];
    return rows.map((r) => summary(r, new Map()));
  },

  /**
   * Copies every snapshot of a request to another request (fork, copy to workspace, duplicate). Sealed values are
   * copied as they are, like the request's own auth on a fork; `mask` copies them masked instead (a viewer's fork).
   */
  async copyToRequest(fromRequestId: string, to: { requestId: string; collectionId: string; workspaceId: string }, opts: { mask?: boolean } = {}): Promise<ISnapshotSummary[]> {
    const rows = await SqlRequestSnapshot.findAll({ where: { requestId: fromRequestId }, order: [['createdAt', 'ASC']] });
    if (!rows.length) return [];
    const copies = rows.map((row) => {
      const r: any = row.get({ plain: true }); // getters open the sealed values
      if (opts.mask && r.secretsIncluded) {
        let req: SnapshotRequestData = { method: 'GET', url: '' };
        let headers: Record<string, string | string[]> = {};
        try { req = JSON.parse(r.request); } catch { /* keep the empty shape */ }
        try { headers = JSON.parse(r.responseHeaders); } catch { /* none */ }
        Object.assign(r, { request: JSON.stringify(maskRequest(req)), responseHeaders: JSON.stringify(maskResponseHeaders(headers)), secretsIncluded: false });
      }
      return { ...r, id: uuidv4(), ...to };
    });
    // Attached files follow the copy to its workspace.
    const withFiles: Array<{ id: string; body: any }> = [];
    for (const c of copies) {
      let request: any;
      try { request = JSON.parse(c.request); } catch { continue; }
      const from = rows[copies.indexOf(c)].workspaceId;
      if (!bodyHashes(request.body).length) continue;
      const body = await FileRepository.carryBody(from, to.workspaceId, request.body);
      c.request = JSON.stringify({ ...request, body });
      withFiles.push({ id: c.id, body });
    }
    await SqlRequestSnapshot.bulkCreate(copies);
    for (const f of withFiles) await FileRepository.setRefs(to.workspaceId, 'snapshot', f.id, f.body);
    const names = await authorNames(copies.map((c) => c.createdBy));
    return copies.map((c) => summary(c, names));
  },
};
