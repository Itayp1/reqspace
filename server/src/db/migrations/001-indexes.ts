import { QueryInterface } from 'sequelize';

// `sq.sync({})` (production) only creates missing tables — it never adds an
// index to a table that already exists (CR#18). Every index below was added
// to the model definitions in `sql-models/index.ts` after some databases
// were already created, so those databases are missing them. This migration
// backfills them. Safe to re-run: duplicate/already-exists errors are
// swallowed, anything else is rethrown.
const INDEXES: Array<{ table: string; fields: string[]; name: string }> = [
  { table: 'workspaces', fields: ['ownerId'], name: 'workspaces_owner_id' },
  { table: 'collections', fields: ['workspaceId'], name: 'collections_workspace_id' },
  { table: 'collections', fields: ['workspaceId', 'order'], name: 'collections_workspace_id_order' },
  { table: 'folders', fields: ['collectionId'], name: 'folders_collection_id' },
  { table: 'folders', fields: ['collectionId', 'parentFolderId'], name: 'folders_collection_id_parent_folder_id' },
  { table: 'requests', fields: ['collectionId'], name: 'requests_collection_id' },
  { table: 'requests', fields: ['folderId'], name: 'requests_folder_id' },
  { table: 'requests', fields: ['collectionId', 'folderId', 'order'], name: 'requests_collection_id_folder_id_order' },
  { table: 'environments', fields: ['workspaceId'], name: 'environments_workspace_id' },
  { table: 'history', fields: ['userId', 'workspaceId'], name: 'history_user_id_workspace_id' },
  { table: 'history', fields: ['createdAt'], name: 'history_created_at' },
  { table: 'audit_logs', fields: ['userId'], name: 'audit_logs_user_id' },
  { table: 'audit_logs', fields: ['targetId'], name: 'audit_logs_target_id' },
];

export async function up({ context: qi }: { context: QueryInterface }) {
  for (const { table, fields, name } of INDEXES) {
    try {
      await qi.addIndex(table, fields, { name });
    } catch (e: any) {
      if (!/already exists|duplicate/i.test(e?.message ?? '')) throw e;
    }
  }
}

export async function down({ context: qi }: { context: QueryInterface }) {
  for (const { table, name } of INDEXES) {
    try {
      await qi.removeIndex(table, name);
    } catch {
      // index may already be gone — down() is best-effort
    }
  }
}
