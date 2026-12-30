import { test, expect, API_URL, type Page } from '../fixtures';
import { registerUser, treeNode, expandNode } from '../helpers';
import path from 'path';
import { createServer, type Server, type IncomingMessage } from 'http';

/**
 * Connection tabs (FEAT-1 WebSocket, FEAT-2 Socket.IO, FEAT-3 SSE,
 * FEAT-4 Kafka) shipped with no e2e coverage at all.
 *
 * Both halves are mocked inside the browser rather than against a real
 * broker: `page.routeWebSocket` stands in for the ws server, and a plain
 * route serving `text/event-stream` stands in for the SSE endpoint. That
 * keeps the test hermetic while still exercising the real client code —
 * ConnectionEditor's own WebSocket / EventSource usage.
 */
test.describe('Connection Tabs', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {

    // routeWebSocket has to be installed before the first navigation, so all
    // the ws-server behaviour this file needs lives in one handler keyed by
    // path rather than one route per test:
    //   /echo   — echoes every frame back with a prefix, so a received
    //             message can only have come through the real socket
    //   /closes — closes the connection as soon as it receives anything
    // page.routeWebSocket swaps every WebSocket in the page for Playwright's
    // mock, the app's own realtime socket (Socket.IO on /ws) included. Passed
    // through, that socket made the mock throw "WebSocket is already in
    // CLOSING or CLOSED state" when React's dev double-mount closed it
    // mid-handshake (a real browser only logs that line), and the error landed
    // in fperrors. Realtime is not what these tests are about, so that socket
    // gets a handler that simply never answers.
    await page.routeWebSocket(/\/ws\/\?EIO=/, () => {});
    await page.routeWebSocket(/^ws:\/\/localhost:9999\//, (ws) => {
      const path = new URL(ws.url()).pathname;
      // An echo can land after the page has already closed the socket; the mock throws on that.
      let open = true;
      ws.onClose(() => { open = false; });
      ws.onMessage((message) => {
        if (path === '/closes') ws.close({ code: 4001, reason: 'bye-from-server' });
        else if (path === '/binary') ws.send(Buffer.from([0, 1, 2, 255, 65]));
        else if (path === '/flood') for (let i = 1; i <= 1100; i++) ws.send(`flood-${i}`);
        else if (open) ws.send(`echo:${message}`);
      });
    });

    await registerUser(page, 'conn', 'Conn User');
  });

  test('WebSocket: connect, send, receive an echo, then disconnect', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await expect(page.getByTestId('connection-protocol-select')).toHaveValue('WS');
    await page.getByTestId('connection-url-input').fill('ws://localhost:9999/echo');

    await expect(page.getByTestId('connection-message-log')).toContainText('No messages yet');
    await expect(page.getByTestId('connection-message-log')).toHaveAttribute('role', 'log'); // UX-A15
    await page.getByTestId('connection-connect-btn').click();

    await expect(page.getByTestId('connection-msg-info').first()).toContainText('Connected to WebSocket');
    // The button flips to Disconnect only once the socket is actually open.
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();
    await expect(page.getByTestId('connection-connect-btn')).toBeHidden();

    await page.getByTestId('connection-message-input').fill('hello-ws');
    await page.getByTestId('connection-send-btn').click();

    await expect(page.getByTestId('connection-msg-sent')).toHaveText(/hello-ws/);
    await expect(page.getByTestId('connection-msg-received')).toHaveText(/echo:hello-ws/);
    // The composer clears itself after a send.
    await expect(page.getByTestId('connection-message-input')).toHaveValue('');

    await page.getByTestId('connection-disconnect-btn').click();
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
    await expect(page.getByTestId('connection-message-log')).toContainText('Disconnected');

    // Clearing empties the transcript without reconnecting.
    await page.getByTestId('connection-clear-btn').click();
    await expect(page.getByTestId('connection-message-log')).toContainText('No messages yet');
  });

  test('WebSocket: Enter in the URL field connects, Enter in the composer sends', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-url-input').fill('ws://localhost:9999/echo');
    await page.getByTestId('connection-url-input').press('Enter');
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();

    await page.getByTestId('connection-message-input').fill('via-enter');
    await page.getByTestId('connection-message-input').press('Enter');
    await expect(page.getByTestId('connection-msg-received')).toHaveText(/echo:via-enter/);
  });

  test('WebSocket: a server-side close is reported', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-url-input').fill('ws://localhost:9999/closes');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();

    await page.getByTestId('connection-message-input').fill('bye');
    await page.getByTestId('connection-send-btn').click();

    // RT-L2: the close code and reason are part of the report.
    await expect(page.getByTestId('connection-message-log')).toContainText('WebSocket closed (4001 bye-from-server)');
    // Closing from the server side has to put the UI back to "not connected".
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
  });

  // RT-H2: a binary frame arrived as a Blob, React could not render it and the
  // whole app fell over to the error boundary.
  test('[RT-H2] WebSocket: a binary frame is shown as text and does not crash the app', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-url-input').fill('ws://localhost:9999/binary');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();
    await page.getByTestId('connection-message-input').fill('go');
    await page.getByTestId('connection-send-btn').click();

    await expect(page.getByTestId('connection-msg-received')).toContainText('binary, 5 bytes');
    await expect(page.getByTestId('connection-msg-received')).toContainText('00 01 02 ff 41');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  });

  // RT-L7: the transcript used to grow without limit.
  test('[RT-L7] WebSocket: the transcript keeps only the last 1000 messages and says so', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-url-input').fill('ws://localhost:9999/flood');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();
    await page.getByTestId('connection-message-input').fill('go');
    await page.getByTestId('connection-send-btn').click();

    await expect(page.getByTestId('connection-message-log')).toContainText('flood-1100');
    await expect(page.getByTestId('connection-message-log')).toContainText('older messages hidden');
    expect(await page.getByTestId('connection-msg-received').count()).toBeLessThanOrEqual(1000);
  });

  test('WebSocket: received messages can be marked read / unread', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-url-input').fill('ws://localhost:9999/echo');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();
    for (const m of ['one', 'two']) {
      await page.getByTestId('connection-message-input').fill(m);
      await page.getByTestId('connection-send-btn').click();
    }
    await expect(page.getByTestId('connection-msg-received')).toHaveCount(2);
    await expect(page.getByTestId('connection-unread-count')).toHaveText('Unread: 2');

    await page.getByTestId('connection-msg-read-toggle').first().click();
    await expect(page.getByTestId('connection-unread-count')).toHaveText('Unread: 1');
    await expect(page.getByTestId('connection-msg-received').first()).toHaveAttribute('data-read', 'true');
    await page.getByTestId('connection-msg-read-toggle').first().click();
    await expect(page.getByTestId('connection-unread-count')).toHaveText('Unread: 2');

    await page.getByTestId('connection-mark-all-read').click();
    await expect(page.getByTestId('connection-unread-count')).toHaveText('Unread: 0');
  });

  test('WebSocket: auth / SSL options are desktop-only in the browser', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await expect(page.getByTestId('connection-ws-desktop-note')).toContainText('desktop app');
    await expect(page.getByTestId('connection-ws-auth-type')).toBeDisabled();
  });

  test('connect failures are reported for both WS and SSE, not swallowed', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();

    // Port 1 is outside the mocked range, so this is a genuine failed connect.
    await page.getByTestId('connection-url-input').fill('ws://localhost:1/nothing-listening');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-msg-error').first()).toContainText('WebSocket error');
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();

    // The protocol selector keeps working after a failed connect, and the
    // SSE error path reports and resets the same way.
    await page.getByTestId('connection-clear-btn').click();
    await page.getByTestId('connection-protocol-select').selectOption('SSE');
    await expect(page.getByTestId('connection-protocol-select')).toHaveValue('SSE');

    // [SEC-L6] The app's own address is refused.
    await page.getByTestId('connection-url-input').fill(`${new URL(page.url()).origin}/api/auth/me`);
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-msg-error').first()).toContainText('address of reqSpace itself');
    await page.getByTestId('connection-clear-btn').click();

    await page.route('**/sse-broken', (route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, body: 'nope' }));
    await page.getByTestId('connection-url-input').fill('http://sse.mock.test/sse-broken');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-msg-error').first()).toContainText('SSE HTTP 500');
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
  });
});

