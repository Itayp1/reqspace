// The server logs action codes; show them as words (UX-055). Unknown codes fall back to the code with spaces.
// Shared by the workspace Activity tab and the admin audit log.
export const ACTION_TEXT: Record<string, string> = {
  // Legacy code, kept so old rows still read as words.
  create_request: 'created request',
  'request.create': 'created request',
  'request.update': 'edited request',
  'request.rename': 'renamed request',
  'request.move': 'moved request',
  'request.delete': 'deleted request',
  'collection.create': 'created collection',
  'collection.access.opened': 'opened to the whole workspace (collections can no longer be hidden)',
  'collection.environments': 'changed the environments of',
  'collection.update': 'updated collection',
  'collection.delete': 'deleted a collection',
  'collection.rename': 'renamed collection',
  'collection.import': 'imported collection',
  'collection.fork': 'saved a synced copy of collection',
  'collection.fork_detach': 'stopped updates to a synced copy',
  'folder.create': 'created folder',
  'folder.delete': 'deleted folder',
  'folder.update': 'edited folder',
  'folder.rename': 'renamed folder',
  'folder.move': 'moved folder',
  'environment.create': 'created environment',
  'environment.update': 'updated environment',
  'environment.delete': 'deleted an environment',
  'environment.global.update': 'updated the global variables',
  'workspace.update': 'updated the workspace settings',
  'workspace.duplicate': 'duplicated the workspace as',
  'workspace.delete': 'deleted the workspace',
  'workspace.member.invite': 'invited',
  'workspace.invite.cancel': 'revoked the invite for',
  'workspace.invite.email': 'emailed an invite to',
  'workspace.invite.accept': 'accepted an invite',
  'workspace.invite.decline': 'declined an invite',
  'workspace.invite_link.create': 'created an invite link',
  'workspace.invite_link.revoke': 'revoked an invite link',
  'workspace.invite_link.accept': 'joined with an invite link',
  'share.create': 'created a public share link',
  'share.revoke': 'revoked a public share link',
  'share.expire': 'had a public share link expire',
  'share.locked': 'had a public share link locked after wrong access codes',
  'share.code-blocked': 'had a visitor of a public share link made to wait after wrong access codes',
  'share.unlock': 'unlocked a public share link',
  'share.code_reset': 'issued a new access code for a public share link',
  'workspace.member.role_change': 'changed a member’s role',
  'workspace.member.leave': 'left the workspace',
  'workspace.member.remove': 'removed a member',
  'auth.login': 'signed in',
  'auth.login_failed': 'had a failed sign-in',
  'auth.register': 'registered',
  'auth.setup': 'completed the first-run setup',
  'auth.change_password': 'changed their password',
  'auth.change_name': 'changed their name',
  'auth.access_token.create': 'created an access token',
  'auth.access_token.revoke': 'revoked an access token',
  'auth.access_token.rotate': 'regenerated an access token',
  'auth.password_reset': 'reset their password',
  'auth.sso_claimed': 'signed in with SSO: the unproven password, sessions and tokens of this account were removed',
  'auth.password_reset_requested': 'asked for a password reset',
  'user.register': 'signed up',
  'collection.access_change': 'changed who has access to',
  'collection.findReplace': 'used find and replace in',
  'schema.update': 'updated a WSDL file',
  'schema.refresh': 'refreshed a WSDL file',
  'snapshot.create': 'saved a response',
  'snapshot.update': 'edited a saved response',
  'snapshot.delete': 'deleted a saved response',
  'trash.restore': 'restored from the recycle bin',
  'trash.purge': 'deleted forever from the recycle bin',
  'fperror.resolve': 'removed a recorded error',
  'workspace.import-local': 'imported local data',
  'workspace.script-host.add': 'allowed a script host',
  'workspace.script-host.remove': 'removed an allowed script host',
  'admin.user.create': 'created a user',
  'admin.user.delete': 'deleted a user',
  'admin.user.promote': 'promoted a user to admin',
  'admin.user.revoke': 'revoked admin rights from a user',
  'admin.user.suspend': 'suspended a user',
  'admin.user.unsuspend': 'unsuspended a user',
  'admin.user.reset_password': 'reset a user’s password',
  'admin.config.update': 'changed the server settings',
  'admin.export': 'exported data',
  'admin.export.secrets': 'exported data with secrets',
  'admin.export.system': 'exported the system backup',
  'admin.import': 'imported data',
  'admin.import.system': 'imported a system backup',
  'admin.secrets.reseal': 're-encrypted the stored secrets',
};

const FIELD_LABEL: Record<string, string> = {
  name: 'name', method: 'method', url: 'URL', params: 'params', headers: 'headers', auth: 'auth', body: 'body',
  settings: 'settings', preRequestScript: 'pre-request script', testScript: 'tests', description: 'description',
};

/** "URL, params and 2 more" from the changed field keys the server logs. */
export function changedFieldsText(fields: string[]): string {
  const labels = fields.map(f => FIELD_LABEL[f] ?? f);
  const shown = labels.slice(0, 3).join(', ');
  return labels.length > 3 ? `${shown} and ${labels.length - 3} more` : shown;
}

/** One activity line: the verb, the quoted name and the extra text after it (Workspace settings, Activity tab). */
export function activityText(log: { action: string; details?: any }) {
  const d = log.details || {};
  // UX-1230-37: entries from before the name was recorded keep "deleted a collection".
  const verb = log.action === 'collection.delete' && d.name ? 'deleted collection' : log.action === 'workspace.invite.email' && d.sent === false ? 'could not email an invite to'
    : ACTION_TEXT[log.action] ?? log.action.replace(/[._]/g, ' ');
  const name = d.requestName || d.name || d.email || d.memberName;
  const fields = Array.isArray(d.fields) && /\.update$/.test(log.action) ? changedFieldsText(d.fields) : '';
  const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : typeof v === 'number' ? `${v} environment${v === 1 ? '' : 's'}` : '');
  const envParts = log.action === 'collection.environments'
    ? [d.attached?.length ? `attached ${list(d.attached)}` : '', d.detached ? `detached ${list(d.detached)}` : '', d.default ? `default: ${d.default}` : ''].filter(Boolean).join('; ')
    : '';
  const moved = log.action === 'request.move' && d.toName ? ` to “${d.toName}”` : '';
  const shared = log.action === 'share.create' && d.collectionName ? ` for “${d.collectionName}”` : '';
  const place = log.action === 'request.create' && d.collectionName ? ` in “${d.folderName ? `${d.collectionName} / ${d.folderName}` : d.collectionName}”` : '';
  const extra = envParts ? ` (${envParts})` : place ? place : moved ? moved : shared ? shared : log.action === 'workspace.member.role_change' && d.oldRole && d.newRole ? ` (${d.oldRole} → ${d.newRole})`
    : /\.rename$/.test(log.action) && d.from ? ` (was “${d.from}”)`
    : fields ? ` (${fields})` : '';
  // ACCESS-ONLY-RAISE: written by the migration that opened every hidden collection; reads as a sentence about the collection.
  if (log.action === 'collection.access.opened') return { verb: '', name: typeof name === 'string' ? name : '', extra: ' is now open to the whole workspace (collections can no longer be hidden)' };
  return { verb, name: typeof name === 'string' ? name : '', extra };
}
