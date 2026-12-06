import { Decimal } from 'decimal.js';
import type { Exchange, Instrument } from '../types.js';

/**
 * Parser for Dhan's public "detailed" instrument CSV
 * (docs/brokers/dhan.md, "Instruments"). Only cash equities on NSE and BSE
 * are kept; everything else (derivatives, currency, commodity, indices) is
 * skipped at the row level so the 30 MB file is never held in memory.
 */

const REQUIRED_COLUMNS = ['EXCH_ID', 'SEGMENT', 'SECURITY_ID', 'ISIN', 'INSTRUMENT', 'UNDERLYING_SYMBOL', 'SYMBOL_NAME', 'DISPLAY_NAME', 'SERIES', 'LOT_SIZE', 'TICK_SIZE'] as const;

/*
 * Column semantics, from the live rows recorded in docs/brokers/dhan.md:
 * the detailed file has no trading-symbol column; for cash equities the
 * exchange symbol (BAJAJHFL) sits in UNDERLYING_SYMBOL, SYMBOL_NAME holds
 * the long name (BAJAJ HOUSING FINANCE LTD) and DISPLAY_NAME Dhan's own
 * label (Bajaj Housing Finance).
 */

/**
 * NSE lists ordinary equities in series EQ. BSE uses group codes instead
 * (A, B, T, X, XT, M, MT, Z...). We accept the main board groups and the
 * trade-for-trade ones; SME platforms and others are excluded.
 */
const BSE_SERIES = new Set(['A', 'B', 'T', 'X', 'XT', 'M', 'MT']);

/** Minimal CSV field splitter: handles quoted fields and the trailing empty column. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(field);
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  out.push(field);
  return out;
}

export function isEquityRow(exchange: string, segment: string, instrument: string, series: string): exchange is Exchange {
  if (segment !== 'E' || instrument !== 'EQUITY') return false;
  if (exchange === 'NSE') return series === 'EQ';
  if (exchange === 'BSE') return BSE_SERIES.has(series);
  return false;
}

/**
 * Parses header + rows into canonical instruments. `id` is a placeholder
 * (`${exchange}:${symbol}`); the database assigns real ids when the list is
 * imported.
 */
export async function parseInstrumentCsv(lines: AsyncIterable<string> | Iterable<string>): Promise<Instrument[]> {
  const out: Instrument[] = [];
  let col: Record<(typeof REQUIRED_COLUMNS)[number], number> | null = null;
  for await (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '') continue;
    const fields = splitCsvLine(line);
    if (col === null) {
      const index: Partial<Record<(typeof REQUIRED_COLUMNS)[number], number>> = {};
      for (const name of REQUIRED_COLUMNS) {
        const i = fields.indexOf(name);
        if (i < 0) throw new Error(`Instrument CSV is missing column ${name}`);
        index[name] = i;
      }
      col = index as Record<(typeof REQUIRED_COLUMNS)[number], number>;
      continue;
    }
    const get = (name: (typeof REQUIRED_COLUMNS)[number]): string => (fields[col![name]] ?? '').trim();
    const exchange = get('EXCH_ID');
    if (!isEquityRow(exchange, get('SEGMENT'), get('INSTRUMENT'), get('SERIES'))) continue;
    const symbol = get('UNDERLYING_SYMBOL') || get('SYMBOL_NAME');
    const securityId = get('SECURITY_ID');
    if (symbol === '' || securityId === '') continue;
    const lotSize = Number.parseInt(get('LOT_SIZE'), 10);
    const tick = get('TICK_SIZE');
    const isin = get('ISIN');
    out.push({
      id: `${exchange}:${symbol}`,
      symbol,
      exchange,
      name: get('DISPLAY_NAME') || get('SYMBOL_NAME') || symbol,
      instrumentType: 'EQ',
      tickSize: new Decimal(tick === '' ? '0.05' : tick),
      lotSize: Number.isFinite(lotSize) && lotSize > 0 ? lotSize : 1,
      isin: isin === '' ? null : isin,
      brokerRefs: { dhan: securityId },
    });
  }
  if (col === null) throw new Error('Instrument CSV is empty');
  return out;
}

/** Splits a streamed body into lines without buffering the whole file. */
export async function* linesOf(stream: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = rest.indexOf('\n')) >= 0) {
      yield rest.slice(0, nl);
      rest = rest.slice(nl + 1);
    }
  }
  rest += decoder.decode();
  if (rest !== '') yield rest;
}
