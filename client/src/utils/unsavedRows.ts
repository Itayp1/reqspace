/** The `{{names}}` of the rows that differ from the saved ones, for the "Not saved yet" line. Rows are matched by name. */
export function unsavedRowNames<T extends { key: string }>(saved: T[], mine: T[], same: (a: T, b: T) => boolean): string[] {
  const left = [...saved];
  const changed: T[] = [];
  for (const row of mine) {
    const i = left.findIndex((s) => s.key === row.key && same(s, row));
    if (i >= 0) left.splice(i, 1);
    else changed.push(row);
  }
  // A saved row with no counterpart of the same name was deleted (or renamed).
  const gone = left.some((s) => !changed.some((c) => c.key === s.key));
  const names = changed.map((r) => (r.key ? `{{${r.key}}}` : 'a row with no name'));
  return gone ? [...names, 'a deleted row'] : names;
}
