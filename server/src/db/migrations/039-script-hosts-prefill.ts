import { QueryInterface } from 'sequelize';
import { SqlCollection, SqlRequest, SqlWorkspaceScriptHost } from '../sql-models';
import { hostsFromUrls } from '../../utils/scriptHosts';

// Fills each workspace's script allowed hosts with the hosts its requests already call (public ones only, no {{variables}}),
// so existing scripts keep working. Entries are marked 'migrated'. The table itself is created by sync().
export async function up(_: { context: QueryInterface }) {
  // requests.workspaceId is not in the model (alter drops it, Postgres may never have it): go through the collection.
  const cols = await SqlCollection.findAll({ attributes: ['id', 'workspaceId'], raw: true }) as unknown as Array<{ id: string; workspaceId: string | null }>;
  const wsOf = new Map(cols.map((c) => [c.id, c.workspaceId]));
  const rows = await SqlRequest.findAll({ attributes: ['collectionId', 'url'], raw: true }) as unknown as Array<{ collectionId: string; url: string | null }>;
  const byWorkspace = new Map<string, Set<string>>();
  for (const r of rows) {
    const workspaceId = wsOf.get(r.collectionId);
    if (!workspaceId || !r.url) continue;
    if (!byWorkspace.has(workspaceId)) byWorkspace.set(workspaceId, new Set());
    byWorkspace.get(workspaceId)!.add(r.url);
  }
  let added = 0;
  for (const [workspaceId, urls] of byWorkspace) {
    const existing = new Set((await SqlWorkspaceScriptHost.findAll({ where: { workspaceId }, attributes: ['host'], raw: true }) as any[]).map((h) => h.host));
    const hosts = hostsFromUrls(urls).filter((h) => !existing.has(h)).slice(0, 500);
    if (!hosts.length) continue;
    await SqlWorkspaceScriptHost.bulkCreate(hosts.map((host) => ({ workspaceId, host, addedBy: null, source: 'migrated' })));
    added += hosts.length;
  }
  console.log(`  ~ pre-filled ${added} script allowed host(s)`);
}

export async function down() {}
