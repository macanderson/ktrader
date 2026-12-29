# Open work on the recorder

How it works is in `docs/recorder-on-vercel.md` (shifts) and
`docs/recorder-on-aws.md` (one server). "data" before a number means the private
repository `ktrader-data`.

## Next

1. **Make the switch to AWS.** The server has run its trial since 28 December 2026. Check the trial, then follow step 4 in `docs/recorder-on-aws.md`, which
   was never tried: [data #20](https://github.com/macanderson/ktrader-data/issues/20). The shifts on Vercel are what records until then, so do
   not turn them off early.
2. **Keep the pack job until it is done.** `/api/cron/pack` stays until no hour
   waits to be packed. Until then an hour exists only as parts in the Blob store:
   [data #75](https://github.com/macanderson/ktrader-data/issues/75).
3. **Go through "Check on first run"** in `apps/recorder/README.md` for the server:
   [data #110](https://github.com/macanderson/ktrader-data/issues/110).
4. **Measure a full day's size** and correct the cost in
   `docs/recorder-on-aws.md`: [data #62](https://github.com/macanderson/ktrader-data/issues/62).

One doubt: on a server, `Contracts.lose` writes no second gap while a whole gap
is open. Shifts on Vercel do: [#97](https://github.com/macanderson/ktrader/issues/97).

## First deployment on Vercel

These checks are for the shifts. [data #77](https://github.com/macanderson/ktrader-data/issues/77) has the state of every point and says what
happens to them when recording on Vercel ends first.

**Look at these again:**

- **The pack.** The answer of `/api/cron/pack` lists eight hours under `packed`,
  and `removedParts` is above zero. The hour's folder under `recordings/parts` is
  empty. The pack job catches up with the hours that wait: [data #75](https://github.com/macanderson/ktrader-data/issues/75).
- **Gaps from doubtful order books.** The cause of a `book mismatch` is not known.
  `apps/recorder/README.md` explains the counts in the log under "When a book did
  not match": [data #61](https://github.com/macanderson/ktrader-data/issues/61).
- **Kalshi's allowance.** No answer of the record job or the minute job should
  speak of "too many requests". The client waits and tries again: [data #76](https://github.com/macanderson/ktrader-data/issues/76).

**Not checked yet** ([data #77](https://github.com/macanderson/ktrader-data/issues/77)):

- **Health.** Open `/api/recorder/health` as the owner. `recording` is true,
  `shiftsAlive` is 2 or 3 and every stream's `newestPartAgeMs` is below 30,000.
  `missing` names the second copy as long as there is none.
- **Six connections.** Look at `problems` while the terminal is open in a browser.
  If Kalshi refuses a connection, set `RECORDER_SHIFT_MINUTES` to `6` and look
  again.
- **The nightly line.** It comes after 06:10 UTC, once every hour of the day
  before is packed. Health shows it under `nightly`. No webhook is set. Note how
  long that pack job took, and whether the check fits into one.
- **The costs.** Fill in the table under "What the shifts cost".
- **A packed hour reads.** Run the two commands under "How to read an hour" in
  `docs/recorder-on-vercel.md`. This opens sealed data, so wait until the hour's
  own four weeks are over, about 25 January 2027 for the first ones. `list` works
  at any time.
- **Two machines' clocks.** Under the same condition, look at a few `snapshot`
  lines with `src: "handover"` in a packed family file. Their `seenTs` should be
  within a few milliseconds of the lines around them.

## What the shifts cost

Nobody has measured this. The amounts are what the design causes. Look the prices
up on Vercel's pricing pages on the day and fill them in: [data #77](https://github.com/macanderson/ktrader-data/issues/77).

With the six families there are eight streams. A shift writes 32 parts and 4
notes a minute.

| What                             | Each day, by design                                                                      | Measured on day one | Unit price | A month |
| -------------------------------- | ---------------------------------------------------------------------------------------- | ------------------- | ---------- | ------- |
| Shifts started                   | 288                                                                                      |                     |            |         |
| Function time of the shifts      | 53 hours (288 x 11 minutes), mostly waiting                                              |                     |            |         |
| Memory time of the shifts        | 53 hours x the function's memory. Less if Vercel runs overlapping shifts in one instance |                     |            |         |
| CPU time of the shifts           | not known                                                                                |                     |            |         |
| Blob writes by the shifts        | about 114,000 (288 x 11 x 36)                                                            |                     |            |         |
| Blob reads by the pack job       | about 101,000, one for each part                                                         |                     |            |         |
| Blob writes by the pack job      | about 800: hour files and manifests, two stores                                          |                     |            |         |
| Blob lists and deletes           | a few hundred calls                                                                      |                     |            |         |
| Function time of the pack job    | not known. 24 runs                                                                       |                     |            |         |
| Blob storage, first store        | not known. Depends on how busy the markets are                                           |                     |            |         |
| Blob storage, second store       | the same                                                                                 |                     |            |         |
| Data read from the Blob store    | once the size of the day's parts                                                         |                     |            |         |
| **Sum**                          |                                                                                          |                     |            |         |
| One small server, for comparison |                                                                                          |                     |            | $17     |

Where to find the numbers: Vercel, the project's Usage page, for the functions
`/api/cron/record` and `/api/cron/pack` and for both Blob stores.

The Blob writes are likely to be the largest part: about 3.4 million a month.
As far as the author remembers, and this is not verified, Vercel bills each as
an "advanced operation" at a price that makes this row alone about as much as
the server. So this way may well cost more than the server it replaces. Look at
this row first. If it is too much, `RECORDER_SHIFT_MINUTES=6` nearly halves
every row, at the price that the table under "Limits" in
`docs/recorder-on-vercel.md` names, and fewer
families lower the writes in proportion.
