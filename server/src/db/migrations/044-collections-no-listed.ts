import { QueryInterface, QueryTypes } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';

// ACCESS-ONLY-RAISE (owner decision 2026-12-14): a collection can no longer be hidden from workspace members. Every
// collection that was "only people on the list" becomes open to the whole workspace (the default, 'everyone'). The
// people lists stay as stored: a grant at or below the person's workspace role simply has no effect. One workspace
// activity entry per opened collection tells the owners what opened up.
export async function up({ context: qi }: { context: QueryInterface }) {
  const q = (name: string) => qi.quoteIdentifier(name); // MySQL reads "x" as text
  const rows: any[] = await qi.sequelize.query(
    `SELECT c.${q('id')} AS ${q('id')}, c.${q('name')} AS ${q('name')}, c.${q('workspaceId')} AS ${q('workspaceId')}, c.${q('createdBy')} AS ${q('createdBy')}, w.${q('ownerId')} AS ${q('ownerId')}
       FROM collections c LEFT JOIN workspaces w ON w.${q('id')} = c.${q('workspaceId')} WHERE c.${q('access')} = 'listed'`,
    { type: QueryTypes.SELECT });
  if (!rows.length) return;
  const now = new Date();
  for (const r of rows) {
    const who = r.ownerId || r.createdBy;
    if (!who) continue;
    await qi.bulkInsert('audit_logs', [{
      id: uuidv4(), userId: String(who), action: 'collection.access.opened', targetType: 'Workspace', targetId: String(r.workspaceId),
      details: JSON.stringify({ collectionId: String(r.id), name: r.name }), createdAt: now,
    }]);
  }
  await qi.sequelize.query(`UPDATE collections SET access = 'everyone' WHERE access = 'listed'`);
}

export async function down() {}