test.describe("connections-sse-kafka", () => {
/**
 * Connection tabs (FEAT-1 WebSocket, FEAT-2 Socket.IO, FEAT-3 SSE,
 * FEAT-4 Kafka) shipped with no e2e coverage at all.
 *
 * Both halves are mocked inside the browser rather than against a real
 * broker: `page.routeWebSocket` stands in for the ws server, and a plain
 * route serving `text/event-stream` stands in for the SSE endpoint. That
 * keeps the test hermetic while still exercising the real client code —
 * ConnectionEditor's own WebSocket / EventSource usage.
 */
test.describe('Connection Tabs', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {

    // routeWebSocket has to be installed before the first navigation, so all
    // the ws-server behaviour this file needs lives in one handler keyed by
    // path rather than one route per test:
    //   /echo   — echoes every frame back with a prefix, so a received
    //             message can only have come through the real socket
    //   /closes — closes the connection as soon as it receives anything
    // page.routeWebSocket swaps every WebSocket in the page for Playwright's
    // mock, the app's own realtime socket (Socket.IO on /ws) included. Passed
    // through, that socket made the mock throw "WebSocket is already in
    // CLOSING or CLOSED state" when React's dev double-mount closed it
    // mid-handshake (a real browser only logs that line), and the error landed
    // in fperrors. Realtime is not what these tests are about, so that socket
    // gets a handler that simply never answers.
    await page.routeWebSocket(/\/ws\/\?EIO=/, () => {});
    await page.routeWebSocket(/^ws:\/\/localhost:9999\//, (ws) => {
      const path = new URL(ws.url()).pathname;
      // An echo can land after the page has already closed the socket; the mock throws on that.
      let open = true;
      ws.onClose(() => { open = false; });
      ws.onMessage((message) => {
        if (path === '/closes') ws.close();
        else if (open) ws.send(`echo:${message}`);
      });
    });

    await registerUser(page, 'conn', 'Conn User');
  });

  test('SSE: receives server-pushed events and cannot send', async ({ page }) => {
    await page.route('**/sse-stream', (route) =>
      route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' },
        body: 'data: first-event\n\ndata: second-event\n\n',
      })
    );

    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-protocol-select').selectOption('SSE');
    await page.getByTestId('connection-url-input').fill('http://sse.mock.test/sse-stream');
    await page.getByTestId('connection-connect-btn').click();

    const received = page.getByTestId('connection-msg-received');
    await expect(received.nth(0)).toContainText('first-event');
    await expect(received.nth(1)).toContainText('second-event');

    // SSE is one-directional, so the composer stays locked out.
    await expect(page.getByTestId('connection-message-input')).toBeDisabled();
    await expect(page.getByTestId('connection-send-btn')).toBeDisabled();
  });

  test('Kafka: browser says it is desktop-only and never fakes a connection', async ({ page }) => {
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-protocol-select').selectOption('KAFKA');
    await page.getByTestId('connection-url-input').fill('localhost:9092');

    await expect(page.getByTestId('connection-kafka-desktop-banner')).toContainText('desktop app');
    await page.getByTestId('connection-kafka-topic').fill('orders');
    await page.getByTestId('connection-kafka-sasl').check();
    await page.getByTestId('connection-kafka-ssl').check();
    await expect(page.getByTestId('connection-kafka-mechanism')).toBeVisible();
    // Off by default; once turned on it stays on when SSL is switched off and on again.
    const verify = page.getByTestId('connection-kafka-verify-ssl');
    await expect(verify).not.toBeChecked();
    await verify.check();
    await page.getByTestId('connection-kafka-ssl').uncheck();
    await page.getByTestId('connection-kafka-ssl').check();
    await expect(verify).toBeChecked();
    await expect(page.getByTestId('connection-kafka-load-lists')).toBeDisabled();

    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-msg-error').first()).toContainText('desktop app');
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
    await expect(page.getByTestId('connection-send-btn')).toBeDisabled();
  });

});
});

