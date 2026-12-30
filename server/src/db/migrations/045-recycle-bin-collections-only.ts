import { QueryInterface, QueryTypes } from 'sequelize';

// BIN-COLLECTIONS-ONLY (owner decision 2026-12-14): the recycle bin keeps deleted collections only. Folder and request
// entries already in the bin are purged for good (they cannot be restored any more), with their items and file
// references, also those whose collection is itself in the bin (they cannot be reached any more). A collection's own
// entry keeps every item it needs to restore.
export async function up({ context: qi }: { context: QueryInterface }) {
  const q = (name: string) => qi.quoteIdentifier(name); // MySQL reads "x" as text
  const ids = (await qi.sequelize.query(
    `SELECT t.${q('id')} AS ${q('id')} FROM trash_entries t WHERE t.${q('itemType')} IN ('folder', 'request')`,
    { type: QueryTypes.SELECT }) as Array<{ id: string }>).map((r) => r.id);
  if (!ids.length) return;
  await qi.sequelize.query(`DELETE FROM trash_items WHERE ${q('entryId')} IN (:ids)`, { replacements: { ids } });
  await qi.sequelize.query(`DELETE FROM file_refs WHERE ${q('ownerType')} = 'trash' AND ${q('ownerId')} IN (:ids)`, { replacements: { ids } });
  await qi.sequelize.query(`DELETE FROM trash_entries WHERE ${q('id')} IN (:ids)`, { replacements: { ids } });
}

export async function down() {}
