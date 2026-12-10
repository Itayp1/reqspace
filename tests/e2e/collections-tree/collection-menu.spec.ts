import { test, expect } from '../fixtures';
import { registerUser, createCollectionUi, openNodeMenu, addViaMenu } from '../helpers';

// Creates a collection named `name` in the user's personal workspace through the API and reloads.
async function seedCollection(page: import('@playwright/test').Page, name: string) {
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
  const ws = list.find((w: any) => w.isPersonal) ?? list[0];
  const wsId = ws.id ?? ws._id;
  expect((await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name } })).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
}

// QA-62: the collection menu is one flat list and "Edit" does not say what it edits.
test('QA-62: collection menu is grouped with separators and Edit is named', async ({ page }) => {
  await registerUser(page, 'qa62', 'Menu User');

  await page.getByTestId('new-collection-empty-btn').click();
  await page.getByTestId('prompt-input').fill('Menu Col');
  await page.getByTestId('prompt-submit').click();

  const node = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Menu Col') });
  await node.hover();
  await node.getByTestId('action-menu-btn').click();

  const menu = page.getByRole('menu', { name: 'Item actions menu' });
  await expect(menu.getByRole('separator').first()).toBeVisible();
  expect(await menu.getByRole('separator').count()).toBeGreaterThanOrEqual(3);
  await expect(menu.getByRole('menuitem', { name: 'Edit Settings' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Edit', exact: true })).toHaveCount(0);
});

// QA-03/04/61/62: the item menu groups its actions, names "Edit Settings", and truncated tree names have a tooltip.
test('collection menu is grouped with separators and names Edit Settings', async ({ page }) => {
  await registerUser(page, 'treemenu');
  await createCollectionUi(page, 'Menu Col With A Very Long Name That Will Be Truncated In The Sidebar');
  const name = 'Menu Col With A Very Long Name That Will Be Truncated In The Sidebar';
  await expect(page.getByTestId(`node-${name}`)).toHaveAttribute('title', name);
  await openNodeMenu(page, name);
  await expect(page.getByTestId('action-menu-edit-settings')).toBeVisible();
  await expect(page.getByTestId('action-menu-separator').first()).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCSS('opacity', '1');
});

test.describe('Collection menu and sort', () => {
  test('the collection menu drops New Request, Sort A-Z and Fork to Workspace; a folder menu drops New Request and Sort', async ({ page }) => {
    await registerUser(page, 'colmenu');
    await createCollectionUi(page, 'Menu Col');
    await openNodeMenu(page, 'Menu Col');
    await expect(page.getByTestId('action-menu-duplicate')).toBeVisible();
    await expect(page.getByTestId('action-menu-copy-to-workspace')).toBeVisible();
    for (const gone of ['new-request', 'sort-a-z', 'fork-to-workspace', 'duplicate-/-fork']) {
      await expect(page.getByTestId(`action-menu-${gone}`)).toHaveCount(0);
    }
    await page.keyboard.press('Escape');

    await addViaMenu(page, 'Menu Col', 'new-folder', 'Menu Folder');
    await openNodeMenu(page, 'Menu Folder');
    await expect(page.getByTestId('action-menu-new-folder')).toBeVisible();
    await expect(page.getByTestId('action-menu-new-request')).toHaveCount(0);
    await expect(page.getByTestId('action-menu-sort-a-z')).toHaveCount(0);
  });

});

test('a right-click menu closes when you right-click elsewhere or the window loses focus', async ({ page }) => {
  await registerUser(page, 'ctxopen');
  await seedCollection(page, 'Col');

  const menu = page.getByRole('menu');
  await page.getByTestId('node-Col').click({ button: 'right' });
  await expect(menu).toBeVisible();

  // Right-click on an area that has no menu of its own: the native menu would open, ours must close.
  await page.mouse.click(900, 10, { button: 'right' });
  await expect(menu).toBeHidden();

  // Window loses focus (alt-tab, click into an iframe).
  await page.getByTestId('node-Col').click({ button: 'right' });
  await expect(menu).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(menu).toBeHidden();
});

test('the gear next to a collection opens its settings without right-click', async ({ page }) => {
  await registerUser(page, 'gear');
  await seedCollection(page, 'Col');

  await page.getByTestId('node-Col').hover();
  await page.getByTestId('settings-Col').click();
  await expect(page.getByRole('dialog', { name: 'Edit collection Col' })).toBeVisible();
  await expect(page.getByTestId('group-edit-variables-tab')).toBeVisible();
});

test('"Validate against WSDL" is in the menu of a WSDL-imported request only, and runs the check on the Body tab', async ({ page }) => {
  await registerUser(page, 'vmenu');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  await seedCollection(page, 'Plain');
  await page.reload();
  await page.getByTestId('node-Svc').click();
  await page.getByTestId('node-S').click();
  await page.getByTestId('node-B').click();
  await page.getByTestId('node-Ping').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-validate')).toBeVisible();
  await page.getByTestId('context-menu-validate').click();
  await expect(page.getByTestId('validation-summary')).toBeVisible({ timeout: 30000 });
  // UX P2-6: a fresh request passes as generated.
  await expect(page.getByTestId('validation-summary')).toContainText('Valid against B · Ping');

  await page.getByTestId('node-Plain').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-validate')).toHaveCount(0);
});

/** SOAP-NEW-REQ: "New SOAP request…" on a collection (or folder) with a stored WSDL opens the operation picker. */
test('"New SOAP request…" picks operations of the stored WSDL and creates linked requests @electron', async ({ page }) => {
  await registerUser(page, 'soapnew');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element><xs:element name="Echo"><xs:complexType><xs:sequence><xs:element name="s" type="xs:string"/></xs:sequence></xs:complexType></xs:element><xs:element name="EchoResponse"><xs:complexType><xs:sequence><xs:element name="s" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:message name="EIn"><wsdl:part name="parameters" element="q:Echo"/></wsdl:message>
  <wsdl:message name="EOut"><wsdl:part name="parameters" element="q:EchoResponse"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation><wsdl:operation name="Echo"><wsdl:input message="q:EIn"/><wsdl:output message="q:EOut"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation><wsdl:operation name="Echo"><soap:operation soapAction="urn:q#Echo"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  await seedCollection(page, 'Plain');
  await page.reload();
  await page.getByTestId('node-Svc').click();
  await page.getByTestId('node-S').click();
  await page.getByTestId('node-B').click();
  await page.getByTestId('node-Svc').click({ button: 'right' });
  await page.getByTestId('context-menu-new-soap-request').click();
  const picker = page.getByTestId('soap-op-picker');
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(2);
  await expect(picker.getByTestId('soap-op-version')).toHaveText('SOAP 1.1');
  await expect(picker.getByTestId('soap-op-schema')).toHaveCount(0); // one WSDL: no picker for it
  await expect(picker.locator('[data-op$="#Ping"]')).toContainText('one-way');
  await expect(picker.locator('[data-op$="#Ping"]')).toContainText('1 in folder');
  await expect(picker.locator('[data-op$="#Echo"]')).toContainText('out tns:EchoResponse');
  await expect(picker.getByTestId('soap-op-target')).toHaveValue('auto');
  await picker.getByTestId('soap-op-search').fill('zzz');
  await expect(picker.getByTestId('soap-op-empty')).toBeVisible();
  await picker.getByTestId('soap-op-search').fill('urn:q#Echo');
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(1);
  await picker.getByTestId('soap-op-search').fill('');
  await expect(picker.getByTestId('soap-op-create')).toBeDisabled();
  await picker.locator('[data-op$="#Ping"] input').check();
  await expect(picker.getByTestId('soap-op-name')).toHaveValue('Ping (2)');
  await picker.getByTestId('soap-op-create').click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId('node-Ping (2)')).toBeVisible();
  await expect(page.getByTestId('request-url-input')).toContainText('http://example.test/q');
  // From a folder: it is the default target; several operations at once go there (keyboard: arrows + Space).
  await page.getByTestId('node-B').click({ button: 'right' });
  await page.getByTestId('context-menu-new-soap-request').click();
  await expect(picker.getByTestId('soap-op-target').locator('option:checked')).toHaveText('S / B');
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(2);
  await expect(picker.getByTestId('soap-op-search')).toBeFocused();
  await picker.getByTestId('soap-op-search').press('ArrowDown');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(picker.getByTestId('soap-op-create')).toHaveText('Create 2 requests');
  await picker.getByTestId('soap-op-create').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: 'Created 2 requests' })).toBeVisible();
  await expect(page.getByTestId('node-Ping (3)')).toBeVisible();
  await expect(page.getByTestId('node-Echo (2)')).toBeVisible();
  // A collection without a WSDL has no such item.
  await page.getByTestId('node-Plain').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-new-soap-request')).toHaveCount(0);
});

