import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ContextMenuProvider } from '../common/ContextMenuProvider';

vi.mock('../../store/environmentStore', () => {
  const useEnvironmentStore = () => ({
    environments: [],
    setEnvironments: vi.fn(),
  });
  useEnvironmentStore.getState = () => ({
    applyEnvironmentUpserted: vi.fn(),
    applyEnvironmentDeleted: vi.fn(),
  });
  return { useEnvironmentStore };
});

vi.mock('../../store/requestStore', () => ({
  useRequestStore: () => ({
    openEnvironmentTab: vi.fn(),
    closeEnvironmentTab: vi.fn(),
  }),
}));

const auth = vi.hoisted(() => ({ myRole: undefined as string | undefined }));
vi.mock('../../store/authStore', () => ({
  useAuthStore: () => ({
    activeWorkspace: { _id: 'ws-1', name: 'Workspace', myRole: auth.myRole },
  }),
}));

import EnvironmentSidebar from './EnvironmentSidebar';

describe('EnvironmentSidebar globals', () => {
  let container: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    if (root) {
      act(() => {
        root.unmount();
      });
    }
    container?.remove();
  });

  it('renders the Globals row with data-testid env-globals-btn', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <ContextMenuProvider>
          <EnvironmentSidebar />
        </ContextMenuProvider>,
      );
    });

    const globals = document.querySelector('[data-testid="env-globals-btn"]');
    expect(globals).toBeTruthy();
    expect(globals!.textContent).toContain('Global');
  });

  it('UX-H2: the Global and Personal rows are buttons, reachable from the keyboard', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ContextMenuProvider><EnvironmentSidebar /></ContextMenuProvider>); });
    for (const id of ['env-globals-btn', 'env-profile-variables-btn']) expect(document.querySelector(`[data-testid="${id}"]`)!.tagName).toBe('BUTTON');
  });

  it('COLLECTION-ENV: a limited member with no environment is told why, with no Create button', async () => {
    auth.myRole = 'limited';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ContextMenuProvider><EnvironmentSidebar /></ContextMenuProvider>); });
    expect(document.querySelector('[data-testid="side-env-empty"]')!.textContent).toContain('No environments shared with you');
    expect(document.querySelector('[data-testid="env-empty-state"]')).toBeNull();
    auth.myRole = undefined;
  });
});
