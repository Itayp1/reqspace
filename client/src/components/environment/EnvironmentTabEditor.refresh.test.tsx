import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useEnvironmentStore } from '../../store/environmentStore';

const mocks = vi.hoisted(() => ({
  updateActiveRequest: vi.fn(),
  markSaved: vi.fn(),
  myRole: 'editor' as 'editor' | 'viewer',
  activeRequest: {
    tabId: 'tab-env',
    environmentId: 'env-1',
    name: 'Dev',
    isDirty: false,
  },
}));

vi.mock('../../api/axios', () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('../../store/authStore', () => ({
  useAuthStore: Object.assign((select?: (s: any) => unknown) => {
    const state = {
      workspaces: [{ _id: 'ws-1', name: 'Workspace' }],
      activeWorkspace: { _id: 'ws-1', name: 'Workspace', myRole: mocks.myRole },
    };
    return select ? select(state) : state;
  }, { getState: () => ({ user: { id: 'me' } }) }),
}));

// The request store is a double here: the used-by scan has nothing to read.
vi.mock('../../utils/usedBy', () => ({ usedBy: () => [], renameInOpenTabs: () => 0 }));

vi.mock('../../store/requestStore', () => ({
  useRequestStore: () => ({
    activeRequest: mocks.activeRequest,
    updateActiveRequest: mocks.updateActiveRequest,
    markSaved: mocks.markSaved,
  }),
}));

import { EnvironmentTabEditor } from './EnvironmentTabEditor';
import api from '../../api/axios';
import { useFileStore } from '../../store/fileStore';
import { useToastStore } from '../../store/toastStore';

const variable = (key: string) => ({
  key,
  initialValue: 'init',
  currentValue: 'current',
  isSecret: false,
  enabled: true,
});

describe('EnvironmentTabEditor refresh', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.activeRequest.environmentId = 'env-1';
    mocks.activeRequest.name = 'Dev';
    useEnvironmentStore.setState({
      environments: [
        {
          _id: 'env-1',
          name: 'Dev',
          isGlobal: false,
          variables: [variable('OLD_KEY')],
        },
      ],
      globalEnvironment: {
        _id: 'global-env',
        name: 'Globals',
        isGlobal: true,
        variables: [variable('GLOBAL_OLD')],
      },
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root.unmount();
      });
    }
    container?.remove();
    mocks.updateActiveRequest.mockReset();
    mocks.markSaved.mockReset();
    useEnvironmentStore.setState({
      environments: [],
      globalEnvironment: null,
    });
  });

  async function renderEditor() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<EnvironmentTabEditor />);
    });
  }

  function keyInput() {
    return container.querySelector('[data-testid="env-var-key-0"]') as HTMLInputElement | null;
  }

  it('refreshes the open environment table when the store replaces variables for the same id', async () => {
    await renderEditor();

    const input = keyInput();
    expect(input).toBeTruthy();
    expect(input!.value).toBe('OLD_KEY');

    await act(async () => {
      useEnvironmentStore.getState().setEnvironments([
        {
          _id: 'env-1',
          name: 'Dev',
          isGlobal: false,
          variables: [variable('NEW_KEY')],
        },
      ]);
    });

    const refreshed = keyInput();
    expect(refreshed).toBe(input);
    expect(refreshed!.value).toBe('NEW_KEY');
  });

  it('refreshes the open global environment when the store replaces its variables', async () => {
    mocks.activeRequest.environmentId = 'global';
    mocks.activeRequest.name = 'Globals';

    await renderEditor();

    const input = keyInput();
    expect(input).toBeTruthy();
    expect(input!.value).toBe('GLOBAL_OLD');

    await act(async () => {
      useEnvironmentStore.getState().setGlobalEnvironment({
        _id: 'global-env',
        name: 'Globals',
        isGlobal: true,
        variables: [variable('GLOBAL_NEW')],
      });
    });

    const refreshed = keyInput();
    expect(refreshed).toBe(input);
    expect(refreshed!.value).toBe('GLOBAL_NEW');
  });

  it('[FILE-VARS] file rows follow the store while unsaved text edits stay', async () => {
    const fileRow = (key: string, mode: 'base64' | 'asis' = 'base64') => ({
      key, type: 'file' as const, enabled: true,
      file: { sha256: 'a'.repeat(64), name: 'contract.xml', size: 2048, contentType: 'application/xml', mode },
    });
    const store = (variables: any[], version: number) => useEnvironmentStore.getState().setEnvironments([{ _id: 'env-1', name: 'Dev', isGlobal: false, variables, version } as any]);
    await renderEditor();

    // An unsaved edit of a text row.
    const initial = container.querySelector('[data-testid="env-var-initial-0"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(initial, 'my draft');
      initial.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(mocks.updateActiveRequest).toHaveBeenLastCalledWith({ isDirty: true });
    mocks.activeRequest.isDirty = true;

    // A file variable is saved (this tab's patch, or anyone's): the row appears, the draft is kept.
    await act(async () => { store([variable('OLD_KEY'), fileRow('contract')], 2); });
    expect((container.querySelector('[data-testid="env-var-initial-0"]') as HTMLInputElement).value).toBe('my draft');
    const row = container.querySelector('[data-testid="env-file-row-contract"]')!;
    expect(row.textContent).toContain('contract.xml');
    expect(row.textContent).toContain('2 KB');
    expect(row.textContent).toContain('sha aaaaaaaa');
    expect(row.querySelector('[aria-pressed="true"]')!.textContent).toBe('base64');
    expect(container.querySelector('[data-testid="env-unsaved"]')!.textContent).toBe('Not saved yet: {{OLD_KEY}}. Requests do not use these changes until you Save.');

    // The file row changes again in the store: the buffer takes it, still with the draft.
    await act(async () => { store([variable('OLD_KEY'), fileRow('contractV2', 'asis')], 3); });
    expect(container.querySelector('[data-testid="env-file-row-contract"]')).toBeNull();
    expect(container.querySelector('[data-testid="env-file-row-contractV2"] [aria-pressed="true"]')!.textContent).toBe('as is');
    expect((container.querySelector('[data-testid="env-var-initial-0"]') as HTMLInputElement).value).toBe('my draft');

    // Removed in the store: gone from the buffer too.
    await act(async () => { store([variable('OLD_KEY')], 4); });
    expect(container.querySelector('[data-testid^="env-file-row-"]')).toBeNull();
    expect((container.querySelector('[data-testid="env-var-initial-0"]') as HTMLInputElement).value).toBe('my draft');
    mocks.activeRequest.isDirty = false;
  });

  it('[R6-VIEWER-ATTACH-REASON] a workspace viewer gets no attach button, and is told why', async () => {
    mocks.myRole = 'viewer';
    try {
      await renderEditor();
      expect(container.querySelector('[data-testid="env-attach-to-collection"]')).toBeNull();
      expect(container.querySelector('[data-testid="env-attach-hint"]')!.textContent).toBe('Only editors can attach environments to collections.');
    } finally { mocks.myRole = 'editor'; }
  });

  it('[R5-ENV-SCRIPT-VALUES] says script values are session-only, and warns before unloading unsaved edits', async () => {
    useEnvironmentStore.setState({ environments: [{ _id: 'env-1', name: 'Dev', isGlobal: false, variables: [{ ...variable('tok'), scriptOriginal: null, scriptValue: 'current' } as any] }] });
    await renderEditor();
    expect(container.querySelector('[data-testid="env-script-values-note"]')!.textContent).toContain('Copy current to initial');

    const unload = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(unload()).toBe(false);
    mocks.activeRequest.isDirty = true;
    await act(async () => { root.render(<EnvironmentTabEditor />); });
    expect(unload()).toBe(true);
    // The desktop app shows no dialog for it: a cancelled unload would silently block closing or reloading the window.
    await act(async () => { root.unmount(); });
    (window as any).electron = {};
    try {
      root = createRoot(container);
      await act(async () => { root.render(<EnvironmentTabEditor />); });
      expect(unload()).toBe(false);
    } finally { delete (window as any).electron; }
    // The desktop app without its bridge (automated UI runs) is still Electron: its user agent says so.
    await act(async () => { root.unmount(); });
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 reqSpace/1.14 Chrome/130 Electron/33.0.0 Safari/537.36');
    try {
      root = createRoot(container);
      await act(async () => { root.render(<EnvironmentTabEditor />); });
      expect(unload()).toBe(false);
    } finally { ua.mockRestore(); }
    mocks.activeRequest.isDirty = false;
  });
  it('[UX-1230-1] a save over a newer version keeps the variables only the other person changed, and asks only about a clash', async () => {
    const put = vi.mocked(api.put);
    const v = (key: string, initialValue: string) => ({ ...variable(key), initialValue });
    const stale = (variables: any[]) => Promise.reject({ response: { status: 409, data: { code: 'STALE', current: { _id: 'env-1', name: 'Dev', version: 5, variables, updatedByName: 'Bob' } } } });
    const type = async (row: number, text: string) => act(async () => {
      const el = container.querySelector(`[data-testid="env-var-initial-${row}"]`) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = async () => { await act(async () => { (container.querySelector('[data-testid="env-save-btn"]') as HTMLButtonElement).click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
    useEnvironmentStore.setState({ environments: [{ _id: 'env-1', name: 'Dev', isGlobal: false, version: 1, variables: [v('a', '1'), v('b', '1')] }] as any });
    Object.assign(mocks.activeRequest, { isDirty: true, tabId: 'tab-merge' }); // a tab of its own: earlier tests leave drafts
    try {
      await renderEditor();
      await type(0, 'mine');
      put.mockImplementationOnce(() => stale([v('a', '1'), v('b', 'theirs'), v('c', 'new')])).mockImplementationOnce((_u, body: any) => Promise.resolve({ data: { _id: 'env-1', version: 6, ...body } }) as any);
      await save();
      expect(put.mock.calls[1][1]).toMatchObject({ name: 'Dev', baseVersion: 5, variables: [v('a', 'mine'), v('b', 'theirs'), v('c', 'new')] });
      expect(document.body.querySelector('[data-testid="conflict-diff"]')).toBeNull();
      expect((container.querySelector('[data-testid="env-var-key-2"]') as HTMLInputElement).value).toBe('c');

      // Both changed `a`; `b` is theirs alone.
      put.mockClear();
      await type(0, 'mine 2');
      put.mockImplementationOnce(() => stale([v('a', 'theirs 2'), v('b', 'theirs 2'), v('c', 'new')])).mockImplementationOnce((_u, body: any) => Promise.resolve({ data: { _id: 'env-1', version: 7, ...body } }) as any);
      await save();
      const diff = document.body.querySelector('[data-testid="conflict-diff"]')!;
      expect(diff.textContent).toContain('mine 2');
      expect(diff.querySelectorAll('pre').length).toBe(2);
      await act(async () => { (document.body.querySelector('[data-testid="confirm-btn"]') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
      expect((put.mock.calls[1][1] as any).variables).toEqual([v('a', 'mine 2'), v('b', 'theirs 2'), v('c', 'new')]);
    } finally { Object.assign(mocks.activeRequest, { isDirty: false, tabId: 'tab-env' }); put.mockReset(); }
  });
  it('[UX-1230-32] typing in the empty last row adds a text variable in place; the empty row is never saved', async () => {
    const put = vi.mocked(api.put);
    Object.assign(mocks.activeRequest, { isDirty: false, tabId: 'tab-new-row' });
    try {
      await renderEditor();
      expect(mocks.updateActiveRequest).not.toHaveBeenCalled();
      const input = container.querySelector('[data-testid="env-var-new-key"]') as HTMLInputElement;
      expect(input).toBeTruthy();
      await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'h');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(container.querySelector('[data-testid="env-var-key-1"]')).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(mocks.updateActiveRequest).toHaveBeenLastCalledWith({ isDirty: true });
      expect((container.querySelector('[data-testid="env-var-new-key"]') as HTMLInputElement).value).toBe('');
      mocks.activeRequest.isDirty = true;
      put.mockImplementationOnce((_u, body: any) => Promise.resolve({ data: { _id: 'env-1', version: 2, ...body } }) as any);
      await act(async () => { root.render(<EnvironmentTabEditor />); });
      await act(async () => { (container.querySelector('[data-testid="env-save-btn"]') as HTMLButtonElement).click(); });
      expect((put.mock.calls[0][1] as any).variables.map((v: any) => v.key)).toEqual(['OLD_KEY', 'h']);
    } finally { Object.assign(mocks.activeRequest, { isDirty: false, tabId: 'tab-env' }); put.mockReset(); }
  });

  it('[UX-1230-32] the arrow keys move in the Add variable menu', async () => {
    await renderEditor();
    await act(async () => { (container.querySelector('[data-testid="add-env-var-btn"]') as HTMLButtonElement).click(); });
    const focused = () => (document.activeElement as HTMLElement).dataset.testid;
    expect(focused()).toBe('add-var-text');
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(focused()).toBe('add-var-file');
  });
  it('[UX-H8] two text rows with one name say that only the last one is used', async () => {
    useEnvironmentStore.setState({ environments: [{ _id: 'env-1', name: 'Dev', isGlobal: false, variables: [variable('dup'), variable('dup'), variable('one')] }] as any });
    await renderEditor();
    const notes = Array.from(container.querySelectorAll('[data-testid="env-var-twin"]'), (n) => n.textContent);
    expect(notes).toEqual(Array(2).fill('Another variable here is also named {{dup}}. Only the last one is used.'));
  });
  it('[UX-H9] the lines under the title: saving, what is unsaved by name, and the viewer', async () => {
    useEnvironmentStore.setState({ environments: [{ _id: 'env-1', name: 'Dev', isGlobal: false, variables: [variable('a'), variable('b')] }] as any });
    await renderEditor();
    const text = (id: string) => container.querySelector(`[data-testid="${id}"]`)!.textContent;
    expect(text('env-save-help')).toBe('File variables are saved as soon as you change them. Text variables are saved with Save.');
    // Remove the first row: the second one did not change, so only the deletion is listed.
    mocks.activeRequest.isDirty = true;
    await act(async () => { (container.querySelector('[aria-label="Remove variable"]') as HTMLButtonElement).click(); });
    expect(text('env-unsaved')).toBe('Not saved yet: {{a}} (deleted). Requests do not use these changes until you Save.');
    mocks.activeRequest.isDirty = false;
    mocks.myRole = 'viewer';
    await act(async () => { root.render(<EnvironmentTabEditor />); });
    expect(text('env-viewer-note')).toBe('You can view variables and download files. Only editors can change them.');
    mocks.myRole = 'editor';
  });

  it('[UX-H9] temporary files are explained, and removing one says what happens', async () => {
    mocks.activeRequest.environmentId = 'global';
    useFileStore.setState({ temp: { 'temp.big': { file: new Blob(['x']), name: 'big.bin', size: 7 * 1024 * 1024, contentType: 'application/octet-stream', mode: 'base64' } } });
    await renderEditor();
    const list = container.querySelector('[data-testid="env-temp-list"]')!;
    expect(list.textContent).toContain('Files you used for now. They are not uploaded and are gone when you close or reload this window.');
    expect(list.textContent).toContain('Over 6 MB: cannot be a variable');
    await act(async () => { (list.querySelector('[data-testid="env-temp-remove-temp.big"]') as HTMLButtonElement).click(); });
    expect(useToastStore.getState().toasts.map((t) => `${t.title} / ${t.message}`).join('|')).toContain('Removed {{temp.big}} / Requests that use it show it as not set.');
    useFileStore.setState({ temp: {} });
  });
});
