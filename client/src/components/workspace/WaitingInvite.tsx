import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { ago } from './Invites';

export interface Waiting { email: string; role: string; invitedAt?: string; invitedByName?: string }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the server says about the invite email. */
export interface MailResult { emailSent?: boolean; emailFailed?: boolean }

/** What "Copy invite link" makes: a link with the invite's role; for a collection invite, one that opens only it. */
export interface InviteTarget { workspaceId: string; role: string; collection?: { id: string; name: string; access: string } }

/** A one-time link that proves nothing about an address (never the mailed one), made only when asked for. */
async function copyInviteLink({ workspaceId, role, collection }: InviteTarget) {
  const add = useToastStore.getState().addToast;
  let url: string;
  try {
    const { data } = await api.post(`/workspaces/${workspaceId}/invite-links`, {
      role, singleUse: true, expiresIn: '1d', ...(collection ? { collectionId: collection.id, access: collection.access } : {}),
    });
    url = `${window.location.origin}/invite/${data.token}`;
  } catch {
    add('error', 'Could not create the invite link.');
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    add('success', `It works once, for 1 day, and ${collection ? `opens only “${collection.name}”` : `joins them as ${cap(role)}`}.`, undefined, 'Invite link copied');
  } catch {
    // Plain http or a blocked clipboard. The link exists only here, so the toast stays.
    add('error', `Copy it yourself: ${url}`, undefined, 'Could not copy the invite link', undefined, true);
  }
}

/** The answer to an invite or to Send again. The words never say whether the email has an account. */
export function mailToast(email: string, result: MailResult, target: InviteTarget) {
  const add = useToastStore.getState().addToast;
  if (result.emailSent) {
    add('success', target.collection ? `They will see only “${target.collection.name}”.` : 'They join when they accept.', undefined, `Invitation sent to ${email}`);
    return;
  }
  add(result.emailFailed ? 'warning' : 'success', `${result.emailFailed ? 'The email could not be sent.' : 'No email was sent.'} Send them an invite link yourself.`,
    { label: 'Copy invite link', testId: 'invite-copy-link', run: () => void copyInviteLink(target) }, `Invite saved for ${email}`);
}

/** The inviter's words are the same whether or not the email has an account. `was` is the role already waiting. */
export function inviteSentToast(email: string, role: string, was: string | undefined, result: MailResult, workspaceId: string) {
  const add = useToastStore.getState().addToast;
  // A changed role kills the mailed link, so a new one that did not go out must be said.
  if (!was || (was !== role && result.emailFailed)) mailToast(email, result, { workspaceId, role });
  else if (was === role) add('info', 'They have not answered yet.', undefined, `${email} is already invited`);
  else add('success', 'They have not answered yet.', undefined, `Invite for ${email} changed to ${cap(role)}`);
}

/** One waiting invite in a members list (workspace settings and the admin's Manage permissions). */
export function WaitingInviteRow({ invite, onCancel, onResend }: { invite: Waiting; onCancel?: () => void; onResend?: () => void }) {
  const me = useAuthStore((s) => s.user?.name);
  const by = invite.invitedByName === me ? 'you' : invite.invitedByName;
  return (
    <li data-testid="invite-row" className="flex flex-wrap items-center gap-2 p-2 hover:bg-surface">
      <div className="min-w-0 flex-[1_1_12rem]">
        <div className="text-sm text-text break-all" data-testid="invite-email" title={invite.email}>{invite.email}</div>
        <div className="text-xs text-text-muted" data-testid="invite-role-text">
          As {cap(invite.role)}{by && <> · invited by <bdi>{by}</bdi></>}{invite.invitedAt && ` ${ago(invite.invitedAt)}`}
        </div>
      </div>
      <span data-testid="invite-waiting" className="text-xs font-medium px-2 py-0.5 rounded-full bg-warning-subtle text-warning">Invited, waiting for an answer</span>
      {(onResend || onCancel) && (
        <div className="flex items-center gap-1 ml-auto">
          {onResend && (
            <button type="button" data-testid="invite-resend-btn" aria-label={`Send the invite to ${invite.email} again`} onClick={onResend} className="text-sm text-text-muted hover:text-text px-2 py-1 pointer-coarse:min-h-11 rounded-md focus-visible:ring-2 focus-visible:ring-focus">Send again</button>
          )}
          {onCancel && (
            <button type="button" data-testid="invite-cancel-btn" aria-label={`Cancel invite for ${invite.email}`} onClick={onCancel} className="text-sm text-text-muted hover:text-danger px-2 py-1 pointer-coarse:min-h-11 rounded-md focus-visible:ring-2 focus-visible:ring-focus">Cancel invite</button>
          )}
        </div>
      )}
    </li>
  );
}
