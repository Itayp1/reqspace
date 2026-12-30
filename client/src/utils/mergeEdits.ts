import isEqual from 'lodash/isEqual';

type Rec = Record<string, any>;
/** Key order does not matter (a JSON column may reorder), and nothing equals empty. */
const same = (a: unknown, b: unknown) => isEqual(a ?? '', b ?? '');

/**
 * My unsaved edits over a newer server version, by what each side changed since `base`. `merged` is theirs plus my
 * changes. `clash`: what both changed, differently (mine is in `merged`). `theirs`: what only they changed.
 * Keys in one `together` group count as one thing (the address and its params).
 */
export function mergeEdits(base: Rec, mine: Rec, theirs: Rec, together: string[][] = []): { merged: Rec; clash: string[]; theirs: string[] } {
  const all = [...new Set([base, mine, theirs].flatMap(Object.keys))];
  const groups = [...together, ...all.filter((k) => !together.some((g) => g.includes(k))).map((k) => [k])];
  const out = { merged: { ...theirs } as Rec, clash: [] as string[], theirs: [] as string[] };
  for (const g of groups) {
    const iChanged = g.some((k) => !same(mine[k], base[k]));
    const theyChanged = g.some((k) => !same(theirs[k], base[k]));
    if (!iChanged) { if (theyChanged) out.theirs.push(...g.filter((k) => !same(theirs[k], base[k]))); continue; }
    if (theyChanged && !g.every((k) => same(mine[k], theirs[k]))) out.clash.push(...g);
    for (const k of g) { if (mine[k] === undefined) delete out.merged[k]; else out.merged[k] = mine[k]; }
  }
  return out;
}

/** The same for a list of variables, by name. Null when names repeat or are missing: such rows cannot be told apart. */
export function mergeRows<T extends { key?: string }>(base: T[], mine: T[], theirs: T[]): { rows: T[]; clash: string[]; theirs: string[] } | null {
  const lists = [base, mine, theirs].map((rows) => new Map(rows.map((r) => [r.key ?? '', r] as const)));
  if (lists.some((m, i) => m.has('') || m.size !== [base, mine, theirs][i].length)) return null;
  const { merged, clash, theirs: changed } = mergeEdits(...(lists.map((m) => Object.fromEntries(m)) as [Rec, Rec, Rec]));
  const names = [...new Set([...lists[1].keys(), ...lists[2].keys()])]; // my order, then what they added
  return { rows: names.filter((k) => k in merged).map((k) => merged[k]), clash, theirs: changed };
}
