import { seal, open } from '../utils/cryptoBox';

const ORIGINAL_KEY = process.env.CERT_ENCRYPTION_KEY;
beforeAll(() => { process.env.CERT_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4); });
afterAll(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.CERT_ENCRYPTION_KEY;
  else process.env.CERT_ENCRYPTION_KEY = ORIGINAL_KEY;
});

it('round-trips a sealed value', () => {
  expect(open(seal('secret'))).toBe('secret');
});

it('refuses a sealed value whose authentication tag was shortened', () => {
  const parts = seal('secret').split('.');
  parts[3] = Buffer.from(parts[3], 'base64').subarray(0, 4).toString('base64');
  expect(() => open(parts.join('.'))).toThrow();
});
