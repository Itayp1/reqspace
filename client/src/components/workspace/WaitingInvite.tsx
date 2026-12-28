import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { ago } from './Invites';

export interface Waiting { email: string; role: string; invitedAt?: string; invitedByName?: string }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The inviter's words are the same whether or not the email has an account. `was` is the role already waiting. */
export function inviteSentToast(email: string, role: string, was?: string) {
  const add = useToastStore.getState().addToast;
  if (!was) add('success', 'They join when they accept.', undefined, `Invitation sent to ${email}`);
  else if (was === role) add('info', 'They have not answered yet.', undefined, `${email} is already invited`);
  else add('success', 'They have not answered yet.', undefined, `Invite for ${email} changed to ${cap(role)}`);
}

/** One waiting invite in a members list (workspace settings and the admin's Manage permissions). */
export function WaitingInviteRow({ invite, onCancel }: { invite: Waiting; onCancel?: () => void }) {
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
      {onCancel && (
        <button type="button" data-testid="invite-cancel-btn" aria-label={`Cancel invite for ${invite.email}`} onClick={onCancel} className="text-sm text-text-muted hover:text-danger px-2 py-1 pointer-coarse:min-h-11 rounded-md focus-visible:ring-2 focus-visible:ring-focus">Cancel invite</button>
      )}
    </li>
  );
}
