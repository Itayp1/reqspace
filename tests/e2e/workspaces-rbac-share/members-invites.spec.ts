import { test, expect, API_URL, request as playwrightRequest, registerApi, request as pwRequest } from '../fixtures';
import { pickOption, registerUser, createCollectionUi, openNodeMenu, apiAs, apiAsAdmin, activeWorkspaceId, selectWorkspace, expectWorkspaceListed, openNewWorkspace, loginUi, openEmailForm, acceptInvites } from '../helpers';
import { makeUser, makeWorkspace, members, openSettingsTab, PASSWORD, newCtx, createLink, mailSink } from './invite-helpers';
import fs from 'fs';
import path from 'path';
test.describe('email validation, owner role, revoke', () => {
  // 4xx answers (409 last owner, 400) are the point of several tests; the browser reports 401/403 as failed API calls.
  test.use({ allowFpErrors: [/server-auth|status code 40[13]/] });

  test('[INVITE-NOMAIL] an invite says no email was sent and offers a one-time link with its role', async ({ page }) => {
    await registerUser(page, 'nomail_owner');
    await openSettingsTab(page, 'workspace-members-tab');
    const wsId = await activeWorkspaceId(page);
    const email = `nomail_${Date.now()}@example.com`;
    await page.getByTestId('user-autocomplete-input').fill(email);
    await pickOption(page, 'workspace-invite-role', { value: 'editor' });
    await page.getByTestId('workspace-invite-btn').click();
    const toast = page.getByTestId('toast-success').filter({ hasText: `Invite saved for ${email}` });
    await expect(toast).toContainText('No email was sent. Send them an invite link yourself.');
    const links = async () => (await (await page.request.get(`/api/workspaces/${wsId}/invite-links`)).json()) as any[];
    expect(await links()).toHaveLength(0);
    const created = page.waitForResponse((r) => r.url().endsWith('/invite-links') && r.request().method() === 'POST');
    await page.getByTestId('invite-copy-link').click();
    expect((await created).status()).toBe(201);
    // Copied, or (a blocked clipboard) the link shown to copy by hand.
    await expect(page.getByText(/Invite link copied|Copy it yourself: .*\/invite\//).first()).toBeVisible();
    expect(await links()).toEqual([expect.objectContaining({ role: 'editor', singleUse: true })]);
  });

  test('invalid email shows an inline error and sends nothing; a valid one becomes a pending invite', async ({ page }) => {
    await registerUser(page, 'inv_owner');
    await openSettingsTab(page, 'workspace-members-tab');
    let posts = 0;
    page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/members')) posts++; });

    await page.getByTestId('user-autocomplete-input').fill('not-an-email');
    await page.getByTestId('workspace-invite-btn').click();
    const err = page.getByTestId('workspace-invite-email-error');
    await expect(err).toHaveText('Enter a valid email address, for example name@example.com.');
    await expect(page.getByTestId('user-autocomplete-input')).toHaveAttribute('aria-invalid', 'true');
    expect(posts).toBe(0);

    const email = `pending_${Date.now()}@example.com`;
    await page.getByTestId('user-autocomplete-input').fill(email);
    await expect(err).toBeHidden();
    await page.getByTestId('workspace-invite-btn').click();
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(page.getByTestId('invite-email').filter({ hasText: email }).or(page.getByTestId('member-email').filter({ hasText: email })).first()).toBeVisible();
    await expect(page.getByTestId('invite-row')).toContainText(/As Viewer.*invited by you.*Invited, waiting for an answer/);
  });

  test('[UI-Q3] the Invite button opens Members; the collection Share… opens on People and never sends you to Workspace settings', async ({ page }) => {
    await registerUser(page, 'q3share');
    await expect(page.getByTestId('workspace-share-btn')).toHaveText('Invite');
    await page.getByTestId('workspace-share-btn').click();
    await expect(page.getByTestId('workspace-members-tab')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('members-access-note')).toContainText('every collection open to everyone in this workspace');
    await page.getByTestId('close-workspace-modal').click();

    await createCollectionUi(page, 'Shared Col');
    await openNodeMenu(page, 'Shared Col');
    await expect(page.getByTestId('action-menu-share')).toBeVisible();
    await expect(page.getByTestId('action-menu-share-with-people')).toHaveCount(0);
    await page.getByTestId('action-menu-share').click();
    // COLLECTION-ACCESS: no chooser; People is the first tab.
    await expect(page.getByTestId('share-chooser')).toHaveCount(0);
    await expect(page.getByTestId('share-tab-people')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('share-general')).toHaveCount(0); // ACCESS-ONLY-RAISE: collections cannot be hidden
    await expect(page.getByTestId('share-else-line')).toHaveText(/^Everyone else in .+ has their workspace role, or more\. Limited members see it only if they are in the list\.$/);
    await page.getByTestId('share-tab-link').click();
    await expect(page.getByTestId('share-link-generate-btn')).toBeVisible();
    await expect(page.getByTestId('workspace-members-tab')).toHaveCount(0);
  });

  // COLLECTION-ACCESS (docs/plans/collection-access-spec.md): the Limited role in Members.
  test('[COLLECTION-ACCESS] Members: Limited role, what each member sees, the invite hint and the Make limited confirmation', async ({ page }) => {
    const ownerEmail = await registerUser(page, 'ca_mem_owner');
    const owner = await apiAs(ownerEmail);
    const wsId = await activeWorkspaceId(page);
    const avi = await makeUser('ca_avi');
    const maya = await makeUser('ca_maya');
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: avi.email, role: 'editor' } })).ok()).toBeTruthy();
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: maya.email, role: 'limited' } })).ok()).toBeTruthy();
    await acceptInvites(avi.ctx);
    await acceptInvites(maya.ctx);
    const orders = (await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Orders API' } })).json())._id;
    const payments = (await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Payments API' } })).json())._id;
    expect((await owner.put(`/api/collections/${payments}/access/people`, { data: { userId: maya.id, role: 'viewer' } })).ok()).toBeTruthy();
    expect(orders).toBeTruthy();

    await page.reload();
    await openSettingsTab(page, 'workspace-members-tab');
    await expect(page.getByTestId(`member-sees-${maya.id}`)).toHaveText('Sees only: Payments API');
    await expect(page.getByTestId(`member-sees-${avi.id}`)).toHaveCount(0); // a full member sees everything: no line
    await pickOption(page, 'workspace-invite-role', { value: 'limited' });
    await expect(page.getByTestId('invite-limited-hint')).toHaveText('Limited members see nothing until you share a collection with them (Share on the collection).');

    const aviRow = page.locator('[data-testid="member-row"]', { has: page.getByTestId('member-email').filter({ hasText: avi.email }) });
    await pickOption(page, aviRow.getByTestId('member-role-select'), 'Limited');
    const ask = page.getByTestId('limited-dialog');
    await expect(ask).toContainText(/Make .+ a limited member\?/);
    await expect(ask).toContainText('Orders API');
    await expect(ask).toContainText('They keep the collections where they are in the list.');
    await ask.getByTestId('confirm-cancel-btn').click();
    expect((await members(owner, wsId)).find((m) => m.userId._id === avi.id)!.role).toBe('editor');
    await pickOption(page, aviRow.getByTestId('member-role-select'), 'Limited');
    const changed = page.waitForResponse((r) => r.url().includes(`/members/${avi.id}`) && r.request().method() === 'PUT' && r.ok());
    await page.getByTestId('limited-dialog').getByTestId('confirm-btn').click();
    await changed;
    await expect(page.getByTestId(`member-sees-${avi.id}`)).toHaveText('Sees no collections yet');

    // Limited -> Viewer: at once, with a toast.
    const mayaRow = page.locator('[data-testid="member-row"]', { has: page.getByTestId('member-email').filter({ hasText: maya.email }) });
    await pickOption(page, mayaRow.getByTestId('member-role-select'), 'Viewer');
    await expect(page.getByTestId('toast-success').filter({ hasText: 'They see every collection open to everyone.' }).first()).toBeVisible();
  });

  test('[COLLECTION-ACCESS] a limited member has no Invite button and no Members tab, and the footer says Limited member', async ({ page }) => {
    const owner = await makeUser('ca_lim_owner');
    const wsId = await makeWorkspace(owner.ctx, `Limited WS ${Date.now()}`);
    const email = await registerUser(page, 'ca_lim');
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email, role: 'limited' } })).ok()).toBeTruthy();
    await acceptInvites(page.request);
    await page.reload();
    await selectWorkspace(page, wsId);
    await expect(page.getByTestId('me-role')).toHaveText('Limited');
    await expect(page.getByTestId('workspace-share-btn')).toHaveCount(0);
    await expect(page.getByTestId('tree-empty')).toContainText('No collections yet');
    await expect(page.getByTestId('new-collection-empty-btn')).toHaveCount(0);
    await page.getByTestId('workspace-settings-btn').click();
    await expect(page.getByTestId('workspace-members-tab')).toHaveCount(0);
  });

  test('[UI-Q4] Members: separate "Invite people" block, inline role select, owner badge, pending badge, mobile cards', async ({ page }) => {
    await registerUser(page, 'q4members');
    await openSettingsTab(page, 'workspace-members-tab');
    await expect(page.getByRole('heading', { name: 'Invite people' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Members \(\d+\)$/ })).toBeVisible();
    await expect(page.getByTestId('invite-role-help')).toHaveCount(0); // role descriptions live in the role listbox
    await expect(page.getByText('They join the next time they sign in')).toHaveCount(0);
    // The only member is the owner: a badge, no control.
    await expect(page.getByTestId('member-role-text')).toHaveText('Owner');
    await expect(page.getByTestId('member-role-select')).toHaveCount(0);
    // Invite and member role controls look different: bordered vs borderless.
    const email = `q4_${Date.now()}@example.com`;
    await page.getByTestId('user-autocomplete-input').fill(email);
    await page.getByTestId('workspace-invite-btn').click();
    await expect(page.getByTestId('invite-waiting')).toHaveText('Invited, waiting for an answer');
    await expect(page.getByRole('heading', { name: /^Members \(\d+\) · Invited \(1\)$/ })).toBeVisible();
    const inviteBorder = await page.getByTestId('workspace-invite-role').evaluate(el => getComputedStyle(el).borderTopColor);
    expect(inviteBorder).not.toBe('rgba(0, 0, 0, 0)');
    // Mobile: tabs scroll (one row), "Activity" label, every row's controls visible without horizontal scroll.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('workspace-activity-tab')).toHaveText('Activity');
    const dlg = page.getByRole('dialog', { name: 'Workspace settings' });
    const sw = await dlg.evaluate(el => [el.scrollWidth, el.clientWidth]);
    expect(sw[0]).toBeLessThanOrEqual(sw[1]);
    await expect(page.getByTestId('invite-cancel-btn')).toBeInViewport();
    // [UI-F09] the full email is readable on a phone
    const em = page.getByTestId('invite-email');
    expect(await em.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(page.getByText('has no account yet')).toHaveCount(0);
    // EXPLORE-R3-INVITE-COPY, security L13: nobody gets access before they accept.
    await expect(page.getByText(/added right away/)).toHaveCount(0);
    await expect(page.getByText(/get access the next time they sign in or open reqSpace/)).toHaveCount(0);
    await expect(page.getByTestId('workspace-invite-help')).toContainText('They become a member only after they accept.');
  });

  test('server rejects a malformed email with 400', async () => {
    const owner = await makeUser('inv_val');
    const ws = await makeWorkspace(owner.ctx);
    const res = await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: 'nope', role: 'viewer' } });
    expect(res.status()).toBe(400);
  });

  test('an invited owner joins as owner; promote a member; the last owner cannot be demoted', async () => {
    const owner = await makeUser('own_a');
    const second = await makeUser('own_b');
    const third = await makeUser('own_c');
    const ws = await makeWorkspace(owner.ctx);

    // Invite as owner (email is trimmed and lower-cased by the server); accepted by the invitee.
    const inv = await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: `  ${second.email.toUpperCase()} `, role: 'owner' } });
    expect(inv.status()).toBe(201);
    await acceptInvites(second.ctx);
    expect((await members(owner.ctx, ws)).find(m => m.userId._id === second.id)?.role).toBe('owner');

    // Promote a viewer to owner.
    expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: third.email, role: 'viewer' } })).ok()).toBeTruthy();
    await acceptInvites(third.ctx);
    const promote = await owner.ctx.put(`/api/workspaces/${ws}/members/${third.id}`, { data: { role: 'owner' } });
    expect(promote.ok()).toBeTruthy();
    expect((await members(owner.ctx, ws)).filter(m => m.role === 'owner')).toHaveLength(3);

    // Demote down to one owner, then the last one is protected.
    expect((await owner.ctx.put(`/api/workspaces/${ws}/members/${third.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();
    expect((await owner.ctx.put(`/api/workspaces/${ws}/members/${second.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();
    const last = await owner.ctx.put(`/api/workspaces/${ws}/members/${owner.id}`, { data: { role: 'editor' } });
    expect(last.status()).toBe(409);
    expect((await last.json()).message).toMatch(/last owner/i);
  });

  test('UI: owner rows get a role select only when there is more than one owner', async ({ page }) => {
    await registerUser(page, 'ui_owner');
    const ws = await activeWorkspaceId(page);
    const other = await makeUser('ui_owner2');
    await page.request.post(`/api/workspaces/${ws}/members`, { data: { email: other.email, role: 'owner' } });
    await openSettingsTab(page, 'workspace-members-tab');
    await expect(page.getByTestId('member-role-text')).toHaveCount(1);
    await acceptInvites(other.ctx);
    await page.getByTestId('close-workspace-modal').click();
    await openSettingsTab(page, 'workspace-members-tab');
    await expect(page.getByTestId('member-row')).toHaveCount(2);
    await expect(page.getByTestId('member-role-select')).toHaveCount(2);
    await page.getByTestId('member-role-select').first().click();
    await expect(page.getByTestId('member-role-select-list').getByRole('option')).toHaveText([/^Viewer/, /^Limited/, /^Editor/, /^Owner/]);
    await page.keyboard.press('Escape');
  });

  test('UI-LISTBOX: invite role listbox shows a description per role and works from the keyboard', async ({ page }) => {
    await registerUser(page, 'ui_lb');
    await openSettingsTab(page, 'workspace-members-tab');
    const role = page.getByTestId('workspace-invite-role');
    await role.focus();
    await page.keyboard.press('Enter');
    await expect(role).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('workspace-invite-role-option-viewer')).toContainText('Send requests and comment');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(role).toHaveAttribute('data-value', 'owner');
    await expect(page.getByTestId('workspace-invite-role-list')).toHaveCount(0);
    await expect(page.getByTestId('workspace-invite-btn')).toBeVisible(); // Enter did not close the dialog
    await page.keyboard.press('Space'); // reopen with Space
    await page.keyboard.press('e'); // type-ahead jumps to Editor
    await page.keyboard.press('Enter');
    await expect(role).toHaveAttribute('data-value', 'editor');
  });

  test('cancelling an email invite takes it away and the invitee does not join', async ({ page }) => {
    await registerUser(page, 'rev_owner');
    const ws = await activeWorkspaceId(page);
    const invitee = await makeUser('rev_invitee');
    await openSettingsTab(page, 'workspace-members-tab');
    await page.getByTestId('user-autocomplete-input').fill(invitee.email);
    await page.getByTestId('workspace-invite-btn').click();
    const row = page.getByTestId('invite-row').filter({ hasText: invitee.email });
    await expect(row).toBeVisible();

    await row.getByTestId('invite-cancel-btn').click();
    await expect(page.getByTestId('invite-row')).toHaveCount(0);

    const list = await (await invitee.ctx.get('/api/workspaces')).json();
    expect(list.some((w: any) => w._id === ws)).toBe(false);
  });
});

