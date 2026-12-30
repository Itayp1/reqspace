import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { connectionLabel } from '../../store/connectionStore';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  delete: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  addToast: vi.fn(),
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
  useToastStore: { getState: () => ({ addToast: mocks.addToast, toasts: [], removeToast: () => {} }) },
}));

import { ShareLinkModal } from './ShareLinkModal';
import { inviteSentToast } from '../workspace/WaitingInvite';
import { TreeNew, noteChosenPlace } from './TreeNew';
import { FindReplaceHost, useFindReplace } from './FindReplaceDialog';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { AuthShell } from '../common/AuthShell';
import { ScriptHostPrompt } from '../script/ScriptHostPrompt';
import { useScriptHostStore } from '../../store/scriptHostStore';
import { ExtensionDownloadModal } from '../common/ExtensionDownloadModal';
import ImportModal from './ImportModal';
import { CollectionRunnerModal } from './CollectionRunnerModal';
import { isUnsavedTab } from '../../utils/collectionAccess';
import { useAuthStore } from '../../store/authStore';
import { CookieManagerModal } from '../common/CookieManagerModal';
import { useCookieStore } from '../../store/cookieStore';
import ProfileVariablesEditor from '../environment/ProfileVariablesEditor';
import { useEnvironmentStore } from '../../store/environmentStore';
import { VariableInput } from '../common/VariableInput';
import GlobalSearchModal from '../common/GlobalSearchModal';
import { MemoryRouter } from 'react-router-dom';
import { InlineCreateRow } from '../common/InlineNameInput';
import { ValidateResponsesSelect } from '../request/ValidationPanel';
import { useRequestStore } from '../../store/requestStore';
import { describeNetworkError, UrlBar } from '../request/UrlBar';
import { storedSidebarWidth } from '../../utils/sidebarWidth';
import { useExtensionStore } from '../../store/extensionStore';
import { snippetsFor, snippetText } from '../request/ScriptEditor';
import { typedCredentials } from '../../utils/historySnapshot';
import HistorySidebar, { requestFromHistory } from '../history/HistorySidebar';
import { MissingVariablesModal } from './MissingVariablesModal';
import { buildResponse } from '../../sandbox/pmApi';
import * as chai from 'chai';
import { AuthEditor } from '../request/AuthEditor';
import { RequestTabBar } from '../request/RequestTabBar';
import { RequestEditor } from '../request/RequestEditor';
import { installNoAutofill } from '../../utils/noAutofill';
import { GroupEditModal } from './GroupEditModal';
import { ConfirmModal } from '../common/ConfirmModal';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEscape } from '../../hooks/useEscape';
import { Menu } from '../common/Menu';
import { useTreeKeys } from './treeKeys';
import { Listbox } from '../ui/Listbox';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useCollectionStore } from '../../store/collectionStore';
import { forRole, findReplaceItems } from './CollectionExplorer';
import { CommentsEditor } from '../request/CommentsEditor';
import docsPageJs from '../../utils/docsHtml/page.js?raw';
import { ResponseViewer } from '../response/ResponseViewer';
import { ContextMenuProvider } from '../common/ContextMenuProvider';
import { DocumentationModal } from './DocumentationModal';
import WorkspaceSettingsModal from '../workspace/WorkspaceSettingsModal';

it('[F-v] a viewer keeps the collection and folder settings in the menu, as View settings', () => {
  const items = [{ label: 'New request' }, { label: 'Settings…', menuTestId: 'action-menu-edit-settings' }, { label: 'Export…' }];
  expect(forRole(false, items).map((o) => o.label)).toEqual(['View settings…', 'Export…']);
  expect(forRole(true, items).map((o) => o.label)).toEqual(['New request', 'Settings…', 'Export…']);
});

describe('[UX-I7] header search', () => {
  it('says so when no header matches', async () => {
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(<ContextMenuProvider><ResponseViewer snapshot={{ id: 's1', response: { status: 200, statusText: 'OK', headers: { 'content-type': 'text/plain' }, body: 'x', responseTime: 1, size: 1 } }} /></ContextMenuProvider>); });
    const tab = document.body.querySelector('[data-testid="response-tab-headers"]') as HTMLElement;
    await act(async () => { tab.click(); });
    const input = document.body.querySelector('input[aria-label="Search headers"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'zzz');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('No headers match “zzz”.');
    act(() => root.unmount()); document.body.innerHTML = '';
  });
});

describe('[F-ee] the downloaded documentation file', () => {
  it('names the body type as the preview does and lists row descriptions as text', () => {
    const data = { collection: { name: 'C' }, folders: [], variables: [], requests: [
      { name: 'F', method: 'POST', url: 'u', folder: null, examples: [], body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: 'v', description: '<img src=x>what k is' }] } },
      { name: 'R', method: 'POST', url: 'u', folder: null, examples: [], body: { mode: 'raw', raw: '{}', rawLanguage: 'json' } },
    ] };
    document.body.innerHTML = '<div id="app"></div><script type="application/json" id="docs-data"></script>';
    document.getElementById('docs-data')!.textContent = JSON.stringify(data);
    new Function(docsPageJs)();
    const headings = [...document.querySelectorAll('h4')].map((h) => h.textContent);
    expect(headings).toContain('Body · x-www-form-urlencoded');
    expect(headings).toContain('Body · JSON');
    expect([...document.querySelectorAll('td')].map((c) => c.textContent)).toContain('<img src=x>what k is');
    expect(document.querySelector('#app img')).toBeNull();
    document.body.innerHTML = '';
  });
});

describe('[UX-J8] documentation preview', () => {
  it('says Loading while the collection loads, not that it is empty; the body and its descriptions are shown', async () => {
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    useCollectionStore.setState({ collections: [{ _id: 'c9', name: 'Col' }] as any, foldersByCollection: { c9: 'loading' } as any, requestsByFolder: { c9: 'loading' } as any });
    await act(async () => { root.render(<DocumentationModal collectionId="c9" collectionName="Col" onClose={() => {}} />); });
    expect(document.body.textContent).toContain('Loading…');
    expect(document.body.textContent).not.toContain('is empty');
    await act(async () => { useCollectionStore.setState({ foldersByCollection: { c9: [] } as any, requestsByFolder: { c9: [{ _id: 'r1', name: 'R', method: 'POST', url: 'u', collectionId: 'c9',
      body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: 'v', enabled: true, description: 'what k is' }] } }] } as any }); });
    expect(document.body.textContent).toContain('Body · x-www-form-urlencoded');
    expect(document.body.textContent).toContain('what k is');
    act(() => root.unmount()); document.body.innerHTML = '';
  });
  it('[UX-1230-40] URLs take collection variables, in the order sending does', async () => {
    useCollectionStore.setState({ collections: [{ _id: 'c40', name: 'Col', variables: [
      { key: 'host', value: 'col.example.test', enabled: true }, { key: 'v', value: 'from-collection', enabled: true }, { key: 'token', value: 'abc', enabled: true },
    ] }] as any, foldersByCollection: { c40: [] } as any, requestsByFolder: { c40: [{ _id: 'r40', name: 'R', method: 'GET', url: 'https://{{host}}/{{v}}/{{g}}/{{token}}/{{nope}}', collectionId: 'c40' }] } as any });
    useEnvironmentStore.setState({ activeEnvironmentId: null, environments: [], userProfileVariables: [], globalEnvironment: { variables: [
      { key: 'v', currentValue: 'from-global', enabled: true }, { key: 'g', currentValue: 'glob', enabled: true },
    ] } as any });
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(<DocumentationModal collectionId="c40" collectionName="Col" onClose={() => {}} />); });
    expect(document.querySelector('[data-testid="doc-request-url"]')!.textContent).toBe('https://col.example.test/from-collection/glob/••••••••/{{nope}}');
    act(() => root.unmount()); document.body.innerHTML = '';
    useEnvironmentStore.setState({ globalEnvironment: null });
  });
});

describe('[UX-G15] comments', () => {
  let root: Root;
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; mocks.delete.mockReset(); mocks.post.mockReset(); mocks.addToast.mockReset(); });
  const open = async (activeRequest: unknown) => {
    useAuthStore.setState({ user: { id: 'me', name: 'Me' } as any });
    useRequestStore.setState({ activeRequest: activeRequest as any });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(<CommentsEditor />); });
  };

  it('a deleted comment can be put back', async () => {
    mocks.delete.mockResolvedValue({ data: { comments: [] } });
    mocks.post.mockResolvedValue({ data: { comments: [] } });
    await open({ _id: 'r1', comments: [{ id: 'c1', userId: 'me', text: 'keep me', createdAt: '2026-12-01T10:00:00Z' }] });
    await act(async () => { (document.body.querySelector('[data-testid="comment-delete-btn"]') as HTMLButtonElement).click(); });
    const [type, message, action] = mocks.addToast.mock.calls.at(-1)!;
    expect([type, message, action?.label]).toEqual(['info', 'Comment deleted', 'Undo']);
    await act(async () => { action.run(); });
    expect(mocks.post).toHaveBeenCalledWith('/requests/r1/comments', { text: 'keep me' });
  });

  it('an unsaved request says to save it first', async () => {
    await open({ comments: [] });
    expect(document.body.textContent).toContain('Save the request to add comments.');
    expect((document.body.querySelector('[data-testid="comment-input"]') as HTMLInputElement).disabled).toBe(true);
  });
});

