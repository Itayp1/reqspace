import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Reporter = typeof import('./errorReporter');

let reporter: Reporter;
let fetchMock: ReturnType<typeof vi.fn>;

function sentBodies(): Record<string, unknown>[] {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));
}

beforeEach(async () => {
  vi.resetModules();
  fetchMock = vi.fn(() => Promise.resolve({ status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
  reporter = await import('./errorReporter');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reportClientError', () => {
  it('posts only the allowed fields to /api/errors', () => {
    reporter.reportClientError({
      kind: 'api',
      message: 'Network Error',
      route: '/api/collections',
      method: 'GET',
      status: 502,
      stack: 'Error\n    at a',
      ...({ password: 'leak-me' } as object),
    } as Parameters<Reporter['reportClientError']>[0]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/errors');
    expect(init.method).toBe('POST');
    expect(init.keepalive).toBe(true);
    expect(sentBodies()[0]).toEqual({
      kind: 'api',
      message: 'Network Error',
      stack: 'Error\n    at a',
      route: '/api/collections',
      method: 'GET',
      status: 502,
    });
  });

  it('suppresses an identical fault within the dedupe window', () => {
    const report = { kind: 'window.error' as const, message: 'same fault', stack: 'Error\n    at x' };
    reporter.reportClientError(report);
    reporter.reportClientError(report);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores the benign ResizeObserver loop message', () => {
    reporter.reportClientError({ kind: 'window.error', message: 'ResizeObserver loop completed with undelivered notifications.' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores noise that is not a fault in the app', () => {
    const noise: Parameters<Reporter['reportClientError']>[0][] = [
      { kind: 'unhandledrejection', message: 'Failed to connect to MetaMask' },
      { kind: 'console', message: 'console.warn: Error restoring session Failed to connect to MetaMask', stack: 'i: x\n    at Object.connect (chrome-extension://abc/inpage.js:1:1)' },
      { kind: 'window.error', message: 'Script error', stack: 'Error\n    at chrome-extension://abc/content.js:1:1' },
      { kind: 'api', message: 'Network Error', route: '/api/workspaces/w1/tree', method: 'GET' },
      { kind: 'console', message: 'console.error: Network Error\nAxiosError: Network Error\n    at g.onerror (https://x/assets/index.js:1:1)' },
      { kind: 'api', message: 'Request failed with status code 503', route: '/api/health', method: 'GET', status: 503 },
      { kind: 'api', message: 'Request failed with status code 401', route: '/api/share/kDYscNITyc30JoibmhGq/unlock', method: 'POST', status: 401 },
    ];
    noise.forEach((n) => reporter.reportClientError(n));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still reports a real 5xx and a real 403', () => {
    reporter.reportClientError({ kind: 'api', message: 'Request failed with status code 500', route: '/api/collections', status: 500 });
    reporter.reportClientError({ kind: 'api', message: 'Request failed with status code 403', route: '/api/workspaces', status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops after 100 reports on one page', () => {
    for (let i = 0; i < 150; i++) {
      reporter.reportClientError({ kind: 'api', message: `unique fault ${i}` });
    }
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

  it('does not throw or reject when the network call fails', async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    expect(() => reporter.reportClientError({ kind: 'api', message: 'while offline' })).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

describe('installGlobalErrorHandlers', () => {
  it('reports uncaught window errors', () => {
    reporter.installGlobalErrorHandlers();
    window.dispatchEvent(new ErrorEvent('error', { message: 'kaboom', error: new Error('kaboom') }));
    expect(sentBodies()[0]).toMatchObject({ kind: 'window.error', message: 'kaboom' });
  });
});