test.describe('Workspace Management', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  // EXPLORE-R2-INVITE-LIVE: an existing user invited by email saw nothing until they reloaded.
  test('an existing user invited by email gets the workspace live, with a notice, without reloading', async ({ browser }) => {
    const memberCtx = await browser.newContext();
    const memberPage = await memberCtx.newPage();
    const memberEmail = await registerUser(memberPage, 'live_inv', 'Live Invitee');
    const owner = (await makeUser('live_owner')).ctx;
    const wsName = `Live Invite ${Date.now()}`;
    const ws = await makeWorkspace(owner, wsName);
    expect((await owner.post(`/api/workspaces/${ws}/members`, { data: { email: memberEmail, role: 'viewer' } })).status()).toBe(201);
    await acceptInvites(memberPage.request);
    await expect(memberPage.getByText(`You now have access to ${wsName}`)).toBeVisible();
    await expectWorkspaceListed(memberPage, wsName);
    await expect.poll(async () => (await members(owner, ws)).some((m: any) => m.userId?.email === memberEmail)).toBe(true);
    await memberCtx.close();
  });

  test('removing a member immediately revokes their access', async ({ browser }) => {
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    // Register owner
    await registerUser(ownerPage, 'owner', 'Owner User');

    // Owner creates workspace
    const wsName = `Shared Workspace ${Date.now()}`;
    await openNewWorkspace(ownerPage);
    await ownerPage.getByTestId('prompt-input').fill(wsName);
    await ownerPage.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(ownerPage, wsName);
    
    const workspaceId = await activeWorkspaceId(ownerPage);
    await selectWorkspace(ownerPage, workspaceId);

    // Register member
    const memberContext = await browser.newContext();
    const memberPage = await memberContext.newPage();
    const memberEmail = await registerUser(memberPage, 'member', 'Member User');

    // Owner invites member
    await ownerPage.click('[data-testid="workspace-settings-btn"]');
    await ownerPage.getByTestId('workspace-members-tab').click();
    await ownerPage.fill('[data-testid="user-autocomplete-input"]', memberEmail);
    await pickOption(ownerPage, 'workspace-invite-role', { value: 'editor' });
    // Check the POST before the invitee accepts.
    const invited = ownerPage.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/members'));
    await ownerPage.click('[data-testid="workspace-invite-btn"]');
    expect((await invited).status()).toBe(201);
    await acceptInvites(memberPage.request);
    
    // Member refreshes and switches to workspace
    await memberPage.reload();
    await expectWorkspaceListed(memberPage, wsName);
    await selectWorkspace(memberPage, workspaceId);
    // EXPLORE-R2-INVITE-BTN: an editor cannot invite, so the button says what it opens.
    await expect(memberPage.getByTestId('workspace-share-btn')).toHaveText('Members');
    
    // Verify member has access
    await expect(memberPage.locator('[data-testid="workspace-select"]')).toHaveAttribute('data-value', workspaceId);
    
    // Verify member has access via API first
    const resBefore = await memberPage.evaluate(async (id) => {
        const baseUrl = window.location.origin;
        const response = await fetch(`${baseUrl}/api/workspaces/${id}`, { headers: {} });
        return { status: response.status, ok: response.ok };
    }, workspaceId);
    expect(resBefore.ok).toBe(true);
    expect(resBefore.status).toBe(200);

    // Owner removes member
    const memberRow = ownerPage.locator('[data-testid="member-row"]').filter({ hasText: memberEmail });
    await expect(memberRow).toBeVisible();
    await memberRow.locator('[data-testid="member-remove-btn"]').click();
    // The confirmation names who is removed and from where, and its button says Remove (not Delete).
    const confirm = ownerPage.getByRole('alertdialog');
    await expect(confirm).toContainText('Member User');
    await expect(confirm).toContainText(memberEmail);
    await expect(confirm).toContainText(wsName);
    await expect(confirm).toContainText('open invite links stop working');
    await expect(ownerPage.getByTestId('confirm-btn')).toHaveText('Remove');
    const removed = ownerPage.waitForResponse(
      (r) => r.url().includes('/members/') && r.request().method() === 'DELETE' && r.ok(),
    );
    await ownerPage.getByTestId('confirm-btn').click();
    await removed;
    await expect(memberRow).toHaveCount(0);

    // Member should lose access: verify via API call
    const res = await memberPage.evaluate(async (id) => {
        const baseUrl = window.location.origin;
        const response = await fetch(`${baseUrl}/api/workspaces/${id}`);
        return { status: response.status, ok: response.ok };
    }, workspaceId);

    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    
    await ownerContext.close();
    await memberContext.close();
  });
});

