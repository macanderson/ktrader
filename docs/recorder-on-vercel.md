# The recorder on Vercel

The recorder writes down Kalshi's order books, trades and index readings while
they happen (`apps/recorder/README.md`). It was built to run on one small
server. This page is about the second way to run it: on Vercel, as a relay of
functions, with no server.

Both ways write the same files. The reader, the seal, the replay and the
nightly check do not know which one wrote an hour.

It has been running on Vercel since 28 December 2026. "What is not proven yet"
says what the check on the first day found and what is still open.

The recorder is moving to a server on AWS: `docs/recorder-on-aws.md`. Until the
switch described there, the shifts are what records. Do not turn them off early.

## How it works

1. **Shifts.** Vercel calls `/api/cron/record` every five minutes. Each call is
   one shift. A shift opens its own connections to Kalshi, Kraken and Bitstamp,
   records for 11 minutes and ends. So two shifts record at any moment, and
   three for one minute in five. One shift can start late, die or lose its
   connection, and the others still have everything.
2. **A shift is a whole recording.** It is the recorder's own code: the same
   feeds, the same lines, the same gaps. It gets its own whole order books
   first and then every change. It knows nothing about the other shifts.
3. **Parts.** A function has no disk that lasts. Every 15 seconds a shift puts
   what it heard into the Blob store, one small compressed file for each
   stream, and once more when it ends:

   ```
   recordings/parts/KXBTC15M/2026-12-28/2026-12-28T15/20261228T150502123Zk3f9-0007.ndjson.gz
   ```

   A shift that dies loses at most its last 15 seconds. A part is written in
   one piece and its first line counts the lines after it, so half a part is
   never taken for a whole one. A shift also writes a small note about itself,
   `recordings/shifts/<shift>.json`: counts and sentences, never a market or a
   price.

4. **Packing.** Vercel calls `/api/cron/pack` at ten past every hour. For every
   stream and every hour that is over, it joins the parts into the hour's file,
   `recordings/<day>/<hour>.<STREAM>.ndjson.gz`, and enters it in the day's
   manifest.
   - Trades, news about markets and index readings are taken once, from the
     shift that heard them first.
   - An order book is never mixed from two shifts. The file follows one shift
     for as long as that shift knew the book exactly. Where that shift ends or
     has a gap, the file goes on with another one: first that shift's whole
     book at that moment, as a `snapshot` line with `src: "handover"`, then its
     changes. Exchange prices are handed over the same way.
   - Where no shift knew a book, the file has a `gap` line, as on a server. It
     ends with the next whole book.
5. **Two copies.** The hour's file goes into the project's Blob store and into
   a second private Blob store. Each copy is read back and its SHA-256 is
   compared. Only when every copy matches are the hour's parts deleted. Until
   then they stay, and the next run tries again.
6. **The nightly check.** The pack job that runs at 06:10 UTC also runs the
   recorder's nightly check for the day before and sends its line to the same
   webhook. If it cannot finish, the next pack job tries again.
7. **Health.** `GET /api/recorder/health` answers for the owner only, or for a
   monitor that sends `CRON_SECRET`.

The code: `apps/recorder/src/shift` (the shift, the parts, the join, the
packer), `packages/live/src/jobs/record` (the two jobs and the health answer)
and three routes in `apps/web/app/api`.

## How to turn it on

1. In Vercel, create a second private Blob store. Copy its read-write token
   into a setting of the project named `RECORDER_SECOND_BLOB_TOKEN`.
   `BLOB_READ_WRITE_TOKEN` must stay the token of the first store.
2. Make sure these are set, as the other jobs need them too: `CRON_SECRET`,
   `KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY` (a read-only key), and the
   project's own Blob store.
3. If you want the nightly line on your phone, set `RECORDER_NOTIFY_URL`.
4. Deploy. The first shift starts within five minutes.

To turn it off, remove the two crons from `apps/web/vercel.json` and deploy.

Do not run a recorder on a server into the same Blob store at the same time.
Both would write the same hours, and the first file written would stand.

## Settings

