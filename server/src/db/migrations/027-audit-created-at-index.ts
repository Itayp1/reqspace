import { QueryInterface } from 'sequelize';

// Retention deletes by createdAt, the admin log filters and sorts by createdAt, and the workspace Activity tab
// filters by targetId (the workspace) and sorts newest first: these indexes serve all three without a full scan.
const INDEXES = [
  { fields: ['createdAt'], name: 'idx_audit_logs_created' },
  { fields: ['targetId', 'createdAt'], name: 'idx_audit_logs_target_created' },
];

export async function up({ context: qi }: { context: QueryInterface }) {
  for (const { fields, name } of INDEXES) {
    try {
      await qi.addIndex('audit_logs', fields, { name });
    } catch (e: any) {
      if (!/already exists|duplicate/i.test(e?.message ?? '')) throw e;
    }
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  for (const { name } of INDEXES) {
    try { await qi.removeIndex('audit_logs', name); } catch { /* best effort */ }
  }
}
