/**
 * Dhan speaks IST wall-clock strings with no zone marker. These helpers
 * convert to and from UTC `Date`s without a timezone library.
 */

export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DD` of the IST calendar day containing `d`. */
export function istDate(d: Date): string {
  const s = new Date(d.getTime() + IST_OFFSET_MS);
  return `${s.getUTCFullYear()}-${pad(s.getUTCMonth() + 1)}-${pad(s.getUTCDate())}`;
}

/** `YYYY-MM-DD HH:MM:SS` in IST. */
export function istDateTime(d: Date): string {
  const s = new Date(d.getTime() + IST_OFFSET_MS);
  return `${istDate(d)} ${pad(s.getUTCHours())}:${pad(s.getUTCMinutes())}:${pad(s.getUTCSeconds())}`;
}

/** Start of the next IST calendar day after `d`, as a UTC Date. */
export function nextIstMidnight(d: Date): Date {
  const s = new Date(d.getTime() + IST_OFFSET_MS);
  const utcMidnight = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() + 1);
  return new Date(utcMidnight - IST_OFFSET_MS);
}

/**
 * Parses an IST wall-clock string such as `2026-01-01T00:00:00.000` or
 * `2026-01-01 09:15:00`. A string that already carries a zone is honoured.
 * Returns null for anything unparseable rather than guessing.
 */
export function parseIstTimestamp(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const v = value.trim();
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(v);
  const normalised = v.replace(' ', 'T');
  const d = new Date(hasZone ? normalised : `${normalised}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}