| Variable                          | Needed | Default          | What it is                                                                                                 |
| --------------------------------- | ------ | ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `CRON_SECRET`                     | yes    |                  | Vercel sends it with every scheduled call                                                                  |
| `KALSHI_API_KEY_ID`               | yes    |                  | The ID of a read-only Kalshi API key                                                                       |
| `KALSHI_PRIVATE_KEY`              | yes    |                  | The key file's content                                                                                     |
| `BLOB_READ_WRITE_TOKEN`           | yes    |                  | Set by Vercel when the project's private Blob store is connected. The first copy                           |
| `RECORDER_SECOND_BLOB_TOKEN`      | no     | one copy only    | The read-write token of a second private Blob store. The second copy                                       |
| `RECORDER_SHIFT_MINUTES`          | no     | `11`             | How long a shift records, from 5 to 12. See "Limits"                                                       |
| `RECORDER_FAMILIES`               | no     | the six families | Contract families to record, with commas between them                                                      |
| `RECORDER_INDEX_IDS`              | no     | see the README   | Kalshi's name for each coin's index, such as `BTC=BRTI,ETH=ETHUSD_RTI`                                     |
| `RECORDER_VERIFY_SECONDS`         | no     | `300`            | How often a shift compares every book with a fresh one from Kalshi. `0` for only once, just before it ends |
| `RECORDER_NOTIFY_URL`             | no     | none             | A webhook that gets the nightly line as JSON                                                               |
| `RECORDER_NOTIFY_TOPIC`           | no     | none             | Set it for ntfy: the topic to publish to. Without it the body is Slack's                                   |
| `RECORDER_NIGHTLY_EXTRA_FAMILIES` | no     | none             | Families whose minute prices and results the nightly check saves without recording them live               |

The other settings in the recorder's README are for a server and do nothing
here.

A setting that cannot be read never stops a job. The usual value is used and
the job's answer and the health answer say what to fix. There is one exception:
a setting that names Coinbase, Gemini, Crypto.com or Bullish. Then nothing is
recorded until it is removed.

**Without the second token** everything works with one copy. The record job,
the pack job, the health answer and the nightly line all say so. A token that
belongs to the first store is refused, and that is said too.

**Without a key** a shift records nothing and its answer says which settings to
set. **Without the Blob store** both jobs do nothing and say what to connect.

## Health

`GET /api/recorder/health`, signed in as the owner, or with
`Authorization: Bearer <CRON_SECRET>`. Anyone else gets `401`.
The answer is JSON and is never cached:

| Field                          | What it says                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `recording`                    | True when at least one shift is recording and nothing is missing                                                                               |
| `missing`                      | What is not set up, one sentence each: the key, the store, the secret, the second copy                                                         |
| `problems`                     | What went wrong lately, one sentence each. A connection that Kalshi refused shows here                                                         |
| `shiftMinutes`, `shiftsAtOnce` | How long a shift records and how many record at once at that length                                                                            |
| `kalshiConnections`            | How many connections to Kalshi the shifts hold at most                                                                                         |
| `secondCopy`                   | Whether a second store is set                                                                                                                  |
| `shiftsAlive`, `shifts`        | The shifts of the last half hour: when each began, whether it is alive and connected, its counts                                               |
| `streams`                      | For each family, `INDEX` and `SPOT`: shifts alive, age of the newest part, parts and hours waiting to be packed, hours packed, hours with gaps |
| `server`                       | The last report of a recorder on a server, or null. When it is there, the whole answer is about that recorder (`docs/recorder-on-aws.md`)      |
| `nightly`                      | The last nightly line, its day and whether the webhook took it                                                                                 |

It holds times, counts and sentences. It never holds a market, a price, a key
or a token. Every string passes through `withoutSecrets`.

Each job answers the cron call with a report. Vercel's log keeps the status and
the time a call took, not the report. What the shifts did is in their notes and
in the health answer, what was packed in the day's manifest. The record job says
how long it recorded, how many parts and lines it wrote, how many lines it
could not write and what went wrong. The pack job lists every hour it packed
with its gaps and its copies, the parts it removed and the hours that are
overdue.

## How to read an hour

With the recorder's reader, from any machine that has the store's token:

```bash
export RECORDER_PRIMARY=blob RECORDER_SECOND_COPY=none
export BLOB_READ_WRITE_TOKEN=...   # the first store's token, or the second's to read that copy

pnpm --filter recorder read -- list 2026-12-28
pnpm --filter recorder read -- book KXBTC15M 2026-12-28T15 KXBTC15M-26DEC281515-15 2026-12-28T15:07:30Z \
  --unseal "First deployment: checking that a packed hour rebuilds a book." --who "<your name>"
```

The newest four weeks are sealed, here as on a server. `list` works without a
reason. Everything else needs one, and the reason is kept.

## Limits

**Connections to Kalshi.** A shift holds two: one for the contracts and one for
the official index. With shifts of 11 minutes that is four all the time and six
for one minute in five. The minute job opens its own for about 12 seconds every
minute, and so does the terminal while it is open in a browser. The lane's plan
counted one connection per shift. Two is what the recorder's feeds need.

Kalshi does not say in its documentation how many connections one key may hold.
If it refuses one, the shift tries again with longer and longer pauses, says so
in its answer, and health shows it. Nothing works around the limit. Lower the overlap
instead:

