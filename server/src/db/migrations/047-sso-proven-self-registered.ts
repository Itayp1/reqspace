import { QueryInterface } from 'sequelize';

const SSO = ['google', 'github', 'microsoft', 'custom'];

/**
 * INVITE-SIGNUP: an account of the removed open register that has since signed in with SSO proved its address, so its
 * `selfRegistered` flag goes now; otherwise its next SSO sign-in would take its password away. The proof is the audit
 * row every SSO sign-in writes (`auth.login` with the provider). An account whose rows were purged stays as it is.
 */
export async function up({ context: qi }: { context: QueryInterface }) {
  const q = (name: string) => qi.quoteIdentifier(name);
  const [rows] = await qi.sequelize.query(
    `SELECT a.${q('userId')} AS ${q('userId')}, a.details AS details FROM audit_logs a JOIN users u ON u.id = a.${q('userId')}
     WHERE u.${q('selfRegistered')} = :yes AND a.action = 'auth.login' AND a.details IS NOT NULL`,
    { replacements: { yes: true } },
  ) as [Array<{ userId: string; details: string }>, unknown];
  const proven = new Set(rows.filter((r) => {
    try { return SSO.includes(JSON.parse(r.details)?.method); } catch { return false; }
  }).map((r) => r.userId));
  if (!proven.size) return;
  await qi.bulkUpdate('users', { selfRegistered: false }, { id: [...proven] });
  console.log(`  + ${proven.size} account(s) proven by an earlier SSO sign-in`);
}

export async function down() {}
