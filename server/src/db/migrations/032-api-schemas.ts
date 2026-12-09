import { QueryInterface, DataTypes } from 'sequelize';

// api_schemas keeps an imported WSDL (original documents + the prepared XSD set the client validates against).
// New databases already get the table from the model via sync(); this creates it on databases that predate it.
export async function up({ context: qi }: { context: QueryInterface }) {
  try {
    await qi.createTable('api_schemas', {
      id: { type: DataTypes.STRING(36), primaryKey: true },
      collectionId: { type: DataTypes.STRING(36), allowNull: false },
      kind: { type: DataTypes.STRING(16), allowNull: false },
      name: { type: DataTypes.STRING(255), allowNull: false },
      sourceUrl: { type: DataTypes.TEXT, allowNull: true },
      files: { type: DataTypes.TEXT('long'), allowNull: false },
      validation: { type: DataTypes.TEXT('long'), allowNull: false },
      sha256: { type: DataTypes.STRING(64), allowNull: false },
      sizeBytes: { type: DataTypes.INTEGER, allowNull: false },
      createdBy: { type: DataTypes.STRING(36), allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
    });
    console.log('  + created api_schemas');
  } catch (e: any) {
    if (!/already exists/i.test(e?.message ?? '')) throw e;
    console.log('  ~ api_schemas already exists, skipping');
  }
  try {
    await qi.addIndex('api_schemas', ['collectionId'], { name: 'api_schemas_collection_id' });
  } catch (e: any) {
    if (!/already exists|Duplicate key name/i.test(e?.message ?? '')) throw e;
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  try { await qi.dropTable('api_schemas'); } catch (e) {}
}
