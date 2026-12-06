import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { linesOf, parseInstrumentCsv, splitCsvLine } from './instruments.js';

export const SAMPLE_HEADER =
  'EXCH_ID,SEGMENT,SECURITY_ID,ISIN,INSTRUMENT,UNDERLYING_SECURITY_ID,UNDERLYING_SYMBOL,SYMBOL_NAME,DISPLAY_NAME,INSTRUMENT_TYPE,SERIES,LOT_SIZE,SM_EXPIRY_DATE,STRIKE_PRICE,OPTION_TYPE,TICK_SIZE,EXPIRY_FLAG,BRACKET_FLAG,COVER_FLAG,ASM_GSM_FLAG,ASM_GSM_CATEGORY,BUY_SELL_INDICATOR,BUY_CO_MIN_MARGIN_PER,BUY_CO_SL_RANGE_MAX_PERC,BUY_CO_SL_RANGE_MIN_PERC,BUY_BO_MIN_MARGIN_PER,BUY_BO_PROFIT_RANGE_MAX_PERC,BUY_BO_PROFIT_RANGE_MIN_PERC,MTF_LEVERAGE,SM_UPPER_LIMIT,SM_LOWER_LIMIT,SM_FREEZE_QTY,';

/** Rows recorded in docs/brokers/dhan.md on 2026-11-23, plus rows that must be skipped. */
export const SAMPLE_ROWS = [
  'NSE,E,25270,INE377Y01014,EQUITY,,BAJAJHFL,BAJAJ HOUSING FINANCE LTD,Bajaj Housing Finance,ES,EQ,1.0,,,,1.0000,NA,N,N,N,NA,A,0,0,0.00,0,0,0.00,3.728561,90.1400,73.7600,1216520,',
  'BSE,E,544252,INE377Y01014,EQUITY,,BAJAJHFL,Bajaj Housing Finance Lim,Bajaj Housing Finance,ES,A,1.0,,,,1.0000,NA,N,N,N,NA,A,0,0,0.00,0,0,0.00,0,0,0,0,',
  'NSE,D,35000,,FUTSTK,25270,BAJAJHFL,BAJAJHFL-Dec2026-FUT,"BAJAJHFL DEC FUT",FUTSTK,,1300,2026-12-31,,,0.0500,M,N,N,N,NA,A,0,0,0.00,0,0,0.00,0,0,0,0,',
  'NSE,E,99999,INE000000001,EQUITY,,SMESTOCK,SOME SME LTD,Some SME,ES,SM,1.0,,,,0.0500,NA,N,N,N,NA,A,0,0,0.00,0,0,0.00,0,0,0,0,',
  'NSE,E,1333,INE040A01034,EQUITY,,HDFCBANK,HDFC BANK LTD,HDFC Bank,ES,EQ,1.0,,,,0.0500,NA,N,N,N,NA,A,0,0,0.00,0,0,0.00,4,0,0,0,',
];

export const SAMPLE_CSV = [SAMPLE_HEADER, ...SAMPLE_ROWS].join('\n');

describe('splitCsvLine', () => {
  it('handles quotes, escaped quotes and the trailing empty column', () => {
    expect(splitCsvLine('a,"b,c","d""e",f,')).toEqual(['a', 'b,c', 'd"e', 'f', '']);
  });
});

describe('parseInstrumentCsv', () => {
  it('keeps NSE EQ and BSE main-board equities, drops derivatives and SME', async () => {
    const list = await parseInstrumentCsv(SAMPLE_CSV.split('\n'));
    expect(list.map((i) => `${i.exchange}:${i.symbol}`)).toEqual(['NSE:BAJAJHFL', 'BSE:BAJAJHFL', 'NSE:HDFCBANK']);
    const nse = list[0]!;
    expect(nse.brokerRefs).toEqual({ dhan: '25270' });
    expect(nse.isin).toBe('INE377Y01014');
    expect(nse.name).toBe('Bajaj Housing Finance');
    expect(nse.lotSize).toBe(1);
    expect(nse.tickSize).toBeInstanceOf(Decimal);
    expect(nse.tickSize.toString()).toBe('1');
    expect(list[1]!.brokerRefs['dhan']).toBe('544252');
  });

  it('fails loudly when a required column is missing', async () => {
    await expect(parseInstrumentCsv(['EXCH_ID,SEGMENT', 'NSE,E'])).rejects.toThrow(/missing column SECURITY_ID/);
  });

  it('streams chunks into lines without losing the tail', async () => {
    async function* chunks(): AsyncGenerator<Uint8Array> {
      const bytes = new TextEncoder().encode(SAMPLE_CSV);
      for (let i = 0; i < bytes.length; i += 37) yield bytes.slice(i, i + 37);
    }
    const lines: string[] = [];
    for await (const l of linesOf(chunks())) lines.push(l);
    expect(lines).toHaveLength(SAMPLE_ROWS.length + 1);
    const list = await parseInstrumentCsv(linesOf(chunks()));
    expect(list).toHaveLength(3);
  });
});
