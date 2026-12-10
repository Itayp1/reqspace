import { QueryInterface, DataTypes } from 'sequelize';

// CONFLICT-SESSION (docs/plans/conflict-session-spec.md): a save conflicts only with a version written by another
// user or another client session. `version` is the compare-and-set token (updatedAt is display only: MySQL DATETIME has
// second precision); updatedBy + updatedBySession say who wrote it. New databases get the columns from the models via
// sync(); this adds them to existing tables. Nullable or defaulted, no backfill: metadata-only on Postgres, instant on
// MySQL 8, cheap on SQLite. Idempotent.
const TABLES: Record<string, string[]> = {
  requests: ['version', 'updatedBySession'],
  environments: ['version', 'updatedBy', 'updatedBySession'],
  global_environments: ['version', 'updatedBy', 'updatedBySession'],
};
const SPEC: Record<string, { sequelize: any; mysql: string }> = {
  version: { sequelize: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }, mysql: 'INTEGER NOT NULL DEFAULT 0' },
  updatedBy: { sequelize: { type: DataTypes.STRING(36), allowNull: true }, mysql: 'VARCHAR(36) NULL' },
  updatedBySession: { sequelize: { type: DataTypes.STRING(64), allowNull: true }, mysql: 'VARCHAR(64) NULL' },
};

export async function up({ context: qi }: { context: QueryInterface }) {
  const dialect = qi.sequelize.getDialect();
  // Do not queue behind a long transaction holding the table: fail fast and let the next boot retry.
  if (dialect === 'postgres') await qi.sequelize.query("SET lock_timeout = '5s'");
  try {
    for (const [table, columns] of Object.entries(TABLES)) {
      const have = Object.keys(await qi.describeTable(table));
      const missing = columns.filter((c) => !have.includes(c));
      if (!missing.length) continue;
      if (dialect === 'mysql' || dialect === 'mariadb') {
        // One ALTER per table: one table rebuild / metadata lock instead of one per column.
        await qi.sequelize.query(`ALTER TABLE \`${table}\` ${missing.map((c) => `ADD COLUMN \`${c}\` ${SPEC[c].mysql}`).join(', ')}`);
        continue;
      }
      for (const c of missing) {
        try {
          await qi.addColumn(table, c, SPEC[c].sequelize);
        } catch (e: any) {
          if (!/already exists|duplicate column/i.test(e?.message ?? '')) throw e;
        }
      }
    }
  } finally {
    if (dialect === 'postgres') await qi.sequelize.query('SET lock_timeout = 0');
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  // Sequelize's SQLite removeColumn rebuilds the table and drops its indexes: leave the (harmless) columns there.
  if (qi.sequelize.getDialect() === 'sqlite') return;
  for (const [table, columns] of Object.entries(TABLES)) {
    for (const c of [...columns].reverse()) {
      if (table === 'requests' && c === 'updatedBy') continue; // owned by migration 021
      try { await qi.removeColumn(table, c); } catch { /* best effort */ }
    }
  }
}