describe('[UX-M2] [UX-M5] [UX-M6] Workspace settings', () => {
  let root: Root;
  const $ = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement;
  const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); };
  const members = [{ userId: { _id: 'me', name: 'Me', email: 'me@x.test' }, role: 'owner' }, { userId: { _id: 'u2', name: 'Noa', email: 'noa@x.test' }, role: 'viewer' }];
  const open = async (myRole: string, tab: 'members' | 'general' | 'links', fail = false) => {
    mocks.get.mockImplementation(async (url: string) => {
      if (url === '/workspaces/w1') { if (fail) throw new Error('x'); return { data: { name: 'Acme', members, invites: [] } }; }
      if (url.endsWith('/invite-links')) return { data: [{ id: 'l1', role: 'editor', singleUse: false, expiresAt: new Date(Date.now() + 3600_000).toISOString(), useCount: 0 }] };
      return { data: [] };
    });
    useAuthStore.setState({ activeWorkspace: { _id: 'w1', name: 'Acme', myRole } as any, user: { id: 'me', name: 'Me' } as any });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(<WorkspaceSettingsModal initialTab={tab} onClose={() => {}} />); });
  };
  const pick = async (row: number, label: string) => {
    await click(document.body.querySelectorAll('[data-testid="member-role-select"]')[row]);
    await click([...document.body.querySelectorAll('[role="option"]')].find((o) => o.textContent!.startsWith(label))!);
  };
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; mocks.get.mockReset(); mocks.put.mockReset(); mocks.addToast.mockReset(); });

  it('[UX-M2] making an owner, and lowering yourself, ask first; every change is announced', async () => {
    mocks.put.mockResolvedValue({ data: {} });
    await open('owner', 'members');
    await pick(0, 'Editor'); // the only owner has no select of their own
    expect(mocks.addToast).toHaveBeenCalledWith('success', 'Noa is now an Editor');
    mocks.put.mockClear();
    await pick(0, 'Owner');
    expect(document.body.textContent).toContain('Make Noa an owner of Acme? Owners can remove members and delete the workspace.');
    expect(mocks.put).not.toHaveBeenCalled();
    await click($('confirm-btn'));
    expect(mocks.put).toHaveBeenCalledWith('/workspaces/w1/members/u2', { role: 'owner' });
  });

  it('[UX-M5] a non-owner is told why the fields are off; a failed load can be retried', async () => {
    await open('editor', 'general');
    expect(document.body.textContent).toContain('Only owners can change these settings.');
    act(() => root.unmount()); document.body.innerHTML = '';
    await open('owner', 'members', true);
    expect(document.body.textContent).toContain('Could not load members.');
    expect($('members-retry')).not.toBeNull();
  });

  it('[UX-M6] revoking an invite link names the link', async () => {
    await open('owner', 'links');
    await click($('invite-link-revoke-btn'));
    expect(document.body.textContent).toMatch(/Revoke the Editor invite link that expires in .+\? People who have not joined yet can no longer use it\./);
  });
});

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
        <ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />,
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

  it('[UX-L2] [UX-L5] the dialog says what a visitor can do, why Create is off, and calls it a public link', async () => {
    mocks.get.mockResolvedValue({ data: [] });
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />); });
    const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    expect(document.body.textContent).toContain('A page where anyone with the link and its code can view and send these requests. They cannot change your collection.');
    expect(q('share-link-generate-btn').textContent).toBe('Create link');
    const type = async (el: HTMLInputElement, v: string) => {
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
    };
    await type(q('share-link-code-input') as HTMLInputElement, '12');
    expect(q('share-code-reason').textContent).toBe('Use at least 4 characters.');
    await type(q('share-link-code-input') as HTMLInputElement, '');
    await act(async () => { q('dlg-server-add').click(); });
    expect(q('dlg-server-reason-0').textContent).toBe('Each server needs a name.');
    await type(q('dlg-server-name-0') as HTMLInputElement, 'Test');
    await type(q('dlg-server-value-0') as HTMLInputElement, 'nonsense');
    expect(q('dlg-server-reason-0').textContent).toBe('This is not a valid address.');
    await type(q('dlg-server-value-0') as HTMLInputElement, 'https://a.test');
    await act(async () => { q('dlg-server-add').click(); });
    await type(q('dlg-server-name-1') as HTMLInputElement, 'Test');
    expect(q('dlg-server-reason-1').textContent).toBe('Two servers have the same name.');
  });

  it('[UX-A10] a link that could not be copied is not shown as copied', async () => {
    mocks.post.mockResolvedValue({ data: { url: '/share/abc123', shortId: 'abc123' } });
    const write = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />); });
    await act(async () => { (document.body.querySelector('[data-testid="share-link-generate-btn"]') as HTMLButtonElement).click(); });
    const copy = () => document.body.querySelector('[aria-label="Copy link"]') as HTMLButtonElement | null;
    await act(async () => { copy()!.click(); });
    expect(mocks.addToast).toHaveBeenCalledWith('error', 'Could not copy. Select the text and copy it yourself.');
    expect(copy()).not.toBeNull();
    write.mockResolvedValue(undefined);
    await act(async () => { copy()!.click(); });
    expect(document.body.querySelector('[aria-label="Link copied"]')).not.toBeNull();
    mocks.addToast.mockReset();
  });

  it('sends the expiry and code choice and shows the code once', async () => {
    mocks.post.mockResolvedValue({ data: { url: '/share/gone1', shortId: 'gone1', accessCode: '123456' } });
    mocks.delete.mockRejectedValue({ response: { status: 404, data: { message: 'Link not found' } } });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />);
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
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Orders API" initialSection="link" onClose={() => {}} />); });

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

  // COLLECTION-ACCESS: Share opens on People; owners change who can open it, editors read it.

  it('[R4-MANUAL-SECRET] a secret value typed under Choose values myself is shared only after the same confirmation, before it is sent', async () => {
    mocks.post.mockResolvedValue({ data: { url: '/share/s9', shortId: 's9' } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />); });
    const $ = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLInputElement;
    const type = async (el: HTMLInputElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await act(async () => { $('share-vars-custom').click(); });
    await type($('share-var-new'), 'clientSecret');
    await act(async () => { $('share-var-new').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await type($('share-var-value-clientSecret'), 'csec_123');
    await act(async () => { $('share-link-generate-btn').click(); });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Share a secret value?');
    await act(async () => { $('confirm-btn').click(); });
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0][1].variables.allowSecretKeys).toEqual(['clientSecret']);
  });

  it('[R4-MANUAL-SECRET] the What is shared note lists the secret values the owner chose', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />); });
    const $ = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLInputElement;
    expect($('share-link-exposure').textContent).not.toContain('Secret values you chose');
    await act(async () => { $('share-vars-custom').click(); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('share-var-new'), 'apiToken');
      $('share-var-new').dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { $('share-var-new').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('share-var-value-apiToken'), 't0k');
      $('share-var-value-apiToken').dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect($('share-link-exposure').textContent).toContain('Secret values you chose to share: apiToken.');
  });


  it('[R4-LINK-ROWS] Active links rows can be told apart: the link’s end of id and an Access code badge', async () => {
    const link = (shortId: string, hasCode: boolean) => ({ shortId, url: '/share/' + shortId, expiresAt: null, label: null, envMode: 'none', variableKeys: [], variablesSet: 0, variablesAsked: 0, accessCount: 0, lastAccessedAt: null, hasCode, locked: false, canRevoke: true });
    mocks.get.mockImplementation(async (url: string) => ({ data: url.endsWith('/links') ? [link('aaaaaaaaaaaa111111', true), link('bbbbbbbbbbbb222222', false)] : [] }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />); });
    await act(async () => { (document.body.querySelector('[data-testid="share-tab-active"]') as HTMLButtonElement).click(); });
    const rows = [...document.body.querySelectorAll('[data-testid="share-link-existing-row"]')];
    expect(rows.map((r) => r.querySelector('[data-testid="share-link-id"]')?.textContent)).toEqual(['…111111', '…222222']);
    expect(rows.map((r) => !!r.querySelector('[data-testid="share-link-code-badge"]'))).toEqual([true, false]);
  });

  it('[R5-SHARE-CAPTION] the environment caption lists only what starts ticked and says secrets are left out unless ticked', async () => {
    const { useCollectionStore } = await import('../../store/collectionStore');
    const { useAuthStore } = await import('../../store/authStore');
    const beforeCols = useCollectionStore.getState().collections;
    const beforeWs = useAuthStore.getState().activeWorkspace;
    useCollectionStore.setState({ collections: [{ _id: 'col-1', name: 'Shared', environmentIds: ['e1'] } as any] });
    useAuthStore.setState({ activeWorkspace: { _id: 'w1', name: 'W', myRole: 'owner' } as any });
    mocks.get.mockImplementation(async (url: string) => ({ data: url.endsWith('/environments') ? [{ _id: 'e1', name: 'Dev', variables: [
      { key: 'baseUrl', initialValue: 'http://x.test', enabled: true }, { key: 'token', initialValue: 'abc', enabled: true }, { key: 'apiKey', initialValue: 'k', enabled: true },
    ] }] : [] }));
    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />); });
      const caption = document.body.querySelector('[data-testid="share-values-caption"]')!.textContent!;
      expect(caption).toContain('Shares baseUrl.');
      expect(caption).not.toContain('token');
      expect(caption).not.toContain('apiKey');
      expect(caption).toContain('Secret values are left out unless you tick them.');
      expect(caption).not.toContain('never shared');
    } finally { useCollectionStore.setState({ collections: beforeCols }); useAuthStore.setState({ activeWorkspace: beforeWs }); }
  });

  it('[R5-SHARE-DATES] Active links rows show when the link was created and its environment', async () => {
    const link = { shortId: 'cccccccccccc333333', url: '/share/cccccccccccc333333', createdAt: '2026-12-01T10:00:00Z', expiresAt: '2026-12-20T10:00:00Z', label: null, envMode: 'environment', environmentName: 'Staging', variableKeys: [], variablesSet: 0, variablesAsked: 0, accessCount: 0, lastAccessedAt: null, hasCode: false, locked: false, canRevoke: true };
    mocks.get.mockImplementation(async (url: string) => ({ data: url.endsWith('/links') ? [link] : [] }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Shared" initialSection="link" onClose={() => {}} />); });
    await act(async () => { (document.body.querySelector('[data-testid="share-tab-active"]') as HTMLButtonElement).click(); });
    expect(document.body.querySelector('[data-testid="share-link-created"]')?.textContent).toMatch(/^Created .*2026/);
    expect(document.body.querySelector('[data-testid="share-link-env"]')?.textContent).toContain('Staging');
  });

  describe('People tab', () => {
    const view = (over: Record<string, unknown> = {}) => ({
      collectionId: 'col-1', name: 'Payments API', workspaceId: 'w1', workspaceName: 'Acme team', access: 'everyone', canManage: true, activeLinks: 1,
      owners: [{ userId: 'o1', name: 'Dana', email: 'dana@acme.test' }],
      people: [{ userId: 'u3', name: 'Maya', email: 'maya@acme.test', workspaceRole: 'limited', role: 'viewer' }],
      members: [
        { userId: 'u1', name: 'Avi', email: 'avi@acme.test', workspaceRole: 'editor' },
        { userId: 'u2', name: 'Noa', email: 'noa@acme.test', workspaceRole: 'viewer' },
        { userId: 'u3', name: 'Maya', email: 'maya@acme.test', workspaceRole: 'limited' },
        { userId: 'u4', name: 'Ana', email: 'ana@acme.test', workspaceRole: 'viewer' },
      ],
      ...over,
    });
    const $ = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLInputElement;
    const open = async (v: unknown) => {
      mocks.get.mockImplementation(async (url: string) => (url.endsWith('/access') ? { data: v } : { data: [] }));
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Payments API" onClose={() => {}} />); });
    };
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('share-add-input'), value);
        $('share-add-input').dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    it('[UX-L6] the suggestions work from the keyboard, and a failed load can be retried', async () => {
      await open(view());
      const key = async (k: string) => { await act(async () => { $('share-add-input').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };
      await type('an'); // Ana
      expect($('share-add-input').getAttribute('role')).toBe('combobox');
      await key('ArrowDown');
      const opt = document.getElementById($('share-add-input').getAttribute('aria-activedescendant')!)!;
      expect(opt.getAttribute('aria-selected')).toBe('true');
      expect(opt.textContent).toContain('Ana');
      await key('Enter');
      expect($('share-add-input').value).toBe('ana@acme.test');
      await type('an');
      await key('Escape');
      expect($('share-suggestions')).toBeNull();
      expect($('share-env-manage').textContent).toBe('Open environments (closes this dialog)');
    });

    it('[UX-L7] the list of people that failed to load has Try again', async () => {
      let fail = true;
      mocks.get.mockImplementation(async (url: string) => { if (url.endsWith('/access')) { if (fail) throw new Error('x'); return { data: view() }; } return { data: [] }; });
      container = document.body.appendChild(document.createElement('div'));
      root = createRoot(container);
      await act(async () => { root.render(<ShareLinkModal collectionId="col-1" collectionName="Payments API" onClose={() => {}} />); });
      expect(document.body.textContent).toContain('Could not load who has access.');
      fail = false;
      await act(async () => { $('share-people-retry').click(); });
      expect($('share-people-panel')).not.toBeNull();
    });

    it('ACCESS-ONLY-RAISE: opens on People with no "Who can open it" choice; grants only raise', async () => {
      await open(view({ people: [
        { userId: 'u3', name: 'Maya', email: 'maya@acme.test', workspaceRole: 'limited', role: 'viewer' },
        { userId: 'u2', name: 'Noa', email: 'noa@acme.test', workspaceRole: 'viewer', role: 'editor' },
        { userId: 'u1', name: 'Avi', email: 'avi@acme.test', workspaceRole: 'editor', role: 'viewer' },
      ] }));
      expect($('share-tab-people').getAttribute('aria-selected')).toBe('true');
      expect(document.body.querySelector('[data-testid="share-chooser"]')).toBeNull();
      expect(document.body.querySelector('[data-testid="share-general"]')).toBeNull();
      expect(document.body.querySelector('[data-testid="share-general-listed"]')).toBeNull();
      expect($('share-else-line').textContent).toBe('Everyone else in Acme team has their workspace role, or more. Limited members see it only if they are in the list.');
      expect($('share-person-o1').textContent).toContain('Owner · always has access');
      expect($('share-person-u3').textContent).toContain('maya@acme.test · Limited member');
      const opts = (id: string) => Array.from(($(id) as unknown as HTMLSelectElement).options).map((o) => o.value);
      expect(opts('share-person-role-u3')).toEqual(['editor', 'viewer', 'remove']); // limited: Can view or Can edit
      expect(opts('share-person-role-u2')).toEqual(['editor', 'back']); // viewer: only Can edit, or back to the workspace role
      // An editor has nothing to be given: shown read-only, no picker.
      expect($('share-person-role-u1').tagName).toBe('SPAN');
      expect($('share-person-role-u1').textContent).toBe('Edits through their workspace role');
    });

    it('the add box: suggestions, an email invite, and the errors', async () => {
      await open(view());
      await act(async () => { $('share-add-btn').click(); });
      expect($('share-add-error').textContent).toBe('Type a name or an email address.');
      await type('zed');
      await act(async () => { $('share-add-btn').click(); });
      expect($('share-add-error').textContent).toBe('No one in Acme team matches “zed”. To invite someone new, type their full email, like name@company.com.');
      await type('a');
      expect($('share-sugg-u2')).not.toBeNull();
      expect($('share-sugg-u1')).toBeNull(); // an editor already edits everything
      expect($('share-sugg-u3')).toBeNull(); // already in the list
      await act(async () => { $('share-add-btn').click(); });
      expect($('share-add-error').textContent).toBe('Several people match “a”. Pick one from the list.');
      await type('Dana');
      await act(async () => { $('share-add-btn').click(); });
      expect($('share-add-error').textContent).toBe('Dana is a workspace owner and always has access.');
      await type('lee@vendor.test');
      expect($('share-sugg-invite').textContent).toContain('After they accept, they join Acme team as a limited member and see only this collection.');
      mocks.put.mockResolvedValue({ data: { ...view(), emailSent: false } });
      await act(async () => { $('share-sugg-invite').click(); });
      expect(mocks.put).toHaveBeenCalledWith('/collections/col-1/access/people', { email: 'lee@vendor.test', role: 'viewer' });
      // [INVITE-MAIL] no email went out: the link offered opens only this collection, never the whole workspace.
      const last = mocks.addToast.mock.calls.at(-1)!;
      expect([last[0], last[1], last[3]]).toEqual(['success', 'No email was sent. Send them an invite link yourself.', 'Invite saved for lee@vendor.test']);
      mocks.post.mockResolvedValue({ data: { token: 'tok9' } });
      await act(async () => { last[2].run(); });
      expect(mocks.post).toHaveBeenCalledWith('/workspaces/w1/invite-links', { role: 'limited', singleUse: true, expiresIn: '1d', collectionId: 'col-1', access: 'viewer' });
    });

    it('R4-ADD-VIEWER-EDIT: Add stores the access chosen beside it (a viewer raised to Can edit), and clears the old error', async () => {
      await open(view());
      await act(async () => { $('share-add-btn').click(); });
      expect($('share-add-error')).not.toBeNull();
      await type('Noa');
      await act(async () => {
        const sel = $('share-add-role') as unknown as HTMLSelectElement;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'editor');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      mocks.put.mockResolvedValue({ data: view({ people: [{ userId: 'u2', name: 'Noa', email: 'noa@acme.test', workspaceRole: 'viewer', role: 'editor' }] }) });
      await act(async () => { $('share-add-btn').click(); });
      expect(mocks.put).toHaveBeenCalledWith('/collections/col-1/access/people', { userId: 'u2', role: 'editor' });
      expect($('share-add-error')).toBeNull();
      // Picking a suggestion only fills the box: the access chosen next to Add applies when Add is clicked.
      mocks.put.mockClear();
      await act(async () => {
        const sel = $('share-add-role') as unknown as HTMLSelectElement;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'viewer');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await type('Avi');
      await act(async () => { $('share-add-btn').click(); });
      expect($('share-add-error').textContent).toBe('Avi is an editor and can already edit every collection.');
      expect(mocks.put).not.toHaveBeenCalled();
      await type('Ana');
      await act(async () => { $('share-sugg-u4').click(); });
      expect(mocks.put).not.toHaveBeenCalled();
      expect($('share-add-input').value).toBe('ana@acme.test');
      expect($('share-suggestions')).toBeNull();
      await act(async () => {
        const sel = $('share-add-role') as unknown as HTMLSelectElement;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'editor');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => { $('share-add-btn').click(); });
      expect(mocks.put).toHaveBeenCalledWith('/collections/col-1/access/people', { userId: 'u4', role: 'editor' });
    });

    it('R4-REMOVE-ROW: removing someone who then loses access asks first, with what happens to their tabs', async () => {
      await open(view());
      const pick = async (value: string) => act(async () => {
        const sel = $('share-person-role-u3') as unknown as HTMLSelectElement;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, value);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await pick('remove');
      expect(mocks.put).not.toHaveBeenCalled();
      const dialog = $('remove-person-dialog');
      expect(dialog.textContent).toContain('Maya will lose access to “Payments API” right away.');
      expect(dialog.textContent).toContain('Their open tabs of this collection close. Unsaved changes stay in the tab until they close it.');
      await act(async () => { (dialog.querySelector('[data-testid="confirm-cancel-btn"]') as HTMLButtonElement).click(); });
      expect(mocks.put).not.toHaveBeenCalled();
      expect(($('share-person-role-u3') as unknown as HTMLSelectElement).value).toBe('viewer');
      await pick('remove');
      mocks.put.mockResolvedValue({ data: view({ people: [] }) });
      await act(async () => { ($('remove-person-dialog').querySelector('[data-testid="confirm-btn"]') as HTMLButtonElement).click(); });
      expect(mocks.put).toHaveBeenCalledWith('/collections/col-1/access/people', { userId: 'u3', role: null });
    });

    it('R4-LIMITED-UI: someone who can only view the collection asks nothing the server refuses, and is told why', async () => {
      const { useAuthStore } = await import('../../store/authStore');
      const before = useAuthStore.getState().activeWorkspace;
      useAuthStore.setState({ activeWorkspace: { _id: 'w1', name: 'Acme team', myRole: 'viewer' } as any });
      try {
        await open(view());
        const asked = mocks.get.mock.calls.map((c) => String(c[0]));
        expect(asked.filter((u) => /\/access$|\/links$|\/used-variables$/.test(u))).toEqual([]);
        expect($('share-people-viewonly').textContent).toBe('Only people who can edit “Payments API” see who has access.');
        await act(async () => { $('share-tab-link').click(); });
        expect($('share-link-viewonly').textContent).toBe('Only people who can edit “Payments API” can create public links.');
        expect($('share-link-generate-btn')).toBeNull();
      } finally { useAuthStore.setState({ activeWorkspace: before }); }
    });

    it('a workspace editor sees it read-only', async () => {
      await open(view({ canManage: false, members: undefined }));
      expect($('share-readonly-note').textContent).toBe('Only workspace owners can change who has access.');
      expect($('share-add-input')).toBeNull();
      expect(document.body.querySelector('[data-testid="share-general"]')).toBeNull();
      expect($('share-person-role-u3').textContent).toBe('Can view');
    });
  });

  it('ACCESS-ONLY-RAISE: the activity line for a collection opened by the migration is readable', async () => {
    const { ACTION_TEXT } = await import('../../utils/auditActions');
    expect(ACTION_TEXT['collection.access.opened']).toBe('opened to the whole workspace (collections can no longer be hidden)');
  });

  it('[UX-A12] a role has one name everywhere, never the raw id', async () => {
    const { roleLabel } = await import('../../utils/collectionAccess');
    expect(['viewer', 'limited', 'editor', 'owner'].map((r) => roleLabel(r))).toEqual(['Viewer', 'Limited', 'Editor', 'Owner']);
  });

  it('every action the server logs has its words (the admin log filter lists them from here)', async () => {
    const { ACTION_TEXT } = await import('../../utils/auditActions');
    // Raw text of every server source file, so a new logged action cannot be forgotten.
    const sources = import.meta.glob('../../../../server/src/{routes,utils,repositories,middleware}/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const logged = new Set<string>();
    for (const text of Object.values(sources)) {
      for (const call of text.matchAll(/(?:logAudit|auditChange)\(([^;]*?);/gs)) {
        for (const m of call[1].matchAll(/'((?:admin|auth|collection|environment|folder|fperror|request|schema|share|snapshot|trash|user|workspace)\.[a-zA-Z_.-]+)'/g)) logged.add(m[1]);
      }
    }
    expect(logged.size).toBeGreaterThan(60);
    expect([...logged].filter((a) => !ACTION_TEXT[a]).sort()).toEqual([]);
  });
});

// UX-A2: kept here (no vitest file covers ConfirmModal; this one already drives its dialogs).
describe('ConfirmModal Enter key', () => {
  const press = (props: Partial<React.ComponentProps<typeof ConfirmModal>>) => {
    const onConfirm = vi.fn();
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    act(() => { r.render(<ConfirmModal title="t" message="m" onConfirm={onConfirm} onCancel={() => {}} {...props} />); });
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    act(() => r.unmount());
    div.remove();
    return onConfirm;
  };

  it('a destructive dialog leaves Enter to the focused button (Cancel)', () => {
    expect(press({})).not.toHaveBeenCalled();
  });
  it('a non-destructive dialog still confirms on Enter', () => {
    expect(press({ tone: 'primary' })).toHaveBeenCalled();
  });
  it('[UX-M1] requireText keeps the confirm button off until the text is typed', () => {
    const onConfirm = vi.fn();
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    act(() => { r.render(<ConfirmModal title="t" message="m" requireText="Acme" onConfirm={onConfirm} onCancel={() => {}} />); });
    const $ = <T extends HTMLElement>(id: string) => document.body.querySelector(`[data-testid="${id}"]`) as T;
    const type = (v: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('confirm-type-input'), v);
      $('confirm-type-input').dispatchEvent(new Event('input', { bubbles: true }));
    });
    type('Acm');
    expect($<HTMLButtonElement>('confirm-btn').disabled).toBe(true);
    type('Acme');
    act(() => { $<HTMLButtonElement>('confirm-btn').click(); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    act(() => r.unmount());
    div.remove();
  });
  it('with "Save and close", Enter saves, but not while another button is focused', () => {
    const save = vi.fn();
    press({ saveAction: { label: 'Save', onClick: save } });
    expect(save).toHaveBeenCalledTimes(1);
    save.mockClear();
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    act(() => { r.render(<ConfirmModal title="t" message="m" saveAction={{ label: 'Save', onClick: save }} onConfirm={() => {}} onCancel={() => {}} />); });
    const cancel = div.ownerDocument.querySelector<HTMLButtonElement>('[data-testid="confirm-cancel-btn"]')!;
    act(() => { cancel.focus(); cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(save).not.toHaveBeenCalled();
    act(() => r.unmount());
    div.remove();
  });
});

// UX-A1: the trap lives in ModalOverlay, which every dialog uses.
describe('dialog focus trap', () => {
  it('focus moves in, Tab wraps inside the top-most dialog only, and an autofocused field keeps focus', async () => {
    const page = document.body.appendChild(document.createElement('div'));
    page.id = 'root';
    const behind = page.appendChild(document.createElement('button'));
    const popup = document.body.appendChild(document.createElement('button')); // a portalled list or menu
    behind.focus();
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    const q = (t: string) => document.body.querySelector(`[data-testid="${t}"]`) as HTMLElement;
    const tab = (shiftKey = false) => {
      const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
      act(() => { document.activeElement!.dispatchEvent(e); });
      return e.defaultPrevented;
    };
    const two = (second: boolean) => (
      <>
        <ModalOverlay><div><button data-testid="a">a</button><button data-testid="b">b</button></div></ModalOverlay>
        {second && <ModalOverlay><div><button data-testid="c">c</button><input data-testid="d" autoFocus /></div></ModalOverlay>}
      </>
    );
    act(() => { r.render(two(false)); });
    // UX-F-d: no button takes focus on open, the dialog does (Tab then reaches its first control).
    expect(document.activeElement).toBe(q('a').parentElement);
    q('a').focus();
    expect(tab()).toBe(false); // there is a next button: the browser moves
    q('b').focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(q('a'));
    tab(true);
    expect(document.activeElement).toBe(q('b'));
    behind.focus();
    tab();
    expect(document.activeElement).toBe(q('a'));
    popup.focus();
    expect(tab()).toBe(false);
    act(() => { r.render(two(true)); });
    expect(document.activeElement).toBe(q('d'));
    tab(); // only the top dialog acts
    expect(document.activeElement).toBe(q('c'));
    act(() => r.unmount());
    div.remove(); page.remove(); popup.remove();
  });

  it('a form field gets focus before the Close button above it', () => {
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    act(() => { r.render(<ModalOverlay><div role="dialog"><button>x</button><input data-testid="first-field" /></div></ModalOverlay>); });
    expect(document.activeElement).toBe(document.body.querySelector('[data-testid="first-field"]'));
    act(() => r.unmount());
    div.remove();
  });
});

// UX-D7: the actions under a dropdown list are reachable with Tab.
describe('Listbox footer', () => {
  it('Tab goes from the list to the footer buttons', () => {
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    act(() => { r.render(<Listbox aria-label="Env" value="" onChange={() => {}} options={[{ value: '', label: 'none' }]} footer={[{ label: 'New', onSelect: () => {}, testId: 'f1' }, { label: 'Edit', onSelect: () => {}, testId: 'f2' }]} />); });
    const trigger = div.querySelector('button')!;
    act(() => { trigger.focus(); trigger.click(); });
    const tab = () => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
    tab();
    expect(document.activeElement!.getAttribute('data-testid')).toBe('f1');
    tab();
    expect(document.activeElement!.getAttribute('data-testid')).toBe('f2');
    tab();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    act(() => r.unmount());
    div.remove();
  });
});

// UX-E1: the tree from the keyboard.
describe('tree keys', () => {
  it('one Tab stop, arrows move and open or close, Enter opens', () => {
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    const opened = vi.fn();
    function Tree() {
      const keys = useTreeKeys();
      const [open, setOpen] = useState(false);
      return (
        <div role="tree" {...keys}>
          <div role="treeitem" aria-level={1} aria-expanded={open} aria-label="col" tabIndex={-1} onClick={() => setOpen((o) => !o)} />
          {open && <div role="treeitem" aria-level={2} aria-label="req" tabIndex={-1} onClick={opened} />}
          <div role="treeitem" aria-level={1} aria-label="other" tabIndex={-1} />
        </div>
      );
    }
    act(() => { r.render(<Tree />); });
    const at = () => document.activeElement!.getAttribute('aria-label');
    const stops = () => [...div.querySelectorAll('[tabindex="0"]')].map((e) => e.getAttribute('aria-label'));
    const key = (k: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
    expect(stops()).toEqual(['col']);
    act(() => { (div.querySelector('[aria-label="col"]') as HTMLElement).focus(); });
    key('ArrowRight');
    key('ArrowRight');
    expect(at()).toBe('req');
    expect(stops()).toEqual(['req']);
    expect(document.activeElement!.getAttribute('aria-setsize')).toBe('1');
    key('Enter');
    expect(opened).toHaveBeenCalledTimes(1);
    key('ArrowLeft');
    expect(at()).toBe('col');
    key('ArrowLeft');
    expect(div.querySelector('[aria-label="req"]')).toBeNull();
    key('End');
    expect(at()).toBe('other');
    key('Home');
    expect(at()).toBe('col');
    act(() => r.unmount());
    div.remove();
  });
});

// UX-A8: errors and toasts with an action stay longer, and wait while the pointer or focus is on them.
describe('toast timing and roles', () => {
  it('5 s plain, 10 s for errors and actions, held on hover, errors in an alert region', async () => {
    const real = await vi.importActual<typeof import('../../store/toastStore')>('../../store/toastStore');
    vi.useFakeTimers();
    const { addToast, holdToast, releaseToast } = real.useToastStore.getState();
    const shown = () => real.useToastStore.getState().toasts.map((t) => t.message);
    addToast('success', 'ok');
    addToast('error', 'bad');
    addToast('info', 'undo', { label: 'Undo', run: () => {} });
    addToast('info', 'held');
    holdToast(real.useToastStore.getState().toasts[3].id);
    vi.advanceTimersByTime(5000);
    expect(shown()).toEqual(['bad', 'undo', 'held']);
    vi.advanceTimersByTime(5000);
    expect(shown()).toEqual(['held']);
    releaseToast(real.useToastStore.getState().toasts[0].id);
    vi.advanceTimersByTime(5000);
    expect(shown()).toEqual([]);
    vi.useRealTimers();
  });

  it('[UX-M3] a sticky notice stays until it is closed', async () => {
    const real = await vi.importActual<typeof import('../../store/toastStore')>('../../store/toastStore');
    vi.useFakeTimers();
    real.useToastStore.setState({ toasts: [] });
    real.useToastStore.getState().addToast('info', 'removed', undefined, undefined, undefined, true);
    real.useToastStore.getState().holdToast(real.useToastStore.getState().toasts[0].id);
    real.useToastStore.getState().releaseToast(real.useToastStore.getState().toasts[0].id);
    vi.advanceTimersByTime(60_000);
    expect(real.useToastStore.getState().toasts.map((t) => t.message)).toEqual(['removed']);
    real.useToastStore.getState().removeToast(real.useToastStore.getState().toasts[0].id);
    expect(real.useToastStore.getState().toasts).toEqual([]);
    vi.useRealTimers();
  });

  it('UX-E7: an action is told when its toast goes, and two of them are never merged', async () => {
    const real = await vi.importActual<typeof import('../../store/toastStore')>('../../store/toastStore');
    const { addToast, removeToast } = real.useToastStore.getState();
    const a = vi.fn(), b = vi.fn();
    addToast('info', 'Deleted', { label: 'Undo', run: () => {}, dismissed: a });
    addToast('info', 'Deleted', { label: 'Undo', run: () => {}, dismissed: b });
    const ids = real.useToastStore.getState().toasts.map((t) => t.id);
    expect(ids).toHaveLength(2);
    removeToast(ids[1]);
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([0, 1]);
    removeToast(ids[0]);
    expect(a).toHaveBeenCalledTimes(1);
  });
});

// UX-A3: the one menu.
describe('Menu', () => {
  it('takes focus, the arrows skip disabled items, Escape gives focus back and leaves the dialog open', () => {
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    const run = vi.fn(), closeDialog = vi.fn(), rowClick = vi.fn();
    function Host() {
      useEscape(closeDialog);
      const [at, setAt] = useState<HTMLElement | null>(null);
      return (
        <ModalOverlay><div onClick={rowClick}>
          <button data-testid="opener" onClick={(e) => { e.stopPropagation(); setAt(e.currentTarget); }}>...</button>
          {at && <Menu at={at} label="Actions for x" onClose={() => setAt(null)} items={[{ label: 'one', onClick: run }, { label: 'two', onClick: run, disabled: true }, { label: 'three', onClick: run }]} />}
        </div></ModalOverlay>
      );
    }
    act(() => { r.render(<Host />); });
    const opener = document.body.querySelector('[data-testid="opener"]') as HTMLButtonElement;
    const item = () => document.activeElement!.textContent;
    const key = (k: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
    act(() => { opener.click(); });
    expect(item()).toBe('one');
    key('ArrowDown');
    expect(item()).toBe('three');
    key('ArrowDown');
    expect(item()).toBe('one');
    key('Escape');
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(closeDialog).not.toHaveBeenCalled();
    act(() => { opener.click(); });
    act(() => { (document.activeElement as HTMLElement).click(); });
    expect(run).toHaveBeenCalledTimes(1);
    expect(rowClick).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
    act(() => r.unmount());
    div.remove();
  });
});

// UX-A4: one rule for a click outside, and Escape reaches only the top layer.
describe('closing a dialog', () => {
  it('a click outside is ignored after typing, and Escape closes only the confirm on top', async () => {
    const outside = vi.fn(), below = vi.fn(), cancel = vi.fn();
    function Below() {
      useEscape(below);
      return <ModalOverlay onClick={outside}><div><input data-testid="field" /></div></ModalOverlay>;
    }
    const div = document.body.appendChild(document.createElement('div'));
    const r = createRoot(div);
    act(() => { r.render(<Below />); });
    const overlay = () => document.body.querySelector('[data-modal-overlay]') as HTMLElement;
    act(() => { overlay().click(); });
    expect(outside).toHaveBeenCalledTimes(1);
    const field = document.body.querySelector('[data-testid="field"]') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'x');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { overlay().click(); });
    expect(outside).toHaveBeenCalledTimes(1);
    act(() => { r.render(<><Below /><ConfirmModal title="t" message="m" onConfirm={() => {}} onCancel={cancel} /></>); });
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(below).not.toHaveBeenCalled();
    act(() => r.unmount());
    div.remove();
  });
});

// UX-A5/A6/A7/A16: the colour tokens keep their contrast in both themes, and the sources use them.
describe('colour tokens', () => {
  const src = join(__dirname, '../..');
  const css = readFileSync(join(src, 'index.css'), 'utf8');
  const tokens = (selector: string) => {
    const from = css.indexOf(selector);
    return Object.fromEntries([...css.slice(from, css.indexOf('\n}', from)).matchAll(/--color-([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  };
  const light = tokens('@theme static {'), dark = { ...light, ...tokens('\nhtml.dark,') };
  const hex = (t: Record<string, string>, v: string): string => (v.startsWith('var(') ? hex(t, t[v.slice(12, -1)]) : v);
  const luminance = (c: string) => [1, 3, 5].reduce((sum, i, n) => {
    const x = parseInt(c.slice(i, i + 2), 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][n] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  }, 0);
  const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

  it('focus ring >= 3:1 and text >= 4.5:1 on every ground', () => {
    for (const t of [light, dark]) {
      for (const ground of ['background', 'surface', 'surface-raised']) {
        expect(contrast(hex(t, t.focus), hex(t, t[ground])), `ring on ${ground}`).toBeGreaterThanOrEqual(3);
        expect(contrast(hex(t, t === light ? t['primary-strong'] : t.primary), hex(t, t[ground])), `orange text on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast('#ffffff', t['danger-strong']), 'white on the danger button').toBeGreaterThanOrEqual(4.5);
    }
    expect(css).toContain('outline: 2px solid var(--color-focus)');
  });

  it('no component goes around them', () => {
    const bad = /(ring|outline)-primary|focus(-visible|-within)?:border-primary|bg-danger(?![-/\w])[^'"`]*text-white|text-white[^'"`]*bg-danger(?![-/\w])|bg-danger hover:|hover:bg-surface-hover|bg-black\/50|(?<![-:\w])text-primary(?![-\w])/;
    const found = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
      .flatMap((f) => readFileSync(join(src, f), 'utf8').split('\n').map((l, i) => [`${f}:${i + 1}`, l]))
      .filter(([, l]) => bad.test(l)).map(([at]) => at);
    expect(found).toEqual([]);
    expect(readFileSync(join(src, 'components/common/monacoEditorImpl.ts'), 'utf8')).not.toMatch(/'#(121417|1e2227|2d333b)'/);
  });
});

// R6-SETTINGS-KEEP-OVERWRITE: no existing vitest file covers GroupEditModal; this is the closest collection component test file.
describe('GroupEditModal newer version', () => {
  let container: HTMLDivElement;
  let root: Root;
  const col = (over: Record<string, unknown> = {}) => ({ _id: 'c1', name: 'Orders', description: 'Old', variables: [], auth: { type: 'none' }, preRequestScript: '', testScript: '', version: 1, updatedByName: 'Bob', ...over });
  const $ = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement;
  const typeDesc = async (v: string) => {
    await act(async () => { $('group-desc-write').click(); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call($('group-desc-input'), v);
      $('group-desc-input').dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const bob = async (over: Record<string, unknown>) => { await act(async () => { useCollectionStore.setState({ collections: [col({ version: 2, ...over }) as any] }); }); };
  const mount = async (onClose = vi.fn()) => {
    useCollectionStore.setState({ collections: [col() as any], foldersByCollection: {} });
    mocks.get.mockResolvedValue({ data: [] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<GroupEditModal type="collection" id="c1" name="Orders" onClose={onClose} />); });
    return onClose;
  };
  const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === text) as HTMLButtonElement;
  afterEach(() => {
    if (root) act(() => { root.unmount(); });
    container?.remove();
    document.body.innerHTML = '';
    mocks.get.mockReset(); mocks.put.mockReset(); mocks.addToast.mockReset();
  });

  it('a clean dialog follows the newer version: fields updated, no banner, a notice', async () => {
    await mount();
    await bob({ description: 'Bob text' });
    expect($('group-desc-preview').textContent).toContain('Bob text');
    expect($('group-conflict-banner')).toBeNull();
    expect($('group-updated-notice').textContent).toContain('Loaded the newer version saved by Bob.');
    expect($('group-unsaved')).toBeNull();
  });

  it('Keep my edits only hides the banner: Save asks, and nothing is PUT until Overwrite', async () => {
    await mount();
    await typeDesc('Mine');
    await bob({ description: 'Bob text' });
    expect($('group-conflict-banner').textContent).toContain('Saving asks before replacing it.');
    await act(async () => { $('group-conflict-keep').click(); });
    expect($('group-conflict-banner')).toBeNull();
    await act(async () => { $('group-edit-save-btn').click(); });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('A newer version of these settings exists on the server, updated by Bob');
    mocks.put.mockResolvedValue({ data: col({ version: 3, description: 'Mine' }) });
    await act(async () => { button('Overwrite').click(); });
    expect(mocks.put).toHaveBeenCalledTimes(1);
    expect(mocks.put.mock.calls[0][1]).toMatchObject({ baseVersion: 2, description: 'Mine' });
  });

  it('Save with nothing changed closes and sends nothing', async () => {
    const onClose = await mount();
    await act(async () => { $('group-edit-save-btn').click(); });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('[UX-A9] a 403 gets no second toast: the api interceptor already said it', async () => {
    await mount();
    await typeDesc('Mine');
    mocks.put.mockRejectedValueOnce({ response: { status: 403, data: { message: 'Requires editor role' } } });
    await act(async () => { $('group-edit-save-btn').click(); });
    expect(mocks.addToast).not.toHaveBeenCalled();
  });

  it('[UX-J1] a Save that fails says so and keeps the dialog open', async () => {
    const onClose = await mount();
    await typeDesc('Mine');
    mocks.put.mockRejectedValueOnce({ response: { status: 500, data: {} } });
    await act(async () => { $('group-edit-save-btn').click(); });
    expect(mocks.addToast).toHaveBeenCalledWith('error', 'The settings could not be saved. Try again.', undefined, 'Not saved');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a newer version that changed only other fields is merged and the edits are kept', async () => {
    await mount();
    await typeDesc('Mine');
    await bob({ variables: [{ key: 'a', value: '1', enabled: true }] });
    expect($('group-conflict-banner')).toBeNull();
    expect($('group-updated-notice').textContent).toContain('Loaded Variables from the newer version saved by Bob. Your Description edits are kept.');
    expect(($('group-desc-input') as HTMLTextAreaElement).value).toBe('Mine');
    expect($('group-unsaved')).not.toBeNull();
    mocks.put.mockResolvedValue({ data: col({ version: 3 }) });
    await act(async () => { $('group-edit-save-btn').click(); });
    expect(mocks.put.mock.calls[0][1]).toMatchObject({ baseVersion: 2, description: 'Mine', variables: [{ key: 'a' }] });
  });

  it('a 409 STALE on Save opens the conflict dialog; Cancel keeps the edits', async () => {
    await mount();
    await typeDesc('Mine');
    mocks.put.mockRejectedValue({ response: { status: 409, data: { code: 'STALE', current: col({ version: 2, description: 'Bob text' }) } } });
    await act(async () => { $('group-edit-save-btn').click(); });
    expect(document.body.textContent).toContain('A newer version of these settings exists on the server, updated by Bob');
    await act(async () => { button('Cancel').click(); });
    expect(($('group-desc-input') as HTMLTextAreaElement).value).toBe('Mine');
    expect(mocks.put).toHaveBeenCalledTimes(1);
  });
});

describe('[R6-SECRET-NAMES] SECRET_NAME_RE', () => {
  it('treats pass, pwd, bearer, cookie and credential names as secrets', async () => {
    const { SECRET_NAME_RE } = await import('./ShareLinkModal');
    for (const k of ['dbPass', 'pwd', 'bearer', 'sessionCookie', 'clientCredentials', 'apiKey', 'password']) expect(SECRET_NAME_RE.test(k), k).toBe(true);
    for (const k of ['baseUrl', 'host', 'region']) expect(SECRET_NAME_RE.test(k), k).toBe(false);
  });
});

// UX-D1: the status bar says what is true about saving.
describe('connection status', () => {
  it('names offline, reconnecting, guest and online', () => {
    expect(connectionLabel({ guest: false, offline: false, socketDown: false })).toBe('Online');
    expect(connectionLabel({ guest: false, offline: true, socketDown: true })).toBe('Offline: changes are not saved');
    expect(connectionLabel({ guest: false, offline: false, socketDown: true })).toBe('Reconnecting…');
    expect(connectionLabel({ guest: true, offline: true, socketDown: false })).toBe('Saved in this browser');
  });
});

// Chrome offers to save a password typed into a field whose autocomplete is a password token, "off" or missing.
describe('the browser is not offered passwords inside the app', () => {
  it('only the sign-in and sign-up pages name a password autocomplete', () => {
    const sources = import.meta.glob('../../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const bad = Object.entries(sources)
      .filter(([file, src]) => !/\.test\.tsx$|\/(LoginPage|InviteSignUp)\.tsx$/.test(file) && /autoComplete=("|\{[^}]*')(current|new)-password/.test(src))
      .map(([file]) => file);
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  });

  it('a shown password keeps one-time-code: Chrome still treats the field as a password', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const box = document.createElement('div');
    document.body.appendChild(box);
    installNoAutofill(box);
    const root = createRoot(box);
    const field = () => box.querySelector<HTMLInputElement>('[data-testid="auth-basic-password"]')!;
    const press = (label: string) => act(async () => { box.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click(); });
    await act(async () => root.render(<AuthEditor value={{ type: 'basic', basic: { username: 'u', password: 'p' } } as any} onChange={() => {}} />));
    expect([field().type, field().getAttribute('autocomplete')]).toEqual(['password', 'one-time-code']);
    await press('Show password');
    expect([field().type, field().getAttribute('autocomplete')]).toEqual(['text', 'one-time-code']);
    await press('Hide password');
    expect([field().type, field().getAttribute('autocomplete')]).toEqual(['password', 'one-time-code']);
    expect(box.querySelector('[data-testid="auth-basic-username"]')!.getAttribute('autocomplete')).toBe('off');
    act(() => root.unmount());
    box.remove();
  });

  it('a plain value that is marked secret after typing is never offered either, shown or hidden', async () => {
    const box = document.createElement('div');
    document.body.appendChild(box);
    installNoAutofill(box);
    const input = document.createElement('input');
    input.type = 'text';
    box.appendChild(input);
    const seen: unknown[] = [];
    for (const type of ['text', 'password', 'text', 'password']) {
      input.type = type;
      await new Promise((r) => setTimeout(r));
      seen.push(input.getAttribute('autocomplete'));
    }
    expect(seen).toEqual(['off', 'one-time-code', 'one-time-code', 'one-time-code']);
    box.remove();
  });
});

// UX-G9: the API key value and the OAuth token are masked like the other secrets, and drawn only as dots.
describe('auth secrets', () => {
  it('masks the API key value and the access token', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    for (const [auth, testid] of [
      [{ type: 'apikey', apikey: { key: 'X', value: 'sekret-value', in: 'header' } }, 'auth-apikey-value'],
      [{ type: 'oauth2', oauth2: { token: 'sekret-value' } }, 'auth-oauth2-token'],
    ] as const) {
      act(() => root.render(<AuthEditor value={auth as any} onChange={() => {}} />));
      expect(box.querySelector<HTMLInputElement>(`[data-testid="${testid}"]`)!.type).toBe('password');
      expect(box.textContent).not.toContain('sekret-value');
    }
    act(() => root.unmount());
    box.remove();
  });
});

describe('WS-Security form', () => {
  it('shows the defaults, locks the nonce with a digest, and checks the lifetime', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    const el = <T extends HTMLElement = HTMLInputElement>(id: string) => box.querySelector<T>(`[data-testid="${id}"]`)!;
    const show = (w: any) => act(async () => root.render(<AuthEditor value={{ type: 'wsse', ...(w ? { wsse: w } : {}) } as any} onChange={() => {}} />));
    await show(undefined);
    expect(el<HTMLSelectElement>('auth-type-select').selectedOptions[0].textContent).toBe('WS-Security (SOAP)');
    expect([el('auth-wsse-type-text').checked, el('auth-wsse-nonce').checked, el('auth-wsse-nonce').disabled, el('auth-wsse-timestamp').checked]).toEqual([true, true, false, false]);
    expect(el('auth-wsse-password').type).toBe('password');
    expect(box.querySelector('[data-testid="auth-wsse-ttl"]')).toBeNull();
    await show({ username: 'u', password: '{{pw}}', passwordType: 'digest', nonce: false, timestamp: true, ttl: '0' });
    expect([el('auth-wsse-nonce').checked, el('auth-wsse-nonce').disabled]).toEqual([true, true]);
    expect(box.textContent).toContain('Always sent with a digest.');
    expect(el('auth-wsse-password').type).toBe('text');
    expect(el<HTMLElement>('wsse-ttl-error').textContent).toBe('Enter a whole number from 1 to 86400.');
    act(() => root.unmount());
    box.remove();
  });
});

// UX-1230-14: a credential that names a variable is readable and offers the variables; a literal one stays dots.
describe('[UX-1230-14] auth fields with variables', () => {
  it('shows {{variables}} as text in all four fields, keeps a literal masked, and switches while typing', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    const fields = [
      ['auth-bearer-token', (v: string) => ({ type: 'bearer', bearer: { token: v } })],
      ['auth-basic-password', (v: string) => ({ type: 'basic', basic: { username: 'u', password: v } })],
      ['auth-apikey-value', (v: string) => ({ type: 'apikey', apikey: { key: 'X', value: v, in: 'header' } })],
      ['auth-oauth2-token', (v: string) => ({ type: 'oauth2', oauth2: { token: v } })],
    ] as const;
    for (const [testid, auth] of fields) {
      const show = (v: string) => act(() => root.render(<AuthEditor value={auth(v) as any} onChange={() => {}} />));
      const field = () => box.querySelector<HTMLInputElement>(`[data-testid="${testid}"]`)!;
      show('literal');
      expect(field().type).toBe('password');
      const el = field();
      el.focus();
      show('{{');
      expect(field()).toBe(el);
      expect(document.activeElement).toBe(el);
      expect(field().type).toBe('text');
      show('{{token}}');
      expect(box.textContent).toContain('{{token}}');
      expect(box.querySelector('[aria-label^="Show "]')).toBeNull();
    }
    act(() => root.unmount());
    box.remove();
  });
});

// UX-1230-27 / 34
describe('[UX-1230-27] tab keys and Close all', () => {
  it('opens, switches and closes tabs from the keyboard, and Close all tabs empties the bar', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    Element.prototype.scrollIntoView ??= () => {};
    await act(async () => root.render(<RequestTabBar />));
    const press = (key: string, mods: KeyboardEventInit) => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, ...mods, cancelable: true })); });
    const st = () => useRequestStore.getState();
    const at = () => st().tabs.findIndex((t) => t.tabId === st().activeTabId);
    for (let i = 0; i < 3; i++) await press('n', { altKey: true, shiftKey: true });
    expect([st().tabs.length, at()]).toEqual([3, 2]);
    await press('PageDown', { altKey: true });
    expect(at()).toBe(0);
    await press('PageUp', { altKey: true });
    expect(at()).toBe(2);
    await press('w', { altKey: true, shiftKey: true });
    expect(st().tabs.length).toBe(2);
    await act(async () => { box.querySelector('[data-tab-id]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="tab-menu-close-all"]')!.click(); });
    expect([st().tabs.length, st().activeTabId, st().activeRequest]).toEqual([0, null, null]);
    act(() => root.unmount());
    box.remove();
  });
});

describe('[UX-1230-34] the Authorization dot', () => {
  it('marks only auth that is really sent', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => useRequestStore.getState().newTab());
    await act(async () => root.render(<MemoryRouter><RequestEditor /></MemoryRouter>));
    const dot = () => box.querySelector('[data-testid="req-tab-authorization"] [role="img"]')?.getAttribute('aria-label') ?? null;
    expect(dot()).toBeNull();
    const set = (auth: any, collection: any) => act(async () => {
      useCollectionStore.setState({ collections: [{ _id: 'c34', name: 'C', auth: collection }] as any });
      useRequestStore.getState().updateActiveRequest({ collectionId: 'c34', auth });
    });
    await set({ type: 'inherit' }, { type: 'none' });
    expect(dot()).toBeNull();
    await set({ type: 'inherit' }, { type: 'bearer', bearer: { token: 't' } });
    expect(dot()).toBe('Inherited from parent');
    await set({ type: 'bearer', bearer: { token: 't' } }, undefined);
    expect(dot()).toBe('Has content');
    act(() => root.unmount());
    box.remove();
  });
});

// UX-G10: no response snippets before there is a response, and a snippet lands on its own line.
describe('script snippets', () => {
  it('are filtered per script and inserted on their own line', () => {
    expect(snippetsFor('pre').filter((s) => s.code.includes('pm.response'))).toEqual([]);
    expect(snippetsFor('test').filter((s) => s.label.includes('(pre-request)'))).toEqual([]);
    expect(snippetsFor('test').length).toBeGreaterThan(5);
    expect(snippetText('', 'x()', '')).toBe('x()');
    expect(snippetText('a();', 'x()', 'b();')).toBe('\nx()\n');
  });
  it('[UX-1230-7] "Check Status Code is 200" passes on 200 OK and fails on 404 (it compared the text "OK" to 200)', () => {
    const { code } = snippetsFor('test').find((s) => s.label === 'Check Status Code is 200')!;
    const run = (status: number, text: string) => {
      const pm = { response: buildResponse({ code: status, status: text, responseTime: 1, body: '', headers: {} }), expect: chai.expect, test: (_: string, fn: () => void) => fn() };
      new Function('pm', code)(pm);
    };
    expect(() => run(200, 'OK')).not.toThrow();
    expect(() => run(404, 'Not Found')).toThrow();
  });
});

// UX-N7: the extension dialog opens once per session, not on every blocked Send.
describe('extension dialog', () => {
  it('opens for the first blocked request only', () => {
    sessionStorage.clear();
    useExtensionStore.getState().offerDownload();
    expect(useExtensionStore.getState().showDownloadModal).toBe(true);
    useExtensionStore.getState().setShowDownloadModal(false);
    useExtensionStore.getState().offerDownload();
    expect(useExtensionStore.getState().showDownloadModal).toBe(false);
  });
});

// F-k: only someone with nothing stored gets the new default; a stored 256 may have been chosen.
describe('stored sidebar width', () => {
  it('keeps what is stored and starts new users at 320', () => {
    expect(storedSidebarWidth(null)).toBe(320);
    expect(storedSidebarWidth('256')).toBe(256);
    expect(storedSidebarWidth('450')).toBe(450);
    expect(storedSidebarWidth('junk')).toBe(320);
  });
});

// F-l: the SSL hint names a setting that exists.
describe('network error text', () => {
  it('points to Verify SSL in Global settings, not in a request setting', () => {
    const text = describeNetworkError('https://api.example.com/x');
    expect(text).toContain('turn off “Verify SSL” in Global settings');
    expect(text).not.toContain('request Settings');
  });
});

// UX-G7: the per-request validation setting keeps all three values in its new home.
describe('validate responses control', () => {
  it('shows the global value, and can go back to it', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const req = { tabId: 't', settings: { schema: { id: 's', operation: 'o' }, validateResponse: true } } as any;
    useRequestStore.setState({ activeRequest: req, activeTabId: 't', tabs: [req] });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    act(() => root.render(<ValidateResponsesSelect />));
    const select = box.querySelector('select')!;
    expect(select.value).toBe('true');
    expect([...select.options].map((o) => o.text)).toEqual(['Use global setting (off)', 'On', 'Off']);
    act(() => { select.value = 'default'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect('validateResponse' in useRequestStore.getState().activeRequest!.settings!).toBe(false);
    act(() => { select.value = 'false'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(useRequestStore.getState().activeRequest!.settings!.validateResponse).toBe(false);
    act(() => root.unmount());
    box.remove();
  });
});

// UX-E2: a failed create keeps the typed name and says why.
describe('inline create row', () => {
  it('stays with the name when the create fails, and closes when it works', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    const create = vi.fn().mockRejectedValueOnce({ response: { data: { message: 'Name is too long' } } }).mockResolvedValue({});
    const done = vi.fn();
    act(() => root.render(<InlineCreateRow icon={null} label="Folder name" onCreate={create} onDone={done} />));
    const input = box.querySelector('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Mine');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const enter = () => act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await enter();
    expect(done).not.toHaveBeenCalled();
    expect(input.value).toBe('Mine');
    expect(box.querySelector('[role="alert"]')?.textContent).toBe('Could not create it. Name is too long');
    await enter();
    expect(create).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    box.remove();
  });
});

// UX-E6: Enter works without pressing an arrow first.
describe('global search', () => {
  it('selects the first result as soon as there is one', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    useCollectionStore.setState({ collections: [{ _id: 'c1', name: 'Alpha' }] as any });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    act(() => root.render(<MemoryRouter><GlobalSearchModal onClose={() => {}} /></MemoryRouter>));
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alp');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelector('[role="option"]')!.getAttribute('aria-selected')).toBe('true');
    act(() => root.unmount());
    box.remove();
  });
});

// UX-H3: the {{ suggestions are a list a screen reader can follow.
describe('variable suggestions', () => {
  it('are a listbox of options under the heading Variables', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    const Host = () => { const [v, setV] = useState(''); return <VariableInput value={v} onChange={setV} />; };
    act(() => root.render(<Host />));
    const input = box.querySelector('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '{{');
      input.selectionStart = input.selectionEnd = 2;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // UX-1230-2: outside the field's own box, whose overflow (the URL bar, a table cell) cut it off.
    expect(box.querySelector('[role="listbox"]')).toBeNull();
    const list = document.body.querySelector('[role="listbox"]')! as HTMLElement;
    expect(list.style.position).toBe('fixed');
    expect(list.getAttribute('aria-label')).toBe('Variable suggestions');
    expect(list.textContent).toContain('Variables');
    expect(list.textContent).not.toContain('Environment Variables');
    const options = list.querySelectorAll('[role="option"]');
    expect(options.length).toBeGreaterThan(0);
    expect(input.getAttribute('aria-controls')).toBe(list.id);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    act(() => { input.focus(); input.blur(); });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    act(() => root.unmount());
    box.remove();
  });
});

// UX-H6: personal variables say they are not saved, like an environment does.
describe('personal variables editor', () => {
  it('marks the tab and names the unsaved rows until Save', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const tab = { tabId: 'pv', tabType: 'environment', environmentId: 'profile-variables', name: 'Personal', isDirty: false, params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } } as any;
    useRequestStore.setState({ activeRequest: tab, activeTabId: 'pv', tabs: [tab] });
    useEnvironmentStore.setState({ userProfileVariables: [{ key: 'phone', value: '1', enabled: true }] as any });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    act(() => root.render(<ProfileVariablesEditor />));
    expect(box.querySelector('[data-testid="env-unsaved"]')).toBeNull();
    act(() => {
      const value = box.querySelector<HTMLInputElement>('input[aria-label="Value"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(value, '2');
      value.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(box.querySelector('[data-testid="env-unsaved"]')!.textContent).toBe('Not saved yet: {{phone}}. Requests do not use these changes until you Save.');
    expect(useRequestStore.getState().activeRequest!.isDirty).toBe(true);
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    act(() => root.unmount());
    box.remove();
  });
});

// UX-I2: a new cookie is an empty row, not made-up data.
describe('cookie manager', () => {
  it('adds an empty row with the cursor in Name, and a nameless cookie is not sent', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    useCookieStore.setState({ cookies: [], selectedDomain: null });
    useCookieStore.getState().addDomain('mv.example.test');
    expect(useCookieStore.getState().cookies[0]).toMatchObject({ name: '', value: '' });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    act(() => root.render(<CookieManagerModal isOpen onClose={() => {}} />));
    act(() => { document.querySelector<HTMLButtonElement>('[data-testid="cookie-add-btn"]')!.click(); });
    const names = document.querySelectorAll<HTMLInputElement>('[data-testid="cookie-name-input"]');
    expect([...names].map((n) => n.value)).toEqual(['', '']);
    expect(document.activeElement).toBe(names[1]);
    expect(document.querySelector<HTMLInputElement>('[data-testid="cookie-expires-input"]')!.placeholder).toBe('2030-01-01T00:00:00Z');
    expect(useCookieStore.getState().getCookiesHeaderForUrl('https://mv.example.test/')).toBe('');
    act(() => root.unmount());
    box.remove();
  });
  it('[UX-1230-36] the header names the same domain as the list, and the browser warning looks like one', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    useCookieStore.setState({ cookies: [], selectedDomain: 'localhost' });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    act(() => root.render(<CookieManagerModal isOpen onClose={() => {}} />));
    const modal = () => document.querySelector('[data-testid="cookie-manager-modal"]')!;
    expect(modal().textContent).toContain('Domain:localhost');
    expect(modal().textContent).toContain('No cookies for localhost.');
    const warning = document.querySelector('[data-testid="cookie-browser-warning"]')!;
    const icon = warning.parentElement!.querySelector('svg')!;
    expect(icon.getAttribute('class')).toContain('text-warning');
    expect(icon.getAttribute('class')).toContain('triangle-alert');
    act(() => useCookieStore.setState({ selectedDomain: null }));
    expect(modal().textContent).toContain('Domain:None');
    expect(modal().textContent).toContain('No cookies yet.');
    act(() => root.unmount());
    box.remove();
  });
});

// UX-G5: a viewer changes what they like; nothing is saved. Only changes MADE as a known viewer may be dropped.
describe('view-only request', () => {
  const clean = { tabId: 'vo', _id: 'r1', collectionId: 'col-vo', tabType: 'request', name: 'R', method: 'GET', url: 'http://x.test', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, isDirty: false } as any;
  const as = (ws: string, myRole: string, collectionRole?: string) => {
    useAuthStore.setState({ activeWorkspace: { _id: ws, name: ws, myRole } as any, user: { id: 'u' } as any });
    useCollectionStore.setState({ collections: collectionRole ? [{ _id: 'col-vo', name: 'C', myRole: collectionRole }] as any : [] });
  };
  const open = () => useRequestStore.setState({ tabs: [{ ...clean }], activeTabId: 'vo', activeRequest: { ...clean } });
  const type = () => { useRequestStore.getState().updateActiveRequest({ url: 'http://x.test/mine' }); return useRequestStore.getState().tabs[0]; };
  const stored = (tab: any) => (useRequestStore.persist.getOptions().partialize!({ tabs: [tab], activeTabId: 'vo' } as any) as any).tabs[0];

  it('drops what a known viewer typed, and says nothing is unsaved', () => {
    as('w-v', 'viewer', 'viewer'); open();
    const tab = type();
    expect(isUnsavedTab(tab)).toBe(false);
    expect(stored(tab)).toMatchObject({ dropLocalEdits: true, isDirty: false });
    // Given edit rights, the work counts again.
    useCollectionStore.setState({ collections: [{ _id: 'col-vo', name: 'C', myRole: 'editor' }] as any });
    const now = useRequestStore.getState().tabs[0];
    expect(isUnsavedTab(now)).toBe(true);
    expect(stored(now).dropLocalEdits).toBeUndefined();
  });
  it("[F-r a] keeps an editor's work when they switch to a workspace where they only view", () => {
    as('w-a', 'editor', 'editor'); open();
    const tab = type();
    as('w-b', 'viewer');
    expect(stored(tab).dropLocalEdits).toBeUndefined();
    expect(stored(tab).url).toBe('http://x.test/mine');
  });
  it('[F-r b] keeps work typed before the collections are loaded', () => {
    as('w-c', 'viewer'); open();
    const tab = type();
    expect(stored(tab).dropLocalEdits).toBeUndefined();
    expect(isUnsavedTab(tab)).toBe(true);
  });
  it('[F-r c] keeps the work of an editor who is changed to viewer, and still warns', () => {
    as('w-d', 'editor', 'editor'); open();
    type();
    useCollectionStore.setState({ collections: [{ _id: 'col-vo', name: 'C', myRole: 'viewer' }] as any });
    const tab = useRequestStore.getState().tabs[0];
    expect(stored(tab).dropLocalEdits).toBeUndefined();
    expect(isUnsavedTab(tab)).toBe(true);
  });
});

describe('tree: New request / New folder (UX-E3)', () => {
  const show = async (myRole: string, collections: any[]) => {
    useAuthStore.setState({ activeWorkspace: { _id: 'w-tn', name: 'W', myRole } as any, user: { id: 'u' } as any });
    useCollectionStore.setState({ collections, foldersByCollection: {} });
    useRequestStore.setState({ activeRequest: null as any });
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    await act(async () => root.render(<TreeNew collections={collections} onCreated={() => {}} />));
    const text = div.textContent ?? '';
    const names = [...div.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    act(() => root.unmount()); div.remove();
    return { text, names };
  };
  it('names the place, offers a new collection when there is none, and shows viewers nothing', async () => {
    expect((await show('owner', [{ _id: 'c1', name: 'Orders' }])).names).toEqual(['New request in Orders', 'New folder in Orders', 'New items go into Orders. Change']);
    expect((await show('editor', [])).text).toContain('a new collection “My requests”');
    expect((await show('viewer', [{ _id: 'c1', name: 'Orders', myRole: 'viewer' }])).text).toBe('');
  });
  it('[UX-1230-11] opening an empty tab does not change the target', async () => {
    useAuthStore.setState({ activeWorkspace: { _id: 'w-tab', name: 'W', myRole: 'owner' } as any, user: { id: 'u' } as any });
    const collections = [{ _id: 'c1', name: 'My requests' }, { _id: 'c2', name: 'Orders' }] as any;
    useCollectionStore.setState({ collections, foldersByCollection: {} });
    useRequestStore.setState({ activeRequest: { tabId: 'a', collectionId: 'c2' } as any });
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    await act(async () => root.render(<TreeNew collections={collections} onCreated={() => {}} />));
    const caption = () => div.querySelector('[data-testid="tree-new-caption"]')?.textContent;
    expect(caption()).toBe('Orders');
    await act(async () => useRequestStore.setState({ activeRequest: { tabId: 'b' } as any }));
    expect(caption()).toBe('Orders');
    act(() => root.unmount()); div.remove();
  });
});

describe('Collection Runner', () => {
  let div: HTMLDivElement;
  let root: Root;
  const open = async (id: string, props: Record<string, unknown> = {}) => {
    useAuthStore.setState({ activeWorkspace: { _id: 'w-run', name: 'W', myRole: 'owner' } as any, user: { id: 'u' } as any });
    useCollectionStore.setState({ collections: [{ _id: id, name: 'Orders' }] as any });
    div = document.body.appendChild(document.createElement('div'));
    root = createRoot(div);
    await act(async () => root.render(<CollectionRunnerModal collectionId={id} collectionName="Orders" onClose={() => {}} {...props} />));
  };
  const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
  const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
  const requests = [{ _id: 'a', name: 'A', method: 'GET', url: 'http://x.test/a', order: 0 }, { _id: 'b', name: 'B', method: 'GET', url: 'http://x.test/b', folderId: 'f1', order: 1 }];
  const serve = () => mocks.get.mockImplementation(async (url: string) => ({ data: url.endsWith('/folders') ? [{ _id: 'f1', collectionId: 'c', name: 'Checkout' }] : requests }));
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; mocks.get.mockReset(); });

  it('[UX-K2] says it is loading, then that loading failed, and Retry loads', async () => {
    mocks.get.mockImplementation(() => new Promise(() => {}));
    await open('run-k2');
    expect(document.body.textContent).toContain('Loading requests…');
    expect(document.body.textContent).not.toContain('No requests');
    act(() => root.unmount());
    mocks.get.mockImplementation(() => Promise.reject(new Error('down')));
    root = createRoot(div);
    await act(async () => root.render(<CollectionRunnerModal collectionId="run-k2" collectionName="Orders" onClose={() => {}} />));
    expect(document.body.textContent).toContain('Could not load the requests.');
    serve();
    await click(q('collection-runner-retry'));
    expect(document.querySelectorAll('[data-testid="collection-runner-row"]')).toHaveLength(2);
  });

  it('[UX-K3] selects all or none, and says how many', async () => {
    serve();
    await open('run-k3');
    expect(q('collection-runner-selected')?.textContent).toBe('2 of 2 selected');
    await click(q('collection-runner-select-none'));
    expect(q('collection-runner-selected')?.textContent).toBe('0 of 2 selected');
    expect((q('collection-runner-run-btn') as HTMLButtonElement).disabled).toBe(true);
    await click(q('collection-runner-select-all'));
    expect(q('collection-runner-selected')?.textContent).toBe('2 of 2 selected');
  });

  it('[UX-K4] Run folder lists only that folder, sub-folders included, and says the command line runs it all', async () => {
    mocks.get.mockImplementation(async (url: string) => ({ data: url.endsWith('/folders')
      ? [{ _id: 'f1', collectionId: 'c', name: 'Checkout' }, { _id: 'f2', collectionId: 'c', parentFolderId: 'f1', name: 'Deep' }]
      : [...requests, { _id: 'd', name: 'D', method: 'GET', url: 'http://x.test/d', folderId: 'f2', order: 2 }] }));
    await open('run-k4', { folder: { id: 'f1', name: 'Checkout' } });
    expect(document.querySelectorAll('[data-testid="collection-runner-row"]')).toHaveLength(2);
    expect(q('collection-runner-selected')?.textContent).toBe('2 of 2 selected');
    expect(document.body.textContent).toContain('Run folder “Checkout”');
    expect(q('runner-scope')?.textContent).toBe('In Orders · 2 requests, sub-folders included');
    await click(q('collection-runner-cli-btn'));
    expect(q('runner-cli-folder-note')?.textContent).toBe('The command runs the whole collection, not only this folder.');
  });

  it('[UX-K5] a row shows its address with the variables filled in, never a secret', async () => {
    useEnvironmentStore.setState({ globalEnvironment: { _id: 'g', variables: [{ key: 'base', currentValue: 'http://api.test', enabled: true }, { key: 'key', currentValue: 's3cret', type: 'secret', enabled: true }] } as any, environments: [], activeEnvironmentId: null, userProfileVariables: [] });
    mocks.get.mockImplementation(async (url: string) => ({ data: url.endsWith('/folders') ? [] : [{ _id: 'a', name: 'A', method: 'GET', url: '{{base}}/a?k={{key}}', order: 0 }] }));
    await open('run-k5');
    const row = q('collection-runner-row')!.textContent!;
    expect(row).toContain('http://api.test/a?k={{key}}');
    expect(row).not.toContain('s3cret');
    useEnvironmentStore.setState({ globalEnvironment: null as any });
  });
});

describe('Import', () => {
  let div: HTMLDivElement;
  let root: Root;
  const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  const click = (testId: string) => act(async () => { q(testId)!.click(); });
  const open = async (props: Record<string, unknown>, onClose = vi.fn()) => {
    useAuthStore.setState({ activeWorkspace: { _id: 'w-imp', name: 'W', myRole: 'owner' } as any, user: { id: 'u' } as any });
    useCollectionStore.setState({ collections: [], loadWorkspace: vi.fn(async () => {}) as any, createCollection: vi.fn(async () => ({ _id: 'new', name: 'Payments' })) as any });
    div = document.body.appendChild(document.createElement('div'));
    root = createRoot(div);
    await act(async () => root.render(<MemoryRouter><ImportModal onClose={onClose} {...props} /></MemoryRouter>));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    return onClose;
  };
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; mocks.post.mockReset(); });
  const file = (name: string, doc: unknown) => new File([JSON.stringify(doc)], name);

  // [UX-1230-11] The target ("Goes into") the tree shows for new items.
  const target = async (activeRequest: unknown = null) => {
    useRequestStore.setState({ activeRequest: activeRequest as any });
    const at = document.body.appendChild(document.createElement('div'));
    const r = createRoot(at);
    await act(async () => r.render(<TreeNew collections={useCollectionStore.getState().collections} onCreated={() => {}} />));
    const text = at.querySelector('[data-testid="tree-new-caption"]')?.textContent;
    act(() => r.unmount()); at.remove();
    return text;
  };
  const twoCollections = () => {
    useCollectionStore.setState({ collections: [{ _id: 'mine', name: 'My requests' }, { _id: 'new', name: 'Payments' }] as any, foldersByCollection: {}, openCollectionIds: new Set() });
    const row = document.createElement('div');
    row.setAttribute('data-node-id', 'mine');
    noteChosenPlace(row); // the user last chose "My requests"
  };

  it.each([
    ['a collection file', { initialFiles: [new File([JSON.stringify({ info: { name: 'Payments' }, item: [] })], 'c.json')] }],
    ['an OpenAPI file', { initialFiles: [new File([JSON.stringify({ openapi: '3.0.0', info: { title: 'Payments' }, paths: {} })], 'o.json')] }],
    ['a WSDL', { initialTab: 'wsdl' }],
  ])('[UX-1230-11] [UX-1230-28] importing %s opens the new collection and makes it the target; a new tab keeps it', async (_kind, props) => {
    mocks.post.mockResolvedValue({ data: { collectionId: 'new', name: 'Payments', requests: 0, folders: 0 } });
    await open(props);
    twoCollections();
    if ('initialTab' in props) await act(async () => {
      const box = q('import-wsdl-text') as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '<definitions/>');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('import-submit');
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(useCollectionStore.getState().openCollectionIds.has('new')).toBe(true);
    expect(await target()).toBe('Payments');
    expect(await target({ tabId: 't', name: 'New request' })).toBe('Payments');
  });

  it('[UX-J4] a failed file does not stop the others, and only the failed one is sent again', async () => {
    mocks.post.mockImplementation(async (_u: string, b: any) => {
      if (b.collection.name === 'Bad') throw { response: { data: { message: 'Not a collection.' } } };
      return { data: { requests: 1, folders: 0 } };
    });
    const onClose = await open({ initialFiles: [file('bad.json', { name: 'Bad', requests: [] }), file('good.json', { name: 'Good', requests: [] })] });
    await click('import-submit');
    expect(q('import-status-0')?.textContent).toBe('Not imported');
    expect(q('import-file-error-0')?.textContent).toBe('Not a collection.');
    expect(q('import-status-1')?.textContent).toBe('Imported');
    expect(q('import-summary')?.textContent).toContain('1 of 2 files imported.');
    expect(onClose).not.toHaveBeenCalled();
    mocks.post.mockClear();
    mocks.post.mockResolvedValue({ data: { requests: 1, folders: 0 } });
    expect(q('import-submit')?.textContent).toBe('Try again');
    await click('import-submit');
    expect(mocks.post.mock.calls.map((c) => c[1].collection.name)).toEqual(['Bad']);
    expect(onClose).toHaveBeenCalled();
  });

  it('[UX-J5] an OpenAPI import says how far it is, and what was left after an error', async () => {
    let release!: () => void;
    let n = 0;
    mocks.post.mockImplementation((url: string) => {
      if (!url.endsWith('/requests')) return Promise.resolve({ data: {} });
      if (++n === 1) return new Promise((res) => { release = () => res({ data: {} }); });
      return Promise.reject({ response: { data: { message: 'down' } } });
    });
    const spec = { openapi: '3.0.0', info: { title: 'Payments' }, paths: { '/a': { get: {} }, '/b': { get: {} } } };
    const onClose = await open({ initialFiles: [file('p.json', spec)] });
    await click('import-submit');
    expect(q('import-progress')?.textContent).toBe('Importing… 1 of 2');
    expect((q('import-close') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { release(); });
    expect(q('import-file-error-0')?.textContent).toBe('Stopped after 1 of 2 requests. “Payments” was created with what was imported.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('[UX-F-z] the success message leaves out folders when there are none', async () => {
    mocks.post.mockResolvedValue({ data: { requests: 2, folders: 0 } });
    mocks.addToast.mockClear();
    await open({ initialFiles: [file('p.json', { openapi: '3.0.0', info: { title: 'Payments' }, paths: { '/a': { get: {} }, '/b': { get: {} } } })] });
    await click('import-submit');
    expect(mocks.addToast).toHaveBeenCalledWith('success', 'Imported “Payments”: 2 requests');
    act(() => root.unmount()); document.body.innerHTML = '';
    await open({ initialFiles: [file('c.json', { name: 'C', requests: [] })] });
    await click('import-submit');
    expect(mocks.addToast).toHaveBeenCalledWith('success', 'Imported 2 request(s)');
  });

  it('[UX-J10] a queued file can be removed, a Postman environment is named so, and cURL and Raw HTTP keep their own text', async () => {
    await open({ initialFiles: [file('e.json', { _postman_variable_scope: 'environment', name: 'E', values: [] }), file('c.json', { name: 'C', requests: [] })] });
    expect(q('import-detected-format')?.textContent).toBe('Postman environment');
    await act(async () => { (document.querySelector('[aria-label="Remove e.json"]') as HTMLButtonElement).click(); });
    expect(document.querySelectorAll('[data-testid^="import-name-"]')).toHaveLength(1);
    expect(q('import-detected-format')?.textContent).toBe('Postman / reqSpace collection');
    await click('import-tab-curl');
    const box = q('import-curl-input') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'curl https://a.test');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('import-tab-raw');
    expect((q('import-raw-input') as HTMLTextAreaElement).value).toBe('');
  });

  it('[UX-1230-29] a WSDL picked in the File tab is named as one, and goes to the WSDL tab with the file', async () => {
    const wsdl = '<?xml version="1.0"?>\n<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" name="S"/>';
    await open({ initialFiles: [new File([wsdl], 'svc.wsdl')] });
    expect(q('import-error')?.textContent).toContain('“svc.wsdl” is a WSDL file.');
    await click('import-open-wsdl');
    expect(q('import-error')).toBeNull();
    expect(q('import-wsdl-file-name')?.textContent).toContain('svc.wsdl');
    expect((q('import-submit') as HTMLButtonElement).disabled).toBe(false);
  });

  it('[UX-J10] a failed import is said once, in the dialog', async () => {
    mocks.post.mockRejectedValue({ response: { data: { message: 'Not a collection.' } } });
    mocks.addToast.mockClear();
    await open({ initialFiles: [file('c.json', { name: 'C', requests: [] })] });
    await click('import-submit');
    expect(q('import-error')?.textContent).toBe('Not a collection.');
    expect(mocks.addToast).not.toHaveBeenCalled();
  });

  it('[UX-J6] a WSDL import has a name field, and a blocked URL names the extension and the desktop app', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await open({ initialTab: 'wsdl' });
    expect(q('import-wsdl-name')).not.toBeNull();
    const input = q('import-wsdl-input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'http://blocked.test/s?wsdl');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('import-submit');
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(q('import-error')?.textContent).toContain('or use the reqSpace extension or the desktop app.');
    await click('import-get-app');
    expect(useExtensionStore.getState().showDownloadModal).toBe(true);
    useExtensionStore.getState().setShowDownloadModal(false);
    spy.mockRestore();
  });
});

describe('Get app', () => {
  let div: HTMLDivElement;
  let root: Root;
  const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  const open = async (ua: string) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false } as Response);
    useExtensionStore.getState().setShowDownloadModal(true, true);
    div = document.body.appendChild(document.createElement('div'));
    root = createRoot(div);
    await act(async () => root.render(<ExtensionDownloadModal />));
  };
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; useExtensionStore.getState().setShowDownloadModal(false); vi.restoreAllMocks(); });

  it('[UX-N6] Chrome on a Mac gets the extension, then the Mac download first', async () => {
    await open('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141 Safari/537.36');
    expect(q('gx-lead')?.textContent).toBe('Browsers stop web pages from calling most other servers. The reqSpace extension, or the desktop app, sends the request for you.');
    expect(q('gx-extension')).not.toBeNull();
    expect(q('gx-desktop-mac')?.getAttribute('href')).toMatch(/reqSpace-Mac-arm64\.dmg$/);
    expect(q('gx-desktop-win')).toBeNull();
    await act(async () => { q('gx-other-toggle')!.click(); });
    expect(q('gx-desktop-win')?.getAttribute('href')).toMatch(/reqSpace-Setup\.exe$/);
    expect(q('gx-desktop-port')?.getAttribute('href')).toMatch(/reqSpace-Windows\.zip$/);
    expect(q('gx-dismiss')?.textContent).toBe('Close');
  });

  it('[UX-N6] Firefox gets the desktop app only; a phone gets a note', async () => {
    await open('Mozilla/5.0 (Windows NT 10.0; rv:143.0) Gecko/20100101 Firefox/143.0');
    expect(q('gx-browser-note')?.textContent).toBe('The extension works in Chrome and Edge. In this browser, use the desktop app.');
    expect(q('gx-extension')).toBeNull();
    expect(q('gx-desktop-win')).not.toBeNull();
    act(() => root.unmount()); document.body.innerHTML = '';
    await open('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1');
    expect(q('gx-phone-note')).not.toBeNull();
    expect(q('gx-desktop')).toBeNull();
    expect(q('gx-skill')).not.toBeNull();
  });
});

describe('Script host prompt', () => {
  it('[UX-F-w] says it may have read more, marks secrets and can show every name', async () => {
    const reads = [{ name: 'password', secret: true }, { name: 'a', secret: false }, { name: 'b', secret: false }, { name: 'c', secret: false }, { name: 'd', secret: false }];
    useScriptHostStore.setState({ questions: [{ host: 'h.test', url: 'https://h.test/', private: false, source: { phase: 'test', reads }, resolve: vi.fn() }] });
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    await act(async () => root.render(<ScriptHostPrompt />));
    const vars = () => document.querySelector('[data-testid="script-host-vars"]')!;
    expect(vars().textContent).toContain('It read at least');
    expect(vars().textContent).toContain('passwordsecret');
    expect([...vars().querySelectorAll('code')].map((c) => c.textContent)).toEqual(['password', 'a', 'b']);
    const more = document.querySelector('[data-testid="script-host-vars-more"]') as HTMLButtonElement;
    expect(more.textContent).toBe('and 2 more');
    await act(async () => { more.click(); });
    expect(vars().querySelectorAll('code')).toHaveLength(5);
    act(() => root.unmount());
    useScriptHostStore.setState({ questions: [] });
    document.body.innerHTML = '';
  });
});

describe('URL box on a phone', () => {
  it('[UX-F-x] keeps its height until the press that took the focus is over', async () => {
    const wide = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    const other = document.body.appendChild(document.createElement('button'));
    await act(async () => root.render(<VariableInput multilineOnFocus value="https://api.test/a-long-address" onChange={() => {}} />));
    const box = div.querySelector('textarea')!;
    await act(async () => { box.focus(); });
    expect(box.rows).toBe(2);
    await act(async () => { other.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); box.blur(); });
    expect(box.rows).toBe(2);
    await act(async () => { other.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); });
    expect(box.rows).toBe(1);
    // Keyboard: nothing is being pressed, so it collapses at once.
    await act(async () => { box.focus(); });
    await act(async () => { box.blur(); });
    expect(box.rows).toBe(1);
    act(() => root.unmount());
    wide.mockRestore();
    document.body.innerHTML = '';
  });
});

describe('[UX-A15] a page that swaps state', () => {
  it('moves the focus to the new heading, not on the first one', async () => {
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    await act(async () => root.render(<AuthShell title="Forgot your password?"><p>Form</p></AuthShell>));
    expect(document.activeElement).toBe(document.body);
    await act(async () => root.render(<AuthShell title="Check your inbox"><p>Sent</p></AuthShell>));
    expect(document.activeElement?.textContent).toBe('Check your inbox');
    act(() => root.unmount()); document.body.innerHTML = '';
  });
});

describe('[UX-F-gg] find and replace and the crash screen', () => {
  const mount = async (node: React.ReactNode) => {
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    await act(async () => root.render(node));
    return () => { act(() => root.unmount()); document.body.innerHTML = ''; };
  };
  const key = (el: Element, k: string) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });

  it('the arrow keys move through the radio group, and the button reads Replace all', async () => {
    useAuthStore.setState({ activeWorkspace: { _id: 'w-fr', name: 'W', myRole: 'owner' } as any, user: { id: 'u' } as any });
    useCollectionStore.setState({ collections: [{ _id: 'c-fr', name: 'C', workspaceId: 'w-fr' } as any] });
    useFindReplace.getState().open({ collectionId: 'c-fr', mode: 'text' });
    const done = await mount(<MemoryRouter><FindReplaceHost /></MemoryRouter>);
    const radios = () => [...document.querySelectorAll('[role="radiogroup"] [role="radio"]')] as HTMLButtonElement[];
    const checked = () => radios().findIndex((r) => r.getAttribute('aria-checked') === 'true');
    const from = checked();
    expect(radios().map((r) => r.tabIndex)).toEqual(radios().map((_, i) => (i === from ? 0 : -1)));
    await act(async () => { radios()[from].focus(); });
    await key(radios()[from], 'ArrowRight');
    expect(checked()).toBe((from + 1) % radios().length);
    expect(document.activeElement).toBe(radios()[checked()]);
    await key(radios()[checked()], 'ArrowLeft');
    expect(checked()).toBe(from);
    expect(document.querySelector('[data-testid="fr-replace-all"]')!.textContent).toBe('Replace all');
    useFindReplace.getState().close();
    done();
  });

  it('the crash screen announces itself and takes the focus', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Boom = (): never => { throw new Error('boom'); };
    const done = await mount(<ErrorBoundary><Boom /></ErrorBoundary>);
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('reqSpace hit a problem');
    expect(document.activeElement?.textContent).toBe('reqSpace hit a problem');
    done();
    quiet.mockRestore();
  });
});

describe('[UX-F-hh] the URL box after a press that was released outside the window', () => {
  it('collapses on a keyboard blur', async () => {
    const wide = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    await act(async () => root.render(<VariableInput multilineOnFocus value="https://api.test/a-long-address" onChange={() => {}} />));
    const box = div.querySelector('textarea')!;
    for (const release of [
      () => window.dispatchEvent(new Event('blur')),
      () => document.dispatchEvent(new Event('pointercancel', { bubbles: true })),
      () => document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 0 })),
    ]) {
      await act(async () => { box.focus(); });
      expect(box.rows).toBe(2);
      // Pressed inside the page, released outside it: no mouseup ever arrives.
      await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); release(); });
      await act(async () => { box.blur(); });
      expect(box.rows).toBe(1);
    }
    act(() => root.unmount()); wide.mockRestore(); document.body.innerHTML = '';
  });
});

