// Every suite signs tokens with the secret the server reads; this value is for tests only.
process.env.JWT_SECRET ??= 'jest-only-jwt-secret-0123456789abcdef0123456789abcdef';

import http from 'http';
import type { RequestListener } from 'http';

/**
 * For supertest: `const server = loopbackServer(app)` at the top of a test file, then `request(server)`.
 * supertest's own server listens on the wildcard address, and macOS lets another process's 127.0.0.1-only listener
 * hold the same port, so requests can be answered by that process (404, 401, hang up). This server binds 127.0.0.1.
 */
export function loopbackServer(app: RequestListener): http.Server {
  const server = http.createServer(app);
  beforeAll(() => new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); }));
  afterAll(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  return server;
}