| `RECORDER_SHIFT_MINUTES` | Shifts at once | Connections to Kalshi | What it costs                                                                                     |
| ------------------------ | -------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `11` or `12`             | 2, at times 3  | 4, at times 6         | Nothing. One shift may fail to start and every moment is still recorded                           |
| `6` to `10`              | 1, at times 2  | 2, at times 4         | Shifts overlap by 1 to 5 minutes. If one fails to start, up to 4 minutes are lost, with a gap     |
| `5`                      | 1              | 2                     | No overlap. Every handover loses the seconds a new shift needs to get its books. A gap every time |

A shorter shift also means fewer function hours and fewer Blob writes, in
proportion.

**Requests to Kalshi.** A shift reads the list of open markets without a key:
twice for every family when it starts, then around every close and every five
minutes. A list costs 100 of Kalshi's tokens. That is about 1,200 tokens at a
shift's start and about 5 to 6 a second on average with three shifts. The
shifts have their own pace, 8 tokens a second for all shifts in one process
(`SHIFT_PACE`). The other jobs read at 30 tokens a second at most: 20 for
bulk reading and 10 for quick reads. Together that is 38, below the 40 a second
the project allows itself. If Kalshi answers "too many requests", the client waits as long as
Kalshi says and tries again. If that shows up in the answers, record fewer
families (`RECORDER_FAMILIES`).

**Time.** A function may run 800 seconds. A shift records 660 of them, then
writes its last parts and answers. It stops recording 30 seconds before the
limit at the latest and writes nothing in the last 5. A shift that starts near
the end of an hour ends by eight minutes past, so that the pack job at ten past
finds every part of the hour.

**The pack job** begins no hour in the last three minutes before its limit. What
it did not reach is packed by the next run, and the answer lists those hours as
`overdue`.

**Memory of the pack job.** A busy hour is more text than a function has memory
for. The packer keeps the parts compressed, reads them a block at a time and
writes the file a piece at a time. Between the pieces the shifts get their turn,
because Vercel runs them in the same process.

**The nightly check** needs Kalshi's lists, minute prices and trades. It takes
the same turn as the other bulk readers (`jobs/leases/kalshi.json`). When
another job holds it, the check runs with the next pack job. It starts only
with five minutes left and is stopped 20 seconds before the limit. How long it
takes on a real day is not known.

**When the Blob store does not answer.** A shift keeps the lines in memory and
puts them into its next part. It tries again until it has to end. What is
still unwritten then is lost for that shift. All shifts write to the same
store, so an outage that outlasts a shift's life leaves a gap, and the packed
hour says so.

**Times at a handover.** Every line has the arrival time of the machine that
heard it. Two shifts run on two machines whose clocks can differ by some
milliseconds. A book is never mixed, so it is always right. But around a
handover the times of the lines before and after come from two clocks.

## What it costs, to be measured on the first day

Nobody has measured this. These are the amounts the design causes. The prices
are not in this table on purpose: look them up on Vercel's pricing pages on the
day and fill it in.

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
every row, at the price that the table under "Limits" names, and fewer families
lower the writes in proportion.

## Check on first deployment

1. **The deployment builds.** A limit of 800 seconds needs Fluid compute on the
   Pro plan. If the plan does not allow it, the deployment says so.
2. **The crons are there.** Vercel, the project, Cron Jobs: `/api/cron/record`
   every five minutes and `/api/cron/pack` at ten past every hour.
3. **A shift lives its 11 minutes.** In the log, a call of `/api/cron/record`
   takes a little over 660 seconds and answers `200`. Its answer has `"complete": true`,
   `"unwritten": 0` and no problems. If calls end after 300 seconds, the limit
   was not taken from `vercel.json`.
4. **A function may hold sockets open that long.** The same answer: `lines` is
   in the thousands, and `recordedMs` is about 660,000.
5. **Health.** Open `/api/recorder/health` as the owner ten minutes after the
   deployment. `recording` is true, `shiftsAlive` is 2 or 3, `missing` is empty
   and every stream's `newestPartAgeMs` is below 30,000.
6. **Kalshi takes six connections.** No sentence in `problems` says that Kalshi
   refused a connection, also while the terminal is open in a browser. If one
   does, set `RECORDER_SHIFT_MINUTES` to `6` and look again.
7. **Kalshi's allowance holds.** No answer of the record job or the minute job
   speaks of too many requests.
8. **The index names.** Item 1 of "Check on first run" in the recorder's README
   applies to shifts as well.
