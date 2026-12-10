import { QueryInterface } from 'sequelize';

// MySQL TEXT stops at 64 KB, so a large body, script or variable set failed to save. Widen to LONGTEXT.
// MySQL/MariaDB only: TEXT is already unbounded on SQLite and Postgres, and NVARCHAR(MAX) on MSSQL.
const COLUMNS: Record<string, string[]> = {
  requests: ['url', 'params', 'headers', 'auth', 'body', 'settings', 'preRequestScript', 'testScript', 'description', 'comments'],
  history: ['url', 'requestData', 'responseData'],
  collections: ['description', 'variables', 'auth', 'preRequestScript', 'testScript'],
  folders: ['description', 'auth', 'preRequestScript', 'testScript'],
  workspaces: ['description'],
  environments: ['variables'],
  global_environments: ['variables'],
  local_variables: ['variables'],
  user_profile_variables: ['variables'],
  shared_links: ['variables'],
  users: ['clientCertificates'],
  request_snapshots: ['description'],
};

export async function up({ context: qi }: { context: QueryInterface }) {
  const dialect = qi.sequelize.getDialect();
  if (dialect !== 'mysql' && dialect !== 'mariadb') return;
  for (const [table, columns] of Object.entries(COLUMNS)) {
    const current: any = await qi.describeTable(table);
    const changes = columns
      .filter((c) => current[c] && !/longtext/i.test(current[c].type))
      .map((c) => `MODIFY \`${c}\` LONGTEXT ${current[c].allowNull ? 'NULL' : 'NOT NULL'}`);
    if (changes.length) await qi.sequelize.query(`ALTER TABLE \`${table}\` ${changes.join(', ')}`);
  }
}

export async function down() {
  // Narrowing back to TEXT could cut data.
}
