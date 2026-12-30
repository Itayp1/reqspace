import { AUTH_SECRET_FIELDS, SECRET_HEADER, isVar } from '../../../server/src/utils/secretMasks';

/**
 * The auth and the headers as typed, for History to give back when the entry is reopened: only what holds a
 * {{variable}}, and never a credential written out (the sent copy, which the server seals, already has it).
 */
export function typedCredentials(auth: any, headers: any[] | undefined): { rawAuth?: any; rawHeaders?: { key: string; value: string }[] } {
  const out: { rawAuth?: any; rawHeaders?: { key: string; value: string }[] } = {};
  const block = auth?.[auth?.type];
  const secrets = AUTH_SECRET_FIELDS[auth?.type] ?? [];
  // WS-Security is not a header: History keeps its settings, so a resend builds a new one.
  if (auth?.type === 'wsse' && block) out.rawAuth = { type: auth.type, wsse: block };
  else if (block && secrets.some((f) => block[f] && isVar(block[f])) && secrets.every((f) => !block[f] || isVar(block[f])) && !String(block.key ?? '').includes('{{')) {
    out.rawAuth = { type: auth.type, [auth.type]: block };
  }
  const rows = (headers ?? []).filter((h) => h?.key && h.enabled !== false && String(h.value ?? '').includes('{{') && (isVar(h.value) || !SECRET_HEADER.test(h.key)));
  if (rows.length) out.rawHeaders = rows.map((h) => ({ key: h.key, value: h.value }));
  return out;
}

/** History (and the Console) keep a file's name and size, never its bytes. */
export function withoutFileContent(snapshot: Record<string, unknown>): Record<string, unknown> {
  const body = bodyWithoutFiles(snapshot.body);
  return body === snapshot.body ? snapshot : { ...snapshot, body };
}

/** The body as typed (with its {{variables}}), in the shape History keeps; the server uses it only when it masks. */
export function typedBody(body: any): unknown {
  const rows = (list: any[] | undefined) => (list ?? []).filter((r) => r?.key && r.enabled !== false);
  if (body?.mode === 'raw') return body.raw ?? '';
  if (body?.mode === 'urlencoded') return rows(body.urlencoded).map((r) => `${r.key}=${r.value ?? ''}`).join('&');
  if (body?.mode === 'graphql') return `{"query":${JSON.stringify(body.graphql?.query ?? '')},"variables":${body.graphql?.variables || '{}'}}`;
  if (body?.mode === 'form-data') {
    return { _isFormData: true, items: rows(body.formData).map((r) => (r.type === 'file' ? { key: r.key, type: 'file', filename: r.value } : { key: r.key, type: 'text', value: r.value })) };
  }
  return undefined;
}

export function bodyWithoutFiles(body: any): any {
  if (body?._isBinary) {
    const { blob, ...rest } = body;
    return { ...rest, size: blob?.size ?? body.size };
  }
  if (!body?._isFormData) return body;
  const items = body.items.map((item: any) => {
    if (item.type !== 'file') return item;
    const { blob, ...rest } = item;
    return { ...rest, size: blob?.size ?? item.size };
  });
  return { ...body, items };
}
