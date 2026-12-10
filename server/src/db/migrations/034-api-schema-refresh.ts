import { QueryInterface, DataTypes } from 'sequelize';

// Refresh WSDL: when and by whom a stored WSDL was last fetched again, and where it came from (url | file | paste).
// New databases get the columns from the model via sync(); sync() never adds a column to an existing table, so they are
// added here, nullable and idempotent (sqlite, postgres, mysql).
const COLUMNS: [string, any][] = [
  ['refreshedAt', DataTypes.DATE],
  ['refreshedBy', DataTypes.STRING(36)],
  ['sourceKind', DataTypes.STRING(16)],
];

export async function up({ context: qi }: { context: QueryInterface }) {
  for (const [column, type] of COLUMNS) {
    try {
      await qi.addColumn('api_schemas', column, { type, allowNull: true });
    } catch (e: any) {
      if (!/already exists|duplicate column/i.test(e?.message ?? '')) throw e;
    }
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  for (const [column] of [...COLUMNS].reverse()) {
    try { await qi.removeColumn('api_schemas', column); } catch { /* best effort */ }
  }
}