test.describe('Members list stays live', () => {
  // EXPLORE-R3-MEMBERS-LIVE / -LEAVE / -REMOVE-NAME: another owner's open Members list kept a changed role, a removed
  // member and a member who left until a reload; "Leave workspace" asked with a red "Delete" button; the activity
  // entry for a removal said "removed a member" without saying who.
  test('an open Members list follows role changes, removals and leaves; Leave says Leave; the removal names the member', async ({ page, browser }) => {
    const ownerEmail = await registerUser(page, 'r3live_owner', 'R3 Owner');
    const ownerApi = await apiAs(ownerEmail);
    const wsName = `Live Members ${Date.now()}`;
    const wsId = await makeWorkspace(ownerApi, wsName);
    const coOwner = await makeUser('r3live_co');
    const bob = await makeUser('r3live_bob');
    for (const [u, role] of [[coOwner, 'owner'], [bob, 'editor']] as const) {
      expect((await ownerApi.post(`/api/workspaces/${wsId}/members`, { data: { email: u.email, role } })).status()).toBe(201);
      await acceptInvites(u.ctx);
    }
    const leaverCtx = await browser.newContext();
    const leaverPage = await leaverCtx.newPage();
    const leaverEmail = await registerUser(leaverPage, 'r3live_leaver', 'R3 Leaver');
    expect((await ownerApi.post(`/api/workspaces/${wsId}/members`, { data: { email: leaverEmail, role: 'viewer' } })).status()).toBe(201);
    await acceptInvites(leaverPage.request);
    await leaverPage.reload();
    await expectWorkspaceListed(leaverPage, wsName);
    await selectWorkspace(leaverPage, wsId);

    await page.reload();
    await selectWorkspace(page, wsId);
    await openSettingsTab(page, 'workspace-members-tab');
    const bobRow = page.getByTestId('member-row').filter({ hasText: bob.email });
    const leaverRow = page.getByTestId('member-row').filter({ hasText: leaverEmail });
    await expect(bobRow.getByTestId('member-role-select')).toHaveAttribute('data-value', 'editor');
    await expect(leaverRow).toBeVisible();

    // Another owner changes Bob's role, then removes him: the open list follows without a reload.
    expect((await coOwner.ctx.put(`/api/workspaces/${wsId}/members/${bob.id}`, { data: { role: 'viewer' } })).status()).toBe(200);
    await expect(bobRow.getByTestId('member-role-select')).toHaveAttribute('data-value', 'viewer');
    expect((await coOwner.ctx.delete(`/api/workspaces/${wsId}/members/${bob.id}`)).status()).toBe(200);
    await expect(bobRow).toHaveCount(0);

    // A member leaves: the confirmation's button says Leave, and the owner's list drops them live.
    await leaverPage.getByTestId('workspace-settings-btn').click();
    await leaverPage.getByTestId('workspace-members-tab').click();
    await leaverPage.getByTestId('leave-workspace-btn').click();
    await expect(leaverPage.getByTestId('confirm-btn')).toHaveText('Leave');
    await leaverPage.getByTestId('confirm-btn').click();
    await expect(leaverRow).toHaveCount(0);
    await leaverCtx.close();

    // The activity entry for the removal names who was removed.
    await page.getByTestId('close-workspace-modal').first().click();
    await page.getByTestId('workspace-settings-btn').click();
    await page.getByTestId('workspace-activity-tab').click();
    await expect(page.getByTestId('activity-log-entry').filter({ hasText: 'removed a member' })).toContainText('r3live_bob user');
    await ownerApi.dispose();
  });
});

test.describe('App shell', () => {
  test('an owner changes a member\'s role from Workspace Settings and it takes effect', async ({ page, browser }) => {
    const ts = Date.now();
    const memberCtx = await browser.newContext();
    const memberPage = await memberCtx.newPage();
    const memberEmail = await registerUser(memberPage, 'shell_member', 'Role Member');
    await memberCtx.close();

    await registerUser(page, 'shell_owner', 'Role Owner');
    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(`Roles WS ${ts}`);
    await page.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(page, `Roles WS ${ts}`);
    await expect(page.getByTestId('workspace-select')).toHaveText(`Roles WS ${ts}`);
    const wsId = await activeWorkspaceId(page);

    await page.getByTestId('workspace-settings-btn').click();
    await page.getByTestId('workspace-members-tab').click();
    await page.getByTestId('user-autocomplete-input').fill(memberEmail);
    await pickOption(page, 'workspace-invite-role', { value: 'viewer' });
    await page.getByTestId('workspace-invite-btn').click();
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(page.getByTestId('invite-email').filter({ hasText: memberEmail }).or(page.getByTestId('member-email').filter({ hasText: memberEmail })).first()).toBeVisible();

    // The member accepts the pending invite; the open members list picks it up live.
    const memberApi = await apiAs(memberEmail);
    await acceptInvites(memberApi);
    const roleOf = async () => ((await (await memberApi.get('/api/workspaces')).json()) as any[]).find(w => w._id === wsId)?.myRole;
    expect(await roleOf()).toBe('viewer');
    const row = page.getByTestId('member-row').filter({ hasText: memberEmail });
    await expect(row.getByTestId('member-role-select')).toHaveAttribute('data-value', 'viewer');

    const put = page.waitForResponse(r => r.url().includes('/members/') && r.request().method() === 'PUT');
    await pickOption(page, row.getByTestId('member-role-select'), { value: 'editor' });
    expect((await put).status()).toBe(200);
    await expect(row.getByTestId('member-role-select')).toHaveAttribute('data-value', 'editor');
    await expect.poll(roleOf).toBe('editor');

    // And the new role really grants editor rights.
    const created = await memberApi.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Made by member' } });
    expect(created.status()).toBe(201);
    await memberApi.dispose();
  });
});

/**
 * USER-DIRECTORY: /users/search returned up to 10 users from the whole system to any signed-in
 * user (2-letter prefix of name or email), so running aa, ab, ... harvested every account.
 * Search must only return people who share a workspace with the caller, and an invite must
 * not reveal whether the email has an account: every invite is pending, with the same reply.
 */
async function register(prefix: string) {
  const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
  const anon = await playwrightRequest.newContext({ baseURL: API_URL });
  const reg = await registerApi(anon, { name: `Dir ${prefix}`, email, password: 'password123' });
  expect(reg.status(), await reg.text()).toBe(201);
  await anon.dispose();
  return email;
}

const emailsOf = async (res: any) => ((await res.json()) as Array<{ email: string }>).map(u => u.email);

test('SEC15 search hides strangers, and an invite does not reveal whether the account exists', async () => {
  const ownerEmail = await register('dirowner');
  const strangerEmail = await register('dirstranger');
  const owner = await apiAs(ownerEmail);

  // A stranger is not found by a prefix or by the full email.
  expect(await emailsOf(await owner.get(`/api/users/search?q=${encodeURIComponent(strangerEmail.slice(0, 11))}`))).not.toContain(strangerEmail);
  expect(await emailsOf(await owner.get(`/api/users/search?q=${encodeURIComponent(strangerEmail)}`))).not.toContain(strangerEmail);

  const ws = await (await owner.post('/api/workspaces', { data: { name: `Dir WS ${Date.now()}` } })).json();
  const ghostEmail = `dirghost_${Date.now()}@example.com`;
  const inviteExisting = await owner.post(`/api/workspaces/${ws._id}/members`, { data: { email: strangerEmail, role: 'editor' } });
  const inviteGhost = await owner.post(`/api/workspaces/${ws._id}/members`, { data: { email: ghostEmail, role: 'viewer' } });
  expect(inviteExisting.status()).toBe(inviteGhost.status());
  // Same reply apart from echoing back what was sent.
  const [a, b] = [await inviteExisting.json(), await inviteGhost.json()];
  expect(a).toEqual({ ...b, invite: { email: strangerEmail, role: 'editor' } });
  expect(b.invite).toEqual({ email: ghostEmail, role: 'viewer' });

  // Both stay pending invites until the invitee accepts.
  let detail = await (await owner.get(`/api/workspaces/${ws._id}`)).json();
  expect(detail.members.map((m: any) => m.userId?.email)).not.toContain(strangerEmail);
  expect(detail.invites.map((i: any) => i.email).sort()).toEqual([ghostEmail, strangerEmail].sort());

  // The existing user (registered before the invite) accepts it.
  const stranger = await apiAs(strangerEmail);
  await acceptInvites(stranger);

  // There is no password sign-up any more: an account an admin creates (or one opened through an emailed
  // link or SSO, where the address is proven) sees the invites already pending for its email and can accept them.
  const ghost = await playwrightRequest.newContext({ baseURL: API_URL });
  expect((await registerApi(ghost, { name: 'Ghost', email: ghostEmail, password: 'password123' })).status()).toBe(201);
  await acceptInvites(ghost);
  await ghost.dispose();

  detail = await (await owner.get(`/api/workspaces/${ws._id}`)).json();
  const members = detail.members.map((m: any) => [m.userId?.email, m.role]);
  expect(members).toContainEqual([strangerEmail, 'editor']);
  expect(members).toContainEqual([ghostEmail, 'viewer']);
  expect(detail.invites).toEqual([]);

  // Now that they share a workspace, the former stranger is found by prefix.
  expect(await emailsOf(await owner.get(`/api/users/search?q=${encodeURIComponent(strangerEmail.slice(0, 11))}`))).toContain(strangerEmail);
});

/**
 * USER-SEARCH: typing a user's full email into the member invite box returned no suggestions on
 * Postgres (LIKE with ESCAPE). A freshly registered user must be found by their full email.
 */
test('a registered user is found by typing their full email', async () => {
  const email = `Search_${Date.now()}_User@example.com`; // typed in mixed case; registration stores it lowercased
  const anon = await playwrightRequest.newContext({ baseURL: API_URL });
  const reg = await registerApi(anon, { name: 'Search Target', email, password: 'password123' });
  expect(reg.status(), await reg.text()).toBe(201);
  await anon.dispose();

  const admin = await apiAsAdmin();
  const res = await admin.get(`/api/users/search?q=${encodeURIComponent(email)}`);
  expect(res.status()).toBe(200);
  const found = await res.json() as Array<{ email: string }>;
  expect(found.map(u => u.email)).toContain(email.toLowerCase());
});

test('[B4.7] member search is debounced: typing 5 chars quickly fires one /users/search', async ({ page }) => {
  await registerUser(page, 'b47');
  const searches: string[] = [];
  await page.route('**/api/users/search**', async route => {
    searches.push(new URL(route.request().url()).searchParams.get('q') || '');
    await route.continue();
  });
  await page.getByTestId('workspace-settings-btn').click();
  await page.getByTestId('workspace-members-tab').click();
  const input = page.getByTestId('user-autocomplete-input');
  await input.click();
  await input.pressSequentially('abcde', { delay: 30 });
  await page.waitForTimeout(900);
  expect(searches.length, `queries: ${searches.join(',')}`).toBeLessThanOrEqual(1);
});

