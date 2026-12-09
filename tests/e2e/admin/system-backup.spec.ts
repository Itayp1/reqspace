import { test, expect, API_URL, expandAdminSections } from '../fixtures';
import { request as pwRequest } from '@playwright/test';
import { apiAsAdmin, loginAdminUi } from '../helpers';

const pw = (s: string) => Buffer.from(s).toString('base64');

test.describe('Full system backup (admin)', () => {
  test.use({ allowFpErrors: [/system\/export responded 401/] });
  test('an encrypted export can be checked and merged back; a wrong password is refused', async () => {
    const admin = await apiAsAdmin();
    const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1' } });
    expect(exp.status()).toBe(200);
    expect(exp.headers()['content-disposition']).toContain('.rqsx');
    const file = await exp.body();
    expect(file.toString()).not.toContain('passwordHash');

    const send = (path: string, password: string) => admin.post(path, { data: file, headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw(password) } });

    const wrong = await send('/api/admin/system/import/preview?mode=merge', 'not-the-password');
    expect(wrong.status()).toBe(422);

    const prev = await send('/api/admin/system/import/preview?mode=merge', 'backup-pass-1');
    expect(prev.status()).toBe(200);
    expect((await prev.json()).counts.users).toBeGreaterThan(0);

    const merged = await send('/api/admin/system/import?mode=merge&onConflict=keep', 'backup-pass-1');
    expect(merged.status(), await merged.text()).toBe(200);
    expect((await merged.json()).skipped.users).toBeGreaterThan(0);
  });

  test('a backup whose authentication tag was shortened is refused', async () => {
    const admin = await apiAsAdmin();
    const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1' } });
    expect(exp.status()).toBe(200);
    const envelope = JSON.parse((await exp.body()).toString());
    envelope.tag = Buffer.from(envelope.tag, 'base64').subarray(0, 4).toString('base64');
    const res = await admin.post('/api/admin/system/import/preview?mode=merge', {
      data: Buffer.from(JSON.stringify(envelope)),
      headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') },
    });
    expect(res.status()).toBe(422);
  });

  test('export needs a password of at least 8 characters and an admin', async ({ request }) => {
    const admin = await apiAsAdmin();
    expect((await admin.post('/api/admin/system/export', { data: { password: 'short' } })).status()).toBe(400);
    expect((await request.post('/api/admin/system/export', { data: { password: 'long-enough-pw' } })).status()).toBeGreaterThanOrEqual(401);
  });

  // A second admin account is made, exported, then given a different password (as on a target that already has it).
  async function backupWithChangedAdmin() {
    const admin = await apiAsAdmin();
    const email = `bk-admin-${Date.now()}@example.com`;
    const created = await admin.post('/api/admin/users', { data: { name: 'Backup Admin', email, password: 'backup-old-pw-1', isSuperAdmin: true } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1' } });
    const file = await exp.body();
    const mine = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.1.1' } });
    expect((await mine.post('/api/auth/login', { data: { email, password: 'backup-old-pw-1' } })).ok()).toBeTruthy();
    expect((await mine.post('/api/auth/change-password', { data: { currentPassword: 'backup-old-pw-1', newPassword: 'target-pw-22' } })).ok()).toBeTruthy();
    const send = (query: string) => admin.post(`/api/admin/system/import?mode=merge${query}`, { data: file, headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') } });
    const login = async (password: string) => (await (await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.2.2' } })).post('/api/auth/login', { data: { email, password } })).status();
    return { admin, email, file, send, login, old: mine, mine }; // `mine` holds the session that must die on overwrite
  }

  test('merge import needs a choice; keep leaves the target password, overwrite brings the backup password and ends old sessions', async () => {
    const { admin, email, file, send, login, old } = await backupWithChangedAdmin();
    const prev = await admin.post('/api/admin/system/import/preview?mode=merge', { data: file, headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') } });
    const body = await prev.json();
    expect(body.accountConflicts).toContainEqual({ email, existingIsSuperAdmin: true, backupIsSuperAdmin: true });
    expect(body.itemConflicts.workspaces).toBeGreaterThan(0);

    expect((await send('')).status()).toBe(400); // conflicts and no choice

    expect((await send('&onConflict=keep')).status()).toBe(200);
    expect(await login('backup-old-pw-1')).toBe(401);
    expect(await login('target-pw-22')).toBe(200);

    expect((await old.get('/api/auth/me')).status()).toBe(200);
    expect((await send('&onConflict=overwrite')).status()).toBe(200);
    expect(await login('backup-old-pw-1')).toBe(200);
    expect(await login('target-pw-22')).toBe(401);
    expect((await old.get('/api/auth/me')).status()).toBe(401);
  });

  test('the Import button stays disabled until keep or overwrite is chosen', async ({ page }) => {
    const { file } = await backupWithChangedAdmin();
    await loginAdminUi(page);
    await page.getByTestId('admin-dashboard-link').click();
    await page.getByTestId('admin-tab-settings').click();
    await expandAdminSections(page);
    await page.getByTestId('system-import-file').setInputFiles({ name: 'b.rqsx', mimeType: 'application/octet-stream', buffer: file });
    await page.getByTestId('system-import-password').fill('backup-pass-1');
    await page.getByTestId('system-import-preview-btn').click();
    await expect(page.getByTestId('system-import-conflicts')).toBeVisible();
    await expect(page.getByTestId('system-import-btn')).toBeDisabled();
    await page.getByTestId('system-import-on-conflict-keep').check();
    await expect(page.getByTestId('system-import-btn')).toBeEnabled();
    await page.getByTestId('system-import-on-conflict-overwrite').check();
    await page.getByTestId('system-import-btn').click();
    await expect(page.getByRole('alertdialog')).toContainText('Overwrite');
    await page.getByTestId('confirm-cancel-btn').click();
  });
});