/** "New SOAP request…" used to show only after the collection had been expanded once in the session. */
test('"New SOAP request…" is offered on a WSDL collection that was never expanded', async ({ page }) => {
  await registerUser(page, 'soapnx');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  await seedCollection(page, 'Plain');
  await expect(page.getByTestId('node-S')).toHaveCount(0); // still collapsed
  await page.getByTestId('node-Svc').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-new-soap-request')).toBeVisible();
  await page.getByTestId('context-menu-new-soap-request').click();
  await expect(page.getByTestId('soap-op-picker').getByTestId('soap-op-row')).toHaveCount(1);
  await page.getByTestId('soap-op-cancel').click();
  await page.getByTestId('node-Plain').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-new-soap-request')).toHaveCount(0);
});

/** UX P2-16 + P3: picker load errors (Retry; a missing WSDL offers Import), the selection count, the toast, the Body tab. */
test.describe('SOAP operation picker states', () => {
// The 500 below is provoked on purpose.
test.use({ allowFpErrors: [/status code 500/] });
test('the SOAP operation picker: Retry on a load error, Import WSDL… when it is gone; hidden selections are said; Created N requests in S / B; a single request opens on Body', async ({ page }) => {
  await registerUser(page, 'soappick');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping" type="xs:int"/><xs:element name="Echo" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message><wsdl:message name="EIn"><wsdl:part name="parameters" element="q:Echo"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation><wsdl:operation name="Echo"><wsdl:input message="q:EIn"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation><wsdl:operation name="Echo"><soap:operation soapAction="urn:q#Echo"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  expect((await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } })).ok()).toBeTruthy();
  await page.reload();
  const picker = page.getByTestId('soap-op-picker');
  const openPicker = async () => { await page.getByTestId('node-Svc').click({ button: 'right' }); await page.getByTestId('context-menu-new-soap-request').click(); };
  // A server error is not "the WSDL is gone": its own state, with Retry.
  let fail = 500;
  await page.route(/\/api\/schemas\/[^/]+\/operations$/, (route) => (fail ? route.fulfill({ status: fail, contentType: 'application/json', body: '{"message":"boom"}' }) : route.fallback()));
  await openPicker();
  await expect(picker.getByTestId('soap-op-error')).toContainText('could not be loaded');
  await expect(picker.getByTestId('soap-op-schema-missing')).toHaveCount(0);
  fail = 0;
  await picker.getByTestId('soap-op-retry').click();
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(2);
  await picker.getByTestId('soap-op-cancel').click();
  // 404: the WSDL is gone; Import WSDL… opens the import on the WSDL tab.
  fail = 404;
  await openPicker();
  await expect(picker.getByTestId('soap-op-schema-missing')).toBeVisible();
  await picker.getByTestId('soap-op-import-wsdl').click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId('import-wsdl-text')).toBeVisible();
  await page.keyboard.press('Escape');
  fail = 0;
  // A selection hidden by the search is still counted, and the footer says so.
  await openPicker();
  await expect(picker.getByTestId('soap-op-search')).toHaveAttribute('placeholder', /…$/);
  // One focus ring (the field's border), not a second outline on the input inside it.
  await picker.getByTestId('soap-op-search').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(picker.getByTestId('soap-op-search')).toBeFocused();
  expect(await picker.getByTestId('soap-op-search').evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
  await picker.locator('[data-op$="#Ping"] input').check();
  await picker.getByTestId('soap-op-search').fill('Echo');
  await expect(picker.getByTestId('soap-op-selected')).toHaveText('1 selected (1 hidden by the search)');
  await picker.getByTestId('soap-op-search').fill('');
  await picker.locator('[data-op$="#Echo"] input').check();
  await picker.getByTestId('soap-op-create').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: 'Created 2 requests in S / B' })).toBeVisible();
  // One request: it opens on the Body tab (the sample body is what to edit).
  await openPicker();
  await picker.locator('[data-op$="#Echo"] input').check();
  await picker.getByTestId('soap-op-create').click();
  await expect(page.getByTestId('req-tab-body')).toHaveAttribute('aria-selected', 'true');
});
});

