import { QueryInterface, DataTypes } from 'sequelize';

// Agent access tokens (Authorization: Bearer). Only the sha256 of the token is stored.
export async function up({ context: qi }: { context: QueryInterface }) {
  try {
    await qi.createTable('access_tokens', {
      id: { type: DataTypes.STRING(36), primaryKey: true },
      userId: { type: DataTypes.STRING(36), allowNull: false },
      name: { type: DataTypes.STRING(100), allowNull: false },
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      revokedAt: { type: DataTypes.DATE, allowNull: true },
      revokedReason: { type: DataTypes.STRING(40), allowNull: true },
      lastUsedAt: { type: DataTypes.DATE, allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false },
    });
    await qi.addIndex('access_tokens', ['userId']);
    console.log('  + created access_tokens');
  } catch (e: any) {
    // sync() made the table and its index already; MySQL then reports only the index.
    if (!/already exists|Duplicate key name/i.test(e?.message ?? '')) throw e;
    console.log('  ~ access_tokens already exists, skipping');
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  try { await qi.dropTable('access_tokens'); } catch (e) {}
}
