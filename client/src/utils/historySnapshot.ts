/** History (and the Console) keep a file's name and size, never its bytes. */
export function withoutFileContent(snapshot: Record<string, unknown>): Record<string, unknown> {
  const body = bodyWithoutFiles(snapshot.body);
  return body === snapshot.body ? snapshot : { ...snapshot, body };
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