/** UX P1-4: on a phone the picker rows keep the operation name readable; the checkbox is a 24px target. */
test('the SOAP operation picker shows full operation names at 375px', async ({ page }) => {
  await registerUser(page, 'soapphone');
  const op = 'GetCustomerAccountStatementHistory';
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="PSvc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="${op}Request"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element><xs:element name="${op}Response" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:${op}Request"/></wsdl:message><wsdl:message name="Out"><wsdl:part name="parameters" element="q:${op}Response"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="${op}"><wsdl:input message="q:In"/><wsdl:output message="q:Out"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="${op}"><soap:operation soapAction="http://example.test/very/long/action/${op}"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  expect((await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } })).ok()).toBeTruthy();
  await page.reload();
  await page.getByTestId('node-PSvc').click({ button: 'right' });
  await page.getByTestId('context-menu-new-soap-request').click();
  await page.setViewportSize({ width: 375, height: 812 });
  const row = page.getByTestId('soap-op-picker').getByTestId('soap-op-row');
  await expect(row).toHaveCount(1);
  const name = row.getByTestId('soap-op-row-name');
  await expect(name).toHaveText(op);
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'name not cut').toBe(true);
  const box = await row.locator('input[type=checkbox]').boundingBox();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(24);
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'row does not overflow').toBe(true);
  // Tapping the meta line toggles the row.
  await row.locator('[id^="om-"]').click();
  await expect(row.locator('input[type=checkbox]')).toBeChecked();
});

