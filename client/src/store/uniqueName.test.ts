import { describe, it, expect, vi } from 'vitest';
import api from '../api/axios';
import { useFileStore } from './fileStore';
import { uniqueName } from './collectionStore';
import { useEnvironmentStore } from './environmentStore';
import { hasChosenEnvironment, chooseEnvironment } from '../utils/collectionEnvironments';
import { useAuthStore } from './authStore';

describe('uniqueName', () => {
  it('keeps a free name', () => expect(uniqueName('A (Copy)', ['A'])).toBe('A (Copy)'));
  it('numbers repeated copies', () => {
    expect(uniqueName('A (Copy)', ['A', 'A (Copy)'])).toBe('A (Copy 2)');
    expect(uniqueName('A (Copy)', ['A (Copy)', 'A (Copy 2)'])).toBe('A (Copy 3)');
  });
  it('numbers plain names', () => expect(uniqueName('Copy of X', ['Copy of X'])).toBe('Copy of X 2'));
});

describe('R5-ENV-DELETED-ACTIVE', () => {
  it('deleting the active environment forgets that it was chosen, so the collection default can take over', () => {
    useAuthStore.setState({ activeWorkspace: { _id: 'ws-d' } as any });
    useEnvironmentStore.setState({ environments: [{ _id: 'e1', name: 'E', isGlobal: false, variables: [] }] });
    chooseEnvironment('e1');
    expect(hasChosenEnvironment('ws-d')).toBe(true);
    useEnvironmentStore.getState().applyEnvironmentDeleted('e1');
    expect(useEnvironmentStore.getState().activeEnvironmentId).toBeNull();
    expect(hasChosenEnvironment('ws-d')).toBe(false);
  });
});

describe('R5-ENV-LIMITED-FILES-403', () => {
  it('a limited member never asks for the workspace file limits', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: {} } as any);
    useAuthStore.setState({ activeWorkspace: { _id: 'ws-l', myRole: 'limited' } as any });
    await useFileStore.getState().loadLimits();
    expect(get).not.toHaveBeenCalled();
    useAuthStore.setState({ activeWorkspace: { _id: 'ws-l', myRole: 'editor' } as any });
    await useFileStore.getState().loadLimits();
    expect(get).toHaveBeenCalledTimes(1);
    get.mockRestore();
  });
});
