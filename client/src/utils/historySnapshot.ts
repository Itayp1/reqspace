/** History keeps a file's name and size, never its bytes: a few MB of base64 would get the whole entry a 413. */
export function withoutFileContent(snapshot: Record<string, unknown>): Record<string, unknown> {
  const body = snapshot.body as any;
  if (!body?._isFormData) return snapshot;
  const items = body.items.map((item: any) => {
    if (item.type !== 'file') return item;
    const { content, ...rest } = item;
    return { ...rest, size: Math.floor(content.length * 3 / 4) - (content.match(/=*$/)![0].length) };
  });
  return { ...snapshot, body: { ...body, items } };
}