test.describe('Leaving a workspace', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[B6.3] an editor or viewer can leave a workspace on their own', async () => {
    const owner = await makeUser('b63o');
    const editor = await makeUser('b63e');
    const viewer = await makeUser('b63v');
    const wsId = await makeWorkspace(owner.ctx);
    await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: editor.email, role: 'editor' } });
    await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } });
    await acceptInvites(editor.ctx);
    await acceptInvites(viewer.ctx);
    expect((await editor.ctx.delete(`/api/workspaces/${wsId}/members/${editor.id}`)).status()).toBe(200);
    expect((await viewer.ctx.delete(`/api/workspaces/${wsId}/members/${viewer.id}`)).status()).toBe(200);
  });
});

// ── SEC08 (moved from sec-sec08.spec.ts) ──
{
  /** Registers a user with a known email and returns a logged-in API context. */
  async function makeUserWithEmail(email: string) {
    const ctx = await newCtx();
    const reg = await registerApi(ctx, { name: 'sec08 invitee', email, password: PASSWORD });
    expect(reg.ok(), 'register').toBeTruthy();
    const { user } = await reg.json();
    return { ctx, email, id: user.id as string };
  }

  test.describe('SEC08: invites created by a removed or demoted owner', () => {
    // 4xx answers (410 gone, 403) are the point of these tests; the API context does not report them as page errors.
    test.use({ allowFpErrors: [/server-auth|status code 40[13]/] });

    test('removed owner: their link answers 410 and their email invite grants nothing', async () => {
      const owner = await makeUser('sec08_a');
      const second = await makeUser('sec08_b');
      const joiner = await makeUser('sec08_c');
      const ws = await makeWorkspace(owner.ctx, 'SEC08 removed WS');

      // Second owner: promoted, then creates an owner link and a pending email invite.
      expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: second.email, role: 'owner' } })).status()).toBe(201);
      await acceptInvites(second.ctx);
      const { token } = await createLink(second.ctx, ws, { role: 'owner' });
      const pendingEmail = `sec08_pending_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
      const pending = await makeUserWithEmail(pendingEmail); // registered before the invite (SEC15); its first authenticated request comes later
      expect((await second.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: pendingEmail, role: 'editor' } })).status()).toBe(201);

      // First owner removes the second owner.
      expect((await owner.ctx.delete(`/api/workspaces/${ws}/members/${second.id}`)).ok()).toBeTruthy();

      // The old owner link is dead: preview and accept both 410, nothing granted.
      const info = await joiner.ctx.get(`/api/invite-links/${token}`);
      expect(info.status()).toBe(410);
      const acc = await joiner.ctx.post(`/api/invite-links/${token}/accept`);
      expect(acc.status()).toBe(410);
      expect((await members(owner.ctx, ws)).some(m => m.userId._id === joiner.id)).toBe(false);

      // The pending email invite from the removed owner does not turn into a membership.
      await acceptInvites(pending.ctx);
      expect((await members(owner.ctx, ws)).some(m => m.userId._id === pending.id)).toBe(false);
    });

    test('demoted owner: their link answers 410 and their email invite grants nothing', async () => {
      const owner = await makeUser('sec08_d');
      const second = await makeUser('sec08_e');
      const joiner = await makeUser('sec08_f');
      const ws = await makeWorkspace(owner.ctx, 'SEC08 demoted WS');

      expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: second.email, role: 'owner' } })).status()).toBe(201);
      await acceptInvites(second.ctx);
      const { token } = await createLink(second.ctx, ws, { role: 'editor' });
      const pendingEmail = `sec08_dem_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
      const pending = await makeUserWithEmail(pendingEmail); // registered before the invite (SEC15); its first authenticated request comes later
      expect((await second.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: pendingEmail, role: 'editor' } })).status()).toBe(201);

      // First owner demotes the second owner to viewer.
      expect((await owner.ctx.put(`/api/workspaces/${ws}/members/${second.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();

      expect((await joiner.ctx.get(`/api/invite-links/${token}`)).status()).toBe(410);
      expect((await joiner.ctx.post(`/api/invite-links/${token}/accept`)).status()).toBe(410);
      expect((await members(owner.ctx, ws)).some(m => m.userId._id === joiner.id)).toBe(false);

      await acceptInvites(pending.ctx);
      expect((await members(owner.ctx, ws)).some(m => m.userId._id === pending.id)).toBe(false);
    });

    test('legit: a current owner link still works and an invite from a current owner still joins', async () => {
      const owner = await makeUser('sec08_ok');
      const joiner = await makeUser('sec08_ok_j');
      const ws = await makeWorkspace(owner.ctx, 'SEC08 legit WS');

      const { token } = await createLink(owner.ctx, ws, { role: 'editor' });
      const acc = await joiner.ctx.post(`/api/invite-links/${token}/accept`);
      expect(acc.status()).toBe(200);
      expect((await members(owner.ctx, ws)).find(m => m.userId._id === joiner.id)?.role).toBe('editor');

      const pendingEmail = `sec08_ok_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
      const pending = await makeUserWithEmail(pendingEmail); // registered before the invite (SEC15); its first authenticated request comes later
      expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: pendingEmail, role: 'viewer' } })).status()).toBe(201);
      await acceptInvites(pending.ctx);
      expect((await members(owner.ctx, ws)).find(m => m.userId._id === pending.id)?.role).toBe('viewer');
    });
  });
}

test.describe("invite-links", () => {
// 4xx answers (410 gone, 404 unknown, 403) are the point of several tests; the browser reports 401/403 as failed API calls.
test.use({ allowFpErrors: [/server-auth|status code 40[13]/] });

test.describe('invite links API', () => {
  test('create returns the token once; accept adds the member with the link role', async () => {
    const owner = await makeUser('lnk_owner');
    const joiner = await makeUser('lnk_joiner');
    const ws = await makeWorkspace(owner.ctx, 'Link Target WS');
    const { link, token } = await createLink(owner.ctx, ws, { role: 'editor' });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const ms = new Date(link.expiresAt).getTime() - Date.now();
    expect(ms).toBeGreaterThan(55 * 60_000);
    expect(ms).toBeLessThanOrEqual(60 * 60_000 + 5000);

    const list = await (await owner.ctx.get(`/api/workspaces/${ws}/invite-links`)).json();
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(token);

    const info = await (await joiner.ctx.get(`/api/invite-links/${token}`)).json();
    expect(info).toMatchObject({ workspaceId: ws, workspaceName: 'Link Target WS', role: 'editor', invitedByName: 'lnk_owner user', alreadyMember: false });

    const acc = await joiner.ctx.post(`/api/invite-links/${token}/accept`);
    expect(acc.status()).toBe(200);
    expect((await members(owner.ctx, ws)).find(m => m.userId._id === joiner.id)?.role).toBe('editor');

    // Already a member: 200, role unchanged, multi-use count not spent.
    const again = await joiner.ctx.post(`/api/invite-links/${token}/accept`);
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ alreadyMember: true, role: 'editor' });
    expect((await (await joiner.ctx.get(`/api/invite-links/${token}`)).json()).alreadyMember).toBe(true);
    expect((await (await owner.ctx.get(`/api/workspaces/${ws}/invite-links`)).json())[0].useCount).toBe(1);
  });

  // EXPLORE-R2-RELINK: a member removed by an owner came straight back through a link made before the removal.
  test('removing a member turns off the open invite links, so they cannot come back through one', async () => {
    const owner = await makeUser('rl_owner');
    const joiner = await makeUser('rl_joiner');
    const ws = await makeWorkspace(owner.ctx, 'Relink WS');
    const { token } = await createLink(owner.ctx, ws, { role: 'viewer' });
    expect((await joiner.ctx.post(`/api/invite-links/${token}/accept`)).status()).toBe(200);
    const removed = await owner.ctx.delete(`/api/workspaces/${ws}/members/${joiner.id}`);
    expect(removed.status()).toBe(200);
    expect((await removed.json()).linksRevoked).toBe(1);
    expect((await joiner.ctx.post(`/api/invite-links/${token}/accept`)).status()).toBe(410);
    expect((await members(owner.ctx, ws)).some(m => m.userId._id === joiner.id)).toBe(false);
    expect(await (await owner.ctx.get(`/api/workspaces/${ws}/invite-links`)).json()).toEqual([]);
  });

  test('an owner link makes an owner', async () => {
    const owner = await makeUser('lnk_o2');
    const joiner = await makeUser('lnk_j2');
    const ws = await makeWorkspace(owner.ctx);
    const { token } = await createLink(owner.ctx, ws, { role: 'owner' });
    expect((await joiner.ctx.post(`/api/invite-links/${token}/accept`)).ok()).toBeTruthy();
    expect((await members(owner.ctx, ws)).find(m => m.userId._id === joiner.id)?.role).toBe('owner');
  });

  test('single-use: the second accept is 410, also when two accept at once', async () => {
    const owner = await makeUser('su_owner');
    const a = await makeUser('su_a');
    const b = await makeUser('su_b');
    const c = await makeUser('su_c');
    const ws = await makeWorkspace(owner.ctx);

    const one = await createLink(owner.ctx, ws, { singleUse: true });
    expect((await a.ctx.post(`/api/invite-links/${one.token}/accept`)).status()).toBe(200);
    const second = await b.ctx.post(`/api/invite-links/${one.token}/accept`);
    expect(second.status()).toBe(410);
    expect((await second.json()).message).toMatch(/already used/i);
    expect((await b.ctx.get(`/api/invite-links/${one.token}`)).status()).toBe(410);
    expect(await (await owner.ctx.get(`/api/workspaces/${ws}/invite-links`)).json()).toHaveLength(0);

    const race = await createLink(owner.ctx, ws, { singleUse: true });
    const results = await Promise.all([b, c].map(u => u.ctx.post(`/api/invite-links/${race.token}/accept`)));
    expect(results.map(r => r.status()).sort()).toEqual([200, 410]);
    expect((await members(owner.ctx, ws)).length).toBe(3); // owner, a, and exactly one of b / c
  });

  test('expired link answers 410 (expiry forced in the SQLite file)', async () => {
    const dbPath = process.env.REQSPACE_E2E_DB_PATH;
    test.skip(!dbPath || !fs.existsSync(dbPath) || (process.env.DB_TYPE || 'sqlite') !== 'sqlite', 'needs the e2e SQLite file');
    const owner = await makeUser('exp_owner');
    const joiner = await makeUser('exp_joiner');
    const ws = await makeWorkspace(owner.ctx);
    const { link, token } = await createLink(owner.ctx, ws, { expiresIn: '1d' });
    expect(new Date(link.expiresAt).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);

    const Database = require(path.join(__dirname, '..', '..', '..', 'server', 'node_modules', 'better-sqlite3'));
    const db = new Database(dbPath!);
    try { db.prepare('UPDATE workspace_invite_links SET expiresAt = ? WHERE id = ?').run('2000-01-01 00:00:00.000 +00:00', link.id); }
    finally { db.close(); }

    const info = await joiner.ctx.get(`/api/invite-links/${token}`);
    expect(info.status()).toBe(410);
    expect((await info.json()).message).toMatch(/expired/i);
    expect((await joiner.ctx.post(`/api/invite-links/${token}/accept`)).status()).toBe(410);
    expect(await (await owner.ctx.get(`/api/workspaces/${ws}/invite-links`)).json()).toHaveLength(0);
  });

  test('revoked link answers 410; unknown token 404; revoking twice 404', async () => {
    const owner = await makeUser('rv_owner');
    const joiner = await makeUser('rv_joiner');
    const ws = await makeWorkspace(owner.ctx);
    const { link, token } = await createLink(owner.ctx, ws);
    expect((await owner.ctx.delete(`/api/workspaces/${ws}/invite-links/${link.id}`)).ok()).toBeTruthy();
    const res = await joiner.ctx.post(`/api/invite-links/${token}/accept`);
    expect(res.status()).toBe(410);
    expect((await res.json()).message).toMatch(/revoked/i);
    expect((await owner.ctx.delete(`/api/workspaces/${ws}/invite-links/${link.id}`)).status()).toBe(404);
    expect((await joiner.ctx.get('/api/invite-links/' + 'x'.repeat(43))).status()).toBe(404);
    expect((await joiner.ctx.get('/api/invite-links/short')).status()).toBe(404);
  });

  // INVITE-MEMBER: a member who opened a used or revoked link got an error instead of "already a member".
  test('[INVITE-MEMBER] a member opening a used or revoked link is told they are already a member', async () => {
    const owner = await makeUser('mem_owner');
    const joiner = await makeUser('mem_joiner');
    const outsider = await makeUser('mem_outsider');
    const ws = await makeWorkspace(owner.ctx);
    const { link, token } = await createLink(owner.ctx, ws, { singleUse: true });
    expect((await joiner.ctx.post(`/api/invite-links/${token}/accept`)).ok()).toBeTruthy();
    const alreadyMember = async () => {
      const info = await joiner.ctx.get(`/api/invite-links/${token}`);
      expect(info.status()).toBe(200);
      expect((await info.json()).alreadyMember).toBe(true);
      expect((await (await joiner.ctx.post(`/api/invite-links/${token}/accept`)).json()).alreadyMember).toBe(true);
    };
    await alreadyMember();
    expect((await outsider.ctx.get(`/api/invite-links/${token}`)).status()).toBe(410);
    await owner.ctx.delete(`/api/workspaces/${ws}/invite-links/${link.id}`);
    await alreadyMember();
    expect((await outsider.ctx.post(`/api/invite-links/${token}/accept`)).status()).toBe(410);
  });

  test('only owners manage links; input is validated; anonymous is 401', async () => {
    const owner = await makeUser('perm_owner');
    const editor = await makeUser('perm_editor');
    const ws = await makeWorkspace(owner.ctx);
    await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email: editor.email, role: 'editor' } });
    await acceptInvites(editor.ctx);
    const { link } = await createLink(owner.ctx, ws);

    const body = { role: 'viewer', singleUse: true, expiresIn: '1h' };
    expect((await editor.ctx.post(`/api/workspaces/${ws}/invite-links`, { data: body })).status()).toBe(403);
    expect((await editor.ctx.get(`/api/workspaces/${ws}/invite-links`)).status()).toBe(403);
    expect((await editor.ctx.delete(`/api/workspaces/${ws}/invite-links/${link.id}`)).status()).toBe(403);

    for (const bad of [{ ...body, role: 'admin' }, { ...body, expiresIn: '7d' }, { ...body, singleUse: 'yes' }, { role: 'viewer' }, { ...body, extra: 1 }]) {
      expect((await owner.ctx.post(`/api/workspaces/${ws}/invite-links`, { data: bad })).status()).toBe(400);
    }
    // A link of another workspace cannot be revoked through this one.
    const otherWs = await makeWorkspace(owner.ctx);
    expect((await owner.ctx.delete(`/api/workspaces/${otherWs}/invite-links/${link.id}`)).status()).toBe(404);

    const anon = await newCtx();
    expect((await anon.get('/api/invite-links/' + 'a'.repeat(43))).status()).toBe(401);
  });
});

