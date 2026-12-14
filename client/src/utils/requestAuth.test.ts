import { describe, it, expect } from 'vitest';
import { applyRequestAuth, folderChainClosestFirst, inheritedAuthSource, resolveInheritedAuth } from './requestAuth';
import type { RequestAuth } from '../store/requestStore';

const bearer: RequestAuth = { type: 'bearer', bearer: { token: 'my-super-secret-token' } };
const basic: RequestAuth = { type: 'basic', basic: { username: 'admin', password: 'password123' } };

describe('applyRequestAuth', () => {
  it('sets a Bearer header and leaves the caller free to encode a body', () => {
    const applied = applyRequestAuth({ auth: bearer, headers: {}, url: 'http://localhost/echo' });
    expect(applied.headers.Authorization).toBe('Bearer my-super-secret-token');
    expect(applied.url).toBe('http://localhost/echo');
  });

  it('uses a custom Bearer prefix and sends no header for an empty token', () => {
    const custom = applyRequestAuth({ auth: { type: 'bearer', bearer: { token: 't', prefix: 'Token' } }, headers: {}, url: 'http://x' });
    expect(custom.headers.Authorization).toBe('Token t');
    const empty = applyRequestAuth({ auth: { type: 'bearer', bearer: { token: '' } }, headers: {}, url: 'http://x' });
    expect(empty.headers.Authorization).toBeUndefined();
  });

  it('encodes Basic auth the same way the send path always has', () => {
    const applied = applyRequestAuth({ auth: basic, headers: {}, url: 'http://localhost/echo' });
    expect(applied.headers.Authorization).toBe('Basic YWRtaW46cGFzc3dvcmQxMjM=');
  });

  it('resolves variables inside the token', () => {
    const applied = applyRequestAuth({
      auth: { type: 'bearer', bearer: { token: '{{token}}' } },
      headers: {},
      url: 'http://localhost/echo',
      resolve: (value) => value.replace('{{token}}', 'from-env'),
    });
    expect(applied.headers.Authorization).toBe('Bearer from-env');
  });

  it('puts an API key on the query string when that is where it belongs', () => {
    const applied = applyRequestAuth({
      auth: { type: 'apikey', apikey: { key: 'api_key', value: 'secret', in: 'query' } },
      headers: { 'Content-Type': 'application/json' },
      url: 'http://localhost/echo',
    });
    expect(applied.headers.Authorization).toBeUndefined();
    expect(applied.headers['Content-Type']).toBe('application/json');
    expect(applied.url).toBe('http://localhost/echo?api_key=secret');
  });
});

describe('resolveInheritedAuth', () => {
  it('uses the closest folder, then its parent, then the collection', () => {
    const folders = folderChainClosestFirst('child', [
      { _id: 'root', parentFolderId: null, auth: bearer },
      { _id: 'child', parentFolderId: 'root', auth: { type: 'inherit' as const } },
    ]);
    expect(folders.map(f => f._id)).toEqual(['child', 'root']);
    expect(resolveInheritedAuth({ type: 'inherit' }, folders, { auth: basic })?.type).toBe('bearer');
  });

  it('falls through to the collection when every folder inherits', () => {
    const folders = [{ auth: { type: 'inherit' as const } }];
    expect(resolveInheritedAuth({ type: 'inherit' }, folders, { auth: basic })).toEqual(basic);
  });

  it('keeps an explicit request auth instead of walking parents', () => {
    expect(resolveInheritedAuth(basic, [{ auth: bearer }], { auth: bearer })).toEqual(basic);
  });
});

describe('inheritedAuthSource (R5-INHERIT-AUTH-SOURCE)', () => {
  it('names the folder or collection the auth comes from and what it is, without showing a literal secret', () => {
    const folders = [{ name: 'Pets', auth: { type: 'inherit' as const } }, { name: 'API', auth: { type: 'bearer' as const, bearer: { token: '{{token}}' } } }];
    expect(inheritedAuthSource(folders, { name: 'Col', auth: { type: 'basic' as const } })).toBe('Inherited from folder API · Bearer {{token}}');
    expect(inheritedAuthSource([], { name: 'Col', auth: { type: 'bearer' as const, bearer: { token: 'abc123' } } })).toBe('Inherited from collection Col · Bearer token');
    expect(inheritedAuthSource([], { name: 'Col', auth: { type: 'inherit' as const } })).toBe('Nothing to inherit: no folder or collection sets auth');
  });
});
