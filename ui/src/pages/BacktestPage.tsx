import { useState } from 'react';
import { api, errorText, fmtDate, fmtTime } from '../api';
import type { Backtest, BacktestSignal } from '../api';
import { navigate } from '../router';

const BAR_OPTIONS = [200, 500, 1000, 2000];

export function BacktestPage({ id }: { id: string }) {
  const [bars, setBars] = useState(500);
  const [result, setResult] = useState<Backtest | null>(null);
  const [horizon, setHorizon] = useState<number>(10);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.algos.backtest(id, bars);
      setResult(r);
      if (!r.horizons.some((h) => h.horizon === horizon)) setHorizon(r.horizons[0]?.horizon ?? 10);
    } catch (e) {
      setError(errorText(e, 'Backtest failed'));
    } finally {
      setBusy(false);
    }
  }

  const pivotRight = Number(result?.params['pivotRight'] ?? 0);

  return (
    <>
      <section className="card">
        <h2>
          Backtest
          <button className="small ghost" onClick={() => navigate('/algos')}>Back to algos</button>
        </h2>
        <p className="muted">Replays the strategy bar by bar over recent candles and measures what price did after each signal. Nothing is saved.</p>
        <div className="actions start">
          <label className="inline">
            Candles
            <select value={bars} onChange={(e) => setBars(Number(e.target.value))}>
              {BAR_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button disabled={busy} onClick={run}>{busy ? 'Running…' : 'Run backtest'}</button>
        </div>
        {error && <p className="error">{error}</p>}
      </section>

      {result && (
        <>
          <section className="card">
            <h2>{result.instrument.symbol} <span className="muted">{result.instrument.exchange} · {result.instrument.name}</span></h2>
            <dl className="facts">
              <dt>Algo</dt><dd>{result.config.name}</dd>
              <dt>Strategy</dt><dd>{result.strategyId} on {result.config.interval} candles</dd>
              <dt>Parameters</dt><dd>{Object.entries(result.params).map(([k, v]) => `${k}=${String(v)}`).join(', ')}</dd>
              <dt>Candles</dt><dd>{result.candlesEvaluated} evaluated, {fmtDate(result.firstCandle)} to {fmtDate(result.lastCandle)}</dd>
              <dt>Signals</dt><dd>{result.buys} buy, {result.sells} sell</dd>
            </dl>
            <p className="muted">Signals are confirmed {pivotRight} bars after the second pivot; the price shown is the close on the bar the signal became known.</p>
          </section>

          <section className="card">
            <h2>Outcome by horizon</h2>
            <div className="scroll">
              <table className="users">
                <thead>
                  <tr><th>Bars after</th><th>Signals</th><th>Wins</th><th>Win rate</th><th>Avg</th><th>Median</th><th>Best</th><th>Worst</th></tr>
                </thead>
                <tbody>
                  {result.horizons.map((h) => (
                    <tr key={h.horizon}>
                      <td>{h.horizon}</td>
                      <td>{h.count}</td>
                      <td>{h.wins}</td>
                      <td>{h.winRatePct === null ? '—' : `${Number(h.winRatePct).toFixed(0)}%`}</td>
                      <td><Pct v={h.avgReturnPct} /></td>
                      <td><Pct v={h.medianReturnPct} /></td>
                      <td><Pct v={h.bestPct} /></td>
                      <td><Pct v={h.worstPct} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">A buy wins when price is higher after the horizon; a sell wins when it is lower.</p>
          </section>

          <section className="card">
            <h2>
              Return per signal
              <span className="tabs">
                {result.horizons.map((h) => (
                  <button key={h.horizon} className={h.horizon === horizon ? 'active' : ''} onClick={() => setHorizon(h.horizon)}>{h.horizon} bars</button>
                ))}
              </span>
            </h2>
            {result.signals.length === 0 ? <p className="muted">No signals in this window.</p> : <ReturnChart signals={result.signals} horizon={horizon} />}
          </section>

          <section className="card">
            <h2>Signals</h2>
            {result.signals.length === 0 && <p className="muted">None.</p>}
            {result.signals.length > 0 && (
              <div className="scroll">
                <table className="users">
                  <thead>
                    <tr>
                      <th>Bar</th><th>Signal</th><th>Divergence</th><th>Close</th><th>RSI</th><th>Pivot A</th><th>Pivot B</th>
                      {result.horizons.map((h) => <th key={h.horizon}>+{h.horizon}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {result.signals.map((s) => (
                      <tr key={`${s.index}-${s.divergenceType}`}>
                        <td>{fmtTime(s.time)}</td>
                        <td><span className={`tag tag-${s.type.toLowerCase()}`}>{s.type}</span></td>
                        <td>{(s.divergenceType ?? '').replace('_', ' ').toLowerCase()}</td>
                        <td>{Number(s.price).toFixed(2)}</td>
                        <td>{Number(s.rsi).toFixed(2)}</td>
                        <td>{s.pivots ? <PivotCell price={s.pivots.priceA} rsi={s.pivots.rsiA} /> : '—'}</td>
                        <td>{s.pivots ? <PivotCell price={s.pivots.priceB} rsi={s.pivots.rsiB} /> : '—'}</td>
                        {result.horizons.map((h) => <td key={h.horizon}><Pct v={s.forward[String(h.horizon)]?.returnPct ?? null} sell={s.type === 'SELL'} /></td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

/** Price change in percent; for a sell the colour flips, since a fall is what the signal wanted. */
function Pct({ v, sell = false }: { v: string | null; sell?: boolean }) {
  if (v === null) return <span className="muted">—</span>;
  const n = Number(v);
  const good = sell ? n < 0 : n > 0;
  const bad = sell ? n > 0 : n < 0;
  return <span className={good ? 'pos' : bad ? 'neg' : ''}>{n > 0 ? '+' : ''}{n.toFixed(2)}%</span>;
}

function PivotCell({ price, rsi }: { price: { time: string; value: string }; rsi: { value: string } }) {
  return (
    <span className="pivot">
      {Number(price.value).toFixed(2)} <span className="muted">RSI {Number(rsi.value).toFixed(1)}</span>
      <div className="muted">{fmtDate(price.time)}</div>
    </span>
  );
}

function ReturnChart({ signals, horizon }: { signals: BacktestSignal[]; horizon: number }) {
  const points = signals.map((s) => ({ s, r: s.forward[String(horizon)]?.returnPct ?? null }));
  const values = points.map((p) => (p.r === null ? 0 : Number(p.r)));
  const max = Math.max(1, ...values.map(Math.abs));
  const width = Math.max(320, points.length * 28);
  const height = 160;
  const mid = height / 2;
  const scale = (mid - 10) / max;
  return (
    <div className="scroll">
      <svg className="chart" width={width} height={height} role="img" aria-label={`Return ${horizon} bars after each signal`}>
        <line x1={0} y1={mid} x2={width} y2={mid} className="axis" />
        {points.map((p, i) => {
          const v = p.r === null ? 0 : Number(p.r);
          const h = Math.abs(v) * scale;
          const x = i * 28 + 6;
          const win = (p.s.type === 'BUY' && v > 0) || (p.s.type === 'SELL' && v < 0);
          return (
            <g key={i}>
              <rect
                x={x}
                y={v >= 0 ? mid - h : mid}
                width={16}
                height={p.r === null ? 0 : Math.max(1, h)}
                className={p.r === null ? '' : win ? 'bar-win' : 'bar-loss'}
              >
                <title>{`${fmtDate(p.s.time)} ${p.s.type}: ${p.r === null ? 'no data' : `${v.toFixed(2)}%`}`}</title>
              </rect>
              <text x={x + 8} y={height - 2} textAnchor="middle" className="bar-label">{p.s.type === 'BUY' ? 'B' : 'S'}</text>
            </g>
          );
        })}
      </svg>
      <p className="muted">Green bars went the signal's way, red bars went against it. Scale ±{max.toFixed(1)}%.</p>
    </div>
  );
}
