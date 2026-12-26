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
  useAuthStore: (select?: (s: any) => unknown) => {
    const state = {
      workspaces: [{ _id: 'ws-1', name: 'Workspace' }],
      activeWorkspace: { _id: 'ws-1', name: 'Workspace', myRole: mocks.myRole },
    };
    return select ? select(state) : state;
  },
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
  it('[UX-H8] two text rows with one name say that only the last one is used', async () => {
    useEnvironmentStore.setState({ environments: [{ _id: 'env-1', name: 'Dev', isGlobal: false, variables: [variable('dup'), variable('dup'), variable('one')] }] as any });
    await renderEditor();
    const notes = Array.from(container.querySelectorAll('[data-testid="env-var-twin"]'), (n) => n.textContent);
    expect(notes).toEqual(Array(2).fill('Another variable here is also named {{dup}}. Only the last one is used.'));
  });
});
