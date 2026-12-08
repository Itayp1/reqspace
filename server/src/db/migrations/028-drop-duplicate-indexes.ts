import { QueryInterface } from 'sequelize';

// SCALE-6: databases created before this release hold every model index twice —
// once from sync() (model-default name, e.g. `requests_collection_id`) and once
// from migration 001 and friends (`idx_requests_collection`). Each extra copy
// slows every write. Drop the redundant one: same table, same ordered columns,
// same uniqueness. Never the last copy, never a primary key or a unique
// constraint (SQLite `sqlite_autoindex_*`, Postgres `*_key`). Idempotent.
const isConstraint = (ix: any) =>
  ix.primary || /^sqlite_autoindex_/.test(ix.name) || (ix.unique && /_key$/.test(ix.name)) || ix.name === 'PRIMARY';

// Which copy to keep: constraints first, then model-default names, then migration-style names.
const rank = (ix: any) => (isConstraint(ix) ? 0 : /^(idx_|uniq_)/.test(ix.name) ? 2 : 1);

export async function up({ context: qi }: { context: QueryInterface }) {
  const tables = (await qi.showAllTables()).map((t: any) => (typeof t === 'string' ? t : t.tableName));
  for (const table of tables) {
    const groups = new Map<string, any[]>();
    for (const ix of (await qi.showIndex(table)) as any[]) {
      const cols = (ix.fields ?? []).map((f: any) => f.attribute).join(',');
      if (!cols) continue;
      const key = `${ix.unique ? 'U' : 'N'}:${cols}`;
      groups.set(key, [...(groups.get(key) ?? []), ix]);
    }
    for (const copies of groups.values()) {
      if (copies.length < 2) continue;
      const sorted = [...copies].sort((a, b) => rank(a) - rank(b));
      for (const ix of sorted.slice(1)) {
        if (isConstraint(ix)) continue; // never drop a constraint
        try {
          await qi.removeIndex(table, ix.name);
        } catch (e: any) {
          // backing a constraint on this engine (cannot be dropped as an index): keep it
          if (!/constraint|needed|cannot drop|does not exist|no such index/i.test(e?.message ?? '')) throw e;
        }
      }
    }
  }
}

export async function down() {
  // Dropped copies were redundant; nothing to restore.
}
