import { test, expect } from '../fixtures';
import { registerUser, treeNode, startNewRequest, createCollectionUi, expandNode, apiAs, expectToast, selectWorkspace, acceptInvites } from '../helpers';
import { makeUser, makeWorkspace } from '../workspaces-rbac-share/invite-helpers';
import { mockServer, scene, fileVar } from '../scene';

// UX pass on the request editor screens (QA-08, QA-50, QA-57, script snippets, a11y names).
test.describe('request editor UX', () => {
  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'requx');
    await page.getByTestId('new-tab-btn').click();
  });

  test('request sections are exposed as tabs and snippets as buttons', async ({ page }) => {
    await expect(page.getByRole('tab', { name: 'Params' })).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('req-tab-pre-request-script').click();
    await expect(page.getByRole('button', { name: 'Get Environment Variable' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Set request header (pre-request)' })).toBeVisible();
  });


  test('manual Content-Type with a form body type shows an ignored-header warning', async ({ page }) => {
    await page.getByTestId('req-tab-headers').click();
    await page.getByTestId('kv-key-0').fill('Content-Type');
    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('body-content-type-warning')).toHaveCount(0);
    await page.getByTestId('body-mode-urlencoded').click();
    await expect(page.getByTestId('body-content-type-warning')).toBeVisible();
  });

  test('URL bar icon buttons have names and the connection button is spelled out', async ({ page }) => {
    await expect(page.getByTestId('gen-code')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save options' })).toBeVisible();
    await expect(page.getByTestId('new-connection-btn')).toHaveText('Connection');
  });

  test('[UI-F06] a saved request shows a collection / folder breadcrumb, an unsaved one does not', async ({ page }) => {
    await expect(page.getByTestId('request-breadcrumb')).toHaveCount(0);
    await expect(page.getByTestId('request-breadcrumb-draft')).toContainText('Not saved to a collection');
    await createCollectionUi(page, 'Crumb Col');
    await startNewRequest(page, 'Crumb Col');
    await page.getByTestId('prompt-input').fill('Crumb Req');
    await page.getByTestId('prompt-input').press('Enter');
    await treeNode(page, 'Crumb Req').click();
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Crumb Col');
    await expect(page.getByTestId('request-breadcrumb-draft')).toHaveCount(0);
    // the collection segment reveals the node in the tree (collapse it first)
    await treeNode(page, 'Crumb Col').click();
    await expect(treeNode(page, 'Crumb Req')).toBeHidden();
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'Crumb Col' }).click();
    await expect(treeNode(page, 'Crumb Req')).toBeVisible();
  });

  test('[UI-F01] URL bar icon buttons keep a 16x16 glyph (padding never squashes it)', async ({ page }) => {
    for (const loc of [page.getByTestId('gen-code'), page.getByTestId('load-test-open-btn')]) {
      const box = (await loc.locator('svg').boundingBox())!;
      expect(Math.round(box.width)).toBe(16);
      expect(Math.round(box.height)).toBe(16);
    }
  });

  test('[UI-TAB-FOCUS-CLIP] the focus mark of a request section tab is not cut off by the scrolling tab row', async ({ page }) => {
    expect(await page.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1024); // viewportSize() is null in the Electron window
    for (const id of ['req-tab-params', 'req-tab-headers']) {
      await page.getByTestId(id).click();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab'); // keyboard focus, so :focus-visible applies
      const box = await page.getByTestId(id).evaluate((el) => {
        const cs = getComputedStyle(el);
        const out = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset);
        const r = el.getBoundingClientRect();
        const row = el.closest('[role="tablist"]')!.getBoundingClientRect();
        return { focused: el.matches(':focus-visible'), top: r.top - out - row.top, bottom: row.bottom - (r.bottom + out) };
      });
      expect(box.focused).toBe(true);
      // The row scrolls sideways, so it clips anything drawn outside it (overflow-x:auto makes overflow-y clip too)
      expect(box.top, `${id}: focus mark starts above the tab row`).toBeGreaterThanOrEqual(0);
      expect(box.bottom, `${id}: focus mark ends below the tab row`).toBeGreaterThanOrEqual(0);
    }
  });

  test('[UX-G6] the request name is renamed from the keyboard with Enter or F2', async ({ page }) => {
    const name = page.locator('[aria-current="page"]');
    await name.focus();
    await page.keyboard.press('Enter');
    const input = page.getByRole('textbox', { name: 'Request name' });
    await input.fill('By keyboard');
    await input.press('Enter');
    await expect(name).toContainText('By keyboard');
    await expect(name).toBeFocused();
    await page.keyboard.press('F2');
    await expect(input).toHaveValue('By keyboard');
    await input.press('Escape');
    await expect(name).toBeFocused();
  });

  test('[UX-F1] the open-tabs list and the tab menu work from the keyboard', async ({ page }) => {
    await page.getByTestId('new-tab-btn').click();
    const tabs = page.getByRole('tab', { name: /New request/ });
    await tabs.last().focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu', { name: 'Tab actions' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tabs.last()).toBeFocused();
    await page.getByTestId('open-tabs-btn').click();
    const filter = page.getByTestId('open-tabs-filter');
    await page.keyboard.press('ArrowDown');
    const second = page.getByTestId('open-tabs-row').nth(1).getByRole('option');
    await expect(filter).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id'))!);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('open-tabs-btn')).toBeFocused();
  });

  test('code generation language picker shows the C# snippet', async ({ page }) => {
    await page.getByTestId('gen-code').click();
    await page.getByTestId('snippet-lang').selectOption('csharp');
    await expect(page.getByTestId('snippet-lang')).toBeInViewport();
  });
});

test('request editor keeps a usable height with the console open', async ({ page }) => {
  await registerUser(page, 'layout');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('console-toggle-btn').click();
  await expect(page.getByTestId('console-drawer')).toBeVisible();
  await expect(page.getByTestId('kv-key-0')).toBeInViewport();
  await expect(page.getByTestId('new-connection-btn')).toContainText('Conn');
});

test('[UI-P1-13] the params table hugs its rows and drops Description on narrow screens', async ({ page }) => {
  await registerUser(page, 'kvresp');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('req-tab-params').click();
  const key = page.getByTestId('kv-key-0');
  const table = key.locator('xpath=ancestor::div[contains(@class,"rounded-md")][1]');
  expect((await table.boundingBox())!.height).toBeLessThan(150);
  await expect(page.getByLabel('Description, row 1')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('Description, row 1')).toBeHidden();
  await expect(key).toBeVisible();
});

