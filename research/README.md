# Research

Python: data download (`fetch/`), studies (`study/`) and model fitting (`model/`).
Test plans and results are in the owner's private repository, `ktrader-data`.
Studies run on GitHub through its `Study` workflow, not on the owner's machine.

## Frozen files

Do not change these before the sealed-weeks test (due on 17 January 2027) and the
coin test have been run. Their checksums are in the test plans:

- `study/adaptive.py`, `study/official.py`, `study/common.py`, `study/waiting.py`,
  `study/touch.py`
- `fetch/average.py`

`HOLDOUT_15M` and `HOLDOUT_HOURLY` in `study/common.py` therefore stay as they are:
in the studies those weeks stay out until the test, although the app shows them.
Do not use what the app shows of them to change the 15-minute rule before then.
The trade loaders in `fetch/` stop at the same instants (`fetch/sealed.py`).

## Getting the data back

`data/` is git-ignored. `ktrader-data` holds it: `./restore.sh <path to this repository>`
puts it back. Without it, the scripts in `fetch/` download everything again from
public endpoints and continue where they stopped. They need `httpx`, `pandas`,
`pyarrow` and `scipy`.

- Kalshi's allowance is shared by everything on one address: 600 tokens to start
  with, 200 more a second. Archived candles cost 50 a market, a page of trades or a
  chart 10. The programs in `fetch/` use up to 150 a second, which is right only
  on an address of their own. Beside the recorder, the bot or the app's jobs stay below
  40 a second: the jobs plan with 38 between them (`docs/jobs.md`). `KALSHI_TOKENS=30`
  slows down whatever goes through `kalshi_api.py`, and `exchange_sample.py` and
  `tapes.py` take `--tokens 30`.
- For any coin: `official_index.py` (the index, one value a second),
  `window_quotes.py` (5-minute and 15-minute markets and their quotes),
  `window_tapes.py` (their trades), `ladders.py` (price-level ladders) and
  `near_ladder.py` (only the hourly strikes nearest to a coin's 15-minute strike). They share
  one stream through `kalshi_api.py`: one request at a time, however many run. A refusal
  quiets them all for a time that doubles up to a minute. One quiet stream gets more
  answers than many impatient ones.
  `test_fetch.py` checks them without the network.
  `study/test_study.py` and `model/test_export_coins.py` do the same for single rules there.
  CI runs all three on every pull request (the job `research` in `.github/workflows/ci.yml`),
  so they use made-up data alone and never read `data/`.
- `GET /historical/trades` reads `ticker` and ignores `series_ticker` without a word.
- Batch candles reach back about 45 to 57 days. After that only the slower archive
  has them.
- Kalshi does not publish past order books. Whatever is not recorded live is lost.

## The price model's numbers

The app turns a coin's price into odds with numbers that are fitted here: a daily rhythm,
weights for the recent past, and three sizes (an ordinary move, the gap between two strikes
that are the same bet, and the error of our own estimate of the index).

- `model/export_params.py` fits Bitcoin and writes `packages/core/src/pricing/volatility-params.json`
  and `volatility-golden.json`.
- `model/export_coins.py` fits every other coin whose index is under `data/kalshi/` and writes
  `volatility-coins.json` and `volatility-golden-coins.json`. A coin with more than 2% of its
  minutes missing in the fitted weeks is left out, and the app then shows no odds of its own for it.
- Run `pnpm exec prettier --write packages/core/src/pricing/volatility-*.json` afterwards. The
  tests in `packages/core/src/pricing` hold the app to the golden files.

The numbers are a picture of the six weeks before `HOLDOUT_15M`. They go stale: the rhythm
goes by the UTC hour and shifts when the United States change their clocks, and how lively
a coin is changes over months. Fit them again when the fitted weeks are more than a few
weeks old.

These files are in a public repository. They hold fitted numbers and made-up prices, and
never a reading of the index.