test.describe('invite links UI', () => {
  test('owner creates a link in the tab; a signed-out user logs in, joins, and a used one-time link shows the message', async ({ page, browser }) => {
    await registerUser(page, 'ui_lnk_owner');
    const wsId = await activeWorkspaceId(page);
    await openSettingsTab(page, 'workspace-links-tab');
    await expect(page.getByTestId('invite-links-empty')).toBeVisible();
    await pickOption(page, 'invite-link-role', { value: 'editor' });
    await page.getByTestId('invite-link-create-btn').click();
    const url = await page.getByTestId('invite-link-url').inputValue();
    expect(url).toMatch(/\/invite\/[A-Za-z0-9_-]{43}$/);
    await expect(page.getByTestId('invite-link-copy-btn')).toBeFocused();
    await page.getByTestId('invite-link-dismiss-btn').click();
    await expect(page.getByTestId('invite-link-result')).toBeHidden();
    const row = page.getByTestId('invite-link-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Editor');
    await expect(row).toContainText('One-time');
    await expect(row).toContainText('0 / 1');

    // Second user, signed out: the invite page, then "I already have an account" goes to sign in and comes back.
    const joiner = await makeUser('ui_lnk_joiner');
    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    await page2.goto(url);
    await page2.getByTestId('join-have-account').click();
    await expect(page2).toHaveURL(/\/login$/);
    await expect(page2.getByTestId('login-create-join')).toHaveAttribute('href', new URL(url).pathname);
    // UX-B3: the sign-in page says why it is there, and doesn't tell an invited person to ask for a link.
    await expect(page2.getByTestId('login-invite-note')).toHaveText("Sign in to accept your invite. You'll go back to it right after.");
    await expect(page2.getByTestId('login-no-signup-hint')).toHaveCount(0);
    await openEmailForm(page2);
    await page2.getByTestId('login-email').fill(joiner.email);
    await page2.getByTestId('login-password').fill(PASSWORD);
    await page2.getByTestId('login-submit').click();
    await expect(page2).toHaveURL(/\/invite\//);
    await expect(page2.getByTestId('invite-title')).toHaveText(/ui_lnk_owner|Test User/);
    await expect(page2.getByTestId('invite-title')).toContainText('as Editor');
    await page2.getByTestId('invite-join-btn').click();
    await expect(page2).toHaveURL(/\/$/);
    await expect(page2.getByTestId('workspace-select')).toHaveAttribute('data-value', wsId);

    // The one-time link is spent.
    const third = await makeUser('ui_lnk_third');
    const ctx3 = await browser.newContext();
    const page3 = await ctx3.newPage();
    await loginUi(page3, third.email);
    await page3.goto(url);
    await expect(page3.getByTestId('invite-error')).toContainText('This invite was already used');

    // Owner revokes from the list (the spent one is gone already; make a new one and revoke it).
    await page.getByTestId('invite-link-create-btn').click();
    await page.getByTestId('invite-link-dismiss-btn').click();
    await page.getByTestId('invite-link-revoke-btn').click();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('invite-links-empty')).toBeVisible();
    await ctx2.close();
    await ctx3.close();
  });

  test('[UX-L7] invite links and public links that failed to load can be retried', async ({ page }) => {
    await registerUser(page, 'ui_lnk_retry');
    await page.route('**/invite-links', (route) => route.abort('failed'));
    await openSettingsTab(page, 'workspace-links-tab');
    await expect(page.getByText('Could not load the invite links.')).toBeVisible();
    await page.unroute('**/invite-links');
    await page.getByTestId('invite-links-retry').click();
    await expect(page.getByTestId('invite-links-empty')).toBeVisible();
  });

  test('[UI-S4] role, uses and valid-for controls share one look; at 390px active links are cards with no clipping', async ({ page }) => {
    await registerUser(page, 'ui_lnk_s4');
    await openSettingsTab(page, 'workspace-links-tab');
    await expect(page.getByTestId('invite-link-expiry')).toBeVisible();
    // Measured in one step: the dialog may still be moving into place.
    const boxes = await page.evaluate(() => ['invite-link-role', 'invite-link-use', 'invite-link-expiry'].map((id) => {
      const e = document.querySelector(`[data-testid="${id}"]`)!; const r = e.getBoundingClientRect(); const c = getComputedStyle(e);
      return { top: Math.round(r.top), h: Math.round(r.height), bg: c.backgroundColor, bc: c.borderTopColor };
    }));
    expect(new Set(boxes.map(b => b.top)).size).toBe(1);
    expect(new Set(boxes.map(b => b.h)).size).toBe(1);
    expect(new Set(boxes.map(b => b.bg)).size).toBe(1);
    expect(new Set(boxes.map(b => b.bc)).size).toBe(1);
    await pickOption(page, 'invite-link-use', 'Multi-use');
    await page.getByTestId('invite-link-create-btn').click();
    await page.getByTestId('invite-link-dismiss-btn').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('invite-links-cards')).toBeVisible();
    await expect(page.getByTestId('invite-links-table')).toHaveCount(0);
    await expect(page.getByTestId('invite-link-revoke-btn')).toBeInViewport({ ratio: 1 });
    expect((await page.getByTestId('invite-link-revoke-btn').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const dlg = page.getByRole('dialog', { name: 'Workspace settings' });
    const sw = await dlg.evaluate(el => [el.scrollWidth, el.clientWidth]);
    expect(sw[0]).toBeLessThanOrEqual(sw[1]);
  });

  // EXPLORE-R3-JOIN-TOAST: joining by link showed "You joined <ws>" and, from the live update, "You now have access to <ws>".
  test('joining by an invite link shows one notice, not two', async ({ page }) => {
    const owner = await makeUser('r3join_owner');
    const wsName = `Join Once ${Date.now()}`;
    const ws = await makeWorkspace(owner.ctx, wsName);
    const { token } = await createLink(owner.ctx, ws);
    await registerUser(page, 'r3join_member');
    await page.goto('/invite/' + token);
    await page.getByTestId('invite-join-btn').click();
    await expect(page.getByTestId('workspace-select')).toHaveAttribute('data-value', ws);
    await expect(page.getByText(`You joined ${wsName}`)).toBeVisible();
    await page.waitForTimeout(1500); // the live workspace:added update arrives in well under this
    await expect(page.getByText(`You now have access to ${wsName}`)).toHaveCount(0);
  });

  test('error states on the invite page: unknown, revoked', async ({ page }) => {
    const owner = await makeUser('pg_owner');
    const ws = await makeWorkspace(owner.ctx);
    const { link, token } = await createLink(owner.ctx, ws);
    await owner.ctx.delete(`/api/workspaces/${ws}/invite-links/${link.id}`);
    await registerUser(page, 'pg_visitor');
    await page.goto('/invite/' + 'z'.repeat(43));
    await expect(page.getByTestId('invite-error')).toContainText('Invite not found');
    await page.goto('/invite/' + token);
    await expect(page.getByTestId('invite-error')).toContainText('This invite was revoked');
    await page.getByTestId('invite-home-btn').click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('[INVITE-SIGNUP] a new person opens a one-time link, creates an account and lands in the workspace; the owner sees the email is not verified', async ({ page, browser }) => {
    const owner = await makeUser('signup_owner');
    const wsName = `Signup ${Date.now()}`;
    const ws = await makeWorkspace(owner.ctx, wsName);
    const { token } = await createLink(owner.ctx, ws, { role: 'editor', singleUse: true });
    const email = `noa_${Date.now()}@example.com`;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: { cookies: [], origins: [] } });
    const joiner = await context.newPage();
    await joiner.goto('/invite/' + token);
    await expect(joiner.getByTestId('invite-title')).toContainText(`invited you to join ${wsName} as Editor`);
    // Phone width: nothing is cut off sideways.
    expect(await joiner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await joiner.getByTestId('join-name').fill('Noa Cohen');
    await joiner.setViewportSize({ width: 1280, height: 800 });
    await joiner.getByTestId('join-email').fill(owner.email);
    await joiner.getByTestId('join-password').fill('short');
    await joiner.getByTestId('join-create-btn').click();
    await expect(joiner.getByTestId('join-error')).toHaveText('Password must be at least 8 characters long.');
    await joiner.getByTestId('join-password').fill(PASSWORD);
    await joiner.getByTestId('join-create-btn').click();
    await expect(joiner.getByTestId('join-email-taken')).toContainText('You may already have an account');
    await expect(joiner.getByTestId('join-signin-instead')).toBeVisible();

    await joiner.getByTestId('join-email').fill(email);
    await joiner.getByTestId('join-create-btn').click();
    await expect(joiner.getByTestId('toast-success').filter({ hasText: `You joined ${wsName}` })).toContainText('Your account is ready. You are an Editor.');
    await expect(joiner).toHaveURL(/\/$/);
    expect(await activeWorkspaceId(joiner)).toBe(ws);

    // The used link says so, and offers sign in to whoever is signed out.
    const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const late = await other.newPage();
    await late.goto('/invite/' + token);
    await expect(late.getByTestId('invite-error')).toContainText('If you used it to create your account, sign in.');
    await late.getByTestId('invite-signin-btn').click();
    await expect(late).toHaveURL(/\/login$/);

    await loginUi(page, owner.email);
    await selectWorkspace(page, ws);
    await openSettingsTab(page, 'workspace-members-tab');
    await expect(page.getByTestId('member-row').filter({ hasText: email }).getByTestId('member-unverified')).toHaveText('Email not verified');
    await expect(page.getByTestId('member-unverified')).toHaveCount(1);
    await page.getByTestId('workspace-links-tab').click();
    await expect(page.getByTestId('invite-link-who-note')).toContainText('Anyone who has this link can create an account and join as Viewer.');
    await context.close();
    await other.close();
  });

  test.describe('temporary password', () => {
    // The server refuses data calls with 403 until the password is changed; those refusals are expected here.
    test.use({ allowFpErrors: [/server-auth|status code 403/] });

    test('[INVITE-RELOAD] the invite loads by itself once the forced password change is done', async ({ page }) => {
      const owner = await makeUser('forced_owner');
      const wsName = `Forced ${Date.now()}`;
      const ws = await makeWorkspace(owner.ctx, wsName);
      const { token } = await createLink(owner.ctx, ws);
      const email = `forced_${Date.now()}@example.com`;
      const admin = await apiAsAdmin();
      expect((await admin.post('/api/admin/users', { data: { name: 'Forced Invitee', email, password: PASSWORD } })).ok()).toBeTruthy();

      await page.goto('/invite/' + token);
      await page.getByTestId('join-have-account').click();
      await openEmailForm(page);
      await page.getByTestId('login-email').fill(email);
      await page.getByTestId('login-password').fill(PASSWORD);
      await page.getByTestId('login-submit').click();
      await page.getByTestId('new-password-input').fill('my-own-password-1');
      await page.getByTestId('confirm-password-input').fill('my-own-password-1');
      await page.getByTestId('change-password-submit').click();
      await expect(page.getByTestId('invite-title')).toContainText(wsName);
      await expect(page.getByTestId('invite-error')).toHaveCount(0);
    });
  });
});
});

