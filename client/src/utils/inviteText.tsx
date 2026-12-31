/** Words shared by the two forms of the invite page (signed in and signed out). */
export type InviteError = { title: string; body: string; retry?: boolean; used?: boolean };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const ASK = 'Ask the workspace owner for a new invite link.';

export function toError(e: any): InviteError {
  const status = e?.response?.status;
  const msg: string = e?.response?.data?.message || '';
  if (status === 410) {
    if (/revoked/i.test(msg)) return { title: 'This invite was revoked', body: ASK };
    if (/used/i.test(msg)) return { title: 'This invite was already used', body: 'One-time links work once. If you used it to create your account, sign in. If not, ask the workspace owner for a new link.', used: true };
    if (/expired/i.test(msg)) return { title: 'This invite has expired', body: ASK };
    return { title: 'This invite is no longer valid', body: ASK };
  }
  if (status === 404) return { title: 'Invite not found', body: 'Check that you copied the whole link, or ask the owner to send it again.' };
  if (status === 429) return { title: 'Too many attempts', body: 'Wait a minute and try again.' };
  return { title: 'Could not load the invite', body: 'Check your connection and try again.', retry: true };
}

export const inviteTitle = (i: { invitedByName: string; workspaceName: string; role: string; collectionName?: string }) =>
  i.collectionName
    ? <><bdi>{i.invitedByName}</bdi> shared the collection <bdi>{i.collectionName}</bdi> with you</>
    : <><bdi>{i.invitedByName}</bdi> invited you to join <bdi>{i.workspaceName}</bdi> as {cap(i.role)}</>;

export const inviteExpiry = (at: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));

/** The second line of the "You joined" notice for a new account. */
export const joinedText = (role: string) =>
  `Your account is ready. You are ${role === 'limited' ? 'a Limited member' : `${/^[eo]/.test(role) ? 'an' : 'a'} ${cap(role)}`}.`;

/** The notice after joining. `created`: the account was made just now. */
export const joinedNotice = (i: { workspaceName: string; role: string; collectionName?: string }, created: boolean) => ({
  title: i.collectionName ? `You can now open ${i.collectionName}` : `You joined ${i.workspaceName}`,
  text: i.collectionName ? `${created ? 'Your account is ready. ' : ''}You see only this collection.` : created ? joinedText(i.role) : '',
});
