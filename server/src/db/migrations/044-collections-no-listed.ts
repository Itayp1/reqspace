import { QueryInterface, QueryTypes } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';

// ACCESS-ONLY-RAISE (owner decision 2026-12-14): a collection can no longer be hidden from workspace members. Every
// collection that was "only people on the list" becomes open to the whole workspace (the default, 'everyone'). The
// people lists stay as stored: a grant at or below the person's workspace role simply has no effect. One workspace
// activity entry per opened collection tells the owners what opened up.
export async function up({ context: qi }: { context: QueryInterface }) {
  const rows: any[] = await qi.sequelize.query(
    `SELECT c."id" AS "id", c."name" AS "name", c."workspaceId" AS "workspaceId", c."createdBy" AS "createdBy", w."ownerId" AS "ownerId"
       FROM collections c LEFT JOIN workspaces w ON w."id" = c."workspaceId" WHERE c."access" = 'listed'`,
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
