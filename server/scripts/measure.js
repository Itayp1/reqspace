const path = require('path');
process.env.DB_STORAGE_PATH = process.env.DB_STORAGE_PATH || 'reqspace-local.sqlite';
const serverDir = path.resolve(__dirname, '..');
require('ts-node').register({ project: path.join(serverDir, 'tsconfig.json') });

const { initSequelize } = require('../src/db/sequelize');
const { getDbConfig } = require('../src/db/dbConfig');
const sq = initSequelize(getDbConfig());
const { SqlUser, SqlWorkspace, SqlCollection, SqlFolder, SqlRequest, SqlHistory, initSqlModels } = require('../src/db/sql-models');
initSqlModels();

async function measure() {
  let queryCount = 0;
  sq.options.logging = () => { queryCount++; };

  console.log('Measuring login...');
  queryCount = 0;
  const startLogin = Date.now();
  const user = await SqlUser.findOne({ where: { email: 'user0@example.com' } });
  console.log(`Login: ${Date.now() - startLogin}ms, ${queryCount} queries`);

  console.log('Measuring list workspaces...');
  queryCount = 0;
  const startListWs = Date.now();
  // With ownerId or member
  const workspaces = await SqlWorkspace.findAll({ where: { ownerId: user.id } });
  console.log(`List workspaces: ${Date.now() - startListWs}ms, ${queryCount} queries`);

  console.log('Measuring open workspace (collections)...');
  queryCount = 0;
  const startOpenWs = Date.now();
  const wsId = workspaces[0].id;
  const collections = await SqlCollection.findAll({ where: { workspaceId: wsId }, limit: 200 });
  const ids = collections.map(c => c.id);
  if (ids.length > 0) {
    const folders = await SqlFolder.findAll({ where: { collectionId: { [sq.Sequelize.Op.in]: ids } } });
    const requests = await SqlRequest.findAll({ where: { collectionId: { [sq.Sequelize.Op.in]: ids } }, attributes: ['id', 'collectionId', 'folderId', 'name', 'method', 'order'] });
  }
  console.log(`Open workspace: ${Date.now() - startOpenWs}ms, ${queryCount} queries`);

  console.log('Measuring list history...');
  queryCount = 0;
  const startHistory = Date.now();
  const history = await SqlHistory.findAll({ where: { workspaceId: wsId }, limit: 50, order: [['createdAt', 'DESC']] });
  console.log(`List history: ${Date.now() - startHistory}ms, ${queryCount} queries`);

  // --files-mb: reading, copying and collecting the attached files seeded by seed-scale --files-mb.
  const filesMb = Number((process.argv.find(a => a.startsWith('--files-mb=')) || '').split('=')[1] || process.argv[process.argv.indexOf('--files-mb') + 1] || 0);
  if (process.argv.some(a => a.startsWith('--files-mb')) && filesMb > 0) {
    process.env.FILES_MAX_WORKSPACE_MB = String(Number(process.env.FILES_MAX_WORKSPACE_MB) || filesMb * 4);
    const { FileRepository } = require('../src/repositories/FileRepository');
    const { SqlFileBlob } = require('../src/db/sql-models');
    const blobs = await SqlFileBlob.findAll({ raw: true });
    const source = blobs[0]?.workspaceId;
    if (!source) console.log('No attached files: run seed-scale --files-mb first.');
    else {
      const mine = blobs.filter(b => b.workspaceId === source);
      let start = Date.now(), bytes = 0;
      for (const b of mine) bytes += (await FileRepository.get(source, b.sha256)).data.length;
      console.log(`Read ${mine.length} files (${(bytes / 1048576).toFixed(1)} MB): ${Date.now() - start}ms`);
      const target = await SqlWorkspace.create({ name: 'files benchmark copy', ownerId: user.id });
      start = Date.now();
      await FileRepository.carry(source, target.id, mine.map(b => b.sha256));
      console.log(`Copy to another workspace: ${Date.now() - start}ms`);
      start = Date.now();
      await FileRepository.deleteByWorkspace(target.id);
      await target.destroy();
      await FileRepository.checkpoint();
      console.log(`Delete the copy: ${Date.now() - start}ms, peak RSS ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`);
    }
  }

  process.exit(0);
}

measure().catch(console.error);