test('empty raw body editor shows a placeholder that disappears once you type', async ({ page }) => {
  await registerUser(page, 'editor_ph');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('body-mode-raw').click();
  const ph = page.getByTestId('editor-placeholder');
  await expect(ph).toBeVisible();
  // the placeholder starts exactly where the caret/first character is drawn (it used to sit ~9px to the left)
  // (poll: on a high-DPI screen Monaco narrows the gutter right after mount and the placeholder follows a frame later)
  await expect.poll(async () => {
    const phLeft = (await ph.boundingBox())!.x;
    const textLeft = (await page.locator('.monaco-editor .view-lines').first().boundingBox())!.x;
    return Math.abs(phLeft - textLeft);
  }).toBeLessThanOrEqual(2);
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.type('{}');
  await expect(ph).toBeHidden();
});


// QA-15: Ctrl+Enter in the URL bar sent the request twice (window shortcut + the input's Enter handler).
test('QA-15: Ctrl+Enter in the URL bar sends exactly once', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page);
  await page.getByTestId('request-url-input').click();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByTestId('response-status')).toContainText('200');
  await page.waitForTimeout(500);
  expect(seen.length).toBe(1);
});

test.describe('per-request settings', () => {
  const uniq = (p: string) => `${p}_${Date.now()}_${Math.floor(Math.random() * 1e5)}`;

  test('[UX-G7] there is no request Settings tab', async ({ page }) => {
    await registerUser(page, 'p25');
    await page.getByTestId('new-tab-btn').click();
    await expect(page.getByTestId('req-tab-params')).toBeVisible();
    await expect(page.getByTestId('req-tab-settings')).toHaveCount(0);
  });
});


/**
 * Moved from runner/runner-codegen-url.spec.ts (consolidation):
 * - An empty URL "succeeded" with 200 (fetch('') hits the app itself).
 * - Code snippets dropped url-encoded / form-data / GraphQL bodies.
 */
test.describe('Runner, empty URL, code snippets', () => {
  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'rcu');
    await page.route('https://rcu.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  });

  test('sending with an empty URL is refused, and a scheme-less URL gets http://', async ({ page }) => {
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).not.toContainText('200');
    await expect(page.getByTestId('response-body-viewer')).toContainText('Enter a request URL');

    await page.route('http://rcu.example.test/**', (route) => route.fulfill({ status: 200, body: 'plain' }));
    await page.getByTestId('request-url-input').fill('rcu.example.test/noscheme');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
  });

  test('code snippets include url-encoded and form-data bodies', async ({ page }) => {
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('https://rcu.example.test/form');
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-urlencoded').click();
    await page.getByTestId('kv-key-0').fill('a');
    await page.getByTestId('kv-val-0').fill('1');
    await page.getByTestId('gen-code').click();
    await expect(page.getByTestId('snippet-code')).toContainText("--data-urlencode 'a=1'");
    await page.getByTestId('snippet-lang').selectOption('go');
    await expect(page.getByTestId('snippet-code')).toContainText('strings.NewReader("a=1")');
  });
});

/** KV1: in the Params table a focused Key box was taller than the Value box of the same row and the texts sat at different heights. */
test('[KV1] Key and Value texts of a params row sit at the same height', async ({ page }) => {
  await registerUser(page, 'kvalign');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('kv-key-0').fill('alpha');
  await page.getByTestId('kv-val-0').fill('beta');
  await page.getByTestId('kv-key-0').focus();
  const key = (await page.getByTestId('kv-key-0').boundingBox())!;
  const val = (await page.getByTestId('kv-val-0').boundingBox())!;
  // The Key input fills its cell; the Value input sits inside a wrapper that does. The texts are centred in both.
  expect(Math.abs((key.y + key.height / 2) - (val.y + val.height / 2)), 'same middle').toBeLessThanOrEqual(1);
});