test.describe("connections-real-servers", () => {
test.describe('connection tabs against real servers', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { WebSocketServer } = require('ws');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Server: IoServer } = require(path.join(__dirname, '..', '..', '..', 'server', 'node_modules', 'socket.io'));

  const listen = (srv: Server) => new Promise<number>((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as any).port)));

  async function openConnectionTab(page: Page, protocol: 'WS' | 'SOCKETIO' | 'SSE' | 'KAFKA') {
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-protocol-select').selectOption(protocol);
  }

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;

test.describe('O — connections (real servers)', () => {
  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'conn');
  });

  // --- Socket.IO ---
  async function sioServer() {
    const http = createServer();
    const io = new IoServer(http, { path: '/custom-io', cors: { origin: '*' } });
    const live = { count: 0 };
    const chat = io.of('/chat');
    chat.use((s: any, next: any) => (s.handshake.auth?.token === 'abc' ? next() : next(new Error('bad token'))));
    chat.on('connection', (s: any) => {
      live.count++;
      s.on('disconnect', () => { live.count--; });
      s.emit('hello', { token: s.handshake.auth.token, a: s.handshake.query.a });
      s.on('go', () => { s.emit('evA', 1); s.emit('evB', 2); });
      s.on('bin', () => { s.emit('binev', Buffer.from([1, 2, 3])); });
      s.on('multi', (...a: any[]) => { const ack = a.pop(); ack(a); });
    });
    const port = await listen(http);
    return { http, io, port, live };
  }

  async function connectSio(page: Page, port: number) {
    await openConnectionTab(page, 'SOCKETIO');
    await page.getByTestId('connection-url-input').fill(`http://127.0.0.1:${port}/chat`);
    await page.getByTestId('connection-sio-path-input').fill('/custom-io');
    await page.getByTestId('connection-sio-auth-input').fill('{"token":"abc"}');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();
    await page.getByTestId('connection-clear-btn').click();
  }

  // --- SSE ---
  async function sseServer(handler: (req: IncomingMessage, res: any, n: number) => void) {
    const reqs: IncomingMessage[] = [];
    const http = createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      reqs.push(req);
      handler(req, res, reqs.length);
    });
    const port = await listen(http);
    return { http, port, reqs };
  }
  const sseHead = { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' };

  test('[O1.4] WebSocket sub-protocol (Sec-WebSocket-Protocol) is sent and negotiated', async ({ page }) => {
    const seen: string[] = [];
    const http = createServer();
    const wss = new WebSocketServer({ server: http, handleProtocols: (p: Set<string>) => { seen.push([...p].join(',')); return [...p][0]; } });
    const port = await listen(http);
    try {
      await openConnectionTab(page, 'WS');
      await page.getByTestId('connection-url-input').fill(`ws://127.0.0.1:${port}/`);
      await page.getByTestId('connection-ws-protocols-input').fill('chat.v1, chat.v2');
      await page.getByTestId('connection-connect-btn').click();
      await expect(page.getByTestId('connection-msg-info').first()).toContainText('protocol: chat.v1');
      expect(seen[0]).toBe('chat.v1,chat.v2');
    } finally { wss.close(); http.close(); }
  });

  test('[O1.4] {{var}} in the sub-protocol field resolves (token from a variable)', async ({ page }) => {
    const seen: string[] = [];
    const http = createServer();
    const wss = new WebSocketServer({ server: http, handleProtocols: (p: Set<string>) => { seen.push([...p].join(',')); return [...p][0]; } });
    const port = await listen(http);
    try {
      const wsId = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
      const put = await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [{ key: 'tok', initialValue: 'secret-tok', currentValue: 'secret-tok', enabled: true, type: 'default' }] } });
      expect(put.ok()).toBeTruthy();
      await page.reload();
      await expect(page.getByTestId('workspace-select')).toBeVisible();
      await openConnectionTab(page, 'WS');
      await page.getByTestId('connection-url-input').fill(`ws://127.0.0.1:${port}/`);
      await page.getByTestId('connection-ws-protocols-input').fill('{{tok}}');
      await page.getByTestId('connection-connect-btn').click();
      await expect(page.getByTestId('connection-msg-info').first()).toContainText('protocol: secret-tok');
    } finally { wss.close(); http.close(); }
  });

  test('[O1.8] connection settings and draft message survive a refresh; the connection can be saved to the tree', async ({ page }) => {
    await openConnectionTab(page, 'WS');
    await page.getByTestId('connection-url-input').fill('ws://127.0.0.1:1/keep');
    await page.getByTestId('connection-ws-protocols-input').fill('proto-a');
    await page.reload();
    await expect(page.getByTestId('connection-url-input')).toHaveValue('ws://127.0.0.1:1/keep');
    await expect(page.getByTestId('connection-ws-protocols-input')).toHaveValue('proto-a');
    // ... and a connection tab should be savable into a collection like any request.
    await expect(page.getByTestId('request-save-btn')).toBeVisible({ timeout: 2000 });
    // Save it into a collection; reopening it from the tree restores the connection tab.
    const name = uniq('conn-saved');
    const wsId = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
    expect((await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'ConnCol' } })).ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('connection-url-input')).toHaveValue('ws://127.0.0.1:1/keep');
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill(name);
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'ConnCol', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(treeNode(page, name)).toBeVisible();
    await page.getByTestId('new-connection-btn').click(); // move focus to another tab
    await treeNode(page, name).click();
    await expect(page.getByTestId('connection-url-input')).toHaveValue('ws://127.0.0.1:1/keep');
    await expect(page.getByTestId('connection-protocol-select')).toHaveValue('WS');
    await expect(page.getByTestId('connection-ws-protocols-input')).toHaveValue('proto-a');
  });

  test('[URL-CHECK] each protocol checks its own kind of address: valid socket and Kafka addresses get no HTTP warning', async ({ page }) => {
    const http = createServer();
    const wss = new WebSocketServer({ server: http });
    const port = await listen(http);
    const warning = page.getByTestId('url-warning');
    const text = page.getByTestId('url-warning-text');
    const field = page.getByTestId('connection-url-input');
    const check = async (protocol: 'WS' | 'SOCKETIO' | 'SSE' | 'KAFKA', address: string, expected: string | null) => {
      await page.getByTestId('connection-protocol-select').selectOption(protocol);
      await field.fill(address);
      await field.blur();
      if (expected === null) await expect(warning, `${protocol} ${address}`).toHaveCount(0);
      else await expect(text, `${protocol} ${address}`).toContainText(expected);
    };
    try {
      await openConnectionTab(page, 'WS');
      // Valid for their protocol: no warning at all (none of them is an http address).
      await check('WS', `ws://127.0.0.1:${port}/chat`, null);
      await check('WS', 'wss://echo.example.test', null);
      await check('SOCKETIO', 'http://127.0.0.1:3000/chat', null);
      await check('SOCKETIO', 'ws://127.0.0.1:3000', null);
      await check('SSE', 'https://stream.example.test/events', null);
      await check('KAFKA', 'localhost:9092', null);
      await check('KAFKA', 'kafka://b1:9092, b2:9093 b3.internal:19092', null);
      // Wrong for their protocol.
      await check('WS', 'localhost:8080', 'Add ws:// or wss:// at the start.');
      await check('WS', 'wss://bad host', 'This is not a valid address: wss://bad host.');
      await check('SSE', 'wss://stream.example.test', 'Only http:// and https:// addresses can be connected to.');
      await check('KAFKA', 'b1:9092,b[]:9092', 'This is not a valid broker: b[]:9092. Use host:port, e.g. localhost:9092.');
      await expect(page.getByTestId('url-bad-part')).toHaveText('b[]');
      await check('KAFKA', 'localhost', 'This is not a valid broker: localhost.');
      // Switching protocol re-checks at once: the same address is fine for WebSocket.
      await check('KAFKA', `ws://127.0.0.1:${port}/`, 'This is not a valid broker');
      await page.getByTestId('connection-protocol-select').selectOption('WS');
      await expect(warning).toHaveCount(0);
      await page.getByTestId('connection-connect-btn').click();
      await expect(page.getByTestId('connection-msg-info').first()).toContainText('Connected to WebSocket');
    } finally { wss.close(); http.close(); }
  });

  test('[URL-CHECK] an undefined {{variable}} in a connection URL is named before Connect, and Connect still tries', async ({ page }) => {
    await openConnectionTab(page, 'WS');
    await page.getByTestId('connection-url-input').fill('ws://{{nohost}}:8080/');
    await expect(page.getByTestId('url-warning')).toContainText('{{nohost}} is not defined in Global.');
    await expect(page.getByTestId('url-undefined-var')).toHaveText('{{nohost}}');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-msg-error').first()).toBeVisible();
    await expect(page.getByTestId('url-warning')).toBeVisible();
  });

  test('[O1.9] {{var}} in a WebSocket URL is resolved before connecting', async ({ page }) => {
    const http = createServer();
    const wss = new WebSocketServer({ server: http });
    const port = await listen(http);
    try {
      const wsId = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
      await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [{ key: 'wsport', initialValue: String(port), currentValue: String(port), enabled: true, type: 'default' }] } });
      await page.reload();
      await expect(page.getByTestId('workspace-select')).toBeVisible();
      await openConnectionTab(page, 'WS');
      await page.getByTestId('connection-url-input').fill('ws://127.0.0.1:{{wsport}}/');
      await page.getByTestId('connection-connect-btn').click();
      await expect(page.getByTestId('connection-msg-info').first()).toContainText('Connected to WebSocket');
    } finally { wss.close(); http.close(); }
  });

  test('[O2.1] Socket.IO: namespace, custom path, query and auth payload are all sent', async ({ page }) => {
    const { http, io, port } = await sioServer();
    try {
      await openConnectionTab(page, 'SOCKETIO');
      await page.getByTestId('connection-url-input').fill(`http://127.0.0.1:${port}/chat`);
      await page.getByTestId('connection-sio-path-input').fill('/custom-io');
      await page.getByTestId('connection-sio-query-input').fill('a=1');
      await page.getByTestId('connection-sio-auth-input').fill('{"token":"abc"}');
      await page.getByTestId('connection-connect-btn').click();
      const rec = page.getByTestId('connection-msg-received');
      await expect(rec.first()).toContainText('Event [hello]');
      await expect(rec.first()).toContainText('"token":"abc"');
      await expect(rec.first()).toContainText('"a":"1"');
    } finally { io.close(); http.close(); }
  });

  test('[O2.2] Socket.IO: listen list filters events; removing the listener shows them again', async ({ page }) => {
    const { http, io, port } = await sioServer();
    try {
      await connectSio(page, port);
      await page.getByTestId('connection-listen-input').fill('evA');
      await page.getByTestId('connection-listen-input').press('Enter');
      await expect(page.getByTestId('connection-listen-chip')).toHaveCount(1);
      await page.getByTestId('connection-event-name-input').fill('go');
      await page.getByTestId('connection-message-input').fill('x');
      await page.getByTestId('connection-send-btn').click();
      await expect(page.getByTestId('connection-msg-received').filter({ hasText: 'Event [evA]' })).toHaveCount(1);
      await page.waitForTimeout(500);
      await expect(page.getByTestId('connection-msg-received').filter({ hasText: 'Event [evB]' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Remove evA' }).click();
      await expect(page.getByTestId('connection-listen-chip')).toHaveCount(0);
      await page.getByTestId('connection-message-input').fill('y');
      await page.getByTestId('connection-send-btn').click();
      await expect(page.getByTestId('connection-msg-received').filter({ hasText: 'Event [evB]' })).toHaveCount(1);
    } finally { io.close(); http.close(); }
  });

  test('[O2.3] Socket.IO emit: JSON array becomes multiple args, acks are shown, invalid JSON is blocked', async ({ page }) => {
    const { http, io, port } = await sioServer();
    try {
      await connectSio(page, port);
      await page.getByTestId('connection-event-name-input').fill('multi');
      await page.getByTestId('connection-message-input').fill('[1,{"a":2},"x"]');
      await page.getByTestId('connection-send-btn').click();
      await expect(page.getByTestId('connection-msg-received').filter({ hasText: 'Ack [multi]' })).toContainText('[[1,{"a":2},"x"]]');
      await page.getByTestId('connection-message-input').fill('{bad json');
      await page.getByTestId('connection-send-btn').click();
      await expect(page.getByTestId('connection-field-error')).toContainText(/Invalid JSON/i);
      await expect(page.getByTestId('connection-message-input')).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByTestId('connection-msg-sent')).toHaveCount(1);
    } finally { io.close(); http.close(); }
  });

  test('[RT-L1] Socket.IO: a binary payload is shown with its size, not as {}', async ({ page }) => {
    const { http, io, port } = await sioServer();
    try {
      await connectSio(page, port);
      await page.getByTestId('connection-event-name-input').fill('bin');
      await page.getByTestId('connection-message-input').fill('x');
      await page.getByTestId('connection-send-btn').click();
      const rec = page.getByTestId('connection-msg-received').filter({ hasText: 'Event [binev]' });
      await expect(rec).toContainText('binary, 3 bytes');
      await expect(rec).not.toContainText('{}');
    } finally { io.close(); http.close(); }
  });

  test('[O2.5] Socket.IO reserved event names are refused for emit and listen', async ({ page }) => {
    const { http, io, port } = await sioServer();
    try {
      await connectSio(page, port);
      for (const name of ['connect', 'disconnect', 'error']) {
        await page.getByTestId('connection-event-name-input').fill(name);
        await page.getByTestId('connection-message-input').fill('x');
        await page.getByTestId('connection-send-btn').click();
        await expect(page.getByTestId('connection-field-error')).toContainText(`“${name}” is a reserved`);
      }
      await expect(page.getByTestId('connection-msg-sent')).toHaveCount(0);
      await page.getByTestId('connection-listen-input').fill('disconnect');
      await page.getByTestId('connection-listen-input').press('Enter');
      await expect(page.getByTestId('connection-listen-chip')).toHaveCount(0);
    } finally { io.close(); http.close(); }
  });

  test('[O2.8] closing a Socket.IO tab while another connection tab is open really disconnects it', async ({ page }) => {
    const { http, io, port, live } = await sioServer();
    try {
      await connectSio(page, port);
      await expect.poll(() => live.count).toBe(1);
      await page.getByTestId('new-connection-btn').click(); // second connection tab becomes active
      await page.getByTestId('close-tab-btn').first().click({ force: true });
      const confirm = page.getByTestId('confirm-submit');
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
      await expect.poll(() => live.count, { timeout: 8000 }).toBe(0);
    } finally { io.close(); http.close(); }
  });

  test('[O3.1] SSE shows event name, id and data for named events', async ({ page }) => {
    const { http, port } = await sseServer((_q, res) => {
      res.writeHead(200, sseHead);
      res.write('event: custom\nid: 7\ndata: hello\n\ndata: plain\n\n');
    });
    try {
      await openConnectionTab(page, 'SSE');
      await page.getByTestId('connection-url-input').fill(`http://127.0.0.1:${port}/s`);
      await page.getByTestId('connection-connect-btn').click();
      const rec = page.getByTestId('connection-msg-received');
      await expect(rec.nth(0)).toContainText('[custom]');
      await expect(rec.nth(0)).toContainText('#7');
      await expect(rec.nth(0)).toContainText('hello');
      await expect(rec.nth(1)).toContainText('plain');
    } finally { http.closeAllConnections(); http.close(); }
  });

  test('[O3.2] SSE sends custom headers (Authorization) and explains the EventSource limit', async ({ page }) => {
    const { http, port, reqs } = await sseServer((_q, res) => { res.writeHead(200, sseHead); res.write('data: ok\n\n'); });
    try {
      await openConnectionTab(page, 'SSE');
      await expect(page.getByText(/EventSource/).first()).toBeVisible();
      await page.getByTestId('connection-sse-add-header').click();
      await page.getByTestId('connection-sse-header-key').fill('Authorization');
      await page.getByTestId('connection-sse-header-value').fill('Bearer t0k');
      await page.getByTestId('connection-url-input').fill(`http://127.0.0.1:${port}/s`);
      await page.getByTestId('connection-connect-btn').click();
      await expect(page.getByTestId('connection-msg-received').first()).toContainText('ok');
      expect(reqs[0].headers.authorization).toBe('Bearer t0k');
    } finally { http.closeAllConnections(); http.close(); }
  });

  test('[O3.3] SSE reconnects after a server drop using retry and Last-Event-ID', async ({ page }) => {
    const { http, port, reqs } = await sseServer((_q, res, n) => {
      res.writeHead(200, sseHead);
      if (n === 1) { res.end('retry: 200\nid: 5\ndata: first\n\n'); } else { res.write('data: second\n\n'); }
    });
    try {
      await openConnectionTab(page, 'SSE');
      await page.getByTestId('connection-url-input').fill(`http://127.0.0.1:${port}/s`);
      await page.getByTestId('connection-connect-btn').click();
      await expect(page.getByTestId('connection-msg-received').filter({ hasText: 'second' })).toBeVisible({ timeout: 8000 });
      expect(reqs[1].headers['last-event-id']).toBe('5');
    } finally { http.closeAllConnections(); http.close(); }
  });

  test('[O3.4] SSE errors show the HTTP status and a wrong Content-Type message', async ({ page }) => {
    const { http, port } = await sseServer((q, res) => {
      if (q.url === '/401') { res.writeHead(401); res.end('no'); }
      else if (q.url === '/404') { res.writeHead(404); res.end('no'); }
      else { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('hi'); }
    });
    try {
      await openConnectionTab(page, 'SSE');
      for (const [p, re] of [['/401', /401/], ['/404', /404/], ['/plain', /text\/event-stream/]] as const) {
        await page.getByTestId('connection-clear-btn').click();
        await page.getByTestId('connection-url-input').fill(`http://127.0.0.1:${port}${p}`);
        await page.getByTestId('connection-connect-btn').click();
        await expect(page.getByTestId('connection-msg-error').first()).toContainText(re);
        await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
      }
    } finally { http.closeAllConnections(); http.close(); }
  });

  test('[RT-L3] SSE blocked by CORS says so at once instead of retrying for 15 s', async ({ page }) => {
    // No Access-Control-Allow-Origin header: the page's fetch fails before any response is readable.
    const http = createServer((_req, res) => { res.writeHead(200, sseHead); res.write('data: hi\n\n'); });
    const port = await listen(http);
    try {
      await openConnectionTab(page, 'SSE');
      await page.getByTestId('connection-url-input').fill(`http://127.0.0.1:${port}/sse`);
      await page.getByTestId('connection-connect-btn').click();
      await expect(page.getByTestId('connection-msg-error').first()).toContainText('CORS', { timeout: 5000 });
      await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
    } finally { http.closeAllConnections(); http.close(); }
  });
});
});
});

