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
