import { QueryInterface, QueryTypes } from 'sequelize';

// BIN-COLLECTIONS-ONLY (owner decision 2026-12-14): the recycle bin keeps deleted collections only. Folder and request
// entries already in the bin are purged for good (they cannot be restored any more), with their items and file
// references. Entries of a collection that is itself in the bin stay: they belong to it.
export async function up({ context: qi }: { context: QueryInterface }) {
  const ids = (await qi.sequelize.query(
    `SELECT t."id" AS "id" FROM trash_entries t
      WHERE t."itemType" IN ('folder', 'request')
        AND t."collectionId" NOT IN (SELECT b."itemId" FROM trash_entries b WHERE b."itemType" = 'collection')`,
    { type: QueryTypes.SELECT }) as Array<{ id: string }>).map((r) => r.id);
  if (!ids.length) return;
  await qi.sequelize.query(`DELETE FROM trash_items WHERE "entryId" IN (:ids)`, { replacements: { ids } });
  await qi.sequelize.query(`DELETE FROM file_refs WHERE "ownerType" = 'trash' AND "ownerId" IN (:ids)`, { replacements: { ids } });
  await qi.sequelize.query(`DELETE FROM trash_entries WHERE "id" IN (:ids)`, { replacements: { ids } });
}

export async function down() {}
