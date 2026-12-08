import { test, expect } from '../fixtures';
import { registerUser } from '../helpers';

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
    await expect(page.getByTestId('connection-ws-desktop-note')).toContainText('Electron');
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

    await page.route('**/sse-broken', (route) => route.fulfill({ status: 500, body: 'nope' }));
    await page.getByTestId('connection-url-input').fill(`${new URL(page.url()).origin}/sse-broken`);
    await page.getByTestId('connection-connect-btn').click();
    await expect(page.getByTestId('connection-msg-error').first()).toContainText('SSE HTTP 500');
    await expect(page.getByTestId('connection-connect-btn')).toBeVisible();
  });
});
