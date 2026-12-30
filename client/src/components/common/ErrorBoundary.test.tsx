import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ErrorBoundary } from './ErrorBoundary';
import { DbErrorScreen } from './ServerStateScreens';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Boom(): never {
  throw new Error('render exploded');
}

describe('ErrorBoundary', () => {
  const buttons = () => [...document.querySelectorAll('button')].map((b) => b.textContent);
  const crash = async (user: unknown) => {
    useAuthStore.setState({ user: user as any, isAuthenticated: !!user });
    await act(async () => { root.render(createElement(ErrorBoundary, null, createElement(Boom))); });
  };
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(() => Promise.resolve({ status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the fallback and reports the render error with its component stack', async () => {
    await act(async () => {
      root.render(createElement(ErrorBoundary, null, createElement(Boom)));
    });

    expect(container.textContent).toContain('reqSpace hit a problem');
    expect(container.textContent).toContain('Reload to continue. Your saved work is not affected.');
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ kind: 'react-boundary', message: 'render exploded' });
    expect(body.componentStack).toBeTruthy();
  });

  it('[UX-B14] offers a way out besides Reload: Sign out, or for a guest the export of their work', async () => {
    await crash({ id: 'u1', name: 'A' });
    expect(buttons()).toEqual(['Reload', 'Sign out']);
    act(() => root.unmount());
    root = createRoot(container);
    await crash({ id: 'guest', name: 'Guest', isGuest: true });
    expect(buttons()).toEqual(['Reload', 'Export my work']);
  });
});

describe('[DB-SCREEN] the database screen leaves by itself', () => {
  let container: HTMLDivElement;
  let root: Root;
  const reload = vi.fn();
  const down = (status = 'error') => ({ response: { status: 503, data: { status } } });
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const mount = () => act(async () => { root.render(createElement(DbErrorScreen, { dbType: 'sqlite', dbError: 'down' })); });

  beforeEach(() => {
    vi.useFakeTimers();
    reload.mockReset();
    sessionStorage.clear();
    vi.stubGlobal('location', { ...window.location, reload });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('checks every few seconds without changing the screen, and reloads once the server is back', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(down());
    await mount();
    await tick(10_000);
    expect(get.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(reload).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="db-still"]')).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('[data-testid="db-retry"]')!.disabled).toBe(false);
    get.mockResolvedValue({ data: { status: 'ok' } });
    await tick(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads for a server that is still starting', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(down('starting'));
    await mount();
    await tick(3_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never overlaps checks and stops when the screen goes away', async () => {
    let fail!: (e: unknown) => void;
    const get = vi.spyOn(api, 'get').mockImplementation(() => new Promise((_, r) => { fail = r; }));
    await mount();
    await tick(30_000);
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="db-retry"]')!.click(); });
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => { fail(down()); });
    act(() => root.unmount());
    await tick(30_000);
    expect(get).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });

  it('waits longer when the screen comes back right after an automatic reload', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { status: 'ok' } });
    await mount();
    await tick(3_000);
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    await tick(3_000);
    expect(get).toHaveBeenCalledTimes(1);
    await tick(3_000);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
