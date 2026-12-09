import { QueryInterface, DataTypes } from 'sequelize';

// Public share links carry a frozen set of variable values (sealed JSON), a label, and open counters.
// Databases whose `shared_links` table was created by an older sync() lack these columns, and sync()
// never adds a column to an existing table, so they are added here, nullable and idempotent. New
// databases already have them from the model. The unused `token` column stays (SQLite cannot drop a
// NOT NULL column without rebuilding the table); the API simply stopped returning it.
const COLUMNS: [string, any, any?][] = [
  ['variables', DataTypes.TEXT],
  ['envMode', DataTypes.STRING(16)],
  ['sourceEnvironmentId', DataTypes.STRING(36)],
  ['sourceEnvironmentName', DataTypes.STRING(255)],
  ['label', DataTypes.STRING(120)],
  // Whether the recipient page shows the creator's name ("Shared by ..."). On unless the creator unticks it.
  ['showName', DataTypes.BOOLEAN, true],
  ['accessCount', DataTypes.INTEGER, 0],
  ['lastAccessedAt', DataTypes.DATE],
  // Access code: salted scrypt hash, wrong-guess counter shared by every pod, and the moment the link locked.
  ['codeHash', DataTypes.STRING(200)],
  ['codeAttempts', DataTypes.INTEGER, 0],
  ['lockedAt', DataTypes.DATE],
];
const INDEXES = [
  { fields: ['createdBy'], name: 'idx_shared_links_created_by' },
  { fields: ['expiresAt'], name: 'idx_shared_links_expires' },
];

export async function up({ context: qi }: { context: QueryInterface }) {
  for (const [column, type, defaultValue] of COLUMNS) {
    try {
      await qi.addColumn('shared_links', column, { type, allowNull: true, ...(defaultValue !== undefined ? { defaultValue } : {}) });
    } catch (e: any) {
      if (!/already exists|duplicate column/i.test(e?.message ?? '')) throw e;
    }
  }
  for (const { fields, name } of INDEXES) {
    try {
      await qi.addIndex('shared_links', fields, { name });
    } catch (e: any) {
      if (!/already exists|duplicate/i.test(e?.message ?? '')) throw e;
    }
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  for (const { name } of INDEXES) {
    try { await qi.removeIndex('shared_links', name); } catch { /* best effort */ }
  }
  for (const [column] of [...COLUMNS].reverse()) {
    try { await qi.removeColumn('shared_links', column); } catch { /* best effort */ }
  }
}