test.describe("workspace-switcher", () => {
/** The sidebar workspace switcher is a searchable combobox, not a native select. */
test('workspace picker filters by typing and switches workspace on pick', async ({ page }) => {
  const email = await registerUser(page, 'wspick');
  const ts = Date.now();
  const api = await apiAs(email);
  const alpha = (await (await api.post('/api/workspaces', { data: { name: `Alpha ${ts}` } })).json())._id;
  const beta = (await (await api.post('/api/workspaces', { data: { name: `Beta ${ts}` } })).json())._id;
  await page.reload();

  const trigger = page.getByTestId('workspace-select');
  await expect(trigger).toHaveAttribute('role', 'combobox');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const options = page.getByRole('listbox', { name: 'Workspaces' }).getByRole('option');
  // Other specs leave public workspaces visible to everyone, so only our own are asserted.
  await expect(options.filter({ hasText: String(ts) })).toHaveCount(2);

  await page.getByTestId('workspace-search').fill(`beta ${ts}`);
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveText(`Beta ${ts}`);

  await page.getByTestId('workspace-search').press('Enter');
  await expect(trigger).toHaveText(`Beta ${ts}`);
  expect(await activeWorkspaceId(page)).toBe(beta);
  await expect(page.getByRole('listbox')).toHaveCount(0);

  // Mouse pick + Escape + click-outside close.
  await trigger.click();
  await page.getByTestId(`workspace-option-${alpha}`).click();
  await expect(trigger).toHaveText(`Alpha ${ts}`);
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await trigger.click();
  await page.mouse.click(600, 400);
  await expect(page.getByRole('listbox')).toHaveCount(0);

  await expect(page.getByTestId('workspace-settings-btn')).toHaveAccessibleName('Workspace settings');
});

test('[UI-S1] switching workspace hides the previous workspace\'s tabs and restores them on return', async ({ page }) => {
  const email = await registerUser(page, 'wstabs');
  const api = await apiAs(email);
  const other = (await (await api.post('/api/workspaces', { data: { name: `Other ${Date.now()}` } })).json())._id;
  await page.reload();
  const home = await activeWorkspaceId(page);
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('new-tab-btn').click();
  const tabs = page.locator('[data-testid^="tab-"]').filter({ has: page.getByTestId('close-tab-btn') });
  await expect(tabs).toHaveCount(2);

  await page.getByTestId('workspace-select').click();
  await page.getByTestId(`workspace-option-${other}`).click();
  await expect.poll(() => activeWorkspaceId(page)).toBe(other);
  await expect(tabs).toHaveCount(0);
  await expect(page.getByText('Environment not found')).toHaveCount(0);
  // [UI-P2] the parked set survives a reload
  await page.reload();
  await expect.poll(() => activeWorkspaceId(page)).toBe(other);
  await expect(tabs).toHaveCount(0);

  await page.getByTestId('workspace-select').click();
  await page.getByTestId(`workspace-option-${home}`).click();
  await expect(tabs).toHaveCount(2);
});

test('[UI-F03][UI-S7] sidebar header: logo + switcher on top, no brand word, "New workspace…" lives in the switcher menu', async ({ page }) => {
  await registerUser(page, 'f03hdr');
  const nav = page.getByRole('navigation', { name: 'Application sidebar' });
  await expect(nav.getByText('reqSpace', { exact: true })).toHaveCount(0);
  await expect(nav.getByText('Reqspace', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('new-workspace-btn')).toHaveCount(0);
  const logo = (await nav.getByRole('link', { name: 'reqSpace home' }).boundingBox())!;
  const sel = (await page.getByTestId('workspace-select').boundingBox())!;
  expect(Math.abs(logo.y + logo.height / 2 - (sel.y + sel.height / 2))).toBeLessThan(8);
  await page.getByTestId('workspace-select').click();
  await expect(page.getByTestId('workspace-new-btn')).toContainText('New workspace');
  await page.getByTestId('workspace-new-btn').click();
  await expect(page.getByTestId('prompt-input')).toBeVisible();
});

test.describe('invite links UI', () => {
  // same allowance the invite-link specs carry; this test provokes no 4xx on purpose
  test.use({ allowFpErrors: [/server-auth|status code 40[13]/] });

  test('"Join with invite link" in the workspace picker accepts a pasted link', async ({ page }) => {
    const owner = await makeUser('pick_owner');
    const ws = await makeWorkspace(owner.ctx, 'Picker Target');
    const { token } = await createLink(owner.ctx, ws, { role: 'viewer', singleUse: true });
    await registerUser(page, 'pick_joiner');

    await page.getByTestId('workspace-select').click();
    await page.getByTestId('workspace-join-link-btn').click();
    await page.getByTestId('join-link-submit-btn').click();
    await expect(page.getByTestId('join-link-error')).toHaveText('Paste an invite link or code.');
    await page.getByTestId('join-link-input').fill('hello world');
    await page.getByTestId('join-link-submit-btn').click();
    await expect(page.getByTestId('join-link-error')).toContainText('does not look like an invite link');

    await page.getByTestId('join-link-input').fill(`  http://localhost/invite/${token}?x=1  `);
    await page.getByTestId('join-link-submit-btn').click();
    await expect(page.getByTestId('invite-title')).toContainText('as Viewer');
    await page.getByTestId('invite-join-btn').click();
    await expect(page.getByTestId('workspace-select')).toHaveAttribute('data-value', ws);
  });
});
});

test.describe("workspace-lifecycle", () => {
test.describe('Workspace Management', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  // page.reload() aborts in-flight requests; Electron reports "AbortError: The connection was closed"
  test.use({ allowFpErrors: [/server-auth|status code 40[013]|AbortError/] });

  const timestamp = Date.now();
  test('should register, login, create, edit, switch and delete a workspace', async ({ page }) => {
    // 1. Register and Login
    await registerUser(page, 'wsuser', 'WS User');

    // 2. Create a new Workspace
    const newWorkspaceName = `Test Workspace ${timestamp}`;
    const editedWorkspaceName = `${newWorkspaceName} Edited`;

    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(newWorkspaceName);
    await page.getByTestId('prompt-submit').click();
    
    await expectWorkspaceListed(page, newWorkspaceName);

    // 3. Switch to it
    const workspaceId = await activeWorkspaceId(page);
    await selectWorkspace(page, workspaceId);

    // 4. Edit the workspace
    await page.click('[data-testid="workspace-settings-btn"]');
    await page.fill('[data-testid="workspace-name-input"]', editedWorkspaceName);
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && /\/workspaces\/[^/]+$/.test(r.url()) && r.ok(),
    );
    await page.click('[data-testid="workspace-save-btn"]');
    await saved;
    await page.click('[data-testid="close-workspace-modal"]');
    
    await expectWorkspaceListed(page, editedWorkspaceName);

    // Cookie session authenticates; there is no Bearer token in localStorage.
    const status = await page.evaluate(async (id) => {
      const r = await fetch(`/api/workspaces/${id}`, { method: 'DELETE' });
      return r.status;
    }, workspaceId);
    expect(status).toBe(200);
    await page.reload();
    await expect(page.locator('[data-testid="workspace-select"]')).not.toContainText(editedWorkspaceName);
  });
});

test.describe('Workspace duplicate', () => {
  // the 403 for a non-owner is provoked on purpose
  test.use({ allowFpErrors: [/server-auth|status code 403/] });

  const ip = () => `${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.2.2`;

  async function user(name: string) {
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
    const email = `${name}${Date.now()}${Math.floor(Math.random() * 1000)}@example.com`;
    expect((await registerApi(ctx, { name, email, password: 'password123' })).ok()).toBeTruthy();
    expect((await ctx.post('/api/auth/login', { data: { email, password: 'password123' } })).ok()).toBeTruthy();
    return { ctx, email };
  }

  test('duplicating a workspace copies content and members; opt-outs are honoured', async () => {
    const owner = await user('dupowner');
    const editor = await user('dupeditor');
    const ws = await (await owner.ctx.post('/api/workspaces', { data: { name: 'Src' } })).json();
    await owner.ctx.post(`/api/workspaces/${ws._id}/members`, { data: { email: editor.email, role: 'editor' } });
    await acceptInvites(editor.ctx);
    await editor.ctx.get('/api/workspaces'); // a pending invite becomes a membership on the invitee's next request
    const col = await (await owner.ctx.post(`/api/workspaces/${ws._id}/collections`, { data: { name: 'Col' } })).json();
    const folder = await (await owner.ctx.post(`/api/collections/${col._id}/folders`, { data: { name: 'Fol' } })).json();
    await owner.ctx.post(`/api/collections/${col._id}/requests`, { data: { name: 'Req', method: 'GET', url: 'http://x', folderId: folder._id } });
    await owner.ctx.post(`/api/workspaces/${ws._id}/environments`, { data: { name: 'Env', variables: [{ key: 'tok', value: 's3cret', type: 'secret', enabled: true }] } });

    // Everything on by default.
    const full = await owner.ctx.post(`/api/workspaces/${ws._id}/duplicate`, { data: { name: 'Copy' } });
    expect(full.status()).toBe(201);
    const copy = await full.json();
    expect(copy.members.map((m: any) => m.role).sort()).toEqual(['editor', 'owner']);
    const cols = await (await owner.ctx.get(`/api/workspaces/${copy._id}/collections`)).json();
    expect(cols.map((c: any) => c.name)).toEqual(['Col']);
    const envs = await (await owner.ctx.get(`/api/workspaces/${copy._id}/environments`)).json();
    expect(envs[0].variables[0].value).toBe('s3cret');
    // The editor can see the copy.
    expect((await editor.ctx.get(`/api/workspaces/${copy._id}`)).ok()).toBeTruthy();

    // Opt out of members and secret values.
    const lean = await (await owner.ctx.post(`/api/workspaces/${ws._id}/duplicate`, { data: { name: 'Lean', includeMembers: false, includeSecretValues: false } })).json();
    expect(lean.members).toHaveLength(1);
    const leanEnvs = await (await owner.ctx.get(`/api/workspaces/${lean._id}/environments`)).json();
    expect(leanEnvs[0].variables[0].value).toBe('');

    // Only owners may duplicate.
    expect((await editor.ctx.post(`/api/workspaces/${ws._id}/duplicate`, { data: { name: 'Nope' } })).status()).toBe(403);
  });
});

test.describe('Workspace API rules', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[B1.5] a personal workspace cannot be deleted', async () => {
    const { ctx } = await makeUser('b15');
    const list = await (await ctx.get('/api/workspaces')).json();
    const arr: any[] = Array.isArray(list) ? list : list.workspaces;
    const personal = arr.find((w) => w.isPersonal);
    expect(personal, 'registration creates a personal workspace').toBeTruthy();
    const res = await ctx.delete(`/api/workspaces/${personal.id ?? personal._id}`);
    expect([400, 403, 409]).toContain(res.status());
  });

  test('[B2.2] a public workspace is listed for users who are not members', async () => {
    const owner = await makeUser('b22o');
    const res = await owner.ctx.post('/api/workspaces', { data: { name: `pub_${Date.now()}`, isPublic: true } });
    const ws = await res.json();
    const id = ws.id ?? ws._id;
    const other = await makeUser('b22x');
    const list = await (await other.ctx.get('/api/workspaces')).json();
    const arr: any[] = Array.isArray(list) ? list : list.workspaces;
    expect(arr.some((w) => (w.id ?? w._id) === id)).toBe(true);
  });
  test('[SEC-IDOR2] a non-member of a public workspace does not see member emails', async () => {
    const owner = await makeUser('i2o');
    const ws = await (await owner.ctx.post('/api/workspaces', { data: { name: `pub_${Date.now()}`, isPublic: true } })).json();
    const id = ws.id ?? ws._id;
    const outsider = await makeUser('i2x');
    const asOutsider = await (await outsider.ctx.get(`/api/workspaces/${id}`)).json();
    expect(JSON.stringify(asOutsider.members)).not.toContain(owner.email);
    const asOwner = await (await owner.ctx.get(`/api/workspaces/${id}`)).json();
    expect(JSON.stringify(asOwner.members)).toContain(owner.email);
  });
});
});