// UX-1230-6: History filled the variables in, so reopening an entry showed the secret, one Save away from a shared collection.
describe('a request reopened from History', () => {
  const token = { type: 'bearer', bearer: { token: '{{token}}' } };
  it('gets its {{variables}} back in the auth and the headers', () => {
    const typed = typedCredentials(token, [{ key: 'X-Trace', value: '{{trace}}', enabled: true }, { key: 'X-Mixed', value: 'literal-{{trace}}', enabled: true }]);
    const req = requestFromHistory({ requestSnapshot: { method: 'GET', url: 'http://x.test', headers: { Authorization: 'Bearer S3CRET', 'X-Trace': 'T1', 'X-Plain': 'p' }, ...typed } });
    expect(req.auth).toEqual(token);
    expect(req.headers.map((h: any) => [h.key, h.value])).toEqual([['X-Trace', '{{trace}}'], ['X-Plain', 'p']]);
    expect(JSON.stringify(req)).not.toContain('S3CRET');
  });
  it('never stores a credential typed as text a second time', () => {
    expect(typedCredentials({ type: 'bearer', bearer: { token: 'literal' } }, [{ key: 'Cookie', value: 'sid=abc; t={{t}}', enabled: true }])).toEqual({});
    expect(typedCredentials({ type: 'basic', basic: { username: 'dana', password: '{{pw}}' } }, []).rawAuth).toEqual({ type: 'basic', basic: { username: 'dana', password: '{{pw}}' } });
  });
  it('puts {{name}} back in an older entry that holds the value of a secret variable', () => {
    useEnvironmentStore.setState({ activeEnvironmentId: 'e1', environments: [{ _id: 'e1', name: 'E', variables: [{ key: 'token', initialValue: 'S3CRET-LONG', currentValue: '', isSecret: true, enabled: true }] }] as any });
    const req = requestFromHistory({ requestSnapshot: { method: 'GET', url: 'http://x.test', headers: { Authorization: 'Bearer S3CRET-LONG' } } });
    expect(req.headers[0].value).toBe('Bearer {{token}}');
    useEnvironmentStore.setState({ activeEnvironmentId: null, environments: [] });
  });
  it('[UX-1230-32] typing in the empty last row adds a variable in place', () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const tab = { tabId: 'pv2', tabType: 'environment', environmentId: 'profile-variables', name: 'Personal', isDirty: false, params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } } as any;
    useRequestStore.setState({ activeRequest: tab, activeTabId: 'pv2', tabs: [tab] });
    useEnvironmentStore.setState({ userProfileVariables: [] });
    const box = document.createElement('div');
    document.body.appendChild(box);
    const root = createRoot(box);
    act(() => root.render(<ProfileVariablesEditor />));
    expect(useRequestStore.getState().activeRequest!.isDirty).toBe(false);
    const value = box.querySelector<HTMLInputElement>('[data-testid="env-var-new-value"]')!;
    act(() => {
      value.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(value, 'x');
      value.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(box.querySelector('input[aria-label="Value"]')).toBe(value);
    expect(document.activeElement).toBe(value);
    expect(box.querySelector<HTMLInputElement>('[data-testid="env-var-new-value"]')!.value).toBe('');
    act(() => root.unmount());
    box.remove();
  });
});

