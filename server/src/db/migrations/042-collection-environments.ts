import { QueryInterface, DataTypes } from 'sequelize';

// Environments attached to a collection (docs/plans/collection-environment-spec.md): an ordered list of workspace
// environment ids, the first is the collection's default. NULL or '[]' = none attached.
// New databases get the column from the model; an existing collections table needs it added.
export async function up({ context: qi }: { context: QueryInterface }) {
  const columns: any = await qi.describeTable('collections');
  if (!columns.environmentIds) await qi.addColumn('collections', 'environmentIds', { type: DataTypes.TEXT, allowNull: true });
}

export async function down() {}
