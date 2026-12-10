import { QueryInterface, DataTypes } from 'sequelize';

// request_snapshots keeps a saved request + response under a request ("Save to request"). New databases already get
// the table from the model via sync(); this creates it on databases that predate it (sqlite, postgres, mysql).
export async function up({ context: qi }: { context: QueryInterface }) {
  try {
    await qi.createTable('request_snapshots', {
      id: { type: DataTypes.STRING(36), primaryKey: true },
      requestId: { type: DataTypes.STRING(36), allowNull: false },
      collectionId: { type: DataTypes.STRING(36), allowNull: false },
      workspaceId: { type: DataTypes.STRING(36), allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: true },
      request: { type: DataTypes.TEXT('long'), allowNull: false },
      responseStatus: { type: DataTypes.INTEGER, allowNull: false },
      responseStatusText: { type: DataTypes.STRING(200), allowNull: true },
      responseHeaders: { type: DataTypes.TEXT('long'), allowNull: false },
      responseBody: { type: DataTypes.TEXT('long'), allowNull: true },
      responseTime: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      responseSize: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      bodyTruncated: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      binary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      isSample: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      secretsIncluded: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      createdBy: { type: DataTypes.STRING(36), allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
    });
    console.log('  + created request_snapshots');
  } catch (e: any) {
    if (!/already exists/i.test(e?.message ?? '')) throw e;
    console.log('  ~ request_snapshots already exists, skipping');
  }
  for (const [fields, name] of [[['requestId'], 'request_snapshots_request_id'], [['collectionId'], 'request_snapshots_collection_id'], [['workspaceId'], 'request_snapshots_workspace_id']] as [string[], string][]) {
    try {
      await qi.addIndex('request_snapshots', fields, { name });
    } catch (e: any) {
      if (!/already exists|Duplicate key name/i.test(e?.message ?? '')) throw e;
    }
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  try { await qi.dropTable('request_snapshots'); } catch (e) {}
}
