import { BrokerError } from '../errors.js';
import type { BrokerErrorCode } from '../errors.js';

/**
 * Maps Dhan's two error catalogues (docs/brokers/dhan.md, "Error codes") onto
 * our taxonomy. Dhan does not document which HTTP status accompanies which
 * code, so the body's `errorCode` decides first and the status is a fallback.
 */

/** Trading API codes. DH-901 is split by the caller's own expiry knowledge. */
const TRADING_CODES: Record<string, BrokerErrorCode> = {
  'DH-902': 'SUBSCRIPTION_REQUIRED',
  'DH-903': 'AUTH_FAILED',
  'DH-904': 'RATE_LIMITED',
  'DH-905': 'UNKNOWN',
  'DH-906': 'ORDER_REJECTED',
  'DH-907': 'UNKNOWN',
  'DH-908': 'BROKER_UNAVAILABLE',
  'DH-909': 'BROKER_UNAVAILABLE',
  'DH-910': 'UNKNOWN',
};

/** Data API numeric codes. */
const DATA_CODES: Record<string, BrokerErrorCode> = {
  '800': 'BROKER_UNAVAILABLE',
  '804': 'UNKNOWN',
  '805': 'RATE_LIMITED',
  '806': 'SUBSCRIPTION_REQUIRED',
  '807': 'AUTH_EXPIRED',
  '808': 'AUTH_FAILED',
  '809': 'AUTH_FAILED',
  '810': 'AUTH_FAILED',
  '811': 'UNKNOWN',
  '812': 'UNKNOWN',
  '813': 'INSTRUMENT_UNKNOWN',
  '814': 'UNKNOWN',
};

const SECRET_KEY = /token|pin|totp|secret|password/i;

/** Deep copy of a broker payload with anything credential-shaped removed. */
export function scrubPayload(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.map((v) => scrubPayload(v, depth + 1));
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '[redacted]' : scrubPayload(v, depth + 1);
    }
    return out;
  }
  return value;
}

interface ErrorBody {
  errorType?: unknown;
  errorCode?: unknown;
  errorMessage?: unknown;
}

function readBody(body: unknown): { code: string | null; message: string | null } {
  if (typeof body !== 'object' || body === null) return { code: null, message: null };
  const b = body as ErrorBody;
  const code =
    typeof b.errorCode === 'string' ? b.errorCode : typeof b.errorCode === 'number' ? String(b.errorCode) : null;
  const message = typeof b.errorMessage === 'string' ? b.errorMessage : null;
  return { code, message };
}

export function mapDhanError(
  brokerId: string,
  httpStatus: number,
  body: unknown,
  session: { expiresAt: Date } | undefined,
  now: Date,
): BrokerError {
  const { code, message } = readBody(body);
  const raw = scrubPayload(body);
  const text = message ?? `HTTP ${httpStatus}`;

  if (code === 'DH-901') {
    const expired = session !== undefined && session.expiresAt.getTime() <= now.getTime();
    return new BrokerError(brokerId, expired ? 'AUTH_EXPIRED' : 'AUTH_FAILED', text, { raw });
  }
  const mapped = (code && (TRADING_CODES[code] ?? DATA_CODES[code])) || null;
  if (mapped) {
    return new BrokerError(brokerId, mapped, `${code}: ${text}`, mapped === 'RATE_LIMITED' ? { raw, retryAfterMs: 1000 } : { raw });
  }
  if (httpStatus === 429) return new BrokerError(brokerId, 'RATE_LIMITED', text, { raw, retryAfterMs: 1000 });
  if (httpStatus === 401 || httpStatus === 403) {
    const expired = session !== undefined && session.expiresAt.getTime() <= now.getTime();
    return new BrokerError(brokerId, expired ? 'AUTH_EXPIRED' : 'AUTH_FAILED', text, { raw });
  }
  if (httpStatus >= 500) return new BrokerError(brokerId, 'BROKER_UNAVAILABLE', text, { raw });
  return new BrokerError(brokerId, 'UNKNOWN', text, { raw });
}

export function networkError(brokerId: string, cause: unknown): BrokerError {
  return new BrokerError(brokerId, 'BROKER_UNAVAILABLE', 'Network error reaching broker', { cause });
}