// UX-1230-4: for a viewer the server blanks a secret; an environment with the blank one was offered as the fix, and Send then got a 401.
it('[UX-1230-4] an environment whose secret is hidden from this person is not offered as the value', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const hidden = { key: 'token', type: 'secret', isSecret: true, initialValue: '', currentValue: '', enabled: true };
  useEnvironmentStore.setState({ activeEnvironmentId: null, environments: [{ _id: 'e1', name: 'Local', variables: [hidden] }] as any });
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  act(() => root.render(<MissingVariablesModal missing={[{ name: 'token', usedIn: ['Request'] }] as any} collectionId="c1" onCreated={() => {}} onRunAnyway={() => {}} onCancel={() => {}} />));
  expect(document.body.querySelector('[data-testid="missing-var-best"]')).toBeNull();
  expect(document.body.querySelector('[data-testid="missing-var-secret-note"]')!.textContent).toContain('its value is hidden from you');
  act(() => root.unmount()); box.remove();
  useEnvironmentStore.setState({ environments: [] });
});

describe('[UX-1230-SEND] the response of a Send', () => {
  let box: HTMLDivElement;
  let root: Root;
  const $ = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
  const render = async (node: any) => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root.render(<ContextMenuProvider>{node}</ContextMenuProvider>); });
  };
  const response = (r: any) => ({ status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1, size: 0, ...r });
  const show = (r: any) => render(<ResponseViewer snapshot={{ id: 's', response: response(r) }} />);
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; useScriptHostStore.setState({ blocked: {} }); });

  it('[21] every CORS block has a button that opens the install dialog, also after it was dismissed', async () => {
    sessionStorage.clear();
    useExtensionStore.getState().offerDownload();
    useExtensionStore.getState().setShowDownloadModal(false);
    const body = describeNetworkError('http://api.test/x', true);
    expect(body).toContain('The browser blocked the response, not the server.');
    await show({ status: 0, statusText: 'Could not send', body });
    await click($('network-error-get-extension')!);
    expect(useExtensionStore.getState().showDownloadModal).toBe(true);
    useExtensionStore.getState().setShowDownloadModal(false);
  });

  it('[22] a canceled request is neutral and has no "0"', async () => {
    await show({ status: 0, statusText: 'Canceled', body: 'You canceled the request.' });
    expect($('response-status')!.textContent).toBe('Canceled');
    expect($('response-status')!.className).not.toContain('danger');
  });

  it('[31] a failed test is counted in words on the tab and in the panel', async () => {
    await show({ body: 'x', size: 1, testResults: [{ name: 't', passed: false, error: 'no' }] });
    expect($('response-tab-test_results')!.textContent).toBe('Test results (Failed 1 of 1)');
    await click($('response-tab-test_results')!);
    expect($('test-results-summary')!.textContent).toBe('Failed 1 of 1');
  });

  it('[31] a blocked script call does not also say there are no test results', async () => {
    useRequestStore.setState({ activeTabId: 'b', activeRequest: { tabId: 'b', url: 'http://x.test', method: 'GET' } as any, activeResponse: response({ body: 'x' }) as any, sendingTabs: {} });
    useScriptHostStore.setState({ blocked: { b: [{ host: 'h.test', phase: 'test' }] } as any });
    await render(<ResponseViewer />);
    await click($('response-tab-test_results')!);
    expect(box.textContent).not.toContain('No test results available');
    expect(box.textContent).toContain('A script call was blocked');
    useRequestStore.setState({ activeTabId: null, activeRequest: null, activeResponse: null });
  });

  it('[41] an empty body says "No body"', async () => {
    await show({ status: 204, statusText: 'No Content' });
    expect($('response-no-body')!.textContent).toBe('No body');
  });

  describe('URL bar', () => {
    const open = async (url: string, extra: any = {}) => {
      const req = { tabId: 'u', name: 'R', method: 'GET', url, params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, tabType: 'request', isDirty: false, ...extra } as any;
      useRequestStore.setState({ tabs: [req], activeTabId: 'u', activeRequest: req, activeResponse: null, responsesByTab: {}, sendingTabs: {} });
      await render(<MemoryRouter><UrlBar /></MemoryRouter>);
    };
    afterEach(() => { useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null }); useCollectionStore.setState({ collections: [] }); mocks.put.mockReset(); mocks.addToast.mockReset(); });

    it('[22] an empty URL says so by the field and shows no response', async () => {
      await open('');
      await click($('request-send-btn')!);
      await vi.waitFor(() => expect($('url-warning')?.textContent).toContain('Enter a request URL.'), { timeout: 5000 });
      expect(useRequestStore.getState().responsesByTab.u).toBeUndefined();
    });

    it('[23] a save that cannot reach the server says so and keeps the edits', async () => {
      useAuthStore.setState({ activeWorkspace: { _id: 'w', name: 'w', myRole: 'owner' } as any, user: { id: 'me' } as any });
      useCollectionStore.setState({ collections: [{ _id: 'c', name: 'C', myRole: 'owner' }] as any });
      const { db } = await import('../../db');
      vi.spyOn(db.requests, 'update').mockResolvedValue(1 as any); // no IndexedDB in jsdom
      mocks.put.mockRejectedValue({ isAxiosError: true, message: 'Request failed with status code 502', response: { status: 502, data: '' } });
      await open('http://x.test/edited', { _id: 'r1', collectionId: 'c', isDirty: true });
      await click($('request-save-btn')!);
      await vi.waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith('error', "Not saved: can't reach the server. Your edits are kept."), { timeout: 5000 });
      expect(useRequestStore.getState().activeRequest).toMatchObject({ isDirty: true, url: 'http://x.test/edited' });
    });
  });
});

