/**
 * Error taxonomy (spec §5.4). Adapters translate broker errors into these;
 * callers never parse a broker's error strings.
 */

export const BROKER_ERROR_CODES = [
  'AUTH_EXPIRED', // token dead, renewable
  'AUTH_FAILED', // credentials wrong, needs a human
  'RATE_LIMITED', // includes retryAfterMs
  'STATIC_IP_REJECTED',
  'INSTRUMENT_UNKNOWN',
  'MARKET_CLOSED',
  'INSUFFICIENT_FUNDS',
  'ORDER_REJECTED',
  'SUBSCRIPTION_REQUIRED', // data plan not active
  'BROKER_UNAVAILABLE',
  'UNSUPPORTED', // adapter cannot do what was asked (interval, venue)
  'UNKNOWN',
] as const;

export type BrokerErrorCode = (typeof BROKER_ERROR_CODES)[number];

const RETRYABLE: ReadonlySet<BrokerErrorCode> = new Set(['RATE_LIMITED', 'BROKER_UNAVAILABLE']);

export interface BrokerErrorOptions {
  retryable?: boolean;
  retryAfterMs?: number;
  /**
   * The broker's own payload. May contain credentials: never log it, never
   * put it in an API response. Use {@link BrokerError.safeMessage}.
   */
  raw?: unknown;
  cause?: unknown;
}

export class BrokerError extends Error {
  readonly code: BrokerErrorCode;
  readonly brokerId: string;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;
  readonly raw: unknown;

  constructor(brokerId: string, code: BrokerErrorCode, message: string, options: BrokerErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'BrokerError';
    this.brokerId = brokerId;
    this.code = code;
    this.retryable = options.retryable ?? RETRYABLE.has(code);
    this.retryAfterMs = options.retryAfterMs;
    this.raw = options.raw;
  }

  /** What may be logged or shown to a user: code and message, never `raw`. */
  get safeMessage(): string {
    return `${this.brokerId}: ${this.code}: ${this.message}`;
  }
}

export function isBrokerError(err: unknown): err is BrokerError {
  return err instanceof BrokerError;
}

/** Distinguishes "renew the token" from "wake a human" (spec §5.4). */
export function needsHuman(err: BrokerError): boolean {
  return err.code === 'AUTH_FAILED' || err.code === 'SUBSCRIPTION_REQUIRED' || err.code === 'STATIC_IP_REJECTED';
}
