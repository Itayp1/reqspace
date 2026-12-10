import { QueryInterface, DataTypes } from 'sequelize';

// CONFLICT-UX P2a: global_environments had no updatedAt, so a Globals conflict could not say when the newer version
// was saved ("Invalid Date"). Nullable, no backfill (old rows show no time until their next save); same hardening as
// 035: fail fast on a Postgres lock, idempotent, down() leaves SQLite tables alone.
export async function up({ context: qi }: { context: QueryInterface }) {
  const dialect = qi.sequelize.getDialect();
  if ('updatedAt' in (await qi.describeTable('global_environments'))) return;
  if (dialect === 'postgres') await qi.sequelize.query("SET lock_timeout = '5s'");
  try {
    if (dialect === 'mysql' || dialect === 'mariadb') {
      await qi.sequelize.query('ALTER TABLE `global_environments` ADD COLUMN `updatedAt` DATETIME NULL');
      return;
    }
    try {
      await qi.addColumn('global_environments', 'updatedAt', { type: DataTypes.DATE, allowNull: true });
    } catch (e: any) {
      if (!/already exists|duplicate column/i.test(e?.message ?? '')) throw e;
    }
  } finally {
    if (dialect === 'postgres') await qi.sequelize.query('SET lock_timeout = 0');
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  // Sequelize's SQLite removeColumn rebuilds the table and drops its indexes: leave the (harmless) column there.
  if (qi.sequelize.getDialect() === 'sqlite') return;
  try { await qi.removeColumn('global_environments', 'updatedAt'); } catch { /* best effort */ }
}
