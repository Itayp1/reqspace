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
  'collection.fork': 'forked collection',
  'collection.fork_detach': 'detached a fork from its source',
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
  'auth.access_token.create': 'created an access token',
  'auth.access_token.revoke': 'revoked an access token',
  'admin.user.create': 'created a user',
  'admin.user.delete': 'deleted a user',
  'admin.user.promote': 'promoted a user to admin',
  'admin.user.revoke': 'revoked admin rights from a user',
  'admin.user.suspend': 'suspended a user',
  'admin.user.unsuspend': 'unsuspended a user',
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
