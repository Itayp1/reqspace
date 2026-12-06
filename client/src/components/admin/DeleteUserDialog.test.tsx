// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import api from '../../api/axios';
import { DeleteUserDialog } from './DeleteUserDialog';

vi.mock('../../api/axios', () => ({ default: { get: vi.fn(), delete: vi.fn() } }));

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
