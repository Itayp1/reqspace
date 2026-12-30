import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useEnvironmentStore } from '../../store/environmentStore';

const mocks = vi.hoisted(() => ({
  updateActiveRequest: vi.fn(),
  markSaved: vi.fn(),
  myRole: 'editor' as 'editor' | 'viewer',
  otherWorkspaces: [] as { _id: string; name: string }[],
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
      workspaces: [{ _id: 'ws-1', name: 'Workspace' }, ...mocks.otherWorkspaces],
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
import { askFirst, askLoadTest, askRun, sendQuestion, useAskStore } from '../../store/askStore';
import { AskBeforeSendHost } from './AskBeforeSend';
import { environmentFile } from '../../utils/exportFiles';
import { fileSettings } from './EnvTransfer';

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

describe('environment color and asking before sending (ENV-COLOR)', () => {
  let container: HTMLDivElement;
  let root: Root;
  const env = (over: Record<string, unknown> = {}) => ({
    _id: 'env-1', name: 'production', isGlobal: false,
    variables: [{ key: 'host', initialValue: 'https://api.test', currentValue: '', enabled: true }, { key: 'key', initialValue: 'live-1', currentValue: '', enabled: true, isSecret: true }],
    ...over,
  });
  const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const click = (id: string, detail = 1) => act(async () => { byId(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })); });
  const setEnv = (e: ReturnType<typeof env>) => useEnvironmentStore.setState({ environments: [e] as any, activeEnvironmentId: 'env-1', askPause: null });
  const render = async (node: React.ReactNode) => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(node); });
  };
  const request = { method: 'DELETE', url: '{{host}}/orders/7?key={{key}}' };

  beforeEach(() => { mocks.myRole = 'editor'; mocks.activeRequest.environmentId = 'env-1'; localStorage.clear(); vi.mocked(api.put).mockReset(); setEnv(env()); });
  afterEach(() => {
    act(() => { root?.unmount(); });
    container?.remove();
    useAskStore.getState().question?.answer(false);
  });

  it('asks by the method: nothing set never asks, "changes" leaves GET, HEAD and OPTIONS alone, "all" asks for GET', () => {
    expect(sendQuestion(request)).toBeNull();
    setEnv(env({ askBeforeSend: 'changes' }));
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(sendQuestion({ ...request, method })).toBeNull();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'PURGE']) expect(sendQuestion({ ...request, method })).not.toBeNull();
    expect(sendQuestion(request)!.address).toBe('https://api.test/orders/7?key=••••••');
    setEnv(env({ askBeforeSend: 'all' }));
    expect(sendQuestion({ ...request, method: 'GET' })).not.toBeNull();
    setEnv(env({ color: 'red' }));
    expect(sendQuestion(request)).toBeNull();
  });

  it('"Don\'t ask again" ends after 10 minutes, on a switch of environment, when the setting changes, and only there', () => {
    setEnv(env({ askBeforeSend: 'changes' }));
    const store = useEnvironmentStore.getState;
    store().pauseAsking('env-1');
    expect(sendQuestion(request)).toBeNull();
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000 + 1 });
    expect(sendQuestion(request)).not.toBeNull();
    vi.useRealTimers();

    store().pauseAsking('env-1');
    store().setActiveEnvironmentId(null);
    store().setActiveEnvironmentId('env-1');
    expect(sendQuestion(request)).not.toBeNull();

    store().pauseAsking('env-1');
    store().applyEnvironmentUpserted({ _id: 'env-1', color: 'blue' } as any);
    expect(sendQuestion(request)).toBeNull();
    store().applyEnvironmentUpserted({ _id: 'env-1', askBeforeSend: 'all' } as any);
    expect(store().askPause).toBeNull();
  });

  it('a run is asked once, counting every request it will send; a load test asks for GET too', async () => {
    setEnv(env({ askBeforeSend: 'changes' }));
    await expect(askRun('env-1', [{ method: 'GET' }], 3)).resolves.toBe(true);
    await expect(askRun(null, [{ method: 'DELETE' }], 1)).resolves.toBe(true);
    const run = askRun('env-1', [{ method: 'GET' }, { method: 'POST' }, { method: 'DELETE' }], 2);
    expect(useAskStore.getState().question).toMatchObject({ count: 6, changes: '2 POST, 2 DELETE' });
    // A second one while it is open is a no, and leaves the first open.
    await expect(askLoadTest(request, 1, 1)).resolves.toBe(false);
    useAskStore.getState().question!.answer(false);
    await expect(run).resolves.toBe(false);
    void askLoadTest({ ...request, method: 'GET' }, 100, 10);
    expect(useAskStore.getState().question).toMatchObject({ kind: 'load', count: 100, concurrency: 10, method: 'GET' });
  });

  it('the question: Cancel has the focus, Enter and a double click never send', async () => {
    setEnv(env({ askBeforeSend: 'changes', color: 'red' }));
    await render(<AskBeforeSendHost />);
    let answer: boolean | undefined;
    await act(async () => { void askFirst(sendQuestion(request)!).then((ok) => { answer = ok; }); });
    expect(byId('ask-dialog')!.textContent).toContain('Send DELETE to production?');
    expect(byId('ask-url')!.textContent).toBe('DELETE https://api.test/orders/7?key=••••••');
    expect(document.activeElement).toBe(byId('ask-cancel'));
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); });
    await click('ask-send', 2);
    expect(byId('ask-dialog')).not.toBeNull();
    expect(answer).toBeUndefined();
    await click('ask-send');
    expect(answer).toBe(true);
    expect(byId('ask-dialog')).toBeNull();
    expect(useEnvironmentStore.getState().askPause).toBeNull();
  });

  it('the question closes and nothing is sent when its environment is switched or deleted', async () => {
    for (const change of [() => useEnvironmentStore.getState().setActiveEnvironmentId(null), () => useEnvironmentStore.getState().applyEnvironmentDeleted('env-1')]) {
      setEnv(env({ askBeforeSend: 'changes' }));
      await render(<AskBeforeSendHost />);
      let answer: boolean | undefined;
      await act(async () => { void askFirst(sendQuestion(request)!).then((ok) => { answer = ok; }); });
      await act(async () => { change(); });
      expect(answer).toBe(false);
      expect(byId('ask-dialog')).toBeNull();
      act(() => { root.unmount(); });
    }
  });

  it('the page: the suggestion turns nothing on by itself; the dialog saves only the two fields and keeps unsaved variables', async () => {
    await render(<EnvironmentTabEditor />);
    expect(byId('env-color-row')!.textContent).toContain('No color·Never asks before sending');
    expect(byId('env-prod-suggestion')).not.toBeNull();
    const before = useEnvironmentStore.getState().environments[0].variables;
    await click('env-suggest-yes');
    expect(api.put).not.toHaveBeenCalled();
    expect((byId('env-color-red') as HTMLInputElement).checked).toBe(true);
    expect((byId('env-ask-changes') as HTMLInputElement).checked).toBe(true);
    vi.mocked(api.put).mockResolvedValue({ data: {} });
    await click('env-color-save');
    expect(api.put).toHaveBeenCalledWith('/environments/env-1', { color: 'red', askBeforeSend: 'changes' });
    expect(byId('env-color-row')!.textContent).toContain('Asks before POST, PUT, PATCH and DELETE');
    expect(byId('env-prod-suggestion')).toBeNull();
    // The same variable list: an edit in the table is not replaced by the save.
    expect(useEnvironmentStore.getState().environments[0].variables).toBe(before);
  });

  it('a failed save keeps the dialog open with the reason; a viewer has no button; "No thanks" is remembered', async () => {
    await render(<EnvironmentTabEditor />);
    await click('env-suggest-no');
    expect(byId('env-prod-suggestion')).toBeNull();
    vi.mocked(api.put).mockRejectedValue({ response: { data: { message: 'Forbidden' } } });
    await click('env-color-btn');
    await click('env-color-save');
    expect(byId('env-color-error')!.textContent).toBe('Could not save the color and confirmationForbidden');
    act(() => { root.unmount(); });
    mocks.myRole = 'viewer';
    await render(<EnvironmentTabEditor />);
    expect(byId('env-color-row')).not.toBeNull();
    expect(byId('env-color-btn')).toBeNull();
    expect(byId('env-prod-suggestion')).toBeNull();
  });

  it('"Copy to workspace" on the page takes the two settings along', async () => {
    setEnv(env({ color: 'red', askBeforeSend: 'all' }));
    mocks.otherWorkspaces = [{ _id: 'ws-2', name: 'Other' }];
    vi.mocked(api.post).mockResolvedValue({ data: {} });
    await render(<EnvironmentTabEditor />);
    const select = byId('env-copy-target') as HTMLSelectElement;
    await act(async () => { select.value = 'ws-2'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { (select.parentElement!.querySelector('button') as HTMLButtonElement).click(); });
    expect(api.post).toHaveBeenCalledWith('/workspaces/ws-2/environments', expect.objectContaining({ color: 'red', askBeforeSend: 'all' }));
    mocks.otherWorkspaces = [];
  });

  it('the export names the two settings only when set, and the import drops unknown values', () => {
    const file = environmentFile('production', [], false, undefined, { color: 'red', askBeforeSend: 'all' });
    expect(file).toMatchObject({ _reqSpace_color: 'red', _reqSpace_askBeforeSend: 'all' });
    expect(fileSettings(file)).toEqual({ color: 'red', askBeforeSend: 'all' });
    expect(environmentFile('dev', [])).not.toHaveProperty('_reqSpace_color');
    expect(fileSettings({ _reqSpace_color: 'orange', _reqSpace_askBeforeSend: 'never' })).toEqual({});
  });
});
