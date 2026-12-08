import { QueryInterface, DataTypes } from 'sequelize';
import { rebuildWorkspaceMembers } from '../workspaceMembersSync';

// Join table behind workspace membership, plus the indexes the workspace list and admin list need.
// Backfills from the old workspaces.members JSON column when it still exists (migration 029 drops it).
async function ensureIndex(qi: QueryInterface, table: string, name: string, fields: string[]) {
  const existing = (await qi.showIndex(table)) as Array<{ name: string }>;
  if (existing.some(i => i.name === name)) return;
  await qi.addIndex(table, fields, { name });
}

export async function up({ context: qi }: { context: QueryInterface }) {
  try {
    await qi.createTable('workspace_members', {
      workspaceId: { type: DataTypes.STRING(36), allowNull: false, primaryKey: true },
      userId: { type: DataTypes.STRING(36), allowNull: false, primaryKey: true },
      role: { type: DataTypes.STRING(20), allowNull: false },
      joinedAt: { type: DataTypes.DATE, allowNull: false },
      invitedBy: { type: DataTypes.STRING(36), allowNull: true },
    });
    console.log('  + created workspace_members');
  } catch (e: any) {
    if (!/already exists/i.test(e?.message ?? '')) throw e;
    console.log('  ~ workspace_members already exists, skipping');
  }
  await ensureIndex(qi, 'workspace_members', 'idx_wsm_user_ws', ['userId', 'workspaceId']);
  await ensureIndex(qi, 'workspaces', 'idx_workspaces_is_public', ['isPublic']);
  await ensureIndex(qi, 'workspaces', 'idx_workspaces_created_id', ['createdAt', 'id']);

  const n = await rebuildWorkspaceMembers();
  console.log(`  ~ backfilled ${n} workspace member row(s)`);
}

export async function down({ context: qi }: { context: QueryInterface }) {
  try { await qi.dropTable('workspace_members'); } catch (e) {}
  for (const name of ['idx_workspaces_is_public', 'idx_workspaces_created_id']) {
    try { await qi.removeIndex('workspaces', name); } catch (e) {}
  }
}
