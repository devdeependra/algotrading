import { createHmac } from 'node:crypto';

/**
 * RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30-second step) from the standard
 * library. Dhan's headless token flow needs the current code each morning;
 * the secret is the base32 string Dhan shows when TOTP is set up.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export class TotpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TotpError';
  }
}

/** RFC 4648 base32, case-insensitive, whitespace and `=` padding ignored. */
export function decodeBase32(input: string): Buffer {
  const cleaned = input.replace(/[\s=]/g, '').toUpperCase();
  if (cleaned.length === 0) throw new TotpError('TOTP secret is empty');
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new TotpError('TOTP secret is not valid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function hotp(secret: Buffer, counter: bigint, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter);
  const mac = createHmac('sha1', secret).update(msg).digest();
  const offset = (mac[mac.length - 1] as number) & 0x0f;
  const code =
    (((mac[offset] as number) & 0x7f) << 24) |
    ((mac[offset + 1] as number) << 16) |
    ((mac[offset + 2] as number) << 8) |
    (mac[offset + 3] as number);
  return String(code % 10 ** digits).padStart(digits, '0');
}

export function totp(secretBase32: string, now: Date = new Date(), stepSeconds = 30, digits = 6): string {
  const secret = decodeBase32(secretBase32);
  const counter = BigInt(Math.floor(now.getTime() / 1000 / stepSeconds));
  return hotp(secret, counter, digits);
}