describe('[UX-1230-35] the History list', () => {
  const entry = (_id: string, url: string) => ({ _id, createdAt: new Date().toISOString(), requestSnapshot: { method: 'GET', url }, responseSnapshot: { status: 200 } });
  const rows = [entry('h3', 'http://a.test/x'), entry('h2', 'http://a.test/x'), entry('h1', 'http://b.test/y')];

  it('groups repeated sends under a count, and a click on an open entry goes to its tab', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.get.mockImplementation(async (url: string) => ({ data: url.startsWith('/history/') ? rows.find((r) => url.endsWith(r._id)) : { items: rows, total: rows.length } }));
    useAuthStore.setState({ activeWorkspace: { _id: 'w1', name: 'W' } as any });
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
    const box = document.createElement('div'); document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(<HistorySidebar />));
    const items = () => box.querySelectorAll<HTMLElement>('[data-testid="history-item"]');
    expect(items()).toHaveLength(2);
    expect(items()[0].querySelector('[title="http://a.test/x"]')).not.toBeNull();
    const toggle = box.querySelector<HTMLElement>('[data-testid="history-group-toggle"]')!;
    expect(toggle.textContent).toBe('×2');
    await act(async () => toggle.click());
    expect(items()).toHaveLength(3);
    expect(useRequestStore.getState().tabs).toHaveLength(0); // expanding opens nothing

    await act(async () => items()[0].click());
    const first = useRequestStore.getState().activeTabId;
    await act(async () => items()[2].click());
    await act(async () => items()[0].click());
    expect(useRequestStore.getState().tabs).toHaveLength(2);
    expect(useRequestStore.getState().activeTabId).toBe(first);
    // Edited, it is no longer that entry: the click opens the entry again and keeps the edit.
    await act(async () => useRequestStore.getState().updateActiveRequest({ url: 'http://a.test/edited' }));
    await act(async () => items()[0].click());
    expect(useRequestStore.getState().tabs.map((t) => t.url)).toEqual(['http://a.test/edited', 'http://b.test/y', 'http://a.test/x']);

    act(() => root.unmount()); box.remove();
    mocks.get.mockReset();
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
    useAuthStore.setState({ activeWorkspace: null });
  });
});

