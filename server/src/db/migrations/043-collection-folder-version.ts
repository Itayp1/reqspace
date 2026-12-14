import { QueryInterface, DataTypes } from 'sequelize';

// R5-SETTINGS-LOST-UPDATE: a save of a collection's or folder's settings names the version it edited (compare-and-set,
// like requests, migration 035). New databases get the columns from the models; this adds them to existing tables.
const TABLES = ['collections', 'folders'];

export async function up({ context: qi }: { context: QueryInterface }) {
  for (const table of TABLES) {
    const have: any = await qi.describeTable(table);
    if (!have.version) await qi.addColumn(table, 'version', { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 });
    if (!have.updatedBy) await qi.addColumn(table, 'updatedBy', { type: DataTypes.STRING(36), allowNull: true });
    if (!have.updatedBySession) await qi.addColumn(table, 'updatedBySession', { type: DataTypes.STRING(64), allowNull: true });
  }
}

export async function down() {}
