import { QueryInterface, DataTypes } from 'sequelize';

// Environment color and "ask before sending" (docs/plans/environment-color-spec.md). NULL = No color / Never.
// New databases get the columns from the model; an existing environments table needs them added.
export async function up({ context: qi }: { context: QueryInterface }) {
  const columns: any = await qi.describeTable('environments');
  for (const name of ['color', 'askBeforeSend']) {
    if (!columns[name]) await qi.addColumn('environments', name, { type: DataTypes.STRING(16), allowNull: true });
  }
}

export async function down() {}