/** WSDL-REFRESH: "Refresh WSDL…" sits after "New SOAP request…" on a WSDL collection and its service/port folders. */
test('"Refresh WSDL…" is in the menu of a WSDL collection and its folders, after "New SOAP request…"', async ({ page }) => {
  await registerUser(page, 'wsdlrefreshmenu');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="RSvc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="RS"><wsdl:port name="RP" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  expect((await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 'r.wsdl', content: wsdl }] } })).ok()).toBeTruthy();
  await seedCollection(page, 'PlainR');
  await page.getByTestId('node-RSvc').click();
  await page.getByTestId('node-RS').click();
  for (const node of ['RSvc', 'RS', 'RP']) {
    await page.getByTestId(`node-${node}`).click({ button: 'right' });
    const items = page.getByRole('menuitem');
    await expect(page.getByTestId('context-menu-refresh-wsdl')).toBeVisible();
    const labels = await items.allTextContents();
    expect(labels.findIndex((l) => l.includes('Refresh WSDL')), node).toBe(labels.findIndex((l) => l.includes('New SOAP request')) + 1);
    await page.keyboard.press('Escape');
  }
  await page.getByTestId('node-RSvc').click({ button: 'right' });
  await page.getByTestId('context-menu-refresh-wsdl').click();
  await expect(page.getByTestId('wsdl-refresh-dialog')).toBeVisible();
  await page.getByTestId('wsdl-refresh-cancel').click();
  await expect(page.getByTestId('wsdl-refresh-dialog')).toHaveCount(0);
  await page.getByTestId('node-PlainR').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-refresh-wsdl')).toHaveCount(0);
});
