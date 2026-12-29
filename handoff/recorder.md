# Open work on the recorder

How it works is in `docs/recorder-on-vercel.md` (shifts) and
`docs/recorder-on-aws.md` (one server).

## Next

1. Work through what is open under "First deployment on Vercel" below. The
   shifts are what records until the switch, so do not turn them off early.
2. The server on AWS has run its trial since 28 December 2026. Check the trial,
   then make the switch, which was never tried: steps 3 and 4 in
   `docs/recorder-on-aws.md`.
3. During the trial, go through "Check on first run" in `apps/recorder/README.md`,
   and read from the first full day how many GB the recordings take. The estimate
   in `docs/recorder-on-aws.md` comes from the first three hours, which took 144,
   157 and 178 MB.

One doubt: on a server, `Contracts.lose` writes no second gap while a whole gap
is open. Shifts on Vercel do.

## First deployment on Vercel

Checked on 28 December 2026. The build, the crons, open sockets for 11 minutes,
the index names and a deployment in mid-shift passed and are not listed.

**Look at these again after the next deployment.** They failed. For the first
three the reason was that the pack job ran out of memory and took the shifts in
its process with it. It works on compressed parts now.

- **The pack.** The answer of `/api/cron/pack` lists eight hours under `packed`,
  and `removedParts` is above zero. The hour's folder under `recordings/parts` is
  empty. The hours that were not packed still have their parts, and the pack job
  catches up with them.
- **Shifts live their 11 minutes.** In the log, a call of `/api/cron/record`
  takes a little over 660 seconds and answers `200`. Its answer has
  `"complete": true`, `"unwritten": 0` and no problems.
- **Gaps.** After the first hour `withGaps` should be zero outside Kalshi's
  maintenance on Thursday mornings. A gap in a quiet hour means that handovers do
  not work as tested: keep the parts of such an hour (turn the pack cron off) and
  look at them.
- **Kalshi's allowance.** Kalshi answered "too many requests" now and
  then. The client waited and tried again. No answer of the record job or the
  minute job should speak of it.

**Not checked yet:**

- **Health.** Open `/api/recorder/health` as the owner. `recording` is true,
  `shiftsAlive` is 2 or 3 and every stream's `newestPartAgeMs` is below 30,000.
  `missing` names the second copy as long as there is none.
- **Six connections.** Kalshi refused none so far. Look again at `problems` while
  the terminal is open in a browser. If it refuses one, set
  `RECORDER_SHIFT_MINUTES` to `6` and look again.
- **The nightly line.** It comes after 06:10 UTC on the second day, once every
  hour of the first day is packed. Health shows it under `nightly`. No webhook is
  set. Note how long that pack job took.
- **The costs.** After 24 hours, fill in the table under "What the shifts cost".
- **A packed hour reads.** Run the two commands under "How to read an hour" in
  `docs/recorder-on-vercel.md`. This opens sealed data, so wait until 17 January
  2027 and until the hour's own four weeks are over. `list` works at any time.
- **Two machines' clocks.** Under the same condition, look at a few `snapshot`
  lines with `src: "handover"` in a packed family file. Their `seenTs` should be
  within a few milliseconds of the lines around them.

### Not proven

- That Kalshi accepts six connections for one key while the terminal is open as
  well, and how it refuses one.
- That the pace of the shifts and the other jobs together stays inside Kalshi's
  allowance.
- That the pack job keeps up with busy hours on Vercel, and how much memory it
  takes next to the shifts. It was only measured with made-up lines.
- How a second Blob store's token looks. The check that it is not the first
  store's token reads the store's name out of the token.
- How long the nightly check takes on a real day, and whether it fits into one
  pack job.
- Memory. A shift keeps at most the lines it could not write yet. That is
  small while the store answers, and not measured.
- Every cost.

## What the shifts cost

Nobody has measured this. The amounts are what the design causes. Look the prices
up on Vercel's pricing pages on the day and fill them in.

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
