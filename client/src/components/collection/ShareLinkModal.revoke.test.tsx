import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('../../api/axios', () => ({
  default: {
    post: mocks.post,
    delete: mocks.delete,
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
});
