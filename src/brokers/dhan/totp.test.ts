import { describe, expect, it } from 'vitest';
import { decodeBase32, totp } from './totp.js';

// RFC 6238 Appendix B vectors (SHA1, secret "12345678901234567890"),
// truncated from 8 digits to the 6 we use.
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('totp', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('matches the RFC 6238 vector at T=%d', (t, expected) => {
    expect(totp(SECRET, new Date(t * 1000))).toBe(expected);
  });

  it('decodes base32 regardless of case, spaces and padding', () => {
    expect(decodeBase32('gezd gnbv gy3t qojq====').toString('utf8')).toBe('1234567890');
  });

  it('rejects secrets that are not base32', () => {
    expect(() => totp('not-base32!')).toThrow(/not valid base32/);
    expect(() => totp('')).toThrow(/empty/);
  });
});
