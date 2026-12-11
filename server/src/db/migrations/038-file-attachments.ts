import { QueryInterface, DataTypes } from 'sequelize';

// The file tables are created by sync(); an existing workspaces table only lacks the usage counter.
export async function up({ context: qi }: { context: QueryInterface }) {
  const columns: any = await qi.describeTable('workspaces');
  if (!columns.filesUsedBytes) await qi.addColumn('workspaces', 'filesUsedBytes', { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 });
}

export async function down() {}
