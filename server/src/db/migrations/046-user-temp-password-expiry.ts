import { QueryInterface, DataTypes } from 'sequelize';

// PASSWORD-RESET: when the temporary password from an admin's reset stops working (users.tempPasswordExpiresAt).
// Nullable, no backfill: existing forced changes (Add user) keep no expiry. Idempotent.
export async function up({ context: qi }: { context: QueryInterface }) {
  if ('tempPasswordExpiresAt' in (await qi.describeTable('users'))) return;
  await qi.addColumn('users', 'tempPasswordExpiresAt', { type: DataTypes.DATE, allowNull: true });
}

export async function down({ context: qi }: { context: QueryInterface }) {
  // Sequelize's SQLite removeColumn rebuilds the table and drops its indexes: leave the (harmless) column there.
  if (qi.sequelize.getDialect() === 'sqlite') return;
  await qi.removeColumn('users', 'tempPasswordExpiresAt');
}
