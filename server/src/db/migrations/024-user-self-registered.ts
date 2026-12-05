import { QueryInterface, DataTypes } from 'sequelize';

/**
 * Adds `selfRegistered` (BOOLEAN, default false) to the `users` table.
 *
 * True for password accounts created through POST /api/auth/register. Their
 * e-mail is not verified, so they must not claim invites that were already
 * pending for that address before they existed (SEC15).
 */
export async function up({ context: qi }: { context: QueryInterface }) {
  try {
    await qi.addColumn('users', 'selfRegistered', {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
      allowNull: false,
    });
    console.log('  + added users.selfRegistered');
  } catch (e: any) {
    // Idempotent — re-running against a DB that already has the column is fine.
    if (!/already exists|duplicate column/i.test(e?.message ?? '')) throw e;
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  await qi.removeColumn('users', 'selfRegistered');
}
