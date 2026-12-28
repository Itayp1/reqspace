import { Lock } from 'lucide-react';
import { create } from 'zustand';
import { ModalOverlay } from './ModalOverlay';
import { Button } from '../ui/Button';
import { isGuestUser, useRegistrationOpen } from '../../utils/guestMode';

/** Features a guest cannot use: [name, why]. Copy from docs/plans/guest-mode-prototype.html. */
export const LOCK = {
  invite: ['Inviting people', 'People you invite work with you in a shared workspace. Shared workspaces live in an account.'],
  members: ['Members', 'Members work with you in a shared workspace. Shared workspaces live in an account.'],
  newws: ['More workspaces', 'In this browser you have one workspace. With an account you can have as many as you need.'],
  join: ['Joining a workspace', 'An invite link opens a team workspace, and team workspaces live in an account.'],
  share: ['Public links', 'A public link lets other people open this collection. The link lives on the reqSpace server, so it needs an account.'],
  fork: ['Synced copies', 'A synced copy is a copy in another workspace that gets this one’s updates. It needs an account.'],
  copyws: ['Copy to workspace', 'In this browser you have one workspace. With an account you can copy collections between workspaces.'],
  comments: ['Comments', 'Comments are for talking with your team about a request. They need an account.'],
  files: ['Saving files with a request', 'Files you pick are still sent. To keep them saved with the request, you need an account.'],
  recycle: ['Recycle bin', 'In this browser, deleted items are gone for good. With an account, you can bring them back from the recycle bin.'],
  wsdl: ['WSDL import', 'WSDL files are read on the reqSpace server, so importing one needs an account.'],
  tokens: ['Access tokens', 'Access tokens let scripts and tools use your account, so they need one.'],
  links: ['Public links', 'Public links live on the reqSpace server, so they need an account.'],
  certs: ['Client certificates', 'Client certificates are kept on the reqSpace server, so they need an account.'],
} as const satisfies Record<string, readonly [string, string]>;
export type LockFeature = keyof typeof LOCK;

export const NEED_INVITE = 'Need an account? Ask your workspace admin for an invite link.';
export const LOCK_COMES_WITH = 'Your work in this browser comes with you when you create an account.';

const useLock = create<{ feature: LockFeature | null }>(() => ({ feature: null }));
export const openLock = (feature: LockFeature) => useLock.setState({ feature });

/** Runs `fn` for a signed-in user; a guest gets the "Sign in to use this" dialog instead. */
export const unlessGuest = (feature: LockFeature, fn: () => void) => () => (isGuestUser() ? openLock(feature) : fn());

/** The small lock shown on a menu item a guest cannot use. */
export const lockIcon = <Lock size={12} aria-hidden="true" className="inline-block ml-2 text-text-muted" data-testid="lock-icon" />;

const go = (path: string) => window.location.assign(path);

export function LockDialogHost() {
  const feature = useLock((s) => s.feature);
  const canRegister = useRegistrationOpen();
  if (!feature) return null;
  const [name, why] = LOCK[feature];
  const close = () => useLock.setState({ feature: null });
  return (
    <ModalOverlay onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}>
      <div role="dialog" aria-modal="true" aria-labelledby="lock-title" data-testid="lock-dialog" className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-sm p-5">
        <h2 id="lock-title" className="flex items-center gap-2 text-lg font-semibold text-text"><Lock size={16} aria-hidden="true" /> Sign in to use this</h2>
        <p className="mt-3 text-sm font-semibold text-text" data-testid="lock-dialog-feature">{name}</p>
        <p className="mt-1 text-sm text-text-muted">{why}</p>
        <p className="mt-2 text-sm text-text-muted">{LOCK_COMES_WITH}</p>
        {!canRegister && <p className="mt-2 text-sm text-text-muted" data-testid="lock-invite-hint">{NEED_INVITE}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" autoFocus data-testid="lock-not-now" onClick={close}>Not now</Button>
          <Button variant={canRegister ? 'secondary' : undefined} data-testid="lock-signin" onClick={() => go('/login')}>Sign in</Button>
          {canRegister && <Button data-testid="lock-register" onClick={() => go('/register')}>Create account</Button>}
        </div>
      </div>
    </ModalOverlay>
  );
}

/** The same message inside a panel (settings tabs, request tabs) instead of a dialog. */
export function LockPanel({ feature }: { feature: LockFeature }) {
  const canRegister = useRegistrationOpen();
  const [name, why] = LOCK[feature];
  return (
    <div data-testid={`lock-${feature}`} className="border border-border rounded-lg p-4 bg-background text-sm">
      <p className="flex items-center gap-2 font-semibold text-text"><Lock size={14} aria-hidden="true" /> Sign in to use this</p>
      <p className="mt-2 text-text"><span className="font-semibold">{name}.</span> {why}</p>
      <p className="mt-1 text-text-muted">{LOCK_COMES_WITH}</p>
      {!canRegister && <p className="mt-1 text-text-muted">{NEED_INVITE}</p>}
      <div className="mt-3 flex gap-2">
        {canRegister && <Button size="sm" data-testid={`lock-${feature}-register`} onClick={() => go('/register')}>Create account</Button>}
        <Button size="sm" variant={canRegister ? 'secondary' : undefined} data-testid={`lock-${feature}-signin`} onClick={() => go('/login')}>Sign in</Button>
      </div>
    </div>
  );
}