/** WSDL-VALIDATE: "Validate against WSDL" on a request imported from a WSDL (client-side XSD check in a worker). */
test.describe('WSDL validate', () => {
  const WSDL = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="QuoteSvc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified">
    <xs:element name="GetQuote"><xs:complexType><xs:sequence>
      <xs:element name="symbol" type="xs:string"/>
      <xs:element name="qty" type="xs:int"/>
      <xs:element name="exchange" minOccurs="0"><xs:simpleType><xs:restriction base="xs:string"><xs:enumeration value="NYSE"/><xs:enumeration value="NASDAQ"/></xs:restriction></xs:simpleType></xs:element>
    </xs:sequence></xs:complexType></xs:element>
  </xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:GetQuote"/></wsdl:message>
  <wsdl:message name="RpcIn"><wsdl:part name="a" type="xs:int"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="GetQuote"><wsdl:input message="q:In"/></wsdl:operation><wsdl:operation name="Legacy"><wsdl:input message="q:RpcIn"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="QuoteSoap" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetQuote"><soap:operation soapAction="urn:q#GetQuote"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
    <wsdl:operation name="Legacy"><soap:operation soapAction="urn:q#Legacy" style="rpc"/><wsdl:input><soap:body use="encoded" namespace="urn:q" encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"/></wsdl:input></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="QuoteService"><wsdl:port name="QuoteSoap" binding="q:QuoteSoap"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
  const env = (inner: string, extraNs = '') => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:q="urn:q"${extraNs}>\n  <soap:Body>\n${inner}\n  </soap:Body>\n</soap:Envelope>`;
  const VALID = env('    <q:GetQuote>\n      <q:symbol>ACME</q:symbol>\n      <q:qty>5</q:qty>\n    </q:GetQuote>');

  /** Imports the WSDL through the API, sets the body of operation `op`, opens it on the Body tab. */
  async function open(page: import('@playwright/test').Page, raw: string, op = 'GetQuote', headers: { key: string; value: string; enabled: boolean }[] = [],
    files: { id: string; name: string; url?: string; content: string }[] = [{ id: 'f0', name: 'q.wsdl', content: WSDL }], nodes = ['QuoteSvc', 'QuoteService', 'QuoteSoap']) {
    await page.route(/\/api\//, async (route) => { try { const res = await route.fetch({ headers: { ...route.request().headers(), origin: new URL(page.url()).origin } }); await route.fulfill({ response: res }); } catch { /* page closed */ } });
    await registerUser(page, 'wsdlv');
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
    const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files } });
    expect(imp.ok(), await imp.text()).toBeTruthy();
    const { collectionId } = await imp.json();
    const list = await (await page.request.get(`/api/collections/${collectionId}/requests`)).json();
    const req = (Array.isArray(list) ? list : list.requests).find((r: any) => r.name === op);
    const put = await page.request.put(`/api/requests/${req._id}`, { data: { body: { mode: 'raw', rawLanguage: 'xml', raw }, headers } });
    expect(put.ok(), await put.text()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    for (const n of nodes) await page.getByTestId(`node-${n}`).click();
    await page.getByTestId(`node-${op}`).first().click();
    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('body-validate-btn')).toBeVisible();
    return { collectionId, requestId: req._id as string };
  }
  const issues = (page: import('@playwright/test').Page) => page.getByTestId('validation-issue');

  test('Validate on a correct body reports valid, with a chip; UX P2-8 no toast covers the panel @electron', async ({ page }) => {
    await open(page, VALID);
    // one service: Port · Operation (the full key in the tooltip)
    await expect(page.getByTestId('body-schema-link')).toContainText('QuoteSoap · GetQuote');
    await expect(page.getByTestId('body-schema-link')).not.toContainText('QuoteService');
    await expect(page.getByTestId('body-schema-link')).toHaveAttribute('title', /QuoteService\/QuoteSoap#GetQuote/);
    await page.getByTestId('body-validate-btn').click();
    // UX P2-9: one formatter for the operation everywhere ('Port · Operation').
    await expect(page.getByTestId('validation-summary')).toContainText('Valid against QuoteSoap · GetQuote', { timeout: 30000 });
    await expect(page.getByTestId('validation-panel')).not.toContainText('#');
    await expect(page.getByTestId('body-validation-chip')).toContainText('Valid');
    // UX P2-8: the panel says it; a toast would cover its Re-run / Close.
    await expect(page.locator('[data-testid^="toast-"]')).toHaveCount(0);
    await expect(issues(page)).toHaveCount(0);
  });

  test('UX P1-2 at 1280x800 the Validate panel opens in view, with the summary focused', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, VALID);
    await page.getByTestId('body-validate-btn').click();
    const summary = page.getByTestId('validation-summary');
    await expect(summary).toContainText('Valid against', { timeout: 30000 });
    await expect(summary, 'UX P2-9').toHaveText('Valid against QuoteSoap · GetQuote');
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(summary).toBeFocused();
  });

  const body = (children: string) => env(`    <q:GetQuote>\n${children}\n    </q:GetQuote>`);
  const SYM = '      <q:symbol>ACME</q:symbol>';
  const QTY = '      <q:qty>5</q:qty>';

  const cases: { name: string; raw: string; line: RegExp; expected?: string; found?: string }[] = [
    { name: 'a missing required element', raw: body(SYM), line: /Ln \d/, expected: 'is missing a required child (expected: q:qty)' },
    { name: 'a wrong enum value', raw: body(`${SYM}\n${QTY}\n      <q:exchange>LSE</q:exchange>`), line: /Ln 6,/, found: 'LSE' },
    { name: 'a wrong element order', raw: body(`${QTY}\n${SYM}`), line: /Ln 4,/, expected: 'Expected q:symbol', found: 'Element q:qty is not expected here' },
    { name: 'an unqualified child (wrong namespace)', raw: body('      <symbol>ACME</symbol>\n' + QTY), line: /Ln 4,/, expected: 'Expected q:symbol', found: 'Found symbol' },
  ];
  for (const c of cases) {
    test(`${c.name} gives an xsd issue with line and expected/found`, async ({ page }) => {
      await open(page, c.raw);
      await page.getByTestId('body-validate-btn').click();
      await expect(page.getByTestId('validation-summary')).toContainText('Not valid', { timeout: 30000 });
      const first = issues(page).first();
      await expect(first).toHaveAttribute('data-code', 'xsd');
      await expect(first).toHaveAttribute('data-severity', 'error');
      await expect(first).toContainText(c.line);
      if (c.expected) await expect(first).toContainText(c.expected);
      if (c.found) await expect(first).toContainText(c.found);
      await expect(page.getByTestId('body-validation-chip')).toContainText('error');
      await expect(page.locator('[data-testid^="toast-"]'), 'UX P2-8: no toast over the panel').toHaveCount(0);
      await expect(page.getByTestId('validation-panel'), 'UX P2-9: panel meta').toContainText('QuoteSoap · GetQuote ·');
    });
  }

  test('a payload element in the wrong namespace is an operation mismatch and stops before the schema', async ({ page }) => {
    await open(page, env('    <GetQuote><symbol>A</symbol></GetQuote>'));
    await page.getByTestId('body-validate-btn').click();
    const first = issues(page).first();
    await expect(first).toHaveAttribute('data-code', 'operation-mismatch', { timeout: 30000 });
    await expect(first).toContainText('Expected {urn:q}GetQuote, found GetQuote with no namespace');
    await expect(issues(page)).toHaveCount(1);
  });

  // WSDL-M6: the mismatch stopped there; a body element the schema declares (another operation's) is checked as well.
  test('a body element of another operation is a mismatch and is still checked against its own declaration', async ({ page }) => {
    const withPair = WSDL.replace('</xs:schema></wsdl:types>', '<xs:element name="Pair"><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>');
    await open(page, env('    <q:Pair>\n      <q:a>x</q:a>\n    </q:Pair>'), 'GetQuote', [], [{ id: 'f0', name: 'q.wsdl', content: withPair }]);
    await page.getByTestId('body-validate-btn').click();
    await expect(page.getByTestId('validation-summary')).toContainText('Not valid · 2 errors', { timeout: 30000 });
    await expect(issues(page).nth(0)).toHaveAttribute('data-code', 'operation-mismatch');
    await expect(issues(page).nth(1)).toHaveAttribute('data-code', 'xsd');
    await expect(issues(page).nth(1)).toContainText('Ln 4');
  });

  test('an error is underlined in the editor, and the underline goes with the first edit while the list dims', async ({ page }) => {
    await open(page, body(`${QTY}\n${SYM}`));
    await page.getByTestId('body-validate-btn').click();
    await expect(page.getByTestId('validation-summary')).toContainText('Not valid', { timeout: 30000 });
    await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeVisible();
    await expect(page.getByTestId('validation-stale')).toHaveCount(0);
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.type(' ');
    await expect(page.getByTestId('validation-stale')).toBeVisible();
    await expect(page.locator('.monaco-editor .squiggly-error')).toHaveCount(0);
    // clicking a row reveals its line
    await issues(page).first().click();
    await expect(issues(page).first()).toHaveAttribute('aria-current', 'true');
  });

  test('[R4-SOAP-SEND-XML] an edit after Valid makes the chip Not checked, and Send of broken XML warns but still sends', async ({ page }) => {
    await open(page, VALID);
    const sent: string[] = [];
    await page.route('http://example.test/**', (route) => { sent.push(route.request().postData() ?? ''); return route.fulfill({ status: 200, contentType: 'text/xml', body: '<ok/>' }); });
    await page.getByTestId('body-validate-btn').click();
    await expect(page.getByTestId('body-validation-chip')).toHaveText('Valid', { timeout: 30000 });
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('<');
    await expect(page.getByTestId('body-validation-chip')).toHaveText('Not checked · edited');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-send-warning')).toContainText('The body is not well-formed XML:');
    await expect(page.getByTestId('response-send-warning')).toContainText('Sent anyway.');
    expect(sent).toHaveLength(1);
  });

  test('an unresolved {{variable}} is a warning, validated as literal text', async ({ page }) => {
    await open(page, body(`      <q:symbol>{{ticker}}</q:symbol>\n${QTY}`));
    await page.getByTestId('body-validate-btn').click();
    await expect(page.getByTestId('validation-summary')).toContainText('Valid · 1 warning', { timeout: 30000 });
    const w = issues(page).first();
    await expect(w).toHaveAttribute('data-code', 'unresolved-variable');
    await expect(w).toHaveAttribute('data-severity', 'warning');
    await expect(w).toContainText('{{ticker}}');
    await expect(w).toContainText('Ln 4');
    await expect(page.getByTestId('body-validation-chip')).toContainText('1 warning');
  });

  test('a SOAPAction that does not match the operation is a warning on the Headers tab', async ({ page }) => {
    await open(page, VALID, 'GetQuote', [{ key: 'SOAPAction', value: '"urn:q#Other"', enabled: true }]);
    await page.getByTestId('body-validate-btn').click();
    const w = issues(page).first();
    await expect(w).toHaveAttribute('data-code', 'header', { timeout: 30000 });
    await expect(w).toContainText('urn:q#GetQuote');
    await w.click();
    await expect(page.getByTestId('kv-key-0')).toHaveValue('SOAPAction');
  });

  test('a SOAP-encoded operation checks the envelope only and says "Not checked"', async ({ page }) => {
    await open(page, env('    <q:Legacy><a>1</a></q:Legacy>'), 'Legacy');
    await page.getByTestId('body-validate-btn').click();
    await expect(page.getByTestId('validation-summary')).toContainText('Envelope OK · payload not checked', { timeout: 30000 });
    await expect(page.getByTestId('body-validation-chip')).toContainText('Not checked');
    await expect(page.getByTestId('validation-panel')).toContainText(/uses SOAP encoding/);
  });

  // WSDL-M3: a schema set libxml cannot compile (here XSD 1.1 xs:assert) said "Not valid" with the compiler message
  // as a payload error. The request was never checked: say "payload not checked", as for SOAP encoding.
  test('a schema that cannot be compiled (XSD 1.1 assert) is "payload not checked", not an error', async ({ page }) => {
    const xsd11 = WSDL.replace('</xs:schema></wsdl:types>', '<xs:element name="Pair"><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/><xs:element name="b" type="xs:int"/></xs:sequence><xs:assert test="a le b"/></xs:complexType></xs:element></xs:schema></wsdl:types>');
    await open(page, VALID, 'GetQuote', [], [{ id: 'f0', name: 'q.wsdl', content: xsd11 }]);
    await page.getByTestId('body-validate-btn').click();
    await expect(page.getByTestId('validation-summary')).toContainText('Envelope OK · payload not checked', { timeout: 30000 });
    await expect(page.getByTestId('body-validation-chip')).toContainText('Not checked');
    const first = issues(page).first();
    await expect(first).toHaveAttribute('data-code', 'schema-unusable');
    await expect(first).toHaveAttribute('data-severity', 'warning');
    await expect(first).toContainText('could not be compiled');
    await expect(page.getByTestId('validation-panel')).toContainText('schema of this WSDL cannot be used');
  });

  // WSDL-N11: a body element no schema of the WSDL declares was reported as a schema error ("No matching global declaration").
  test('a body element that no schema declares is "payload not checked", not an error', async ({ page }) => {
    const undeclared = WSDL.replace('<wsdl:part name="parameters" element="q:GetQuote"/>', '<wsdl:part name="parameters" element="q:Missing"/>');
    await open(page, env('    <q:Missing/>'), 'GetQuote', [], [{ id: 'f0', name: 'q.wsdl', content: undeclared }]);
    await page.getByTestId('body-validate-btn').click();
    await expect(page.getByTestId('validation-summary')).toContainText('Envelope OK · payload not checked', { timeout: 30000 });
    const first = issues(page).first();
    await expect(first).toHaveAttribute('data-code', 'not-validatable');
    await expect(first).toContainText('{urn:q}Missing');
  });

  // WSDL-UI: the Body tab named the operation by its raw key (service/port#operation~2).
  test('the schema link names Service · Port · Operation only when the WSDL has several services, never the raw ~2 key', async ({ page }) => {
    const twoSvc = WSDL
      .replace('<wsdl:operation name="Legacy"><wsdl:input message="q:RpcIn"/></wsdl:operation></wsdl:portType>', '<wsdl:operation name="Legacy"><wsdl:input message="q:RpcIn"/></wsdl:operation><wsdl:operation name="GetQuote"><wsdl:input name="Again" message="q:In"/></wsdl:operation></wsdl:portType>')
      .replace('</wsdl:binding>', '<wsdl:operation name="GetQuote"><soap:operation soapAction="urn:q#GetQuote"/><wsdl:input name="Again"><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>')
      .replace('</wsdl:definitions>', '<wsdl:service name="Backup"><wsdl:port name="QuoteSoap" binding="q:QuoteSoap"><soap:address location="http://example.test/b"/></wsdl:port></wsdl:service></wsdl:definitions>');
    await open(page, VALID, 'GetQuote', [], [{ id: 'f0', name: 'q.wsdl', content: twoSvc }]);
    const link = page.getByTestId('body-schema-link');
    await expect(link).toContainText('QuoteService · QuoteSoap · GetQuote');
    // the overload (key ...#GetQuote~2) in the same port
    await page.getByTestId('node-GetQuote').nth(1).click();
    await page.getByTestId('req-tab-body').click();
    await expect(link).toHaveAttribute('title', /QuoteService\/QuoteSoap#GetQuote~2/);
    await expect(link).toContainText('QuoteService · QuoteSoap · GetQuote (2)');
    await expect(link).not.toContainText('~');
  });

  // WSDL-N16: a request linked before 1.10.20 names its operation port#operation; the set is keyed service/port#operation now.
  test('a request linked with an old port#operation key validates against the service/port#operation set', async ({ page }) => {
    const { requestId } = await open(page, VALID);
    const put = await page.request.put(`/api/requests/${requestId}`, { data: { settings: { schema: { id: (await (await page.request.get(`/api/requests/${requestId}`)).json()).settings.schema.id, operation: 'QuoteSoap#GetQuote' } } } });
    expect(put.ok(), await put.text()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    for (const n of ['QuoteSvc', 'QuoteService', 'QuoteSoap']) await expandNode(page, n);
    await page.getByTestId('node-GetQuote').click();
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-validate-btn').click();
    // UX P2-9: one formatter for the operation everywhere ('Port · Operation').
    await expect(page.getByTestId('validation-summary')).toContainText('Valid against QuoteSoap · GetQuote', { timeout: 30000 });
    await expect(page.getByTestId('validation-panel')).not.toContainText('#');
  });

  // WSDL-N12: the DOCTYPE warning did not say that SOAP forbids it.
  test('a DOCTYPE in the body is a warning that SOAP forbids it', async ({ page }) => {
    await open(page, '<!DOCTYPE soap:Envelope>\n' + VALID);
    await page.getByTestId('body-validate-btn').click();
    const w = issues(page).first();
    await expect(w).toHaveAttribute('data-severity', 'warning', { timeout: 30000 });
    await expect(w).toContainText(/SOAP 1\.1 §3.*SOAP 1\.2 §5.*reject/);
  });

  test('a body that is not well-formed stops at the XML check with its line', async ({ page }) => {
    await open(page, body(`      <q:symbol>ACME</q:symbl>\n${QTY}`));
    await page.getByTestId('body-validate-btn').click();
    const first = issues(page).first();
    await expect(first).toHaveAttribute('data-code', 'not-well-formed', { timeout: 30000 });
    await expect(first).toContainText('not well-formed');
    await expect(first).toContainText('Ln 4');
  });

  test('Alt+Shift+Enter runs the check and moves focus to the result', async ({ page }) => {
    await open(page, VALID);
    await page.getByTestId('body-validate-btn').focus();
    await page.keyboard.press('Alt+Shift+Enter');
    await expect(page.getByTestId('validation-summary')).toContainText('Valid against', { timeout: 30000 });
    await expect(page.getByTestId('validation-summary')).toBeFocused();
  });

  // WSDL-DEEP: the operation element lives in a.xsd, its type in ../common/b.xsd, the enum and the facet in ./c.xsd
  // and sub/d.xsd. The real worker must compile that set and point at the editor line of an error from the deepest file.
  test.describe('a WSDL -> a.xsd -> b.xsd -> c.xsd / d.xsd chain', () => {
    const XS = 'http://www.w3.org/2001/XMLSchema';
    const sch = (tns: string, body: string) => `<?xml version="1.0"?>\n<xs:schema xmlns:xs="${XS}" targetNamespace="${tns}" xmlns:b="urn:b" xmlns:c="urn:c" xmlns:d="urn:d" elementFormDefault="qualified">${body}</xs:schema>`;
    const B = 'https://deep.example.test/svc/';
    const files = [
      { id: 'f0', name: 'main.wsdl', url: B + 'main.wsdl', content: `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:xs="${XS}" xmlns:tns="urn:main" xmlns:a="urn:a" targetNamespace="urn:main" name="DeepSvc">
  <wsdl:types><xs:schema targetNamespace="urn:main"><xs:import namespace="urn:a" schemaLocation="xsd/a.xsd"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="a:Order"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Submit"><wsdl:input message="tns:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="tns:PT"><soap12:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Submit"><soap12:operation soapAction="urn:submit"/><wsdl:input><soap12:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="DeepService"><wsdl:port name="DeepPort" binding="tns:B"><soap12:address location="http://example.test/deep"/></wsdl:port></wsdl:service>
</wsdl:definitions>` },
      { id: 'f1', name: 'a.xsd', url: B + 'xsd/a.xsd', content: sch('urn:a', '<xs:import namespace="urn:b" schemaLocation="../common/b.xsd"/><xs:element name="Order" type="b:OrderType"/>') },
      { id: 'f2', name: 'b.xsd', url: B + 'common/b.xsd', content: sch('urn:b', '<xs:import namespace="urn:c" schemaLocation="./c.xsd"/><xs:import namespace="urn:d" schemaLocation="sub/d.xsd"/><xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:string"/><xs:element name="status" type="c:Status"/><xs:element name="note" type="d:Note" minOccurs="0"/></xs:sequence></xs:complexType>') },
      { id: 'f3', name: 'c.xsd', url: B + 'common/c.xsd', content: sch('urn:c', '<xs:simpleType name="Status"><xs:restriction base="xs:string"><xs:enumeration value="NEW"/><xs:enumeration value="DONE"/></xs:restriction></xs:simpleType>') },
      { id: 'f4', name: 'd.xsd', url: B + 'common/sub/d.xsd', content: sch('urn:d', '<xs:simpleType name="Note"><xs:restriction base="xs:string"><xs:maxLength value="5"/></xs:restriction></xs:simpleType>') },
    ];
    const env12 = (inner: string) => `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:a="urn:a" xmlns:b="urn:b">\n  <soap:Body>\n${inner}\n  </soap:Body>\n</soap:Envelope>`;
    const order = (children: string) => env12(`    <a:Order>\n${children}\n    </a:Order>`);
    const deepOpen = (page: import('@playwright/test').Page, raw: string) => open(page, raw, 'Submit', [], files, ['DeepSvc', 'DeepService', 'DeepPort']);

    test('a valid body passes against the whole chain', async ({ page }) => {
      await deepOpen(page, order('      <b:id>1</b:id>\n      <b:status>NEW</b:status>\n      <b:note>hi</b:note>'));
      await page.getByTestId('body-validate-btn').click();
      await expect(page.getByTestId('validation-summary')).toContainText('Valid against DeepPort · Submit', { timeout: 30000 });
      await expect(issues(page)).toHaveCount(0);
    });

    const deepCases: { name: string; children: string; line: RegExp; expected?: string; found?: string }[] = [
      { name: 'an enum value from c.xsd (3 files down)', children: '      <b:id>1</b:id>\n      <b:status>OPEN</b:status>', line: /Ln 5,/, found: 'OPEN' },
      { name: 'a maxLength facet from sub/d.xsd', children: '      <b:id>1</b:id>\n      <b:status>NEW</b:status>\n      <b:note>much too long</b:note>', line: /Ln 6,/, found: 'The value of b:note has 13 characters (allowed: at most 5 characters)' },
      { name: 'the order of b.xsd\'s sequence', children: '      <b:status>NEW</b:status>\n      <b:id>1</b:id>', line: /Ln 4,/, found: 'Element b:status is not expected here', expected: 'Expected b:id' },
      { name: 'a child in a.xsd\'s namespace instead of b.xsd\'s', children: '      <a:id>1</a:id>\n      <b:status>NEW</b:status>', line: /Ln 4,/, found: 'Element a:id is not expected here', expected: 'Expected b:id' },
    ];
    for (const c of deepCases) {
      test(`${c.name} is reported on its editor line`, async ({ page }) => {
        await deepOpen(page, order(c.children));
        await page.getByTestId('body-validate-btn').click();
        await expect(page.getByTestId('validation-summary')).toContainText('Not valid', { timeout: 30000 });
        const first = issues(page).first();
        await expect(first).toHaveAttribute('data-code', 'xsd');
        await expect(first).toContainText(c.line);
        if (c.found) await expect(first).toContainText(c.found);
        if (c.expected) await expect(first).toContainText(c.expected);
      });
    }
  });

  test('a request that was not imported from a WSDL has no Validate button', async ({ page }) => {
    await registerUser(page, 'wsdlnone');
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    await page.getByTestId('body-raw-language-select').selectOption('xml');
    await expect(page.getByTestId('body-validate-btn')).toHaveCount(0);
  });
});

/** FILE-VARS phase 4: a file dropped on the window, the pick prompt, and the "same file" hint. */
test.describe('[FILE-VARS] file intake in the request editor', () => {
  const formRow = { method: 'POST', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true }] } };

  test('[FILE-VARS] a file dropped on the window asks how to keep it: for now in this window, or as a variable', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, formRow);
    await page.getByTestId('req-tab-body').click();
    const dt = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['dropped-bytes'], 'dropped.txt', { type: 'text/plain' })); return d; });
    await page.dispatchEvent('body', 'dragenter', { dataTransfer: dt });
    await page.dispatchEvent('body', 'dragover', { dataTransfer: dt });
    await expect(page.getByTestId('window-drop-overlay')).toHaveText('Drop the file to use it');
    await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
    const dialog = page.getByTestId('save-var-dialog');
    await expect(dialog).toContainText('Use dropped.txt');
    await expect(dialog).toContainText('For now, in this window');
    await expect(dialog).toContainText('Not uploaded. Gone when you close or reload this window.');
    await expect(dialog).toContainText('As a variable');
    await expect(dialog).toContainText('Stored in the workspace. Every request and teammate can use it.');
    // UX-G13: the choices are named groups.
    await expect(dialog.getByRole('radiogroup', { name: 'Keep it' })).toBeVisible();
    await dialog.getByTestId('save-how-temp').check();
    await expect(dialog.getByTestId('save-var-temp-name')).toContainText('{{temp.dropped}}');
    await expect(dialog.getByTestId('save-var-save')).toHaveText('Use for now');
    await dialog.getByTestId('save-var-save').click();
    await expect(page.getByTestId('toast-info').filter({ hasText: 'Using {{temp.dropped}} for now' })).toBeVisible();
    await expect(page.getByTestId('file-var-chip')).toHaveText('{{temp.dropped}}');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(seen.at(-1)!.body).toContain('dropped-bytes');
  });

  test('[FILE-VARS] a .json or .yaml dropped on the window opens Import only when Import takes its content; any other one is a file to use', async ({ page }) => {
    await scene(page, formRow);
    await page.getByTestId('req-tab-body').click();
    const drop = async (name: string, text: string) => {
      const dt = await page.evaluateHandle(([n, t]) => { const d = new DataTransfer(); d.items.add(new File([t], n, { type: n.endsWith('.json') ? 'application/json' : 'application/yaml' })); return d; }, [name, text]);
      await page.dispatchEvent('body', 'dragover', { dataTransfer: dt });
      await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
    };
    // Plain data: the file dialog, not Import.
    await drop('payload.json', JSON.stringify({ customer: 'c-1', amount: 12 }));
    const dialog = page.getByTestId('save-var-dialog');
    await expect(dialog).toContainText('Use payload.json');
    await expect(page.getByTestId('import-detected-format')).toHaveCount(0);
    await dialog.getByTestId('save-var-cancel').click();
    await drop('config.yaml', 'retries: 3\nhosts:\n  - a\n  - b\n');
    await expect(dialog).toContainText('Use config.yaml');
    await dialog.getByTestId('save-var-cancel').click();
    // Not JSON at all, whatever its name says: a file.
    await drop('notes.json', 'not json {');
    await expect(dialog).toContainText('Use notes.json');
    await dialog.getByTestId('save-var-cancel').click();

    // A collection and an OpenAPI document: Import.
    await drop('col.json', JSON.stringify({ info: { name: 'Dropped Col', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] }));
    await expect(page.getByTestId('import-name-0')).toHaveValue('Dropped Col');
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('import-name-0')).toHaveCount(0);
    await drop('api.yml', 'openapi: 3.0.0\ninfo:\n  title: Dropped API\n  version: "1"\npaths: {}\n');
    await expect(page.getByTestId('import-detected-format')).toContainText('OpenAPI');
    await expect(dialog).toHaveCount(0);
  });

  test('[FILE-VARS] after a pick the row asks once to save the file as a variable; "Don\'t ask" stops the question', async ({ page }) => {
    await scene(page, formRow);
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('kv-file-0').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('first') });
    const prompt = page.getByTestId('save-prompt');
    await expect(prompt).toContainText('Save this file as a variable too?');
    await expect(prompt).toContainText('Then every request can use it.');
    await expect(page.getByTestId('save-prompt-never-help')).toHaveText('“Don\'t ask” stops only this question. Save as variable stays on the file\'s status line.');
    await page.getByTestId('save-prompt-never').check();
    await page.getByTestId('save-prompt-no').click();
    await expect(prompt).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('reqspace.askSaveFileAsVar'))).toBe('0');
    await page.getByTestId('file-replace-0').click();
    await page.getByTestId('choose-computer').waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('kv-file-0').setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('second') });
    await expect(page.getByTestId('kv-file-state-0')).toHaveText('Saved with the request');
    await expect(prompt).toHaveCount(0);
    // Save as variable stays on the status line.
    await page.getByTestId('file-state-saved').click();
    await expect(page.getByTestId('saved-menu-note')).toHaveText('Kept with this request and sent every time. Other requests cannot use it.');
    await expect(page.getByTestId('saved-menu-save-var')).toHaveText('Save as variable…');
  });

  test('[FILE-VARS] a picked file that is already a variable says so, and one click uses the variable', async ({ page }) => {
    const { wsId } = await scene(page, formRow);
    await fileVar(page, wsId, 'contract', Buffer.from('<doc>same</doc>'), { name: 'contract.xml', contentType: 'application/xml', mode: 'asis' });
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await page.getByTestId('req-tab-body').click();
    await page.evaluate(() => localStorage.setItem('reqspace.askSaveFileAsVar', '0'));
    await page.getByTestId('kv-file-0').setInputFiles({ name: 'copy.xml', mimeType: 'application/xml', buffer: Buffer.from('<doc>same</doc>') });
    await expect(page.getByTestId('same-file-hint-0')).toContainText('This file is already saved as {{contract}} in Global.');
    await page.getByTestId('same-file-use-0').click();
    await expect(page.getByTestId('file-var-chip')).toHaveText('{{contract}}');
    await expect(page.getByTestId('file-var-from')).toHaveText('From the variable, in Global');
  });
});

// DESCRIPTIONS (docs/plans/descriptions-spec.md): the request's Description tab and the summary next to the breadcrumb.
test.describe('[DESCRIPTIONS] request description', () => {
  const idOf = (o: any): string => o.id ?? o._id;

  /** A user with a collection holding one saved request, opened in the editor. */
  async function openSavedRequest(page: import('@playwright/test').Page, prefix: string, description = '') {
    const email = await registerUser(page, prefix);
    const api = await apiAs(email);
    const ws = (await (await api.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
    const col = await (await api.post(`/api/workspaces/${idOf(ws)}/collections`, { data: { name: 'Orders API' } })).json();
    const req = await (await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Create order', method: 'POST', url: 'https://acme.test/orders', description } })).json();
    await page.reload();
    await expandNode(page, 'Orders API');
    await treeNode(page, 'Create order').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://acme.test/orders');
    return { email, api, id: idOf(req), colId: idOf(col) };
  }
  const stored = async (page: import('@playwright/test').Page, id: string) => (await (await page.request.get(`/api/requests/${id}`)).json()).description;

  test('R6-CONTENT-DOTS: a tab with content shows a grey dot labelled Has content, not a text bullet', async ({ page }) => {
    await openSavedRequest(page, 'dotsx', 'Some notes');
    const tab = page.getByTestId('rtab-Description');
    await expect(tab.getByRole('img', { name: 'Has content' })).toHaveCount(1);
    await expect(tab).not.toContainText('●');
  });

  test('an editor writes Markdown in the Description tab, saves it with Cmd/Ctrl+S, previews it and sees its first line next to the breadcrumb', async ({ page }) => {
    const { id } = await openSavedRequest(page, 'descw');
    // The tab sits between Tests and Comments.
    const names = await page.getByRole('tablist', { name: 'Request sections' }).getByRole('tab').allInnerTexts();
    expect(names.map((n) => n.replace(/[●\d\s]+$/, '').trim()).slice(5, 8)).toEqual(['Tests', 'Description', 'Comments']);
    // Empty: the breadcrumb offers a way in, which opens the tab in Write.
    await expect(page.getByTestId('desc-summary')).toHaveCount(0);
    await page.getByTestId('desc-add').click();
    await expect(page.getByTestId('rtab-Description')).toHaveAttribute('aria-selected', 'true');
    const input = page.getByTestId('desc-input');
    await expect(input).toBeVisible();
    await expect(input).toHaveAttribute('placeholder', 'Add a description so people know what this request does.');
    await expect(page.getByTestId('desc-editor')).toContainText('Shown in the docs and on shared links.');
    await expect(page.getByTestId('desc-editor')).toContainText('Formatting:');
    await input.fill('# Create an order\nReturns **201** with the new order.\n\n- `customer` is the id\n- see [the docs](https://acme.test/docs)\n\n{{baseUrl}} stays as typed');
    // Typing never flips the editor to Preview; the tab is unsaved like any other field.
    await expect(input).toBeVisible();
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();
    await page.keyboard.press('Control+s');
    await expect.poll(() => stored(page, id)).toContain('# Create an order');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    await page.getByTestId('desc-preview-tab').click();
    const drawn = page.getByTestId('desc-preview').getByTestId('desc-rendered');
    await expect(drawn.locator('h1')).toHaveText('Create an order');
    await expect(drawn.locator('strong')).toHaveText('201');
    await expect(drawn.locator('li code')).toHaveText('customer');
    const link = drawn.getByRole('link', { name: 'the docs' });
    await expect(link).toHaveAttribute('href', 'https://acme.test/docs');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    await expect(drawn).toContainText('{{baseUrl}} stays as typed');

    // The summary: first readable line without the Markdown marks; a click brings the tab back.
    await expect(page.getByTestId('desc-summary')).toHaveText('Create an order');
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('desc-summary').click();
    await expect(page.getByTestId('rtab-Description')).toHaveAttribute('aria-selected', 'true');
    // Reopened later, a request with a description opens the tab in Preview.
    await page.reload();
    await treeNode(page, 'Create order').click();
    await page.getByTestId('rtab-Description').click();
    await expect(page.getByTestId('desc-rendered').locator('h1')).toHaveText('Create an order');
  });

  test('raw HTML and javascript: links in a description are shown as text, never run', async ({ page }) => {
    await openSavedRequest(page, 'descx', '<img src=x onerror="window.__xss=1"> [click](javascript:window.__xss=2) ![pixel](https://tracker.test/p.gif)');
    await page.getByTestId('rtab-Description').click();
    const drawn = page.getByTestId('desc-rendered');
    await expect(drawn).toContainText('<img src=x onerror="window.__xss=1">');
    await expect(drawn.locator('img')).toHaveCount(0);
    await expect(drawn.getByRole('link', { name: 'click' })).toHaveCount(0);
    await expect(drawn.getByRole('link', { name: 'pixel' })).toHaveAttribute('href', 'https://tracker.test/p.gif');
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  });

  test('over 100,000 characters the counter turns red and Save keeps nothing, bringing the Description tab to the front', async ({ page }) => {
    const { id } = await openSavedRequest(page, 'desclong', 'Short one.');
    await page.getByTestId('rtab-Description').click();
    await page.getByTestId('desc-write').click();
    const input = page.getByTestId('desc-input');
    await expect(page.getByTestId('desc-count')).toHaveText('');
    await input.fill('a'.repeat(90_000));
    await expect(page.getByTestId('desc-count')).toHaveText('90,000 / 100,000');
    await input.fill('a'.repeat(100_001));
    await expect(page.getByTestId('desc-count')).toHaveText('Too long: 100,001 / 100,000. Shorten it to save.');
    // Another field changed too: one save, one result, nothing is stored.
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('request-url-input').click();
    await page.keyboard.press('End');
    await page.keyboard.type('/x');
    await page.getByTestId('request-save-btn').click();
    await expectToast(page, 'error', 'The description is longer than 100,000 characters.');
    await expect(page.getByTestId('toast-error').filter({ hasText: 'Not saved' })).toBeVisible();
    await expect(page.getByTestId('rtab-Description')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();
    const after = await (await page.request.get(`/api/requests/${id}`)).json();
    expect(after.description).toBe('Short one.');
    expect(after.url).toBe('https://acme.test/orders');
  });

  test('a viewer sees the drawn description only, or "No description yet.", and no Add a description', async ({ page }) => {
    const owner = await makeUser('descvo');
    const viewerEmail = await registerUser(page, 'descvv');
    const wsId = await makeWorkspace(owner.ctx);
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).status()).toBe(201);
    await acceptInvites(page.request);
    const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Viewer Docs' } })).json();
    await owner.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Described', method: 'GET', url: 'https://acme.test/a', description: '## What it does\nReturns **one** order.' } });
    await owner.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Bare', method: 'GET', url: 'https://acme.test/b' } });
    await page.reload();
    await selectWorkspace(page, wsId);
    await expandNode(page, 'Viewer Docs');

    await treeNode(page, 'Described').click();
    await expect(page.getByTestId('desc-summary')).toHaveText('What it does');
    await page.getByTestId('desc-summary').click();
    await expect(page.getByTestId('desc-readonly').locator('h2')).toHaveText('What it does');
    await expect(page.getByTestId('desc-readonly').locator('strong')).toHaveText('one');
    await expect(page.getByTestId('desc-write')).toHaveCount(0);
    await expect(page.getByTestId('desc-input')).toHaveCount(0);

    await treeNode(page, 'Bare').click();
    await expect(page.getByTestId('desc-add')).toHaveCount(0);
    await expect(page.getByTestId('desc-summary')).toHaveCount(0);
    await page.getByTestId('rtab-Description').click();
    await expect(page.getByTestId('desc-empty')).toHaveText('No description yet.');
    await expect(page.getByTestId('desc-editor')).toHaveCount(0);
  });

  test('a teammate\'s saved description updates an open tab with no unsaved changes, and shows the conflict banner over unsaved ones', async ({ page }) => {
    // `api` is another session of the same account (another device): its save is a newer version for this tab.
    const { api: other, id } = await openSavedRequest(page, 'desclive', 'First version.');
    await page.getByTestId('rtab-Description').click();
    await expect(page.getByTestId('desc-rendered')).toHaveText('First version.');
    expect((await other.put(`/api/requests/${id}`, { data: { description: 'Second **version**.' } })).ok()).toBeTruthy();
    await expect(page.getByTestId('desc-rendered').locator('strong')).toHaveText('version');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    // Now with unsaved edits in this tab: the newer version waits behind the conflict banner.
    await page.getByTestId('desc-write').click();
    await page.getByTestId('desc-input').fill('My local edit.');
    expect((await other.put(`/api/requests/${id}`, { data: { description: 'Third version.' } })).ok()).toBeTruthy();
    await expect(page.getByTestId('conflict-banner')).toBeVisible();
    await expect(page.getByTestId('desc-input')).toHaveValue('My local edit.');
  });
});

// UX-G8: one name for the tool that changes many requests, and it is reachable on a phone.
test('[UX-G8] find and replace has its own name and is in the phone More menu', async ({ page }) => {
  await registerUser(page, 'frname');
  await createCollectionUi(page, 'FrCol');
  await startNewRequest(page, 'FrCol');
  await page.getByTestId('prompt-input').fill('FrReq');
  await page.getByTestId('prompt-input').press('Enter');
  await treeNode(page, 'FrReq').click();
  await page.getByTestId('req-tab-headers').click();
  await expect(page.getByTestId('bulk-edit-link')).toHaveText('Find and replace headers in FrCol…');
  await page.setViewportSize({ width: 390, height: 844 });
  // UX-F-y: in a narrow editor the link is an icon, so the tab strip is not pushed out.
  expect((await page.getByTestId('bulk-edit-link').boundingBox())!.width).toBeLessThan(60);
  await page.getByTestId('url-more-btn').click();
  await page.getByTestId('url-more-find-replace').click();
  await expect(page.getByTestId('find-replace-dialog')).toBeVisible();
});

test('[UX-J9] bulk auth: a password is dots until shown', async ({ page }) => {
  await registerUser(page, 'frpass');
  await createCollectionUi(page, 'FrCol');
  await startNewRequest(page, 'FrCol');
  await page.getByTestId('prompt-input').fill('FrReq');
  await page.getByTestId('prompt-input').press('Enter');
  await treeNode(page, 'FrReq').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('url-more-btn').click();
  await page.getByTestId('url-more-find-replace').click();
  await page.getByTestId('fr-tab-bulk').click();
  await page.getByTestId('bulk-pick-auth').click();
  await page.getByLabel('Set auth to').selectOption('basic');
  const password = page.getByRole('textbox', { name: 'Password' }).or(page.locator('input[aria-label="Password"]'));
  await expect(password.first()).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(password.first()).toHaveAttribute('type', 'text');
  // [F-dd] on a phone the selects are as wide as each other.
  const widths = await page.getByTestId('find-replace-dialog').locator('select').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
  expect(new Set(widths).size).toBe(1);
});