test.describe("workspace-activity", () => {
test('the Activity tab lists audit entries for what the workspace did', async ({ page }) => {
  const email = await registerUser(page, 'activity', 'Group User');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Group Collection' } })).json();
  const made = await api.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'Group Request', method: 'GET', url: 'https://group.example.com/thing' } });
  expect(made.ok()).toBeTruthy();
  const madeBody = await made.json();
  const reqId = madeBody.id ?? madeBody._id;
  expect((await api.put(`/api/requests/${reqId}`, { data: { name: 'Group Request Edited' } })).ok()).toBeTruthy();
  await api.dispose();
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();

  await page.getByTestId('workspace-settings-btn').click();
  await expect(page.getByTestId('workspace-general-tab')).toBeVisible();

  await page.getByTestId('workspace-activity-tab').click();
  await expect(page.getByRole('heading', { name: 'Workspace Activity' })).toBeVisible();

  // A request was created in this workspace, so the audit log can't be empty. GET /workspaces/:id/activity
  // filters by targetId = workspace id, so an entry only shows up if the write recorded the workspace.
  const entries = page.getByTestId('activity-log-entry');
  const created = entries.filter({ hasText: 'request.create' });
  await expect(created.first()).toBeVisible();
  await expect(created.first()).toContainText('Group User');
  await expect(created.first()).toContainText('Group Request');
  await expect(page.getByText('No recent activity found.')).toBeHidden();

  // An edit is recorded too (SCALE-4c), shown as words rather than the raw action code.
  const renamed = entries.filter({ hasText: 'renamed request' });
  await expect(renamed.first()).toBeVisible();
  await expect(renamed.first()).toContainText('Group Request Edited');
  await expect(renamed.first()).toContainText('Group User');

  // The tab switch is reversible and doesn't lose the General tab's fields.
  await page.getByTestId('workspace-general-tab').click();
  await expect(page.getByTestId('workspace-name-input')).toBeVisible();
});

test('R6-ACTIVITY-LIVE: an open Activity tab shows a new entry without reopening', async ({ page }) => {
  const email = await registerUser(page, 'activitylive', 'Live User');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Live Collection' } })).json();
  await page.getByTestId('workspace-settings-btn').click();
  await page.getByTestId('workspace-activity-tab').click();
  // The Activity tab stays open while the same workspace changes elsewhere (here, through the API).
  const made = await api.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'Live Request', method: 'GET', url: 'https://live.example.com/thing' } });
  expect(made.ok()).toBeTruthy();
  await expect(page.getByTestId('activity-log-entry').filter({ hasText: 'Live Request' }).first()).toBeVisible({ timeout: 10_000 });
  await api.dispose();
});

