import { QueryInterface, DataTypes } from 'sequelize';

// Collection access (docs/plans/collection-access-spec.md): "Who can open it" per collection. Existing collections stay
// open to everyone in their workspace. New databases get the column from the model; an existing table needs it added.
export async function up({ context: qi }: { context: QueryInterface }) {
  const columns: any = await qi.describeTable('collections');
  if (!columns.access) await qi.addColumn('collections', 'access', { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'everyone' });
}

export async function down() {}
