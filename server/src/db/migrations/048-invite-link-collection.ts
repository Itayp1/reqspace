import { QueryInterface, DataTypes } from 'sequelize';

// INVITE-MAIL: an invite link may carry one collection and its access (Copy invite link of a collection invite).
// New databases get the columns from the model; an existing workspace_invite_links table needs them added.
// (The workspace_invite_mails table is new: sync creates it.)
export async function up({ context: qi }: { context: QueryInterface }) {
  const columns: any = await qi.describeTable('workspace_invite_links');
  if (!columns.collectionId) await qi.addColumn('workspace_invite_links', 'collectionId', { type: DataTypes.STRING(36), allowNull: true });
  if (!columns.access) await qi.addColumn('workspace_invite_links', 'access', { type: DataTypes.STRING(20), allowNull: true });
}

export async function down() {}
