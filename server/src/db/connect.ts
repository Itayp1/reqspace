
import path from 'path';
import type { Sequelize } from 'sequelize';
import { Umzug, SequelizeStorage } from 'umzug';
import { DbConfig } from './dbConfig';
import { initSequelize } from './sequelize';
import { createLockTable, isMssql } from './dialect';
import { initSqlModels, SqlWorkspaceMember, SqlFileBlobData } from './sql-models';
import { dropWorkspaceMembersColumn } from './migrations/029-drop-workspace-members-json';

const LOCK_TABLE = 'reqspace_migration_lock';
const LOCK_STALE_MS = 5 * 60 * 1000;
const LOCK_TIMEOUT_MS = 6 * 60 * 1000;

/**
 * Serializes schema sync + migrations across processes (PM2 cluster, k8s
 * replicas) with a row in a tiny lock table — portable across SQLite,
 * Postgres, MySQL and SQL Server. A lock older than LOCK_STALE_MS (crashed holder) is
 * taken over.
 */
async function withMigrationLock<T>(sq: Sequelize, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;
  let lastErr: unknown;
  while (!acquired) {
    try {
      await createLockTable(sq, LOCK_TABLE);
    } catch {
      // concurrent CREATE of the same table; the insert below decides
    }
    try {
      await sq.query(`DELETE FROM ${LOCK_TABLE} WHERE id = 1 AND locked_at < :stale`, { replacements: { stale: Date.now() - LOCK_STALE_MS } });
      await sq.query(`INSERT INTO ${LOCK_TABLE} (id, locked_at) VALUES (1, :now)`, { replacements: { now: Date.now() } });
      acquired = true;
    } catch (err) {
      lastErr = err;
      if (Date.now() > deadline) throw lastErr;
      await new Promise((r) => setTimeout(r, 200 + Math.random() * 200));
    }
  }
  try {
    return await fn();
  } finally {
    await sq.query(`DELETE FROM ${LOCK_TABLE} WHERE id = 1`).catch(() => {});
  }
}

/** A model whose unique key is a pair of columns. Sequelize's SQLite `alter` gives each column its own UNIQUE. */
const pairUnique = (m: any): string[] | undefined => (m.options.indexes ?? []).find((i: any) => i.unique && i.fields.length > 1)?.fields;

/**
 * Rebuilds a SQLite table that an older start already damaged that way (a fork then answered 500). The rows
 * satisfied the stricter constraints, so they all fit the right ones.
 */
async function repairPairUnique(sq: Sequelize, m: any): Promise<void> {
  const pair = pairUnique(m)!;
  const table = String(m.getTableName());
  const query = async (sql: string) => (await sq.query(sql))[0] as any[];
  const indexes = await query(`PRAGMA index_list(\`${table}\`)`);
  let damaged = false;
  for (const ix of indexes.filter((i) => i.unique && i.origin !== 'pk')) {
    const cols = await query(`PRAGMA index_info(\`${ix.name}\`)`);
    if (cols.length === 1 && pair.includes(cols[0].name)) damaged = true;
  }
  if (!damaged) return;
  const old = `${table}_damaged`;
  const columns = (await query(`PRAGMA table_info(\`${table}\`)`)).map((c) => String(c.name));
  await query(`ALTER TABLE \`${table}\` RENAME TO \`${old}\``);
  // Index names are global in SQLite: free them for the new table.
  for (const ix of indexes.filter((i) => i.origin === 'c')) await query(`DROP INDEX \`${ix.name}\``);
  await m.sync();
  const keep = Object.keys(await sq.getQueryInterface().describeTable(table)).filter((c) => columns.includes(c)).map((c) => `\`${c}\``).join(', ');
  await query(`INSERT INTO \`${table}\` (${keep}) SELECT ${keep} FROM \`${old}\``);
  await query(`DROP TABLE \`${old}\``);
  console.log(`✅ Repaired the unique index of ${table}`);
}

export async function connectDb(config: DbConfig): Promise<void> {

  // SQL path
  const sq = initSequelize(config);
  initSqlModels();

  await sq.authenticate();
  console.log(`✅ ${config.type.toUpperCase()} connected`);

  await withMigrationLock(sq, async () => {
    // `alter: true` diffs and mutates the live schema on every boot — a standing
    // data-loss risk in production (CR#18). Only auto-alter outside production;
    // in production just create missing tables non-destructively. Real schema
    // changes (an index/column added to a table that already exists) go
    // through the migrations below instead.
    // alter would drop the old workspaces.members column without copying it into workspace_members (SCALE-3d),
    // so upgrade that first (migration 029 does the same in production).
    if (process.env.NODE_ENV !== 'production') await dropWorkspaceMembersColumn(sq.getQueryInterface());
    // workspace_members is only created here, never altered: Sequelize's SQLite alter breaks a composite primary
    // key once the table holds rows ("workspaceId must be unique"), i.e. on the second dev start. Models have no
    // foreign keys, so the order does not matter. A table with a pair-unique index (file_blobs, local_variables,
    // workspace_invites, fork_item_hashes) is never altered either: see pairUnique.
    // SQL Server is never altered: a second default or a type change on an indexed column is an error there.
    const alter = process.env.NODE_ENV !== 'production' && !isMssql(sq);
    const createOnly: unknown[] = [SqlWorkspaceMember, SqlFileBlobData];
    for (const m of Object.values(sq.models)) {
      await m.sync(alter && !createOnly.includes(m) && !pairUnique(m) ? { alter: true } : {});
      if (sq.getDialect() === 'sqlite' && pairUnique(m)) await repairPairUnique(sq, m);
    }
    console.log('✅ SQL tables synced');

    // Runs after sync(), not before: a brand-new table is created above already
    // carrying every index from its model definition, so migrations only need
    // to backfill indexes on databases that predate this migration — they
    // never hit addIndex against a table that doesn't exist yet.
    const migrationExt = __filename.endsWith('.ts') ? 'ts' : 'js';
    const umzug = new Umzug({
      migrations: { glob: path.join(__dirname, 'migrations', `*.${migrationExt}`).replace(/\\/g, '/') },
      context: sq.getQueryInterface(),
      storage: new SequelizeStorage({ sequelize: sq }),
      logger: console,
    });
    await umzug.up(); // fail fast — do not swallow
  });
  console.log('✅ DB migrations up to date');
}