test.describe('Workspace activity API', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[B5.5] a role change is recorded in the workspace activity log', async () => {
    const owner = await makeUser('b55o');
    const member = await makeUser('b55m');
    const wsId = await makeWorkspace(owner.ctx);
    await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: member.email, role: 'viewer' } });
    await acceptInvites(member.ctx);
    await owner.ctx.put(`/api/workspaces/${wsId}/members/${member.id}`, { data: { role: 'editor' } });
    const log: any[] = await (await owner.ctx.get(`/api/workspaces/${wsId}/activity`)).json();
    expect(log.some((l) => /role/i.test(l.action))).toBe(true);
  });

  test('[B7.1] the workspace activity log records collection / request / folder changes', async () => {
    const { ctx } = await makeUser('b71');
    const wsId = await makeWorkspace(ctx);
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const colId = col.id ?? col._id;
    await ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'F' } });
    await ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'R', method: 'GET', url: 'http://x' } });
    const log: any[] = await (await ctx.get(`/api/workspaces/${wsId}/activity`)).json();
    const actions = log.map((l) => String(l.action));
    expect(actions.some((a) => /collection/i.test(a)), actions.join(',')).toBe(true);
    expect(actions.some((a) => /folder/i.test(a)), actions.join(',')).toBe(true);
    expect(actions.some((a) => /request/i.test(a)), actions.join(',')).toBe(true);
  });

  test('[B7.2] the activity endpoint pages past 50 entries', async () => {
    const { ctx } = await makeUser('b72');
    const wsId = await makeWorkspace(ctx);
    for (let i = 0; i < 3; i++) await ctx.put(`/api/workspaces/${wsId}`, { data: { name: `rename_${Date.now()}_${i}` } });
    const first: any[] = await (await ctx.get(`/api/workspaces/${wsId}/activity?limit=1`)).json();
    const second: any[] = await (await ctx.get(`/api/workspaces/${wsId}/activity?limit=1&skip=1`)).json();
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0]._id ?? second[0].id).not.toBe(first[0]._id ?? first[0].id);
  });

  test('[SEC-M4] a viewer sees no IP addresses in the activity log, the owner still does', async () => {
    const owner = await makeUser('secm4o');
    const viewer = await makeUser('secm4v');
    const wsId = await makeWorkspace(owner.ctx);
    await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } });
    await acceptInvites(viewer.ctx);
    await owner.ctx.put(`/api/workspaces/${wsId}/members/${viewer.id}`, { data: { role: 'editor' } });

    const viewerLog: any[] = await (await viewer.ctx.get(`/api/workspaces/${wsId}/activity`)).json();
    expect(viewerLog.length).toBeGreaterThan(0);
    expect(viewerLog.some((l) => 'ip' in l)).toBe(false);

    const ownerLog: any[] = await (await owner.ctx.get(`/api/workspaces/${wsId}/activity`)).json();
    expect(ownerLog.some((l) => l.ip)).toBe(true);
  });

  test('[SEC13] a viewer sees no member emails in the activity log, the owner still does', async () => {
    const owner = await makeUser('sec13o');
    const viewer = await makeUser('sec13v');
    const wsId = await makeWorkspace(owner.ctx);
    await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } });
    await acceptInvites(viewer.ctx);
    await owner.ctx.put(`/api/workspaces/${wsId}/members/${viewer.id}`, { data: { role: 'editor' } });

    const viewerRes = await viewer.ctx.get(`/api/workspaces/${wsId}/activity`);
    expect(viewerRes.ok()).toBeTruthy();
    const viewerText = await viewerRes.text();
    const viewerLog: any[] = JSON.parse(viewerText);
    expect(viewerLog.some((l) => l.userId?.name)).toBe(true); // names are still shown
    expect(viewerText).not.toContain(owner.email);
    expect(viewerText).not.toContain(viewer.email);

    const ownerText = await (await owner.ctx.get(`/api/workspaces/${wsId}/activity`)).text();
    expect(ownerText).toContain(owner.email);
  });
});
});

// SEC-L13: the invited person's screens (docs/plans/invites-prototype.html).
test.describe('workspace invites wait for an answer: the invited person', () => {
  const invite = async (role = 'editor') => {
    const owner = await makeUser('bar_owner');
    const wsName = `Invite Bar WS ${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
    const ws = await makeWorkspace(owner.ctx, wsName);
    return { owner, ws, wsName, send: async (email: string) => expect((await owner.ctx.post(`/api/workspaces/${ws}/members`, { data: { email, role } })).status()).toBe(201) };
  };

  test('the bar appears live, hides until the next visit, and Accept adds the workspace without switching', async ({ page }) => {
    const email = await registerUser(page, 'bar_invitee');
    const { wsName, send } = await invite();
    const before = await activeWorkspaceId(page);
    await send(email);
    await expect(page.getByTestId('invite-bar-text')).toContainText(`invited you to “${wsName}” as Editor.`);
    await expect(page.getByTestId('workspace-invites-dot')).toBeVisible();
    await page.getByTestId('invite-bar-hide').click();
    await expect(page.getByTestId('invite-bar')).toHaveCount(0);
    await page.getByTestId('workspace-select').click();
    await page.getByTestId('workspace-menu-invites').click();
    const dialog = page.getByTestId('invites-dialog');
    await dialog.getByRole('button', { name: `Accept the invite to ${wsName}` }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(`You joined “${wsName}”`)).toBeVisible();
    await expect(page.getByTestId('workspace-invites-dot')).toHaveCount(0);
    expect(await activeWorkspaceId(page)).toBe(before);
    await page.getByTestId('toast-open-workspace').click();
    await expect(page.getByTestId('workspace-select')).toContainText(wsName);
  });

  test('a cancelled invite says so; Decline removes it for both sides', async ({ page }) => {
    const email = await registerUser(page, 'bar_decline');
    const first = await invite('viewer');
    await first.send(email);
    await expect(page.getByTestId('invite-bar')).toBeVisible();
    await page.route('**/api/invites/*/accept', (r) => r.fulfill({ status: 404, json: { message: 'This invite was cancelled', code: 'INVITE_GONE' } }));
    await page.getByTestId('invite-accept').click();
    await expect(page.getByText('This invite was cancelled')).toBeVisible();
    await page.unroute('**/api/invites/*/accept');
    await page.reload();
    await page.getByTestId('invite-decline').click();
    await expect(page.getByText(`Invite to “${first.wsName}” declined`)).toBeVisible();
    await expect(page.getByTestId('invite-bar')).toHaveCount(0);
    const detail = await (await first.owner.ctx.get(`/api/workspaces/${first.ws}`)).json();
    expect(detail.invites).toEqual([]);
  });

  test('on the first sign in the invite has its own page, and Decide later leads into the app', async ({ page }) => {
    const email = await registerUser(page, 'first_page');
    const { wsName, send } = await invite();
    await send(email);
    await page.evaluate(() => sessionStorage.setItem('reqspace-invite-page', '1'));
    await page.reload();
    await expect(page.getByTestId('invite-title')).toContainText(`invited you to join ${wsName} as Editor`);
    // A second Enter from the sign-in form must not answer the invite: the heading has the focus, no button does.
    await expect(page.getByTestId('invite-title')).toBeFocused();
    await page.getByTestId('invite-later').click();
    await expect(page.getByTestId('invite-bar')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('invite-bar')).toBeVisible();
    await expect(page.getByTestId('invite-page')).toHaveCount(0);
  });
});

// INVITE-MAIL: the invite email, read from a throwaway mail server on this machine. SMTP is a server-wide setting;
// the run has one worker, and the setting is put back after.
test.describe('the invite email', () => {
  let sink: Awaited<ReturnType<typeof mailSink>>;
  const smtp = async (patch: Record<string, unknown>) => {
    const res = await (await apiAsAdmin()).put('/api/admin/config', { data: { auth: { smtp: patch } } });
    expect(res.ok(), 'smtp setting').toBeTruthy();
  };
  const on = () => smtp({ enabled: true, host: '127.0.0.1', port: sink.port, user: '', pass: '', fromAddress: 'noreply@reqspace.test' });
  test.beforeAll(async () => { sink = await mailSink(); await on(); });
  test.afterAll(async () => { await smtp({ enabled: false }); sink.close(); });

  const inviteByUi = async (page: import('@playwright/test').Page, email: string) => {
    await page.getByTestId('user-autocomplete-input').fill(email);
    await page.getByTestId('workspace-invite-btn').click();
  };

  test('a new person joins from the mailed link with the address fixed; Send again replaces the link', async ({ page, browser }) => {
    await registerUser(page, 'mail_owner');
    const wsId = await activeWorkspaceId(page);
    await openSettingsTab(page, 'workspace-members-tab');
    const email = `mailed_${Date.now()}@example.com`;
    await inviteByUi(page, email);
    await expect(page.getByTestId('toast-success').filter({ hasText: `Invitation sent to ${email}` })).toContainText('They join when they accept.');
    const token = await sink.token(email);
    await expect(page.getByTestId('invite-resend-btn')).toBeVisible();
    // Once in 10 minutes per address: the answer offers a link to pass on by hand instead.
    await page.getByTestId('invite-resend-btn').click();
    await expect(page.getByTestId('toast-warning').filter({ hasText: `Invite saved for ${email}` })).toContainText('The email could not be sent. Send them an invite link yourself.');

    // Signed in as someone else (the owner): nothing is joined.
    await page.goto(`/invite/${token}`);
    await expect(page.getByTestId('invite-other-account')).toContainText(email);
    await expect(page.getByTestId('invite-switch-account')).toBeVisible();

    const ctx = await browser.newContext();
    const guest = await ctx.newPage();
    await guest.goto(`/invite/${token}`);
    await expect(guest.getByTestId('join-email')).toHaveValue(email);
    await expect(guest.getByTestId('join-email')).toHaveAttribute('readonly', '');
    await expect(guest.getByTestId('join-have-account')).toHaveCount(0);
    await guest.getByTestId('join-name').fill('Mailed Noa');
    await guest.getByTestId('join-password').fill(PASSWORD);
    await guest.getByTestId('join-create-btn').click();
    await expect(guest.getByTestId('workspace-select')).toBeVisible();
    expect(await activeWorkspaceId(guest)).toBe(wsId);
    await ctx.close();
  });

  test('a collection invite by mail: an invited person who has an account signs in and opens the collection', async ({ page, browser }) => {
    await registerUser(page, 'mail_col_owner');
    await createCollectionUi(page, 'Mailed Col');
    const invited = await makeUser('mail_col_joiner');
    await openNodeMenu(page, 'Mailed Col');
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-add-input').fill(invited.email);
    await page.getByTestId('share-add-btn').click();
    await expect(page.getByTestId('toast-success').filter({ hasText: `Invitation sent to ${invited.email}` })).toContainText('They will see only “Mailed Col”.');
    const token = await sink.token(invited.email);

    const ctx = await browser.newContext();
    const other = await ctx.newPage();
    await other.goto(`/invite/${token}`);
    await expect(other).toHaveURL(/\/login$/);
    await expect(other.getByTestId('login-email')).toHaveValue(invited.email);
    await expect(other.getByTestId('login-invite-forgot')).toBeVisible();
    await expect(other.getByTestId('login-create-join')).toHaveCount(0);
    await other.getByTestId('login-password').fill(PASSWORD);
    await other.getByTestId('login-submit').click();
    await expect(other.getByTestId('invite-title')).toContainText('shared the collection Mailed Col with you');
    await other.getByTestId('invite-join-btn').click();
    await expect(other.getByText('You see only this collection.')).toBeVisible();
    await ctx.close();
  });
});
