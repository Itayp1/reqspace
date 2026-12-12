import { describe, it, expect } from 'vitest';
import { goesToNetwork } from './adapter';

// Every call a signed-out visitor's pages make must still reach the server in guest mode.
describe('guest network allow-list', () => {
  it.each([
    ['get', '/health'], ['post', '/errors'], ['get', '/bootstrap/status'], ['get', '/auth/config'], ['get', '/auth/me'],
    ['post', '/auth/login'], ['post', '/auth/setup'], ['post', '/auth/register/request'], ['get', '/auth/register/verify?token=x'],
    ['post', '/auth/register/complete'], ['post', '/auth/google'], ['post', '/auth/custom'],
    ['get', '/share/abc123'], ['post', '/share/abc123/unlock'], ['get', '/share/abc123/snapshots/k1'], ['get', '/invite-links/tok'],
  ])('%s %s goes to the network', (m, url) => expect(goesToNetwork(url, m)).toBe(true));

  it.each([
    ['get', '/workspaces'], ['put', '/auth/settings'], ['post', '/auth/access-tokens'], ['post', '/auth/certificates'], ['post', '/auth/change-password'],
    ['get', '/share/mine'], ['post', '/share/collection/c1'], ['get', '/share/collection/c1/links'], ['delete', '/share/abc123'],
    ['post', '/share/abc123/fork'], ['post', '/share/abc123/reset'], ['post', '/invite-links/tok/accept'], ['get', '/admin/config'],
  ])('%s %s stays local', (m, url) => expect(goesToNetwork(url, m)).toBe(false));
});
