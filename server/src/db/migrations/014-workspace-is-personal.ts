import { QueryInterface, DataTypes, QueryTypes } from 'sequelize';

// Backs the fork restriction (routes/forks.ts): forking is only allowed from
// a shared workspace into the fork owner's own personal workspace. Personal
// workspaces previously had no reliable marker — only a `description` string
// convention (see createPersonalWorkspace in middleware/auth.ts) that a user
// could freely overwrite via PUT /workspaces/:id. This column is the real,
// non-user-editable signal.
export async function up({ context: qi }: { context: QueryInterface }) {
  try {
    await qi.addColumn('workspaces', 'isPersonal', {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    });
    console.log('  + added workspaces.isPersonal');
  } catch (e: any) {
    if (!/duplicate column|already exists/i.test(e?.message ?? '')) throw e;
    console.log('  ~ workspaces.isPersonal already exists, skipping');
  }

  // Best-effort backfill for existing databases: a workspace created by
  // createPersonalWorkspace always has this exact description and, at
  // creation time, exactly one member (its owner). A workspace matching both
  // is overwhelmingly likely to be a personal workspace that just hasn't been
  // shared with anyone since. This can't be 100% certain retroactively (the
  // description is editable, and a personal workspace could since have grown
  // members via invite) — it only needs to be right for the common case;
  // newly created personal workspaces are marked correctly going forward
  // regardless of this backfill.
  const sequelize = (qi as any).sequelize;
  // Dialect-aware quoting: "x" on sqlite/postgres, `x` on mysql.
  const isPersonalCol = qi.quoteIdentifier('isPersonal');
  const no = sequelize.escape(false); // SQL Server has no `false`
  // SCALE-3d: workspaces.members may already be gone (startup upgrades it before sync); then count workspace_members rows.
  let hasJson = false;
  try { hasJson = 'members' in (await qi.describeTable('workspaces')); } catch {}
  const candidates: { id: string; members: string; n: number }[] = await sequelize.query(
    hasJson
      ? `SELECT id, members FROM workspaces WHERE description = 'Personal workspace' AND ${isPersonalCol} = ${no}`
      : `SELECT id, (SELECT COUNT(*) FROM workspace_members m WHERE m.${qi.quoteIdentifier('workspaceId')} = workspaces.id) AS n FROM workspaces WHERE description = 'Personal workspace' AND ${isPersonalCol} = ${no}`,
    { type: QueryTypes.SELECT },
  );
  let backfilled = 0;
  for (const row of candidates) {
    let memberCount = Number(row.n) || 0;
    if (hasJson) { try { memberCount = (JSON.parse(row.members) || []).length; } catch {} }
    if (memberCount === 1) {
      await qi.bulkUpdate('workspaces', { isPersonal: true }, { id: row.id });
      backfilled++;
    }
  }
  if (backfilled) console.log(`  ~ backfilled isPersonal=true for ${backfilled} workspace(s)`);
}

export async function down({ context: qi }: { context: QueryInterface }) {
  try { await qi.removeColumn('workspaces', 'isPersonal'); } catch (e) {}
}
