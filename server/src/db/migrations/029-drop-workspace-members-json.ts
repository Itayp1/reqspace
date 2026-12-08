import { QueryInterface } from 'sequelize';
import { SqlWorkspaceMember } from '../sql-models';
import { hasLegacyMembersColumn, rebuildWorkspaceMembers } from '../workspaceMembersSync';

// SCALE-3d: workspace_members is the only store of membership; the workspaces.members JSON column goes.
// Exported so connectDb can run it before sync({ alter }) outside production (alter would drop the column
// without copying what an older version wrote into it).
export async function dropWorkspaceMembersColumn(qi: QueryInterface): Promise<void> {
  if (!(await hasLegacyMembersColumn())) return;
  await SqlWorkspaceMember.sync(); // the table must exist before the rows are rebuilt from JSON
  const n = await rebuildWorkspaceMembers(); // rows written by an older version must not be lost
  console.log(`  ~ rebuilt ${n} workspace member row(s) from workspaces.members`);

  if (qi.sequelize.getDialect() === 'sqlite') {
    // removeColumn on SQLite recreates the table and drops its indexes; keep them.
    const keep = ((await qi.showIndex('workspaces')) as any[]).filter(i => !/^sqlite_autoindex_/.test(i.name));
    await qi.removeColumn('workspaces', 'members');
    const have = new Set(((await qi.showIndex('workspaces')) as any[]).map(i => i.name));
    for (const ix of keep) {
      if (have.has(ix.name)) continue;
      await qi.addIndex('workspaces', ix.fields.map((f: any) => f.attribute), { name: ix.name, unique: !!ix.unique });
    }
  } else {
    await qi.removeColumn('workspaces', 'members');
  }
  console.log('  - dropped workspaces.members');
}

export async function up({ context: qi }: { context: QueryInterface }) {
  await dropWorkspaceMembersColumn(qi);
}

export async function down() {
  // The JSON column is not restored; workspace_members holds the data.
}
