import { Response } from 'express';
import { setCookieToken, clearAuthCookie, SESSION_FLAG_COOKIE, authenticate } from '../middleware/auth';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { UserRepository } from '../repositories/UserRepository';

function mockRes() {
  const res = { cookie: jest.fn(), clearCookie: jest.fn() };
  return res as unknown as Response & typeof res;
}

describe('session flag cookie', () => {
  it('sets an httpOnly token and a script-readable flag with no identity in it', () => {
    const res = mockRes();
    setCookieToken(res, 'jwt-value', 7);

    const calls = res.cookie.mock.calls as [string, string, Record<string, unknown>][];
    const token = calls.find(([name]) => name === 'token')!;
    const flag = calls.find(([name]) => name === SESSION_FLAG_COOKIE)!;

    expect(token[1]).toBe('jwt-value');
    expect(token[2].httpOnly).toBe(true);

    expect(flag[1]).toBe('1');
    expect(flag[2].httpOnly).toBe(false);
    expect(flag[2].sameSite).toBe('lax');
    expect(flag[2].path).toBe('/');
    // Expires together with the session it mirrors.
    expect(flag[2].maxAge).toBe(token[2].maxAge);
  });

  it('clears both cookies with the attributes they were set with', () => {
    const res = mockRes();
    clearAuthCookie(res);

    const calls = res.clearCookie.mock.calls as [string, Record<string, unknown>][];
    expect(calls.map(([name]) => name).sort()).toEqual(['token', SESSION_FLAG_COOKIE].sort());
    expect(calls.find(([n]) => n === 'token')![1].httpOnly).toBe(true);
    expect(calls.find(([n]) => n === SESSION_FLAG_COOKIE)![1].httpOnly).toBe(false);
  });

  it('offline mode refuses a loopback request whose Host is not local (DNS rebinding)', async () => {
    jest.spyOn(SystemConfigRepository, 'getConfig').mockResolvedValue(null as any);
    process.argv.push('--offline');
    try {
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const next = jest.fn();
      const req = (host: string) => ({ socket: { remoteAddress: '127.0.0.1' }, headers: { host }, cookies: {} }) as any;
      await authenticate(req('evil.example:3005'), res as any, next);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    } finally {
      process.argv.splice(process.argv.indexOf('--offline'), 1);
      jest.restoreAllMocks();
    }
  });

  it('offline mode signs in only a request that carries the secret of this desktop launch', async () => {
    jest.spyOn(SystemConfigRepository, 'getConfig').mockResolvedValue(null as any);
    const user = { _id: 'u1', status: 'active', tokenVersion: 0, isSuperAdmin: true };
    jest.spyOn(UserRepository, 'findByEmail').mockResolvedValue(user as any);
    process.env.JWT_SECRET ||= 'offline-test-secret-0123456789abcdef0123456789';
    process.argv.push('--offline');
    const run = async (headers: Record<string, string>) => {
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), cookie: jest.fn() };
      const next = jest.fn();
      await authenticate({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3005', ...headers }, cookies: {} } as any, res as any, next);
      return { res, next };
    };
    try {
      delete process.env.REQSPACE_OFFLINE_SECRET;
      expect((await run({ 'x-reqspace-offline': '' })).res.status).toHaveBeenCalledWith(403); // no secret configured: closed
      process.env.REQSPACE_OFFLINE_SECRET = 'launch-secret';
      for (const headers of [{}, { 'x-reqspace-offline': 'launch-secreX' }] as Record<string, string>[]) {
        const { res, next } = await run(headers);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
      }
      expect((await run({ 'x-reqspace-offline': 'launch-secret' })).next).toHaveBeenCalled();
    } finally {
      delete process.env.REQSPACE_OFFLINE_SECRET;
      process.argv.splice(process.argv.indexOf('--offline'), 1);
      jest.restoreAllMocks();
    }
  });
});