9. **The first pack.** At ten past the first full hour, the answer of
   `/api/cron/pack` lists eight hours under `packed`, each with both copies
   true, and `removedParts` is above zero. Both stores show
   `recordings/<day>/<hour>.<STREAM>.ndjson.gz` and a `manifest.json`. The
   hour's folder under `recordings/parts` is empty.
10. **Gaps.** The first hour has a gap at its start. After that, `withGaps`
    should be zero outside Kalshi's maintenance on Thursday mornings. A gap in
    a quiet hour means that handovers do not work as tested: keep the parts of
    such an hour (turn the pack cron off) and look at them.
11. **A packed hour reads.** Run the two commands under "How to read an hour".
12. **Two machines' clocks.** In a packed family file, look at a few `snapshot`
    lines with `src: "handover"`. Their `seenTs` should be within a few
    milliseconds of the lines around them.
13. **The nightly line.** After 06:10 UTC on the second day the webhook gets
    the line for the first day, and health shows it under `nightly`. Note how
    long that pack job took. If it ran out of time, the answer says so.
14. **A new deployment in mid-shift.** Deploy again while shifts run. The
    running shifts should finish on the old deployment. Health shows no stream
    without a living shift.
15. **The costs.** After 24 hours, fill in the table above.
16. **The second store.** `secondCopy` is true in health, and the nightly line
    ends with "two copies each".

## What is not proven yet

Proven by tests, against stand-ins:

- 2,200 made-up relays of shifts across the turn of an hour, each from its own
  seed, in which shifts start late, die, lose the line, miss messages, cannot
  reach the store or overlap by seconds. In every one the packed files, read
  with the recorder's own replay, give every order book exactly as the stand-in
  exchange had it at every moment that a shift covered, and a gap for every
  other moment. Thirty of them run with every `pnpm check`. Time runs five
  times as fast in them as on Vercel.
- The packed hour passes the recorder's reader, replay, seal and nightly check
  unchanged.
- Packing twice, or three times at once, gives the same files. Parts are never
  deleted before every copy read back right.
- A shift ends before the limit and never leaves half a part.
- Both jobs check the secret, say what is missing, and show no secret.
- No code that runs here can send anything to Kalshi but a request to read, and
  no price comes from an exchange that is ruled out.

The check on the first day, 28 December 2026, by the numbers of the list above:

| Points | Result                                                                                                                                    |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1, 2   | Passed. The deployment builds and the crons are there                                                                                     |
| 3, 4   | Passed. A shift records for its 11 minutes with its sockets open. The ones that a crash of the pack job took with it did not              |
| 5      | Open. The owner has to open the health answer. `missing` names the second copy as long as there is none                                   |
| 6      | Passed as far as the shifts' notes go: Kalshi refused no connection. Not looked at while the terminal was open                            |
| 7      | Failed. Kalshi answered "too many requests" now and then. The client waited and tried again, and no shift reported a problem              |
| 8      | Passed. All four index names deliver                                                                                                      |
| 9      | Failed. The first, short hour was packed. The first whole hours were not: the pack job ran out of memory                                  |
| 10     | Failed. Each crash of the pack job ended the shifts in the same process, and the hour has a gap until the next ones start                 |
| 11, 12 | Open until 17 January 2027 at the earliest, and until the hour's own four weeks are over: they open sealed data. `list` works at any time |
| 13     | Open until 06:10 UTC on 29 December, and until every hour of the first day is packed. No webhook is set                                   |
| 14     | Passed. Shifts finished on their old deployment while new ones went live                                                                  |
| 15     | Open until 24 hours have been recorded                                                                                                    |
| 16     | Open. No second store is set up. The second copy comes with the move to AWS                                                               |

What failed, and why:

- **The pack job** held a whole hour of every shift as text. A busy hour needs
  more memory than a function has. It now works on compressed parts.
- **The minute job** read the trades of a busy contract without a time limit, ran
  into its own and lost the minute's odds. Main has had the fix since that day.
- **Learning from the hourly contracts** took a day of them at a time, which is
  longer than a run has at the jobs' pace. It never got anywhere, and it held the
  turn at Kalshi's bulk allowance, so the history and archive jobs found it taken.
  A step is six hours now, and those two jobs have more time.

After the next deployment, look at points 3, 7, 9 and 10 again. The hours that
were not packed still have their parts, and the pack job catches up with them.

Seen on that day, and no longer open:

- Vercel lets a function hold several sockets open for 11 minutes, call after
  call.
- Vercel runs overlapping shifts, and other jobs, in one process. So they share
  the pace of 8 tokens a second, and a crash of one ends them all.

Not proven yet:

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

## What this does not replace

A bot that trades real money stays one process that is always on. A relay of
functions is right for writing down what happens. It is not right for holding
orders.