test.describe("socketio", () => {
/**
 * Socket.IO connection tabs (FEAT-2). The other three protocols live in
 * `connections.spec.ts`; Socket.IO needs its own file because mocking it
 * means speaking Engine.IO rather than raw frames.
 *
 * `installSocketIoMock` implements just enough of Engine.IO v4 over
 * `page.routeWebSocket` to stand in for a real server, so these tests stay
 * hermetic while exercising the actual socket.io-client in the app:
 *
 *   server -> `0{...}`               OPEN, with the session parameters
 *   client -> `40` / `40/ns,`        CONNECT to a namespace
 *   server -> `40{"sid":...}`        namespace accepted
 *   client -> `42["name",args]`      EVENT
 *   server -> `2`, client -> `3`     heartbeat
 *
 * The mock echoes every event back as `echo:<name>` with its arguments
 * intact, so a received row can only have come from a real emit.
 */
async function installSocketIoMock(page: Page) {
  // Keep the app's own realtime socket out of the mock's pass-through (see
  // connections.spec.ts): a handler that never answers.
  await page.routeWebSocket(/localhost:\d+\/ws\/\?EIO=/, () => {});
  await page.routeWebSocket(/localhost:9876\/socket\.io\//, (ws) => {
    ws.send('0' + JSON.stringify({
      sid: 'mock-engine-sid',
      upgrades: [],
      pingInterval: 25000,
      pingTimeout: 20000,
      maxPayload: 1000000,
    }));

    ws.onMessage((raw) => {
      const msg = String(raw);

      if (msg === '2') { ws.send('3'); return; } // ping -> pong

      if (msg.startsWith('40')) { // CONNECT
        // `40/chat,{...}` keeps its namespace; a bare `40` is the "/" one.
        const rest = msg.slice(2);
        const ns = rest.startsWith('/') ? rest.slice(0, rest.indexOf(',') + 1) : '';
        ws.send(`40${ns}` + JSON.stringify({ sid: 'mock-socket-sid' }));
        return;
      }

      if (msg.startsWith('42')) { // EVENT
        const rest = msg.slice(2);
        const nsEnd = rest.startsWith('/') ? rest.indexOf(',') + 1 : 0;
        const ns = rest.slice(0, nsEnd);
        // The client now emits with an ack callback, so the packet is `42<ns><ackId>[...]`.
        const m = /^(\d*)([\s\S]*)$/.exec(rest.slice(nsEnd))!;
        const [name, ...args] = JSON.parse(m[2]);
        ws.send(`42${ns}` + JSON.stringify([`echo:${name}`, ...args]));
        return;
      }
    });
  });
}

test.describe('Socket.IO connections', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {
    await installSocketIoMock(page);
    await registerUser(page, 'sio', 'SocketIO User');
    await page.getByTestId('new-connection-btn').click();
    await page.getByTestId('connection-protocol-select').selectOption('SOCKETIO');
  });

  test('connects, emits a named event and receives the echo', async ({ page }) => {
    await page.getByTestId('connection-url-input').fill('http://localhost:9876');
    await page.getByTestId('connection-connect-btn').click();

    await expect(page.getByTestId('connection-msg-info').first()).toContainText('Connected to Socket.IO');
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();

    // The event-name box is specific to Socket.IO and defaults to "message".
    const eventName = page.getByTestId('connection-event-name-input');
    await expect(eventName).toBeVisible();
    await expect(eventName).toHaveValue('message');

    await eventName.fill('chat:send');
    await page.getByTestId('connection-message-input').fill('hello-socketio');
    await page.getByTestId('connection-send-btn').click();

    await expect(page.getByTestId('connection-msg-sent')).toContainText('Event [chat:send]');
    await expect(page.getByTestId('connection-msg-sent')).toContainText('hello-socketio');
    // Echoed back as echo:<name>, so the emit really reached the server.
    await expect(page.getByTestId('connection-msg-received')).toContainText('Event [echo:chat:send]');
    await expect(page.getByTestId('connection-msg-received')).toContainText('hello-socketio');
  });

  test('a JSON payload is emitted as structured arguments, not a string', async ({ page }) => {
    await page.getByTestId('connection-url-input').fill('http://localhost:9876');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();

    await page.getByTestId('connection-event-name-input').fill('order:create');
    await page.getByTestId('connection-message-input').fill('{"id":42,"ok":true}');
    await page.getByTestId('connection-send-btn').click();

    // An object, not a quoted string — the mock echoes the argument verbatim,
    // so this is evidence of what actually went over the wire.
    const received = page.getByTestId('connection-msg-received');
    await expect(received).toContainText('Event [echo:order:create]');
    await expect(received).toContainText('{"id":42,"ok":true}');
    await expect(received).not.toContainText('\\"id\\"');
  });

  test('each inbound event is logged exactly once', async ({ page }) => {
    await page.getByTestId('connection-url-input').fill('http://localhost:9876');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();

    // "message" is the name that used to be logged twice, because
    // on('message') and onAny both fired for it.
    await page.getByTestId('connection-event-name-input').fill('message');
    await page.getByTestId('connection-message-input').fill('once-only');
    await page.getByTestId('connection-send-btn').click();

    await expect(page.getByTestId('connection-msg-received')).toHaveCount(1);
    await expect(page.getByTestId('connection-msg-received')).toContainText('Event [echo:message]');
  });

  test('a namespace in the URL is honoured', async ({ page }) => {
    await page.getByTestId('connection-url-input').fill('http://localhost:9876/chat');
    await page.getByTestId('connection-connect-btn').click();

    // The mock only acknowledges the namespace the client asked for, so
    // connecting at all proves `/chat` went out in the CONNECT packet.
    await expect(page.getByTestId('connection-msg-info').first()).toContainText('Connected to Socket.IO');
    await page.getByTestId('connection-event-name-input').fill('ping');
    await page.getByTestId('connection-message-input').fill('ns-payload');
    await page.getByTestId('connection-send-btn').click();
    await expect(page.getByTestId('connection-msg-received')).toContainText('Event [echo:ping]');
  });

  test('disconnect reports the reason and locks the composer', async ({ page }) => {
    await page.getByTestId('connection-url-input').fill('http://localhost:9876');
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-disconnect-btn')).toBeVisible();

    await page.getByTestId('connection-disconnect-btn').click();
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
    await expect(page.getByTestId('connection-message-log')).toContainText('Disconnected');
    await expect(page.getByTestId('connection-message-input')).toBeDisabled();
    await expect(page.getByTestId('connection-event-name-input')).toBeDisabled();
  });

  test('an unreachable server surfaces connect_error and then gives up', async ({ page }) => {
    // Port 9877 has no mock, so the handshake genuinely fails.
    await page.getByTestId('connection-url-input').fill('http://localhost:9877');
    await page.getByTestId('connection-connect-btn').click();

    await expect(page.getByTestId('connection-msg-error').first())
      .toContainText('Socket.IO connect error', { timeout: 20000 });
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();

    // Reconnection is capped, so the transcript stops growing instead of
    // filling with retries forever.
    await expect(async () => {
      const before = await page.getByTestId('connection-msg-error').count();
      await page.waitForTimeout(2500);
      expect(await page.getByTestId('connection-msg-error').count()).toBe(before);
    }).toPass({ timeout: 40000 });
  });
});
});

