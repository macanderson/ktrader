# Lane L: the recorder on Vercel, without a server

Files: `apps/web/app/api/cron/record/**`, `apps/web/app/api/cron/pack/**`, `apps/web/vercel.json` (two crons, two
functions), `packages/live/src/jobs/record/**` (new), a new `apps/recorder/src/shift/**` for what the recorder itself has
to offer, `docs/recorder-on-vercel.md` (new), and one section in `apps/recorder/README.md`.

Starts when lane F (the recorder) is merged. It reuses lane F's feeds, line format, stores, seal, reader and nightly
check, and changes none of their behaviour for a server.

## Why

The owner wants no server in AWS if Vercel can do the job. A Vercel function cannot run all day: it ends after 800
seconds at most. A recorder that restarts every 13 minutes has a hole at every restart, unless two of them always run at
the same time. That is the design: shifts that overlap.

## Design

1. **Shifts.** A cron starts `/api/cron/record` every 5 minutes. Each start is one shift. A shift opens its own
   connection to Kalshi and to the price sources, records for 11 minutes, then ends cleanly. So two shifts are always
   recording, and for one minute in five there are three. One shift can fail, start late or lose its connection, and
   nothing is lost.
2. **A shift is a whole recording.** It gets its own full order books from Kalshi first, then the changes, in Kalshi's
   own order, each with Kalshi's time and the arrival time, exactly as the server recorder writes them. It does not
   depend on any other shift.
3. **No disk.** A function has none that lasts. A shift keeps what it heard in memory and writes it to the private Blob
   store as one compressed part every 15 seconds, and once more when it ends: `recordings/parts/<family>/<day>/<hour>/
<shift>-<number>.ndjson.gz`. A shift that dies loses at most its last 15 seconds, which the other shift has.
4. **Packing.** A second job, `/api/cron/pack`, runs every hour, ten minutes after the hour. For each family and each
   finished hour it joins the parts into the one hourly file that lane F defines, so the reader, the seal and the
   nightly check work unchanged. Trades and index readings are joined by their own identity. Order books are not mixed
   between shifts: the packer follows one shift, and where that shift ends or has a gap it writes a gap-free handover:
   the next shift's full book at that moment, marked as a handover, then that shift's changes. A stretch that no shift
   covers gets a gap marker, as on a server.
5. **Two copies.** The packed hour goes to two stores that do not fail together, as in lane F. On Vercel the second
   store is a second private Blob store in another region (`RECORDER_SECOND_BLOB_TOKEN`). The parts are deleted only
   after both copies of the packed hour were read back and their checksums match.
6. **Health.** `GET /api/recorder/health` (owner only) says for each family: shifts alive now, the age of the newest
   part, hours packed, hours with gaps, and what is missing (key, store, secret). The nightly check of lane F runs as
   part of the pack job at 06:10 UTC and sends its line the same way.
7. **Limits.** Kalshi allows a few connections per key. Three shifts use three. The minute job's own short connection is
   a fourth. If Kalshi refuses a connection, the shift says so in its report and the health page shows it. Do not work
   around a limit: lower the overlap in one setting (`RECORDER_SHIFT_MINUTES`) and say what that costs.

## What must be proven by tests

- With shifts that start late, die at random moments, lose their connection or overlap by only a few seconds, the packed
  hour rebuilds every order book exactly as the stand-in exchange had it at every moment that at least one shift
  covered, and carries a gap marker for every moment that none covered. Use lane B's stand-in exchange and a seeded
  test. Keep a fast part of it in the normal run.
- A packed hour from shifts is byte-compatible with the reader of lane F: the same reader, replay and nightly check pass
  on it.
- Running the packer twice, or two packers at once, gives the same files and deletes nothing early.
- A shift ends before the function's limit, writes its last part, and never leaves a half-written part that the packer
  would read.
- Nothing is recorded from Coinbase, Gemini, Crypto.com or Bullish. The key is read-only and no code path can place an
  order.
- Both jobs check `CRON_SECRET`, work without storage by saying what is missing, and never show a secret.

## What it costs, to be measured on the first day

Two to three functions are alive all the time, and each writes four parts a minute per family. The cost is function
memory time, function CPU time and Blob writes. Nobody has measured it. Write the first day's numbers into
`docs/recorder-on-vercel.md`, with the monthly cost they imply, next to the cost of one small server (about $17 a month).

## What this does not replace

A bot that trades real money should be one always-on process, not a relay of functions. That decision is months away
(gate 5 in the proof plan). The paper bot can run the same shift pattern with a lease, so that exactly one shift trades.