describe('[UX-1230-30] collection and folder menus', () => {
  it('have one "Find and replace…" item; the dialog it opens has both modes', async () => {
    const items = findReplaceItems('c1', null);
    expect(items.map((i) => i.label)).toEqual(['Find and replace…']);
    useCollectionStore.setState({ collections: [{ _id: 'c1', name: 'Orders' }] as any });
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    await act(async () => root.render(<MemoryRouter><FindReplaceHost /></MemoryRouter>));
    await act(async () => items[0].onClick());
    await act(async () => { (document.querySelector('[data-testid="fr-tab-bulk"]') as HTMLElement).click(); });
    expect(document.querySelector('[data-testid="bulk-pick-headers"]')).not.toBeNull();
    act(() => { useFindReplace.getState().close(); }); act(() => root.unmount()); div.remove();
  });
});

describe('[TEST-FROM-RESPONSE] adding a test from the response', () => {
  let box: HTMLDivElement;
  let root: Root;
  const $ = (id: string) => document.body.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  const click = async (id: string) => { await act(async () => { $(id)!.click(); }); };
  const script = () => useRequestStore.getState().activeRequest!.testScript ?? '';
  const show = async (body: string, testScript = '', more: any = {}) => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const tab: any = { tabId: 't', tabType: 'request', url: 'http://x.test', method: 'GET', testScript, ...more };
    const response = { status: 200, statusText: 'OK', headers: {}, body, responseTime: 1, size: body.length };
    useRequestStore.setState({ tabs: [tab], activeTabId: 't', activeRequest: tab, activeResponse: response as any, sendingTabs: {} });
    mocks.addToast.mockClear();
    box = document.body.appendChild(document.createElement('div'));
    root = createRoot(box);
    await act(async () => { root.render(<ContextMenuProvider><ResponseViewer /></ContextMenuProvider>); });
  };
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null, activeResponse: null }); });

  it('empty Test results: one click adds the status and structure tests, after the script, and says so', async () => {
    await show('{"id":1}', '// mine');
    await click('response-tab-test_results');
    expect($('tests-empty')!.textContent).toContain('No results yet');
    expect($('tests-empty')!.textContent).toContain('Send the request to run your tests.');
    await click('empty-add-schema');
    expect(script()).toMatch(/^\/\/ mine\n\npm\.test\("Status code is 200"[\s\S]*\n\npm\.test\("Response structure"[\s\S]*\n$/);
    expect(mocks.addToast.mock.calls[0].slice(0, 4)).toMatchObject(['success', 'Status code is 200 and Response structure. They run on the next Send. Save keeps them.', { label: 'Show in Tests' }, '2 tests added']);
    // Already there: both greyed out.
    expect([$('empty-add-schema')!.disabled, $('empty-add-status')!.disabled]).toEqual([true, true]);
  });

  it('not JSON: the status only, and a viewer is told the test is not saved', async () => {
    useAuthStore.setState({ user: { _id: 'u' } as any, activeWorkspace: { _id: 'w', role: 'viewer', members: [] } as any });
    await show('OK', '', { _id: 'r', collectionId: 'c' });
    await click('response-tab-test_results');
    expect($('tests-empty')!.textContent).toContain('No tests yet');
    expect($('empty-add-schema')).toBeNull();
    await click('empty-add-status');
    expect(script()).toContain('pm.response.to.have.status(200);');
    const call = mocks.addToast.mock.calls[0];
    useAuthStore.setState({ user: null, activeWorkspace: null });
    expect([call[0], call[3]]).toEqual(['info', 'Test added in this tab only']);
  });

  it('the status is a button with the status tests and the structure, which Replace and Undo take turns on', async () => {
    const old = 'pm.test("Response structure", function () {\n    const schema = { "type": "array" };\n    pm.response.to.have.jsonSchema(schema);\n});\n';
    await show('{"id":1}', old);
    expect($('response-status')!.tagName).toBe('BUTTON');
    await click('response-status');
    const items = [...document.body.querySelectorAll('[data-testid^="add-test-"]')].map((e) => e.getAttribute('data-testid')).filter((id) => id !== 'add-test-btn');
    expect(items).toEqual(['add-test-status', 'add-test-success', 'add-test-schema']);
    expect($('add-test-schema')!.textContent).toContain('Replace the structure test');
    expect($('add-test-schema')!.title).toBe('The test in Tests is replaced, with any change you made in it. Undo is offered.');
    expect($('value-menu-head')!.textContent).toBe('Click a value in the body to test that value.');
    await click('add-test-schema');
    expect(script()).toContain('"required": ["id"]');
    const [, , action, title] = mocks.addToast.mock.calls[0];
    expect([title, action.label]).toEqual(['Structure test replaced', 'Undo']);
    await act(async () => { action.run(); });
    expect(script()).toBe(old);
  });
});

