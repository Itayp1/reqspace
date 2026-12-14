import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  delete: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
}));

vi.mock('../../api/axios', () => ({
  default: {
    post: mocks.post,
    delete: mocks.delete,
    get: mocks.get,
    put: mocks.put,
  },
}));

vi.mock('../../store/toastStore', () => ({
  useToastStore: { getState: () => ({ addToast: vi.fn() }) },
}));

import { ShareLinkModal } from './ShareLinkModal';

describe('ShareLinkModal revoke', () => {
  let container: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    if (root) {
      act(() => {
        root.unmount();
      });
    }
    container?.remove();
    document.body.innerHTML = '';
    mocks.post.mockReset();
    mocks.delete.mockReset();
    mocks.get.mockReset();
    mocks.put.mockReset();
  });

  it('has no unconfirmed revoke on the result screen; Active links is one click away', async () => {
    mocks.post.mockResolvedValue({
      data: { url: '/share/abc123', shortId: 'abc123' },
    });
    mocks.delete.mockResolvedValue({ data: {} });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <ShareLinkModal collectionId="col-1" collectionName="Shared" onClose={() => {}} />,
      );
    });

    const generate = document.body.querySelector('[data-testid="share-link-generate-btn"]') as HTMLButtonElement;
    await act(async () => {
      generate.click();
    });

    // No one-click destroy next to Done: revoking goes through Active links and its confirm.
    expect(document.body.querySelector('[data-testid="share-link-revoke-btn"]')).toBeNull();
    expect(mocks.delete).not.toHaveBeenCalled();
    await act(async () => {
      (document.body.querySelector('[data-testid="share-result-active-links"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="share-link-existing"]')).toBeTruthy();
    expect(mocks.delete).not.toHaveBeenCalled();
  });

  it('sends the expiry and code choice and shows the code once', async () => {
    mocks.post.mockResolvedValue({ data: { url: '/share/gone1', shortId: 'gone1', accessCode: '123456' } });
    mocks.delete.mockRejectedValue({ response: { status: 404, data: { message: 'Link not found' } } });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" onClose={() => {}} />);
    });

    (document.body.querySelector('[data-testid="share-expiry-30"]') as HTMLInputElement).click();
    await act(async () => {
      (document.body.querySelector('[data-testid="share-link-generate-btn"]') as HTMLButtonElement).click();
    });
    expect(mocks.post).toHaveBeenCalledWith('/share/collection/col-1', { expiresInDays: 30, accessCode: { enabled: true } });
    expect(document.body.querySelector('[data-testid="share-link-code"]')?.textContent).toBe('123456');

    expect(document.body.querySelector('[data-testid="share-link-revoke-btn"]')).toBeNull();
  });

  it('[SHARE-SERVERS] Servers: Live ticks itself for Production, the coverage and hard-coded lines, the fix edits the saved request, and the link gets the servers', async () => {
    const requests = [
      { _id: 'r1', name: 'Get order', url: '{{baseUrl}}/orders/7' },
      { _id: 'r2', name: 'Login', url: 'http://localhost:3000/login' },
      { _id: 'r3', name: 'Health', url: 'https://status.acme.test/health' },
    ];
    mocks.get.mockImplementation(async (url: string) => ({ data: url.endsWith('/requests') ? requests : [] }));
    mocks.put.mockImplementation(async (_url: string, body: any) => ({ data: { ...requests[1], url: body.url } }));
    mocks.post.mockResolvedValue({ data: { url: '/share/s1', shortId: 's1' } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Orders API" onClose={() => {}} />); });

    const $ = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLInputElement;
    const type = async (id: string, value: string) => {
      const el = $(id);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    expect($('dlg-servers').textContent).toContain('Add servers to let the visitor choose where requests go, e.g. Test and Production. Without servers, baseUrl is a variable like the others.');
    expect($('dlg-server-coverage')).toBeNull();
    await act(async () => { $('dlg-server-add').click(); });
    expect($('dlg-servers').textContent).toContain('With one server, the page shows its address and no choice.');
    await act(async () => { $('dlg-server-add').click(); });
    await type('dlg-server-name-0', 'Local');
    await type('dlg-server-value-0', 'http://localhost:3000');
    await type('dlg-server-name-1', 'Production');
    await type('dlg-server-value-1', 'https://api.acme.test');
    expect($('dlg-server-live-0').checked).toBe(false);
    expect($('dlg-server-live-1').checked).toBe(true); // the name says prod
    expect($('dlg-server-default-0').checked).toBe(true); // the first until another is picked
    expect($('dlg-server-coverage').textContent).toBe('Each server sets {{baseUrl}}. It changes 1 of 3 requests.');
    const hard = $('dlg-server-hardcoded').textContent!;
    expect(hard).toContain('2 requests don’t use {{baseUrl}}, so the server choice won’t change them:');
    expect(hard).toContain('Login · http://localhost:3000/login (same address as Local)');
    expect(hard).toContain('Health · https://status.acme.test/health');
    expect(hard).not.toContain('health (same address');
    expect($('dlg-server-fix').textContent).toBe('Use {{baseUrl}} in 1 request');

    await act(async () => { $('dlg-server-fix').click(); });
    expect(mocks.put).toHaveBeenCalledWith('/requests/r2', { url: '{{baseUrl}}/login' });
    expect($('dlg-server-coverage').textContent).toBe('Each server sets {{baseUrl}}. It changes 2 of 3 requests.');
    expect($('dlg-server-fix')).toBeNull(); // Health is on another host: listed only

    await act(async () => { $('dlg-server-add').click(); });
    expect($('dlg-server-add')).toBeNull();
    expect($('dlg-server-max').textContent).toBe('Up to 3 servers.');
    expect(($('share-link-generate-btn') as unknown as HTMLButtonElement).disabled).toBe(true); // the new row has no name or address
    await act(async () => { $('dlg-server-remove-2').click(); });
    await act(async () => { $('dlg-server-default-1').click(); });
    await act(async () => { ($('share-link-generate-btn') as unknown as HTMLButtonElement).click(); });
    expect(mocks.post.mock.calls[0][1].servers).toEqual({
      hostVariable: 'baseUrl',
      items: [{ name: 'Local', address: 'http://localhost:3000', live: false, default: false }, { name: 'Production', address: 'https://api.acme.test', live: true, default: true }],
    });
  });
});
