import { expect, API_URL, request as pwRequest, type APIRequestContext, type Page, registerApi } from '../fixtures';

export const PASSWORD = 'password123';
let seq = 0;

export async function newCtx(): Promise<APIRequestContext> {
  return pwRequest.newContext({
    baseURL: API_URL,
    extraHTTPHeaders: { 'X-Forwarded-For': `10.${200 + (seq++ % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
  });
}

/** A registered user with a logged-in API context. */
export async function makeUser(prefix: string) {
  const ctx = await newCtx();
  const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
  const reg = await registerApi(ctx, { name: `${prefix} user`, email, password: PASSWORD });
  expect(reg.ok(), 'register').toBeTruthy();
  const login = await ctx.post('/api/auth/login', { data: { email, password: PASSWORD } });
  expect(login.ok(), 'login').toBeTruthy();
  const { user } = await login.json();
  return { ctx, email, id: user.id as string };
}

export async function makeWorkspace(ctx: APIRequestContext, name = `Links WS ${Date.now()}`): Promise<string> {
  const res = await ctx.post('/api/workspaces', { data: { name } });
  expect(res.status()).toBe(201);
  return (await res.json())._id;
}

export async function createLink(ctx: APIRequestContext, wsId: string, o: { role?: string; singleUse?: boolean; expiresIn?: string } = {}) {
  const res = await ctx.post(`/api/workspaces/${wsId}/invite-links`, { data: { role: 'viewer', singleUse: false, expiresIn: '1h', ...o } });
  expect(res.status()).toBe(201);
  return (await res.json()) as { link: { id: string; role: string; singleUse: boolean; expiresAt: string }; token: string };
}

export async function members(ctx: APIRequestContext, wsId: string) {
  return (await (await ctx.get(`/api/workspaces/${wsId}`)).json()).members as Array<{ userId: { _id: string }; role: string }>;
}

export async function openSettingsTab(page: Page, tab: 'workspace-members-tab' | 'workspace-links-tab') {
  await page.getByTestId('workspace-settings-btn').click();
  await page.getByTestId(tab).click();
}

/** A throwaway SMTP server on this machine that keeps what it is sent: nothing leaves the machine. */
export async function mailSink() {
  const net = await import('net');
  const mails: string[] = [];
  const server = net.createServer((sock) => {
    let buf = '';
    let data: string[] | null = null;
    sock.on('error', () => {});
    sock.write('220 sink ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString();
      for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data) {
          if (line !== '.') { data.push(line); continue; }
          // Undo quoted-printable, so links read as written.
          mails.push(data.join('\n').replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))));
          data = null;
          sock.write('250 queued\r\n');
        } else if (/^DATA/i.test(line)) { data = []; sock.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) sock.end('221 bye\r\n'); else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    port: (server.address() as import('net').AddressInfo).port,
    /** The invite token of the last mail to this address. */
    async token(email: string): Promise<string> {
      let found: string | undefined;
      await expect.poll(() => (found = mails.filter((m) => m.includes(`To: ${email}`)).at(-1)?.match(/\/invite\/([\w-]{43})/)?.[1])).toBeTruthy();
      return found!;
    },
    close: () => server.close(),
  };
}