describe('[INVITE-NOMAIL] invite messages', () => {
  const writeText = vi.fn();
  const last = () => mocks.addToast.mock.calls.at(-1)!;
  const run = async () => { await act(async () => { last()[2].run(); }); };
  const invite = () => inviteSentToast('lee@vendor.test', 'editor', undefined, { emailSent: false }, 'w1');
  beforeEach(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } }); });
  afterEach(() => { mocks.addToast.mockReset(); mocks.post.mockReset(); writeText.mockReset(); });

  it('an email that went out keeps the old words', () => {
    inviteSentToast('lee@vendor.test', 'editor', undefined, { emailSent: true }, 'w1');
    expect(last()).toEqual(['success', 'They join when they accept.', undefined, 'Invitation sent to lee@vendor.test']);
  });

  it('no email: says so, and makes a one-time link with the role of the invite only on click', async () => {
    invite();
    expect(last()[1]).toBe('No email was sent. Send them an invite link yourself.');
    expect(last()[3]).toBe('Invite saved for lee@vendor.test');
    expect(last()[2].label).toBe('Copy invite link');
    expect(mocks.post).not.toHaveBeenCalled();
    mocks.post.mockResolvedValue({ data: { token: 'tok123' } });
    await run();
    expect(mocks.post).toHaveBeenCalledWith('/workspaces/w1/invite-links', { role: 'editor', singleUse: true, expiresIn: '1d' });
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/invite/tok123`);
    expect(last()[3]).toBe('Invite link copied');
  });

  it('[INVITE-MAIL] an email that could not be sent says so, for a new invite and for a changed role', () => {
    for (const was of [undefined, 'viewer']) {
      inviteSentToast('lee@vendor.test', 'editor', was, { emailSent: false, emailFailed: true }, 'w1');
      expect(last().slice(0, 2)).toEqual(['warning', 'The email could not be sent. Send them an invite link yourself.']);
      expect(last()[2].label).toBe('Copy invite link');
      expect(last()[3]).toBe('Invite saved for lee@vendor.test');
    }
  });

  it('says when the link could not be created', async () => {
    mocks.post.mockRejectedValue(new Error('x'));
    invite();
    await run();
    expect(last().slice(0, 2)).toEqual(['error', 'Could not create the invite link.']);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('shows the link to copy by hand when the clipboard refuses', async () => {
    mocks.post.mockResolvedValue({ data: { token: 'tok123' } });
    writeText.mockRejectedValue(new Error('denied'));
    invite();
    await run();
    expect(last()[0]).toBe('error');
    expect(last()[1]).toBe(`Copy it yourself: ${window.location.origin}/invite/tok123`);
    expect(last()[3]).toBe('Could not copy the invite link');
    expect(last()[5]).toBe(true); // stays until closed: the link is shown only here
  });
});