// UX-G12: SSE says why Send is off, and on a phone the header row stays inside the screen.
test('[UX-G12] SSE explains its disabled Send and its header rows fit a phone', async ({ page }) => {
  await registerUser(page, 'g12');
  await page.getByTestId('new-connection-btn').click();
  await page.getByTestId('connection-protocol-select').selectOption('SSE');
  await expect(page.getByTestId('connection-send-btn')).toHaveAttribute('title', 'SSE only receives messages.');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('connection-sse-add-header').click();
  const remove = page.getByRole('button', { name: 'Remove header' });
  await expect(remove).toBeInViewport({ ratio: 1 });
});

// "Send a request and wait for a Kafka message" (KAFKA-WAIT). No broker here: what runs is the browser state, and on
// the desktop app a broker that cannot be reached. A real match needs a real broker (see the unit tests).
test.describe('KAFKA-WAIT', () => {
  const electron = process.env.REQSPACE_TARGET === 'electron';
  // The wait needs the preload bridge (window.electron); the default Electron transport hides it.
  test.use({ desktopTransport: 'real' } as any);

  async function seed(page: Page) {
    await registerUser(page, 'kwait', 'Wait User');
    const wsId = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Shop' } })).json();
    const conn = await (await page.request.post(`/api/collections/${col._id}/requests`, { data: { name: 'Orders Kafka', method: 'KAFKA', url: '127.0.0.1:1' } })).json();
    const waitForMessage = { on: true, connectionId: conn._id, topic: 'orders', any: true, conditions: [], seconds: '2' };
    const post = await (await page.request.post(`/api/collections/${col._id}/requests`, { data: { name: 'Create order', method: 'GET', url: `${API_URL}/api/health` } })).json();
    expect((await page.request.put(`/api/requests/${post._id}`, { data: { settings: { waitForMessage } } })).ok()).toBeTruthy();
    await page.reload();
    await expandNode(page, 'Shop');
    await treeNode(page, 'Create order').click();
  }

  test('in the browser the request is sent and the message is shown as not checked', async ({ page }) => {
    test.skip(electron, 'the browser state');
    await seed(page);
    await page.getByTestId('req-tab-tests').click();
    await expect(page.getByTestId('kafka-wait-on')).toBeChecked();
    await expect(page.getByTestId('kafka-wait-browser-note')).toContainText('the message is not checked');
    await expect(page.getByTestId('kafka-wait-connection')).toContainText('Orders Kafka · Shop');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await expect(page.getByTestId('kafka-wait-status')).toContainText('The Kafka message was not checked. This works only in the desktop app.');
    await page.getByTestId('response-tab-test_results').click();
    await expect(page.getByTestId('test-result-status')).toHaveText('NOT CHECKED');
  });

  test('@electron Kafka cannot be reached: the request is not sent, and can be sent without waiting', async ({ page }) => {
    test.skip(!electron, 'desktop only');
    await seed(page);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('kafka-wait-connfail')).toContainText('Could not connect to Kafka, so the request was not sent', { timeout: 20_000 });
    await expect(page.getByTestId('response-status')).toHaveText('Not sent');
    await page.getByTestId('kafka-wait-plain').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await expect(page.getByTestId('kafka-wait-status')).toHaveCount(0);
  });
});
