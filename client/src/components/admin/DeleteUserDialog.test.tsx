// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import api from '../../api/axios';
import { DeleteUserDialog } from './DeleteUserDialog';
import { ResetPasswordDialog } from './ResetPasswordDialog';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import InvitePage from '../../pages/InvitePage';
import { useAuthStore } from '../../store/authStore';

vi.mock('../../api/axios', () => ({ default: { get: vi.fn(), delete: vi.fn(), post: vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const solo = (_id: string, name: string) => ({
  _id, name, isPersonal: false, isPublic: false, collectionNames: ['Col'], environmentNames: [],
  counts: { collections: 1, folders: 0, requests: 2, environments: 0, globalVariables: 0 },
});
const plan = (over: object = {}) => ({ decide: [], handover: [], empty: [], memberships: [], ...over });
const ok = { data: { workspacesDeleted: 0, workspacesTransferred: 0, workspacesHandedOver: 0 } };

describe('DeleteUserDialog', () => {
  let root: Root;
  let container: HTMLDivElement;
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
  const click = (id: string) => act(async () => { $(id).click(); });

  async function open(data: object) {
    vi.mocked(api.get).mockResolvedValue({ data });
    await act(async () => {
      root.render(createElement(DeleteUserDialog, { user: { _id: 'u1', name: 'Bob', email: 'bob@x.test' }, onClose, onDeleted }));
    });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('is a plain confirmation when there is nothing to decide, with Cancel focused', async () => {
    await open(plan());
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    expect($('delete-user-summary')).toBeNull();
    expect(document.activeElement).toBe($('confirm-cancel-btn'));
    expect($('confirm-btn').textContent).toBe('Delete user');
  });

  it('starts unchecked, says what will be deleted and sends the choices once', async () => {
    await open(plan({ decide: [solo('a', 'Alpha'), solo('b', 'Beta')] }));
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map(b => b.checked)).toEqual([false, false]);
    expect($('delete-user-summary').textContent).toContain('2 workspaces will be permanently deleted with all data:');
    await click('delete-user-transfer-Alpha');
    expect($('delete-user-ws-Alpha').dataset.fate).toBe('transfer');
    expect($('delete-user-summary').textContent).toContain('Beta');
    expect($('delete-user-summary').textContent).not.toContain('Alpha');
    expect($('confirm-btn').textContent).toBe('Delete user and 1 workspace');

    let finish!: (v: unknown) => void;
    vi.mocked(api.delete).mockReturnValue(new Promise(r => { finish = r; }) as any);
    await act(async () => { $('confirm-btn').click(); $('confirm-btn').click(); });
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(api.delete).toHaveBeenCalledWith('/admin/users/u1', { data: { transferWorkspaceIds: ['a'], deleteWorkspaceIds: ['b'] } });
    expect($<HTMLButtonElement>('confirm-cancel-btn').disabled).toBe(true);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { finish(ok); });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('shows the new list when the server says it changed, keeping earlier ticks', async () => {
    await open(plan({ decide: [solo('a', 'Alpha')] }));
    await click('delete-user-transfer-Alpha');
    vi.mocked(api.delete).mockRejectedValue({ response: { status: 409, data: { message: 'Review the list', plan: plan({ decide: [solo('a', 'Alpha'), solo('c', 'Gamma')] }) } } });
    await click('confirm-btn');
    expect($('delete-user-error').textContent).toBe('Review the list');
    expect($<HTMLInputElement>('delete-user-transfer-Alpha').checked).toBe(true);
    expect($<HTMLInputElement>('delete-user-transfer-Gamma').checked).toBe(false);
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('offers a retry when the check fails, and cannot delete until it succeeds', async () => {
    vi.mocked(api.get).mockRejectedValueOnce({ response: { data: { message: 'Nope' } } }).mockResolvedValue({ data: plan() });
    await act(async () => {
      root.render(createElement(DeleteUserDialog, { user: { _id: 'u1', name: 'Bob', email: 'bob@x.test' }, onClose, onDeleted }));
    });
    expect($('delete-user-error').textContent).toBe('Nope');
    expect($('confirm-btn')).toBeNull();
    await click('delete-user-retry');
    expect($('confirm-btn')).not.toBeNull();
  });
});

describe('[PASSWORD-RESET] ResetPasswordDialog', () => {
  let root: Root;
  let container: HTMLDivElement;
  const onClose = vi.fn();
  const onReset = vi.fn();
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
  const click = (id: string) => act(async () => { $(id).click(); });
  const escape = () => act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  const outside = () => act(async () => { document.querySelector<HTMLElement>('[data-modal-overlay]')!.click(); });
  const answer = { data: { temporaryPassword: 'mK7p-Rt4x-Wq9n-Hb3c', expiresAt: '2030-01-05T12:00:00.000Z' } };
  const open = (status = 'active') => act(async () => {
    root.render(createElement(ResetPasswordDialog, { user: { _id: 'u1', name: 'Dana', email: 'dana@x.test', status }, onClose, onReset }));
  });

  beforeEach(() => {
    vi.resetAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(api.post).mockResolvedValue(answer);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('asks first with Cancel focused; Escape and a click outside close without a call', async () => {
    await open();
    expect(document.activeElement).toBe($('reset-password-cancel'));
    expect($('reset-password-effects').textContent).toContain('It works for 3 days.');
    expect($('reset-password-suspended')).toBeNull();
    await escape();
    await outside();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('says that a suspended account stays closed', async () => {
    await open('suspended');
    expect($('reset-password-suspended').textContent).toBe('This account is suspended. They cannot sign in until you reactivate it.');
  });

  it('shows the password; closing before copying warns once, a click outside does nothing', async () => {
    await open();
    await click('reset-password-confirm');
    expect(api.post).toHaveBeenCalledWith('/admin/users/u1/reset-password');
    expect(onReset).toHaveBeenCalledWith(answer.data.expiresAt);
    expect($<HTMLInputElement>('temp-password').value).toBe(answer.data.temporaryPassword);
    expect(document.activeElement).toBe($('temp-password-copy'));
    await outside();
    await click('temp-password-done');
    expect($('temp-password-warning')).not.toBeNull();
    expect($('temp-password-done').textContent).toBe('Close without copying');
    expect(onClose).not.toHaveBeenCalled();
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(answer.data.temporaryPassword);
  });

  it('after Copy, or copying the selected text by hand, Done closes at once', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    await open();
    await click('reset-password-confirm');
    await click('temp-password-copy');
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(answer.data.temporaryPassword);
    expect($('temp-password-copy').textContent).toBe('Copied');
    await click('temp-password-done');
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    root = createRoot(container);
    await open();
    await click('reset-password-confirm');
    await act(async () => { $('temp-password').dispatchEvent(new Event('copy', { bubbles: true })); });
    await click('temp-password-done');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ response: { status: 400, data: { message: 'Password sign-in is off for super admins' } } }, 'Password sign-in is off for super admins'],
    [{ response: { status: 500, data: {} } }, 'Could not reset the password. Try again.'],
    [{ message: 'Network Error' }, 'No answer from the server. The password may already have changed. Try again to get a new temporary password.'],
  ])('says why it failed and stays open', async (error, text) => {
    vi.mocked(api.post).mockRejectedValue(error);
    await open();
    await click('reset-password-confirm');
    expect($('reset-password-error').textContent).toBe(text);
    expect(document.activeElement).toBe($('reset-password-confirm'));
    expect(onReset).not.toHaveBeenCalled();
  });
});

describe('[INVITE-RELOAD] the invite page during a forced password change', () => {
  let root: Root;
  let container: HTMLDivElement;
  const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const user = (mustChangePassword: boolean) => ({ id: 'u1', name: 'Dana', email: 'dana@x.test', mustChangePassword }) as any;
  const render = () => act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/invite/tok'] },
      createElement(Routes, null, createElement(Route, { path: '/invite/:token', element: createElement(InvitePage) }))));
  });

  beforeEach(() => {
    vi.resetAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAuthStore.setState({ user: null });
  });

  it('loads the invite by itself once the password is changed', async () => {
    useAuthStore.setState({ user: user(true), isAuthenticated: true });
    // What the server does: everything but the password change is refused until it is done.
    vi.mocked(api.get).mockImplementation(async () => {
      if (useAuthStore.getState().user?.mustChangePassword) throw { response: { status: 403, data: { code: 'PASSWORD_CHANGE_REQUIRED' } } };
      return { data: { workspaceId: 'w', workspaceName: 'Team', role: 'viewer', invitedByName: 'Bob', expiresAt: '2030-01-05T12:00:00.000Z', alreadyMember: false } };
    });
    await render();
    expect($('invite-error')).toBeNull();
    await act(async () => { useAuthStore.setState({ user: user(false) }); });
    expect($('invite-error')).toBeNull();
    expect($('invite-title')?.textContent).toContain('Team');
  });

  it('makes Try again the primary button when the load can be retried', async () => {
    useAuthStore.setState({ user: user(false), isAuthenticated: true });
    vi.mocked(api.get).mockRejectedValue({ message: 'Network Error' });
    await render();
    expect($('invite-retry-btn')!.className).toContain('bg-primary-strong');
    expect($('invite-home-btn')!.className).not.toContain('bg-primary-strong');
  });
});
