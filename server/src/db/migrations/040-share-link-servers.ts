import { QueryInterface, DataTypes } from 'sequelize';

// A public link can carry 1 to 3 servers (Test / Production) the visitor chooses between (public-link-clarity §4).
// New databases get the column from the model; an existing shared_links table needs it added.
export async function up({ context: qi }: { context: QueryInterface }) {
  const columns: any = await qi.describeTable('shared_links');
  if (!columns.servers) await qi.addColumn('shared_links', 'servers', { type: DataTypes.TEXT, allowNull: true });
}

export async function down() {}
