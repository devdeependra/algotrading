# Strategy fixtures

Hand-built candle series with known-correct answers (spec §7.6). Each JSON
file holds daily candles from 2024-01-01, an optional `config` override on the
strategy defaults, and the expected signal. `generate.ts` rebuilds them from
the segment recipes below and refuses to write a file whose detector result
disagrees with the expectation. The tests in `../divergence.test.ts` go
further and assert the pivot positions and the reason each case passes or
fails.

Construction: closes accumulate from 100 through segments of `[bars, step]`.
High is close + 0.5 and low is close − 0.5, so price pivots land on the same
bars as close extremes. Every series opens with 20 warm-up bars of +0.8 / −0.5
zigzag so RSI has both gains and losses before anything interesting happens.
Defaults: RSI 14, pivots 5/5, bars between 5–60, lookback 200.

| Fixture | Recipe after warm-up | Why the answer is right |
|---|---|---|
| `regular-bullish` | 8 × −3, 12 × +1.5, 15 × −1.3, 6 × +1 | Low A at bar 28 (78.5) after a crash: RSI 12.8. Low B at bar 55 (77.0) after a gentler decline: RSI 23.0. Lower low, higher RSI low → BUY. B confirms at bar 60. |
| `regular-bearish` | 8 × +3, 12 × −1.5, 15 × +1.3, 6 × −1 | Mirror image. High A 127.5 with RSI 91.8, high B 129.0 with RSI 77.8. Higher high, lower RSI high → SELL. |
| `no-divergence` | 8 × +2, 8 × −2, repeated three times, then 3 × +2 | A periodic wave: every swing low equals the previous one and every swing high equals the previous one. Neither "lower low" nor "higher high" holds, so no regular divergence can exist → NEUTRAL. |
| `pivots-too-close` | 8 × −3, 3 × +6, 5 × −5, 6 × +1, with `minBarsBetween: 10` | A genuine bullish divergence whose lows sit 8 bars apart. With the default minimum of 5 it is a BUY (asserted in the test); with the override it is too tight → NEUTRAL. |
| `pivots-too-far` | 8 × −3, 30 × +0.6, 20 × (+0.5, −1.5), 6 × +1 | A genuine bullish divergence whose lows sit 70 bars apart. The stair-step decline keeps RSI off the floor so the RSI low really is higher than at A. With `maxBarsBetween: 80` it is a BUY (asserted); at the default 60 → NEUTRAL. |
| `hidden-bullish` | 5 × −1, 15 × +1.5, 7 × −3, 6 × +1, with `includeHidden: true` | Low A at bar 25 (97.5, RSI 36.0) after a mild dip; a sharper dip to a higher low B at bar 47 (99.0, RSI 33.3). Higher low, lower RSI low → hidden bullish BUY. With the default config the same series is NEUTRAL, which is what the flag is for. |
| `too-few-candles` | 19 warm-up bars only (20 candles) | Defaults need 14 + 5 + 5 + 1 = 25 candles → `InsufficientDataError(25, 20)`. |

The RSI values quoted above are what `generate.ts` prints; they are not
inputs. The bullish/bearish cases work because a steep move drives Wilder's
average loss (or gain) much harder than a longer, shallower move to a slightly
more extreme price, which is exactly the situation regular divergence is
meant to catch.
