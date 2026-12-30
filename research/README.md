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

## Getting the data back

`data/` is git-ignored. `ktrader-data` holds it: `./restore.sh <path to this repository>`
puts it back. Without it, the scripts in `fetch/` download everything again from
public endpoints and continue where they stopped. They need `httpx`, `pandas`,
`pyarrow` and `scipy`.

- Kalshi's allowance is shared by everything on one address: 600 tokens to start
  with, 200 more a second. Archived candles cost 50 a market, a page of trades or a
  chart 10. Stay below 40 a second. The scheduled jobs plan with 38 between them
  (`docs/jobs.md`).
- For any coin: `official_index.py` (the index, one value a second),
  `window_quotes.py` (5-minute and 15-minute markets and their quotes),
  `window_tapes.py` (their trades), `ladders.py` (price-level ladders) and
  `near_ladder.py` (only the hourly strikes nearest to a coin's 15-minute strike). They share
  one pace through `kalshi_api.py`, however many run side by side.
  `test_fetch.py` checks them without the network.
- `GET /historical/trades` reads `ticker` and ignores `series_ticker` without a word.
- Batch candles reach back about 45 to 57 days. After that only the slower archive
  has them.
- Kalshi does not publish past order books. Whatever is not recorded live is lost.
