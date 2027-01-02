# Scheduled jobs

These jobs run on a timer. Vercel calls their addresses and sends a secret along.
The logic lives in `packages/live/src/jobs`, the shepherd's in `apps/web/server/shepherd`. The
routes in `apps/web/app/api/cron` only check the secret, call the job, log one line and answer
with its report.

| Address                       | Runs (UTC)             | Limit | What it does                                              |
| ----------------------------- | ---------------------- | ----- | --------------------------------------------------------- |
| `/api/cron/minute`            | every minute           | 300 s | Learns, writes this minute's odds down, looks up results  |
| `/api/cron/news`              | every minute           | 60 s  | Headlines and scheduled dates for the News page           |
| `/api/cron/history`           | at 7, 22, 37, 52 past  | 800 s | Adds finished days, then earlier ones, for backtests      |
| `/api/cron/nights`            | at 2, 17, 32, 47 past  | 800 s | Learns the numbers of the price model again every night   |
| `/api/cron/archive`           | at 13, 28, 43, 58 past | 800 s | Saves finished days of all crypto markets, and tidies up  |
| `/api/cron/record`            | every 5 minutes        | 800 s | One shift of the recorder: 11 minutes of order books      |
| `/api/cron/pack`              | at 10 past every hour  | 800 s | Joins the shifts' parts into hourly files, in two stores  |
| `/api/cron/repair`            | at 16 past every hour  | 120 s | Finds contracts without a result, packs old days          |
| `/api/cron/books`             | at 18 past every hour  | 800 s | Compares each finished day of all bots with Kalshi        |
| `/api/cron/scores`            | at 27 and 57 past      | 800 s | Tests every strategy, and our setups, on the saved days   |
| `/api/cron/track`             | at 31 past every hour  | 120 s | Writes down how each strategy does against its test       |
| `/api/cron/bot-records`       | at 33 past every hour  | 300 s | Copies what the bots write down for the lake              |
| `/api/cron/bench-moves`       | at 35 past every hour  | 300 s | Writes down which strategies moved on the bench           |
| `/api/cron/odds-skill`        | at 36 past every hour  | 300 s | Scores the odds of the day that ended against Kalshi's    |
| `/api/cron/statements`        | at 41 past every hour  | 300 s | Keeps each tenant's account at Kalshi for its statements  |
| `/api/cron/watch`             | at 4 and 34 past       | 800 s | Gives the signs of the watch the bots' rounds and days    |
| `/api/cron/candidates`        | at 19 and 49 past      | 800 s | Judges the candidate rules on the days saved since        |
| `/api/cron/search`            | at 12 and 42 past      | 800 s | Searches the saved days for new strategies, when it is on |
| `/api/cron/factory`           | every 5 minutes        | 120 s | One step of the loop of the factory, once that is on      |
| `/api/cron/shepherd`          | at 9, 24, 39, 54 past  | 800 s | Wakes the shepherd once a day and at every alarm          |
| `/api/cron/underlying-values` | at 26 and 56 past      | 800 s | Saves the prices of Kalshi's other underlyings            |

The schedules are in `apps/web/jobs.json` and the limits in `apps/web/vercel.json`. A test
(`apps/web/app/api/cron/vercel.test.ts`) fails when these files and the routes disagree.
systemd's timers on our own server start them: `docs/web-on-aws.md`. Vercel starts none.

## What every job has in common

- **The secret.** A job runs only for `Authorization: Bearer <CRON_SECRET>`. The
  comparison takes the same time whatever was sent. A wrong or missing secret gets
  `401`. When `CRON_SECRET` is not set, everybody gets `503` and a sentence that
  says what to do. Nothing is read before the check.
- **The switch.** With `KTRADER_JOBS` set, a server runs no job, or with `on` all but record
  and pack (`apps/web/server/job-switch.ts`). A job that is switched off answers `503` with the
  reason `not_here`, reads nothing and leaves no trace.
- **The report.** Every job answers with a small JSON report, `200` when it went well:

  ```ts
  interface JobReport<Did> {
    job: string
    startedTs: number
    tookMs: number
    /** "file_storage" (the document store) or "database" (Postgres), when not connected. */
    missing: Missing[]
    /** What it did. Each job has its own fields. */
    did: Did
    /** What is still to do, in plain words. Null when the job is up to date. */
    left: string | null
    /** Why the job did not do its main task. Not there when it did. */
    failed?: string
    /** What a good run could not read, in words. Not there when it did not look or never says. */
    unread?: string[]
  }
  ```

- **Failing.** A job that could not do what it is there for answers `500`, with its
  whole report and the reason in `failed`:

  | Job               | Has failed when                                                                                            |
  | ----------------- | ---------------------------------------------------------------------------------------------------------- |
  | minute            | no odds were written down, or the journal could not be copied into the database, or that is full           |
  | news              | no source of headlines could be read, or nothing could be saved                                            |
  | history, archive  | something went wrong before a single day was added                                                         |
  | nights            | something went wrong before a single night was learned                                                     |
  | repair            | the database or the store did not answer                                                                   |
  | shepherd          | the last wake ended without a report, until one ends with it                                               |
  | books             | the books with real money, those on paper or the cash could not be compared                                |
  | track             | the database or the store did not answer                                                                   |
  | odds-skill        | the database or the store did not answer                                                                   |
  | bot-records       | the database or the store did not answer, or the list of the bots is damaged                               |
  | bench-moves       | the database did not answer, or took no row. A silent store of documents only leaves rows for the next run |
  | statements        | an account at Kalshi with a key could not be read and kept, also when others were                          |
  | scores            | something went wrong before a single strategy or setup was tested                                          |
  | watch             | a sign could not be fed, also when others were                                                             |
  | candidates        | the candidates or the saved days could not be read, or a day has waited too long for a part                |
  | factory           | its ledger is missing or is not the one that was copied                                                    |
  | search            | its state or the saved days could not be read, or a round could not be registered                          |
  | underlying-values | something went wrong and not one chart with prices came                                                    |

  Something smaller that went wrong is in `problems` or `problem`, and the answer
  stays `200`. For watch and candidates every `problem` counts as failed. `200` is also the answer of a job that has nothing to work with because
  something is not connected. Results that do not come in are something smaller too:
  the next run asks again, and `GET /api/jobs/health` says so when that goes on.

  A job that breaks also answers `500`, and one that runs out of time answers `504`
  two seconds before the function's limit. Both say `{ error, tookMs }`. The record
  and pack jobs only fail in those two ways: `GET /api/recorder/health` says how they
  are doing.

- **The log.** Every run leaves one line of JSON in Vercel's log: `event` is
  `job_run`, then the job's `name`, the `status` it answered, Vercel's `requestId`
  and the whole report. A failed run is logged as an error. Whoever calls
  without the secret leaves no line.
- **The last good run.** Every run writes `jobs/runs/<job>.json`: when it ended, when
  one last ended well, why the last one failed, since when something could not be read, and when each job was first known. See "Are the jobs well?" below.

- **Nothing has to be connected.** Without the Blob store the minute and news jobs
  keep what they write in memory, where it lasts as long as the process. The
  others read nothing and say so. Without Postgres the journal waits in the Blob
  store. Without Kalshi a job reports the problem and the next run carries on.
- **Twice at once, or again after a crash.** Every row has a natural key and the
  first one written stands. State documents are changed with compare-and-swap.
  A day of data is saved first and marked as done second, so a crash in between
  only means the day is read again.
- **Time.** A job gets a deadline: the function's limit. It stops starting new work
  well before it. A second step of learning only starts with 200
  seconds left, a second day of the history or the archive with 120: a day that is cut
  off goes on after its last part in the next run ("Reading the past" below).
- **Secrets.** Every string in an answer or in the log passes through
  `withoutSecrets`, which hides the values of every secret setting (`SECRET_NAMES` in
  `apps/web/server/secrets.ts`).
- **Kalshi's allowance.** Kalshi counts requests by address. The jobs use two
  clients (`packages/live/src/jobs/kalshi.ts`): one for bulk reading, one for the few
  quick reads at 10 tokens a second. The recorder's shifts have 8. Kalshi's answers set the pace
  of bulk reading (`learnedPace`): it starts at 20 tokens a second, each answer makes it one
  faster, and a refusal of any job halves it and keeps it below the refused pace for a day. It
  never goes below 20, nor above 90 (`BULK_MOST`): what Kalshi gives an address a second, less
  what the quick reads and a shift that starts may ask in that second. Learning, the datasets, the archive, the nights,
  the books, the prices of the underlyings and the recorder's nightly check share one lease,
  `jobs/leases/kalshi.json`, so only one of them reads in bulk at a time. "Reading the past" says who is next.
- **A bot's server can learn in their place.** While what a bot trades by is hours late, it
  does the learning of the minute job and the nights job, with their functions, documents,
  and lease ("Learning in place of the web app" in `docs/bot.md`). The results of strategies,
  the datasets, and the archive wait for the jobs. While the lease is taken it learns from
  saved days and waits for its turn. A run that died with it holds the others up until it runs out, 14 minutes after that
  run began at most.
- **Strangers use the same allowance.** A server can share its address, and Kalshi gives
  each address 600 tokens and 200 more a second, whoever asks. So it refuses requests however
  slowly the jobs ask, and nothing in this code can prevent that. A refusal costs time and
  nothing else: the client waits as long as Kalshi says, a second at least and longer after
  each one, and then asks again. Bulk reading bears forty refusals of one request more than
  its four tries (`BULK_PATIENCE`), because it can be refused many times in a row while seven
  of eight are. The end of a run cuts that off. An outage is no refusal, so it has no more than the
  four. When a part of a day still fails, its other requests are called off
  (`createBarsLoader`), so that the next one to read does not stand in line behind them.
- **How often Kalshi refuses.** The line `job_run` in the log says it for each run, under
  `kalshi`: how many requests went out in bulk, quickly, for a shift, for the owner's account (the
  books job) and for the capabilities that the shepherd uses, and how many of them were refused. Each run counts its own, also when several share a process (`countAnswers`).
  `jobs/runs/<job>.json` keeps the sums by the hour for a day, and `system_health` tells them for each
  job. A run that Vercel kills is in neither. Not counted are the
  live prices of a page and of the minute job's desk, the exchange's state and schedule that the
  news job reads, and the check of the key (`kalshi_check`).
- **Postgres.** Eight jobs touch it by their schedule. The minute job does it through `flushJournal`,
  which does something once per quarter of an hour. The repair job runs a minute
  after that, once an hour, the books job two minutes later, and the watch job four minutes after
  the copy, twice an hour. The watch asks it only when a round of a bot
  has closed since. The track job reads the bots' runs and trades at minute 31 of every hour, a
  minute after the copy of the half hour. The bot-records job asks which runs were deleted two minutes later, and the bench-moves job
  reads the bench and its log two minutes after that. The scores job reads which runs were deleted
  (`book-offers.ts`), at minutes 27 and 57, but only when a test is due. Those are the minutes right
  before a copy. The shepherd can read it too, through the capabilities.
- **Waiting for a result.** Three hours, everywhere: `RESULT_WAIT_MS` in
  `packages/live/src/bars.ts`. Kalshi's weekly maintenance takes two. Learning waits
  that long for a market that Kalshi lists without a result, and one hour for one
  that is missing for another reason, such as having had no prices.

## Reading the past

Learning, the datasets and the archive read finished days from Kalshi, ten series and more.
When Kalshi refuses most requests, each of them needs many runs. Five rules see to it that
all of them get there, and what the bot trades by comes first. `jobs/catch-up.test.ts` runs
them and the recorder's check together against a Kalshi that refuses seven of eight requests.

- **Nothing is read twice.** The datasets hold the days that learning wants. It takes them
  from there (`withSavedBars` in `jobs/saved-bars.ts`), needs no lease for that, and so gets
  through weeks in minutes while another job reads from Kalshi. Only days that are in no dataset yet are read.
  A series that was never learned begins with its first saved day, also where Kalshi has that day
  in its archive only.
- **A day is read in parts, and each part is saved.** Six hours of 15-minute windows, two hours
  of price levels for learning and the datasets, three for the archive. They wait under
  `jobs/parts/` until their day is saved, and a run that is cut off loses one part. What
  learning has read the history job finds there, and the other way round. Two parts are read
  again, because what they lack would be missing for good: one with an event that had no result
  yet, until its day is due three hours after its end, and one from before the night of its
  coin was there, for whoever wants the nightly odds.
- **Turns.** Whoever wants the lease stands in line in its document, and the one who came first is
  next (`jobs/lease.ts`). The history job and the archive hold it for two minutes at a time
  (`TURN_MS`) and give it back between two parts when somebody waits. They, the nights, the books and
  the newest prices of the underlyings wait up to five minutes for a turn. The recorder's nightly check waits
  as long as its run can, because it asks once an hour and one part takes another job more than six
  minutes while Kalshi refuses most requests. A job whose turn did not come
  reports `busy`, or `behind` when it had one, and its next run within two hours counts as having
  waited since then. So the check, which
  asks once an hour, gets its turn at the second try, also while Kalshi refuses seven of eight requests (`catch-up.test.ts`). A lease runs out by itself soon after its job's time is up. Each job has a name
  of its own in the line. Under the name of another one it would end that one's place.
- **Learning comes a little earlier.** It asks once a minute, keeps its place until the next
  run, and stands before everybody who has waited for less than five minutes. So does the
  bot's server (`SERVER_PLACE`), which waits up to three minutes in each of its turns. The days
  before learning began and the past prices of the underlyings come last of all: they are read
  only while nobody else waits, the prices with a minute free before each turn.
- **Every series gets its turn at learning.** The one that was read longest ago is next
  (`jobs/learn-turns.ts`), and the order of `PAST_SERIES` decides between equals. While a
  series has days to catch up with, the ones that have none are read every three hours. One
  that cannot be read holds nobody up.
  The bot trades by the trust in our own odds, and the trust of a day comes from what closed by
  its midnight (UTC). So during the day this changes nothing for it. From midnight on every
  series is due, and asked for again every ten minutes until all that closed by then is in.
  Until its turn comes, its trust of the new day lacks up to three hours of evidence.

## The minute job

`runMinute` in `jobs/minute.ts`. In this order:

1. **Learn**, alongside everything else (`jobs/learn.ts`). It calls `advanceTrust`
   for a series and `advanceStrategies` for its strategies, which use the prices that
   were just read. It does so for every series of `PAST_SERIES` (`bars.ts`):
   `KXBTC15M`, `KXBTCD`, and the up-or-down series of every other coin in the list of
   coins (`packages/kalshi/src/series-rows.ts`), in turns. It goes round after round until
   nothing is new or time is short. Most minutes there is nothing new, and then
   it reads nothing from Kalshi and writes nothing.

   Each series learns from its own results and keeps its own document. A series
   that cannot be read waits for the next run and the others go on: the report
   names it in `problem` ("KXETH15M: Kalshi answered 404."). When nothing could be
   read and every attempt failed the same way, the sentence stands alone.

   Learning begins 45 days back, or a day after the end of Kalshi's archive when that
   is later. The archive gives prices for one contract at a time, and six hours of
   price levels take longer that way than a run has. A step that never ends saves
   nothing. After a pause of more than a month it goes on after the archive too, and
   what the archive holds by then is never learned from.

   A ladder rule is followed on `KXBTCD`, and an hour counts as one market. Each step then
   also reads the 15-minute windows of its hours, for the strikes that the rule goes by
   (`withStrikes` in `strategies.ts`). An hour whose window has no result yet waits for it,
   and so do the hours after it.

2. **One desk.** It builds the same engine the browser's worker runs, gives it
   Bitcoin's last 26 hours and the calendar, opens a hub of its own and listens.
   Once contracts, prices, trades and eleven seconds of Bitcoin prices are in, it
   reads what was learned one last time, reads the desk once and stops the hub.
   That takes about 12 seconds. After 25 seconds it reads whatever is there.
3. **Predictions.** One for every contract on the desk that has odds of our own on
   a fresh Bitcoin price from more than one exchange: the 15-minute window and
   the levels and ranges of the hours that are open. A contract without such odds
   gets no prediction, so nothing is scored as ktrader's opinion without being one.
   They are saved with `recordMinute` straight away, before step 4: a result can be
   looked up later, the odds of a minute cannot be made again.
4. **Results** (`jobs/results.ts`). Every event that got a prediction is followed in
   `jobs/minute.json` until its result, the average it settled on and its trades
   are written down. The trades become one `TierResult` per size class and the
   orders of the two biggest classes. Kalshi is asked again after a quarter of the
   time since the close, between one and fifteen minutes.

   An event is given up when Kalshi has had nothing new about it for three hours,
   counted from its first answer without a result. Time in which the job did not
   run, or Kalshi did not answer, does not count, so the results of an outage are
   looked up after it. The report counts the contracts that were given up as
   `gaveUp`, and the repair job asks about them once more. `tapesGivenUp` counts those
   that have their result but not all of their trades. They never get order sizes.
   `givenUp` in "Are the jobs well?" has both numbers for the last day.

   This step has 30 seconds, and stops then even in the middle of a request. Results
   come first. A busy contract has more trades than fit in one run, so what was read
   is kept in `jobs/tapes/` and the next run goes on from there (`jobs/tapes.ts`).
   Contracts that have had the fewest turns go first. They are counted once all
   their trades are in.

5. **`recordMinute`** for the results, then **`flushJournal`**. What is still waited
   for is only forgotten once the rows are in the journal.

With each minute's odds the journal keeps the pick on the card: the likely finish,
the side, the prices to buy and sell at, and the confidence. The Journal page scores
them (`learning/picks.ts` in core). A contract that Kalshi settled at a value between yes
and no is in no score there. The list says what each contract paid, and calls the
prediction neither right nor wrong.

The engine runs with a bankroll of $1,000 and a tenth of the Kelly stake, so that a
"buy" in the journal means the same thing every day. `MODEL_VERSION` is `engine-1`.

## The news job

`runNews` in `jobs/news.ts`. It runs `pollNews` every minute and `loadCalendar`
every six hours, or every hour while one of the offices did not answer. New
headlines go into the journal first (`recordMinute`, so they reach Postgres with the
next flush). Then the page's document is replaced. When nothing changed, nothing is
written.

Whenever it has asked the offices, it also writes down what the calendar said of today
and tomorrow (`keepNewsDays` in `news-days.ts`): one document a day, with every reading
that said something new. The page's document holds the newest reading alone, so without
these nobody could say of a finished day when a rule that skips news stayed out. A day
that cannot be written fails the run and holds up nothing else: the page's document, which
a bot goes by, is written all the same, and the next run asks the offices again.

A day is known only with a reading from before its midnight. So before the job asks the offices
again, it files the reading that held until then under each day that began meanwhile
(`keepHeldReading`), as far as that reading reaches. A day whose calendar nobody can prove stays
`no_calendar`. A backup of `jobs/news.json` made on such a day can prove it:
`pnpm --filter @ktrader/live news-day <day> <file>` (`news-days-cli.ts`) checks the copy and files it.

A run has failed when every source of headlines that has been asked failed the last
time. The page still gets the dates and which sources are away. One source that
answers makes it a good run, and `failing` in the report names the others.

The Bureau of Labor Statistics (BLS) refuses a reader that does not say how to
reach its owner. `SOURCE_CONTACT` is an email address that goes to www.bls.gov
with every request, and to no other site. Without it BLS answers 403: its reports
are missing from the news, and its dates are the ones the code knows. The address
is in the server's environment only, never in the repository.

## The history job

`runHistory` in `jobs/history.ts`. It builds the datasets a backtest can run on:
Bitcoin's two, and one for the up-or-down series of every other coin in the list of
coins (`packages/kalshi/src/series-rows.ts`). A coin that is added there gets its
dataset by itself. A day on which a price is never made (`tradingHours` of its row) is
passed over: it is neither empty nor missing.

| Id           | Series      | Kind     | Title                   |
| ------------ | ----------- | -------- | ----------------------- |
| `btc-15m`    | `KXBTC15M`  | `updown` | Bitcoin, 15 minutes     |
| `btc-hourly` | `KXBTCD`    | `above`  | Bitcoin, hourly levels  |
| `eth-15m`    | `KXETH15M`  | `updown` | Ethereum, 15 minutes    |
| `sol-15m`    | `KXSOL15M`  | `updown` | Solana, 15 minutes      |
| `xrp-15m`    | `KXXRP15M`  | `updown` | XRP, 15 minutes         |
| `doge-15m`   | `KXDOGE15M` | `updown` | Dogecoin, 15 minutes    |
| `hype-15m`   | `KXHYPE15M` | `updown` | Hyperliquid, 15 minutes |
| `bnb-15m`    | `KXBNB15M`  | `updown` | BNB, 15 minutes         |
| `zec-15m`    | `KXZEC15M`  | `updown` | Zcash, 15 minutes       |
| `near-15m`   | `KXNEAR15M` | `updown` | NEAR, 15 minutes        |

The Backtest page lists them in this order (`readDatasets`), so it opens on
Bitcoin's 15-minute contracts.

A coin's contracts are priced with that coin's own index, and its strikes and
results keep the decimals of the coin's row.

- One shard per dataset and UTC day, through `createBarsLoader`, `saveShard` and
  `publishDataset`. A day is saved three hours after it ended, when its results are
  in, and never changed. It begins 45 days back. The hourly dataset
  begins where Kalshi's quick endpoints do when that is later, for the same reason as
  learning. The 15-minute one has few contracts and can be read from the archive.
  After a pause of more than a month the hourly dataset skips the days that are only in
  the archive. The manifest does not list them.
- **The strike of the 15-minute window.** Every level of an hour also has the strike of
  the 15-minute window that closes with it (`MarketBars.windowStrike`), because a ladder
  rule picks its strikes around it (`packages/core/src/rules/ladder.ts`). It is copied from
  the saved day of the same date in `btc-15m`, so Kalshi is asked for nothing. A day that was
  saved without strikes gets them once (`jobs/window-strikes.ts`), and `strikes` in
  `jobs/history.json` remembers how far that went. An hour whose window is not saved stays
  without one.
- **The hour that ends at 5 PM in New York** is not in `btc-hourly`: its levels trade for a
  day or a week. The bot trades it with a ladder rule all the same, so the tests and the
  followed results of such a rule have one hour a day less than the bot.
- **Missing events.** An event that still has no result when its day is saved is not in
  the data. The manifest keeps the number of them with the day (`missingEvents`), the
  report adds them up as `unsettled`, and the Backtest page shows them. A day from before
  this was counted has no number, which is not the same as zero.
- **Scheduled news.** The manifest keeps the scheduled news that touches a day with the day
  (`events`), out of the document of that day that the news job wrote (`readKnownEvents` in
  `news-days.ts`). So the shard and the version of the dataset stay as they are. A day whose
  calendar nobody kept has no `events`, which is not the same as an empty list. When a document of
  a finished day changes, the next run adds the `events` to the saved days that lack them
  (`lacksNews`). `bot_capture` reads the document itself each time it is asked.
- **Empty days.** When nothing at all comes back for a day, it stays open and every run
  asks again. The state of the report is `waiting` then. Once the next day is due, 27
  hours after the day ended, it is given up. The manifest lists it under `emptyDays`,
  with all of its events as missing.
- **Closed days.** On a weekend or a holiday of a price that has them (`isClosedDay` in
  `bars.ts`) Kalshi is asked for nothing. The manifest lists the day under `emptyDays` with
  no event missing, so whoever reads the saved days can tell it from a day that was lost.
- **The locked weeks.** `lockedFrom` is the Monday (00:00 UTC) of this week, less
  four weeks. A shard that ends after it is locked (`isLocked`): a rule may see it
  once, after its owner has committed to it. When a new week begins the datasets
  are published again with the new date, without reading anything.
- **The sealed weeks** (`jobs/seal.ts`). Weeks can be set aside for one test of a
  rule. This job asks as a job (`Caller`), for which Bitcoin's weeks are open: it saves
  those days, and who reads them says who they are ("The sealed weeks" below).
  A person on the Backtest page is held back from them by the lock above alone. It moves on
  every Monday and knows no fixed date, so a sealed week can open there before the test that
  it was set aside for. For an agent it stays shut, whatever the lock says.
- **A dataset that cannot be read.** When Kalshi refuses a dataset's series, that
  dataset waits for the next run and the others go on. The report names it in
  `problem` ("eth-15m: Kalshi answered 404."). A store that fails ends the run:
  nothing after it could be saved either.

### The days from before a dataset began

`fillEarlierDatasets` in `jobs/earlier-datasets.ts`, called by the same address with the time
that the history job leaves of a run. It goes back until the series begins, so that a backtest
can cover all of it.

- **A list of its own.** These days are in `datasets/earlier/<id>.json` and never in the
  dataset's manifest. Whoever learns, scores, follows or trades reads the manifest, so their
  numbers and a running bot stay as they are. Only the Backtest page and the backtest
  capabilities join the two (`backtestHistory` in `jobs/backtest-history.ts`, the one place that knows where history lies). A look at the locked
  weeks, and the name of a rule's one look, go by the manifest alone.
- **Two sources.** Learning goes back through the same archive (below), so it keeps the markets
  of each day (`keepEarlierDay`). This job leaves those series to it, and reads the days that it
  went through without keeping them, the coins that learning leaves out, and the hourly levels.
- **The order.** The newest missing day of all datasets, so the one that reaches back least
  catches up first. On the same day the hourly levels come after the 15-minute windows of
  their coin, whose strikes they get.
- **Its place in the line** is the last one: it takes the lease only while nobody has it or
  waits, for two minutes at a time, and leaves it alone for a minute after that. It reads
  nothing in a run in which the history job lacks the time for the newest days. A dataset
  that Kalshi refuses holds up its own earlier days and no others. Its pace is that of all jobs (`jobs/kalshi.ts`).
- **A day in parts.** The parts are under `jobs/parts/earlier-<id>/`, so a day may take
  longer than a run.
- **The end.** Seven days in a row for which Kalshi has no market. A day whose
  index does not load for six hours is read without nightly odds: the index can begin after the
  contracts. A day whose markets do not load for as long is written down as unread (`isUnread`). It is a hole that the page tells, and never one of
  those seven.
- **What a backtest covers.** Days count back from the dataset without a gap, up to the first one
  that was not read yet. `beginsWithTheSeries` in `backtest_setup` says whether that is the first
  day of the series. The page and `backtest_run` begin with the newest 30 open days
  (`DAYS_OF_A_BACKTEST`), because a run loads all of its days first. All open days are one click
  or one `firstDay` away.
- **Why they are not in the dataset itself.** Decided on 31 December 2026 by the agent that built
  it, no ADR number: cloud session. Learning, the scores, the followed strategies, the candidates
  and a bot's own server read the manifest. More days there would change the trust in our odds,
  and with it what a running bot buys. They would also give a rule a second look at the locked
  weeks, because that look goes by a name made of the dataset's days. The lake on S3 did not hold
  these days yet. Once it does, a `BacktestHistory` can read them from there.

## The nights job

`runNights` in `jobs/nights.ts`. The price model has one set of numbers for each coin,
fixed in the code. A rule can ask for numbers that are learned again every night
(`entry.numbers: "nightly"`), and this job makes them. The mathematics is `learnNights`
in `packages/core/src/pricing/nightly.ts`.

- **The index.** `index/<coin>/<day>.json` has every minute of one UTC day: how much the
  coin's official index moved in it, and where it stood at the end (`index-days.ts`). It
  comes from Kalshi's chart of the index, eight requests a day for most coins and 24 for
  Zcash and NEAR. Where the chart has a hole, as in Kalshi's weekly maintenance, the moves
  are those of Bitstamp's minute prices. A price that no exchange trades (`pair: null`) has
  nothing for a hole: the minute is saved without a price, and no night learns from it. A day
  is saved once and never changed.
- **A night** holds from midnight UTC until the next one. It rests on the 77 days before
  it and on nothing later. The job learns it minutes after midnight and adds it to
  `model/nights/<coin>.json`. A night that is there never changes, because odds were
  worked out with it.
- **A coin that is new** gets the nights of the past as well, as far back as learning and
  its datasets go. That takes about 125 days of its index, day by day from the newest
  back, for 400 seconds in each run. The first document has all of these nights at once.
- **When something fails**, the document stays as it is, and whoever reads it goes on
  with the newest night there is. The next run tries again, and makes up for every night
  that was missed. A day that Kalshi or Bitstamp does not give for a whole day is saved
  without that source, and so are the newer days that it does not give within an hour of their end.
- Every coin gets the day that has just ended before one that is new goes back in time. A
  coin that fails waits for the next run, and the others go on without it.
- **A price that closes** (`tradingHours` of its row) gets a night after every day, also a
  closed one. A day on which it is never made is saved with no move and no price, and
  nobody is asked for it. A night is learned from the trading minutes alone, without the
  first one after a closed night. Saved days get their odds from as many days of the index
  as hold 30 hours of trading before them, a week or so instead of two days.
- **What follows from a night.** Markets that are read from Kalshi get the odds of the
  nights beside the usual ones (`MarketBars.nightly`). Days that were saved before get them
  from the history job (`jobs/nightly-days.ts`), which reads nothing from Kalshi for it. It
  then begins the trust in these odds from the saved days, and learning goes on from there,
  up to the end of the newest night. Strategy versions that go by the nightly numbers are
  rated by these odds and this trust, in records of their own. The usual trust and the
  usual records never see any of it.

### The days before learning began

`learnEarlierDays` in `jobs/earlier-days.ts`, called by the same address with the time that
the nights leave of a run. The trust in the odds of the nightly numbers begins with the
saved days, and a rule that goes by it buys too little until enough days have come in. So
this goes back from the first of those days, one day at a time, and puts what each one
taught in front (`addEarlierDay` in `trust.ts`). The markets of the day are kept for
backtests (above). In the end the trust is the same as if the app had
watched all along.

- **A day** is a series' markets from Kalshi's archive, on the odds of the night in which
  it begins. That night is learned for it from the 77 days of the index before, and
  nothing later goes in. It is about 110 requests and four and a half minutes, because the
  archive wants one request for every market. A run has time for two of them, so a year of
  one series takes about two days.
- **The order.** The newest day first, because a day counts less the older it is.
  Bitcoin's 120 newest days come before all others, and then it is the turn of whichever
  coin's next day is the newest. Hourly contracts are left out: a day of them takes half an
  hour.
- **Where it stopped** is in `jobs/earlier-days.json`. Of the index, the nights job keeps
  the days that the next one rests on. A day that was cut off is read again, and no day
  counts twice.
- **The end.** After seven days in a row without a market the series had not begun yet, and
  nobody asks for it again.
- **When something fails**, the next run tries the same day again and the other coins go on.
  The report has it in `problem`, and the run is still a good one: the nights are what the
  job is there for. A day that fails for six hours is left out. A market whose prices the
  archive does not have costs only itself.
- **A document left by hand** as `trust/nightly/earlier/<series>.json` saves the time for
  the days in it. This goes on before the first of them.

## The scores job

`runScoreStrategies` in `jobs/score-strategies.ts`. It runs the Backtest page's own test
for every strategy of the catalog on every dataset, with the account that the page opens
with, so that each one has its numbers and its K scores. After them it tests every set of
strategies that a setup of the Strategies page starts in one account (`jobs/score-sets.ts`). It
asks Kalshi for nothing, and it changes nothing that a bot reads. Before the first test it
measures what order books offered at the newest signals of all bots (`book-offers.ts`), and no
order of a test buys more than that. Every look is saved with its runs, and whoever reads them
leaves out the runs that were deleted since. While the list of deleted runs cannot be read,
nothing is tested. Looks at sealed markets are left out ("The sealed weeks"). The top of
`score-strategies.ts` says which days are tested and why only the newest ones of a very
large dataset, and `isDue` in `jobs/score-days.ts` says when a test is made again.

`scores.ts` has the shape of the results. A strategy or a set that cannot be tested has a
sentence that says why, in place of numbers.

- **Strategies** are in `strategies/<userId>/scores/<datasetId>.json`, each under the
  `bodyHash` of its rule.
- **Sets** are in `strategies/<userId>/scores/sets.json`, each under its `setKey`: the
  strategies, their series, and their shares. So a set that changes is another line, and
  the line of the old one goes.
- **Every setup is a set here**, also one of a single strategy, beside that strategy's own
  line. All are tested on the same newest days (`SET_DAYS`), so that their scores can be
  compared. Those are the days of the setup's first strategy. One whose data begins later
  joins on its first day, and the line says when (`joined`, `runSetBacktest` in the core).
- **Older bots.** `setsOf` adds what a bot with an older engine trades of each setup, because
  its card shows the scores of that.
- **`SET_SCORING`** is for the sets what `SCORING` is for the strategies: raise it when the
  same days would give a set other results than before.
- **After such a change** a test of the old way is due, and nothing else reads it: `readScores`,
  `readSetScores` and `readTrack` leave it out, so that no old score is ranked beside a new one.
  Until the job is back at a strategy it counts as not tested yet. The setups and their
  strategies come first. No bot reads a score (`.github/checks/bot-imports.test.mjs`), so none
  changes in these hours.

## The track job

`runTrack` in `jobs/track.ts` writes down how each strategy does with paper and with real
money, beside what its test had promised. `../track.ts` has the document, one for each
month, and `@ktrader/core/strategy/track` says what a line is and adds lines up
(`tracksOf`). There is one line for each bot, strategy, series and New York day with a
trade.

- **What the bot made** is worked out again from the database at every run. So a result that
  came late, and a run on paper that was deleted, are right an hour later. A reader does not
  wait for that: it gives `readTrack` the runs that were deleted.
- **What the test had shown** is by the days before the line's own day, so it knows nothing
  of that day or later. It is written once and stays, also when the strategy is tested again
  with other numbers. A line gets it only once the test has been through every day before it:
  results come up to hours after the close, and a version that is new in the catalog makes
  every version on its series read weeks again.
- **The K Profit Score** is only in lines that were written on their own day. The scores of
  earlier nights are not kept, so nobody could say later what they were. One of today
  from an older `SCORING` gives way to the new one. One of an earlier day stays as it was
  written, and `readTrack` leaves it out for good.
- **Every fill** is read each time, added up by the database for each run, strategy and market.
- **Every bot has lines of its own**, also one that was put away: two paper bots can trade the same
  strategy on the same market at the same time, and one line would count both trades as one. `bot`
  in a line is its id on the list of bots. The two from before the list have none, and their id
  is `side`, so their lines stay as they always were. `readTrack` gives an agent every bot with real
  money and the main paper bot, and another paper bot only by its id: one can be in a blind test.

Afterwards it writes down what each strategy that is shared with users made (`refreshSharedResults`, [shared-strategies.md](shared-strategies.md)).
When something does not answer, the results from before stay, and the run is a good one all the same.

No bot reads these documents, and the job changes nothing that a bot wrote.

It also takes the strategies that are new in the code into the store of the Lab (`takeStrategyCatalog`,
`packages/db/src/strategy-catalog.ts`). `did.catalog` names them. Where the store has another rule under the
same id, `left` says which, and somebody has to give the version in the code another number. When only this
part breaks, `left` says so too, the run counts as a good one, and the next run tries again. Bots read the
code and never this store.

## The odds-skill job

`runOddsSkill` in `jobs/odds-skill.ts` scores ktrader's odds against Kalshi's price, one whole UTC
day after the other, and writes one document for each. `@ktrader/core/learning/skill` has the math
and the 21 slices: six by price, five by time left, seven coins and three by how much the coin moves.

- **What counts.** Each row of the journal that has odds of our own (`engine-1`, the `ENGINE_VERSION` of
  today), a real price of Kalshi's at the same moment, and a result. The rows of one event weigh one
  together, because one number settles them all. A new version of the odds starts at nothing.
- **When.** Three hours after the day ended, once every event has its result. After three days a day goes
  on without those that never got one, and says how many.
- **Log loss decides.** `skill` is Kalshi's log loss less ours: above zero ours were better. The Brier score
  is split into calibration and sharpness, which say why.
- **The bar.** Each day is one observation (`margins.ts`), and days of very different size are worth fewer
  (`worthOf`). With 21 slices one would look good by luck, so a slice has to clear the bar for 21 tries, the same as
  in `triesBar`: 4.1 standard errors with 28 days and 11.2 with five. There is no bar, and so no verdict, with
  fewer than four days or while fewer than 10 events ended against the side that Kalshi's price called the likelier
  one. Without those, bolder odds look better every day, until the first of them costs more than all days
  brought. `skill.test.ts` sends odds that are exactly as wrong as the price through all 21.
  `pulled` moves each slice toward the whole as far as luck explains how slices differ.
- **Sealed markets** are in no document, whoever reads it. Once the result of the January test is
  recorded (`jobs/seal-lifted.ts`), the days that were made without them are made again. Until then the page and
  `lab_read` say so: `SkillRead.sealedAfter`.

**To judge a new model**, score it beside the four of `learning/baselines.ts`, on the same rows: Kalshi's price, our odds
alone, the learned share, and a logistic regression on Kalshi's log-odds that learns from days before the one each row was made on,
with a day between. `scoreBaselines` takes the days, slices and bar from `skill.ts`. Pass `skillBoard` how many sources of
odds are compared (`rivals`), and the bar counts them.

`readSkill` in `../odds-skill.ts` adds up the newest 28 days for the Odds tab of the Lab and `lab_read`.

## The watch job

`runWatch` in `jobs/watch.ts`. It feeds two kinds of sign, first the ones that read the bots
and then the gap signs. It changes nothing that a bot reads, and an alarm stops nothing.

**The signs that read the bots** (`feedResults` in `jobs/watch-results.ts`):

- **What it reads.** Each bot's signal log from the line that the last run came to, the rules
  of its runs from Postgres, and from Kalshi how the markets ended. A run without a closed round
  that is new asks neither. `result-signs.ts` says when a round is taken, and once.
- **When something does not answer.** While Postgres or Kalshi is away, no round is taken and the run
  has failed: the next one finds the same rounds. Without a database the report names it in
  `missing`, and that is no failure. When the time is up, the rounds whose results are in are
  taken, oldest first, and the run is `behind`.
- **The documents follow from the log.** When one is lost, or the log no longer goes on from
  the line that the document names, the log is read again from its first line. Kalshi lists a
  market for some weeks after its result, and then the job finds it in the archive.
- **A series that the watch waits with** (`WATCH_WAITS` in `gap-signs.ts`) holds up nothing. Its
  rounds are passed, and `waits` keeps where they begin. Once the wait has an end, the next run
  reads the log again from there and takes those after it.
- **`watch/state.json`** is written at the end of every run that changes it, and when the owner
  saves a new choice (`apps/web/app/api/settings/service.ts`): the number of false alarms, how
  many signs share it, and what the owner has to hear of.

**The gap signs.** It gives each one the UTC days that the
history job has saved since the sign's last one, oldest first, and writes the signs down in
`watch/gap-signs.json`. It asks Kalshi for nothing here.

- **The signs** are `GAP_SIGNS` in `gap-signs.ts`, each with every one of its numbers and the
  first day that it scores. A sign without a first day takes no day, and nothing of its series
  is read. `docs/shepherd.md` section 2 says what a gap sign is and why its numbers are fixed
  before its first day.
- **A day is taken once.** The top of `watch.ts` says which markets a day holds, and why a
  second run, two runs at once or a market that the store gains later change nothing. A run
  asks what is left a second time once it holds the lease, so it counts nothing that another
  run took while it was on its way.
- **The document follows from the saved days.** When it is lost or damaged, the next runs read
  every saved day again and come to the same signs.
- **The record of the alarms is `SavedGapSign.alarms` in the document.** `rang` in the report
  is the log of one run and no record: a run that is cut off after a write names nothing, and
  a lost document has its old alarms named again when its days are read anew. The owner hears
  of an alarm through `news` in `watch/state.json`, which is made from the documents.
- **A run that could not feed a sign has failed,** also when it fed the others: every sign
  is what the job is there for. Its series stops for this run, the others go on, and the
  sentence names the dataset. `/api/jobs/health` names the job when that has lasted three
  hours.
- **A saved day that cannot be read** is such a failure. A sign never takes a day that
  measured nothing because a file was missing.
- **A list of saved days that is gone or damaged** is one too, for a sign that has taken
  days. The history job writes a new list with the next day that it saves, and the sign
  goes on from there. A day that the new list does not name is then taken as a day without
  a market: the sign loses what that day would have told it, and nothing else.

**The signs on trial** come after the gap signs, from the days that those have taken.
`fall-signs.ts` reads nothing else. `feedSignalDays` in `jobs/watch-signals.ts` counts a
strategy's signals in the bots' logs, one UTC day at a time and only once every gap sign that has
begun has taken that day. It reads the database for the rules of the runs, and waits without one. When a
document of theirs is lost, the next run makes it again. `docs/shepherd.md` section 2 says what
each sign is for.

**No job can make two documents again:** `watch/verdicts.json` and `watch/failed-signs.json`. While one
cannot be read nothing is written over it, and `problems` of `watch_read` and the Bot page say so.

## The search job

`runSearch` in `packages/live/src/search/loop.ts`. It is off until `search_set` turns it on. Then
it scores rules on saved days, one round a day, sends the best through the tiers and writes the few
that are left into the list of candidates. `docs/search.md` says how, what each tier asks and how
luck is counted. It asks Kalshi for nothing, changes nothing that a bot reads and starts no bot.

- **A round goes on where it stopped.** Its state is saved every 30 seconds with everything that
  it counts, so a run that dies costs half a minute and no rule is counted twice.
- **It never takes a whole core for long.** It works in short steps and rests as long as each took,
  and it stops for the UTC day after `minutesADay` of computing.
- **A state that cannot be read stops it.** It never begins again from nothing: the count of all
  tries would be lost, and with it the bar.

## The candidates job

`runCandidates` in `jobs/candidates.ts`. It replays every rule of the list of candidates
(`watch/candidates.json`) on the finished markets of one more UTC day, at one contract an
order, and keeps each one's test in `watch/candidate-tests.json`. It reads the days that the
history job saved and asks Kalshi for nothing. It changes nothing that a bot reads, and a
place that is earned assigns nothing and starts nothing. `docs/shepherd.md` section 3 says
what a candidate is, what a round is and what an earned place shows.

- **One day at a time, for all candidates together.** The bar of a candidate falls when
  another one earns its place, so who is found at a moment may only follow from the rounds
  that had closed by then (`judgeMoment` in `packages/core/src/watch/candidate-judge.ts`).
  A day is written down before the next is read. A run takes the days that are left one
  after the other, for as long as its time lasts.
- **The tests follow from the list and from what was at hand for each day.** The same
  list, the same saved days and, for the rules that read them, the same nightly odds, the
  same trust and the same calendar, with the same parts left out, give the same document,
  byte for byte. When it is lost, the next runs start every candidate again at its entry and
  read what the store holds then. So they do when a version of ktrader counts rounds in
  another way or with another accepted share (`JUDGE_FORM`, `CANDIDATES_ACCEPTED`): no saved
  day is ever deleted, so every test can be made again.
- **A document that cannot be used is never written over.** The run fails with a sentence
  that says why, and nobody is judged until that is put right: the stored tests cannot be
  read, they are not those of the list (`judgedListProblem`), the list has a problem of its
  own, or it holds a rule that this version cannot read.
- **What a day needs of a series** is decided from what the store holds, before a market of
  the day is replayed (`readCandidateSeriesDay` in `jobs/candidate-series-day.ts`), and only
  for what a rule of the list reads: its saved day, the odds of the nightly numbers in every
  market of it, the trust that our odds had at the open of every market, and when news was
  due on the day. A day of a series from before the first one that counts
  (`seriesCountsFrom`) is never read.
- **A part that can still come is waited for,** from the moment at which a run first asked
  for the day (`waits` in the document). After a long stop the jobs before this one catch up
  too, and a wait that counted from the end of the day would then be over before it began. For
  twelve hours the run says nothing (`CANDIDATE_GRACE_MS`), and for a day of a series that
  has not come longer, because the history job asks for a day without markets for more than a
  day (`EMPTY_WAIT_MS`). After that every run fails and names the part, for a week in all
  (`CANDIDATE_PATIENCE_MS`). A part that the day before waited for in vain is waited for until
  twelve hours after the end of the day: what has been missing for a week does not hold every
  candidate up for another week each day. While it stays missing, every day is taken twelve
  hours late for all candidates.
- **Then the day is taken without the candidates that read the part**, and the gap is
  written down with its series, its reason and its days (`CandidateGap`). A candidate with
  one such series takes no round on that day, in none of its series: a round without one of
  them would be a test of another set of markets. The days are taken in their order for all
  candidates, so one part that never came would otherwise hold up every candidate for good.
- **A day that was taken is not taken again** when its part comes later. So the tests do
  not follow from the store alone. After a lost document the next runs read what the store
  holds then, and the new tests can differ on two kinds of days: those whose part came late,
  which now count, and those whose nights the trust no longer keeps, which now do not
  ("What a round cannot hold" below).
- **A place that is earned** stays in the candidate's test with its moment and its numbers
  (`CandidateEarned`), and the test goes on. A test that a round ended, or the
  day on which a candidate without a place is dropped (`CandidateStop`),
  keeps its numbers and takes no round any more, and a place that it had earned proves
  nothing from then on. `found` and `stopped` in the report are the
  log of one run and no record. No message tells the owner of either: `candidates_list`
  shows them (`candidate-standing.ts`).
- **One day has to fit into one run.** Candidates with one rule share its replay (what one
  replay costs: the head of `jobs/candidates.ts`). A candidate without a place is dropped
  after a year (`dropOverdue`), so the work of a day grows with the candidates of one year
  and with those that earned their place. The document grows with the whole list, and the
  record of the gaps grows by one line for each stretch of days.
- **What a round cannot hold.** A market that had no result when its day was saved is in no
  round. The trust keeps its newest nights only, so a judge that is far behind leaves the
  rules that read it out of the days whose nights are gone. A trust that was lost and learned
  again gives other nights than the odds had on the day, and nothing can tell the two apart.
- **A saved day that is gone or damaged** is a part that can still come (`lost_days`): the
  list of saved days does not name it as a day without markets, a file of it cannot be read,
  or its markets do not follow one another for the time that the series trades
  (`seriesDayProblem`). Taken for a quiet day it would be a round that nobody saw, and a
  damaged market could end a test for good.
- **A rule that skips news** takes rounds from the first day on whose calendar was kept
  (`no_calendar`). A day from before that never gets one.

## The factory's job

`runFactory` in `packages/live/src/jobs/factory.ts`. `docs/factory.md` says what it does. Until
`factory_set` turns the factory on, a run reads that one setting and ends. A run first checks the ledger
against its last daily copy and copies the days that are over. Then it takes one step of the loop. Two runs at once
do no harm: the second one waits and then decides on what the first one wrote.

## The shepherd's job

`runShepherd` in `apps/web/server/shepherd/job.ts`. It wakes the shepherd, the agent that looks
after ktrader: `docs/shepherd.md` section 4 says what it does when it is awake. The job lives in
the web app because the shepherd works through the capabilities, and those live there.

- **The timer changes nothing.** A run asks what there is to wake the shepherd for (`dueWake` in
  `wake.ts`), and most runs find nothing. Each change is an act of the agent, through `invoke()`,
  written down before it is made (`docs/agent.md`).
- **The switch is `SHEPHERD_WAKE_LIMIT_USD`,** the dollars that one wake may spend on models. Without it
  every run is a good one and says how to switch the shepherd on. A value that is no sum of dollars fails.
- **The limit is asked before an answer,** never in the middle of one, so the last answer can go beyond it.
  An answer whose cost nobody says, by a model without a known price or one that broke off, counts as its
  tokens at the dearest price that is known (`packages/agent/src/purse.ts`). `shepherd_read` tells both: what
  a wake cost, null when nobody knows, and what counted.
- **The model, its effort and its key are those of the agent in the app** (`docs/agent.md`, "Which
  model answers").
- **Research is its third reason,** switched on by `SHEPHERD_RESEARCH_HOURS`: the hours from one turn to the
  next, 1, 2, 3, 4, 6, 8 or 12. Without it there is none. The turns begin at half past the hour, from 00:30 UTC on. Each is a wake of its
  own with one question (`RESEARCH` in `instructions.ts`), may cost as much as any other, and waits while a
  day or an alarm is not over (`dueWake`). One that did not end well is tried again like every wake, until the next
  turn begins. A turn that was missed is not made up for.
- **A ticket of the factory is its fourth reason,** switched on by `SHEPHERD_TAKES_TICKETS=yes`. Each run of a ticket that it can do is one
  reason, and it wakes the shepherd only when nothing else does. A run that it was woken for and did not take can wake it again after
  `TICKET_RESTS_MS`, and until then it does not count as there for the factory. Such a wake has no brief: what is known already would spoil the
  ticket (`docs/factory.md`, "Who works"). It costs up to the limit of a wake, and the factory counts it as a run of unknown cost.
- **An update of the server waits for a wake** (`follow` in `apps/web/deploy/aws/ktrader-web.sh`): a restart would end it.
  `ktrader-web update` by hand does not wait.
- **A reason to wake it** is a day, from noon UTC on, or an alarm of the watch, for a week after the
  day or the round that brought it. One wake takes all the reasons that there are. A new alarm does not wait for
  the next try of another reason.
- **Without `STELLA_URL` and `STELLA_TOKEN` no wake begins.** The run fails and says so, and the reasons stay: the
  first run that has the settings wakes the shepherd.
- **A wake that ends without a report is tried again** an hour after it began, three times in all.
  So the same reasons cost up to three times the limit, and an alarm in between starts the count anew.
  One that spent its limit is not tried again: the next one would only cost as much. After that the
  reasons are over, and the next day or alarm wakes it as before. Until then each run fails, and says that the
  reason is that of the last wake. Three wakes that were cut off leave
  their reasons open: an alarm among them comes along with the wake of the next day.
- **What is stored, and when.** That a wake has begun, before anything is read: the next run sees
  one that was cut off. What it knew, before a model is asked. Its end, with the report, in one write
  into the wake's own document, which is made again until it works or the function is over.
  Whether its reasons are over is worked out from that document (`readShepherdState`): with a second
  write for it, a wake whose second write failed would be paid twice. Without the Blob store nothing
  would remember that a day had its wake, so no model is asked.
- **It ends with its report.** When its time, its money or its number of calls is nearly used up,
  every tool answers that the report is due (`scarce` in `turn.ts`): `REPORT_MS` before the model is
  stopped, once less is left than a quarter of the limit or than two answers like the dearest so far,
  or after `ROUNDS` rounds of calls. A tool that is still at work then is not waited for. The model is
  stopped `LAST_WRITE_MS` before the function is over. Last words count as the report when they
  have one of its parts (`isReport`), so a wake that ends with "Let me look at the bots" is tried again.
- **What has begun comes to its end.** A change that is being made when the report is due is made, and
  the log of changes says what came of it. One that has not begun by then is not made (`over` in
  `invoke.ts`). A backtest started with `asJob` ends with this function, by the `endsBy` of its answer:
  one that is not done by then has no result.

## The repair job

`runRepair` in `jobs/repair.ts`. A day after a contract closed it looks whether its
result is in the database. A contract that got a prediction and has no result goes
back on the minute job's list in `jobs/minute.json`, and the minute job looks up its
result, its average and its trades on the next run.

`jobs/repair.json` remembers how far it has come, so every contract gets one more
chance and not one an hour for ever. The first run begins 45 days back. It never goes
past the oldest minute of the journal that is not in the database yet. It sees the
contracts that have a prediction in the database (see "What is stored where").

**Room in the database.** Then it moves the days of the journal that are older than
`JOURNAL_KEEP_DAYS` out of Postgres, the oldest first: the `predictions`, `tier_results` and
`whale_orders` of one UTC day become one file in `journal-packed/`, and `packed_days` says
so. Without that setting every row stays in Postgres. `packages/db/src/journal-packed.ts` says
how no row is lost and how the readers join both. `did.packed` in the answer names the days
that were moved. When it cannot make room, the job has failed and says why.

- **When to set it.** Postgres does not get smaller, it only fills the space again. So set it
  long before the 70%: with 32 the three tables stop growing after about a month. Where it
  came too late, the copying stays stopped although there is room. After the job has moved
  the old days, `vacuum full` of the three tables, by hand as their owner, gives their space
  back to the disk.
- **What still grows:** `outcomes`, `news_items`, the calls to buy in `predictions`, and
  everything of the bots: `bot_equity` gets a row a minute for each run, besides the orders
  and fills. The results stay because the bots' trades of all time are counted with them, and
  the calls because the list of them would open the file of every day. No job moves the bots'
  rows anywhere.
- **How fast it fills** follows from the series that the minute job follows
  (`packages/live/src/follow.ts`). A row takes, with its indexes, about 480 bytes in
  `predictions`, 200 in `tier_results`, 290 in `whale_orders` and 240 in `outcomes`. A
  finished contract has one row in `outcomes` and at most four in `tier_results`. A
  15-minute series makes 1,440 predictions a day. An hourly one makes two for each level.
- **The login.** The job tells Postgres that the space is free again. Migration 0013 gives
  `ktrader_runtime` the right to do that. Postgres skips the tables without an error when a
  login lacks it, so the job asks in every run and fails with the line that gives the right.

## The books job

`runBooks` in `jobs/books.ts` compares what ktrader booked with what Kalshi says, for every
day of New York on its own. A day is due three hours after it ended. While it has a
difference or a market without a result it is compared again every hour for three days,
because the repair job finds a lost result a day later. After that it stays as it is. The
first run begins a week back, or with the first run of a bot. After an outage the job goes on
from the newest day that it compared, at most 30 days back, because Kalshi keeps only recent
weeks in the lists that the job reads.

**Any number of bots** ("Many bots" in `docs/bot.md`). The days of all bots with real money
are compared together, in whichever accounts at Kalshi they trade, and lie with the bot `real`. So are the days of
all paper bots, which lie with the bot `paper`. The cash alone is about one bot, and lies with
it. `readBooksOf` in `packages/db/src/books-check.ts` puts both together for one bot.

**The profit of every run, on both sides.** A bot keeps a result for an hour and writes no list
of them. What it went by shows in the profit curve of its run alone (`bot_equity`). So the job
plays the run's fills again with the results that Kalshi published and compares the two profits
(`compareProfit` in `packages/core/src/records/books-profit.ts`). This finds a result that the
bot had wrong or never got, on every kind of contract.

- It compares at one calm moment for each day: at least three minutes after the last market
  that the run held was settled, and not within a minute of a fill.
- A wrong result makes every later total wrong. The gap is followed from day to day, so it
  counts on one day. One that closes again was a result that came late, and is taken back.
- A bot that was down books on its return what ended meanwhile. So the books of a run begin a
  little more than a day before its last word, however long ago that is (`listRunBooks`).
- ktrader's own journal has results only of the contracts that it makes predictions about, and
  the bots trade more than those. A market without a result there is no difference. It counts as
  `unfollowed`, and the profit alone speaks for it.

**With real money** it reads the account at Kalshi: the fills, the settlements and the cash of
every subaccount that the key may see, on all of Kalshi's exchanges
(`packages/kalshi/src/account-record.ts`). Every request is a `GET`, signed with the read key of
the web app. A bot takes its cash from Kalshi all day long, so a fee that it booked wrong leaves
no trace there. Only this finds it.

- Each bot trades in the account that its status names (`accounts.used`), and one that names none
  in `KALSHI_TRADE_SUBACCOUNT`. A settlement counts only in an account where a bot traded the
  market. A key that is locked to one account is told nothing of the others, so when an order is
  missing at Kalshi and the key does not see all accounts, the day fails and says so (`checkKey`).

- An order is compared as a whole: contracts, what they traded for, fees. An order that
  ktrader has no fill of is one of a bot's when its own id begins with a run of any bot with
  real money. Any other was placed by a person and is left out.
- A market is compared by what it paid, on the day on which Kalshi settled it. A payout that
  Kalshi never made belongs to the day of the close. When ktrader learned a result
  (`outcomes.settled_ts`) says nothing about Kalshi and is not used. Where a person held
  contracts of the market too, Kalshi's payout is about both, and only its result is compared.
- Kalshi settles nothing where a person had sold what the bot held. No payout is missing
  there. Two answers show that: the result that Kalshi published, and every fill on the market,
  however old (`readFillsOn`). Kalshi's results are read in turn with the bulk readers. When no
  turn comes, such a market waits, a difference that was found before stays, and the next run
  asks again. A day that waits for a day is a failure.
- The cash of every bot that trades is compared once a day, and every hour after it differed: in
  its own account, on the exchange of its markets, because its books hold only that. A move of
  cash to there (`apps/bot/src/cash-moves.ts`) changes both sides, and a bot whose books have not
  heard the cash of a new place yet is left open (`awaitsCash`). What lies on the other exchanges
  is kept beside it, so that whoever shows an amount shows all of it (`cashOnBothSides`).
  Bots that share an account each have the cash of their part in their books, so the job works
  that part out as they do (`cashOfPart` in `packages/core/src/bots/capital.ts`): from the cash
  and the positions at Kalshi, the series that each bot trades, and the part that the bot says
  it uses (`capital` in its status).
- The job looks at the cash up to twelve times, 40 seconds apart. A difference counts when at
  two looks in a row the bot held nothing and Kalshi's number for it was the same, and when it
  booked its last result more than six minutes ago: it adds a payout at once, and Kalshi may
  take five minutes to make it (`PAYOUT_MS`). The bot's own word has to be a minute newer than the
  first look with that number, because its status is some seconds old at every look. While the bot holds something it goes by its own
  sum, so an order under way, a trade by hand, a deposit or a move of cash makes a difference that
  is none. When
  nothing can be said, the next run tries again.
- A difference is one of a cent or more. Smaller ones are added up over the day.

**On paper** there is no account. The job compares the profit of the runs, as above, and the
result that ktrader's journal has for each market with the one that Kalshi published: the trade
record goes by the journal, and the bot does not. It takes its turn with the bulk readers, keeps
what it found after every day, and fails when a day found no turn for a day. Runs on the
demo exchange are not compared.

What it found is in `books-check.json` beside the bots' documents, with both sides of each
difference. The Bot page shows it (`docs/bot.md`, "The trade record"), and
`GET /api/jobs/health` has each day that differs in `news`, and the cash of each bot that does,
for a mail. The math is in `packages/core/src/records/books-check.ts`.

## The archive job

`runArchive` in `jobs/archive.ts`. Kalshi keeps minute prices on its quick endpoints
for about seven weeks. The archive saves them before that, for `ARCHIVE_SERIES`:
Bitcoin's three (`KXBTC15M`, `KXBTCD`, `KXBTC`), then for every other coin in the
list of coins its up-or-down series and the series that draws its index. That is
the coin's hourly price levels where Kalshi has them (`KXETH15M` and `KXETHD`,
`KXSOL15M` and `KXSOLD`, `KXXRP15M` and `KXXRPD`, `KXDOGE15M` and `KXDOGED`,
`KXHYPE15M` and `KXHYPED`, `KXBNB15M` and `KXBNBD`). Zcash and NEAR have none, so
`KXZEC15M` and `KXNEAR15M` stand alone. `KXCRYPTOLEAD15M` is the last one. A coin
that is added to the list is archived by itself.

- One compressed document per series and UTC day, with every market that closed
  in it: strikes, result, the number it settled on, volume, and for every minute
  the best bid and ask and the lowest, highest and last trade. A market that
  traded for longer than a day is kept for its last day.
- A day of price levels is read in parts of three hours, which wait under
  `jobs/parts/archive/` until the day is whole. What a run that was cut off right then
  leaves there goes with the parts of the next day. A part that Kalshi answers without a
  single market is not saved while other parts of the day have some: the day waits, every run
  asks for that part again, and the report says so. After six hours the day is saved as it is.
  The part of a Thursday in which the weekly maintenance lets nothing close waits for nothing.
- It works on the oldest missing day first, whichever series it belongs to, and
  begins 45 days back or where Kalshi's quick endpoints begin, whichever is later.
- A series that had no market on any day of a run is named in the report under
  `empty`. A name Kalshi does not know looks the same.
- A series that Kalshi refuses is asked once in a run and then left for the next
  one, and the other series go on. The report names it in `problem`
  ("KXETHD: Kalshi answered 404."). Without this the refused series would have the
  oldest day in every run, and nothing else would be saved.
- The sealed weeks are saved like any other day, because they would be gone
  otherwise. `readArchiveDay` gives an agent no sealed day.
- **Tidying up.** Eight hours after a minute of the journal was written, `flushJournal`
  moves it to `journal-archive/`, one compressed file for each hour, and removes the
  document. It removes nothing that is not in the archive. What it could not read it moves
  to `journal-damaged/`. Once a day the archive job removes what has been there
  for 30 days.

There is one Blob store, so the archive is not a second copy of anything else.
Kalshi's data is for the owner's own use: the store is private and nothing in it
may be shown to anyone else.

## The bot-records job

`runBotRecords` in `jobs/bot-records.ts` copies each line of the bots' signal logs, what became of each turn and
the notes for studies into hourly files, which the lake loads as its table `bot_log` (`apps/lake/sql/bot_log.sql`). So a question can join an order with the order book of its moment.

- **A copy.** The bots' own documents stay what counts, and no bot reads the copy. Remove `lake/bots.json` and the
  next run makes every file again, the same. A `lake/bots.json` without `logs`, from before 2 January 2027, counts as removed:
  the first run after that makes every file again by itself. When its time is over, the next one goes on.
- **An hour late.** An hour is copied once it is over, and looked at again for two more hours. What a bot could
  save only later goes into the first hour that is still open.
- **A new signal log.** When a log was changed under a bot, the bot puts it aside and begins a new one at line 1
  (`docs/bot.md`). The job reads the old one to its end, then the new one from line 1 on (`jobs/bot-records-logs.ts`), and its
  report names the old one once in `newLogs`: `{ bot, old }`, with its folder. `old: null` means that the old log is nowhere,
  because somebody removed it. Its lines stay in the files that have them, and those after the last copy are lost. A job that
  begins again names every old log again.
- **Deleted runs.** They are left out, and taken out of files that hold them already ("Run data" in `AGENTS.md`). The
  lake then loads those files again. So without the database nothing is copied.
- **Sealed days.** Each record names its market, and the lake keeps it shut as it does any other row of that market.

## The bench-moves job

`runBenchMoves` in `apps/web/server/bench-moves-job.ts` looks at the bench of the owner (`/lab/bench`) as the owner sees it, and
adds a row to `bench_moves` for each leg that stands elsewhere than its newest row says. What a move is, and why a leg that goes back
and forth has a row each time, stands in `packages/core/src/bench/moves.ts`.

- **It changes nothing else.** No bot, stake, setting, order or document. Its test compares every other table and every document.
- **What is not known moves nothing.** A source that does not answer is in `unread`, and a leg that it could move waits for the next
  run. After a day of that the job is late. The alarm names the source, such as the bots with real money, and never which rule in it
  could not be read. The stake of a bot with real money that has not said yet that its run trades the leg is not known either. So a time in the log is when the job saw the change, up to an hour after it, or longer after an outage.
- **A bot that never tells a stake.** Its leg is live in the log, such as that of a bot whose markets begin at different shares. Only
  a leg that the log has as resting stays so until a stake is told or the leg goes elsewhere.
- **The first row of a leg** has no state before it: the log saw it there first and does not know since when it stood there.
- **No move by hand.** There is no capability `bench_move`: a state is worked out from what is stored, so it moves when the bot, the
  candidate or the version behind it does.
- **Nobody hears from a run whether something moved.** It could tell an agent how a candidate on sealed markets stands. So the
  report names no number of rows. Each run writes in one transaction, with moves and without (`logBenchMoves`), behind one lock: first a row that is made up and
  taken back, which alone decides whether the log takes rows, then those of the moves. An outage ends it once, however many there are, and one that leaves the transaction open holds up the next run by the lock alone. A row that
  the database refuses for what is in it is named nowhere, holds up no other and is tried again by the next run. Nobody is told of one that is
  refused each time: its leg says "Not known since when" on the page.

## The statements job

`runStatements` in `apps/web/server/statement-job.ts` keeps what is new in each tenant's account at Kalshi: fills,
results, payments in and out, and what the cash was. `docs/reports.md` says what a statement makes of it.

- **Why it is kept.** Kalshi takes old rows out of its lists, and says what the cash is and never what it was.
- **One tenant at a time.** Each is read with its own key and written into its own folder, `statements/<tenant>/`. An
  account that does not answer stops no other. The run then counts as failed and says how many were not read.
- **The oldest month first.** The next reading asks from the newest kept fill on, so a run that breaks off loses nothing.
- **Only added to.** A reading adds rows and newer states. It never removes one, and a damaged file is left as it is.
- **The lists that may fail.** Credits and both lists of moves. The report names them with Kalshi's status.

## The underlying-values job

`runUnderlyingValues` in `jobs/underlying-values.ts`. Kalshi settles its contracts on
currencies, stock indices, yields, metals and oil on prices that it draws in the chart of
each event (`GET /live_data/events/<event>`, without a key). It does not say for how long it
keeps them. This job saves them, so that a later study of such contracts has their past.

- **Which prices.** One row each in `packages/kalshi/src/underlying-charts.ts`: who makes the
  price, when its market is open, and which series draw it. An event of a 15-minute series
  draws one value a second for the hour up to its close. An hourly, daily or weekly event
  draws one a minute. Kalshi draws a chart for every ticker of the right form, listed or
  not, so a row holds the form of its tickers and no list of events
  (`underlying-events.ts` beside it). To learn whether an underlying has seconds, ask for the
  chart of a 15-minute ticker, and do not look for its contracts: many series draw and list none. A coin has no row: its index is kept by the nights job.
- **One document per underlying and UTC day** (`UnderlyingDay` in
  `packages/live/src/underlying-values.ts`): the source, the events that the values are
  from, the values by the second, those by the minute for each event, when the market was
  closed, and the events that had no chart. A value that is saved never changes. The same
  charts give the same document, in whatever order they come.
- **Two prices of one minute.** A minute has the value of its last second, except in some weeks
  of the past: there the daily charts of metals draw another price. So the charts by the
  minute are kept whole. The reader compares each with the seconds of the day. One that
  agrees fills the holes between them. One that does not comes back under `others`, and never
  in the same series.
- **Only while the market is open.** In other hours a chart repeats the last price or shows
  one that no contract settles on, so those values are left out, and the time is written
  down as closed. Open time without a value is a gap. A closing value that is worked out
  after the close is kept (`closingMs`). A holiday that a row does not know is read like any day.
  `through` of its hours says up to which day they were looked up, and `documents` where.
- **When the hours of a row change,** each saved day whose `closed` no longer agrees is gone
  through again (`reopenDays` and `corrected`). Time that was taken for closed gets its
  values, also from charts that were read before. Time that is closed now keeps the values that were saved of it.
- **The newest first, then back.** A chart is asked for six minutes after its event closed
  (`readyTs`; the exception is below). When nothing is due the job goes back day by day, the
  newest day of all underlyings first, for seconds and for minutes until five trading days in a
  row had no chart (`WayBack` in `underlyings-kept.ts`). Each of those days is asked for once
  more a day later. When one has a chart then, Kalshi had only failed to say so, and the job
  goes on back. `jobs/underlying-values.json` remembers how far it came, which days may still
  get values and which events were missing. When it is lost the days are gone through again:
  what they hold is not asked for again.
- **A chart that is missing** is asked for once more a day later. After that its event stands
  under `without` in its day and is never asked for again. One that the code cannot read is
  asked for every day, until the code can: the report names it in `problem`.
- **A chart that broke off,** so that it lacks the last second or minute in which its market was
  open, is saved and asked for once more a day later. What it still lacks then is a gap.
- **An event that Kalshi has an error for** is asked for again after 20 minutes, and then once a
  day until it has a chart. Its day stays open meanwhile, and the job goes on with the other
  events. After two errors in a row it goes on with another day, and three in a row end the run.
- **Charts that nobody can read later.** The seconds of the Nasdaq 100 (`isLiveOnly`) are
  drawn for the hour before the request, up to the close. The job asks for them every half
  hour while the market is open, and once more after the close (`liveSeconds`), which brings
  the end of trading and the closing value. So every second is in the charts of two runs. Of
  what two runs in a row could not read, only the minutes are left.
- **What it asks of Kalshi.** It reads at the pace of the bulk readers, under their lease, 300
  charts in a run at most. An hour of trading brings about 40 new ones. For those of today and
  yesterday it waits in line, and reads for four minutes at most. Learning waits meanwhile, and
  a bot gets what it learns that much later. All older
  charts are the way back, tens of thousands of requests in the first weeks. It waits in
  nobody's way: it reads for a minute at a time, only while nobody else has the lease or waits
  for it, and leaves it free for a minute before each turn. When Kalshi asks for fewer
  requests, nothing is read for ten minutes.
- **Who reads them.** `readUnderlyingValues` gives the values that were known between two
  moments and nothing later. They are for the owner alone: no page and no customer gets them or
  anything worked out from them ("Source rights" in `AGENTS.md`). One thread of the bot reads
  them, to make the memory of a private package's model (`docs/bot-private-package.md`), and
  nothing else of the bot does (`.github/checks/bot-imports.test.mjs`). What the job has not
  saved yet, that thread asks Kalshi for itself, so a late job delays no memory.
  `underlying_values_list` tells which days are saved, and gives no value.

## The record and pack jobs

`runRecord` and `runPack` in `jobs/record`. Together they are the recorder
without a server: `docs/recorder-on-vercel.md` says how it works and what it
needs. In short:

- **Record** runs one shift (`apps/recorder/src/shift/shift.ts`). It opens its
  own connections to Kalshi, Kraken and Bitstamp, records for 11 minutes
  (`RECORDER_SHIFT_MINUTES`) and puts what it heard into the Blob store every 15
  seconds, under `recordings/parts/`. Without the Blob store or without a key it
  records nothing and says what to set. It reads Kalshi's lists of markets with
  a client of its own, without a key, at 8 tokens a second (`SHIFT_PACE`).
- **Pack** joins the parts of every finished hour into the recorder's hourly
  file, writes it to the Blob store and to a second one
  (`RECORDER_SECOND_BLOB_TOKEN`), reads both back and only then deletes the
  parts. Without the second token there is one copy, and the answer says so.
  The run at 06:10 UTC also runs the recorder's nightly check, under the same
  lease as the other bulk readers.
- `GET /api/recorder/health` is not a job. It tells the owner how the shifts
  are doing. It needs the owner's session, or `CRON_SECRET` sent the way the
  jobs get it, so that a monitor can ask.

Both answer with the report every job gives. Neither can place an order.

## Are the jobs well?

`GET /api/jobs/health` is not a job. It says which job is late, for a monitor outside
Vercel that asks every few minutes. It answers `200` when all is well and `503` when
somebody should look, so a monitor that only knows status codes can use it. The logic
is `jobsHealth` in `jobs/health.ts`.

```ts
interface JobsHealth {
  ok: boolean
  checkedTs: number
  /** The jobs that are late, by name. */
  late: JobName[]
  /** What is wrong, one sentence each. */
  problems: string[]
  missing: Missing[]
  /** Days of the datasets that lack events, the newest first: { dataset, day, missingEvents }. */
  incompleteDays: IncompleteDay[]
  /** By job: lastTs, goodTs, failed, lateAfterMs, isLate, and kalshi: { asked, refused } of the last day. */
  jobs: Record<JobName, JobHealth | null>
  /** When the journal was last copied, and how full the database was. */
  journal: { copiedTs: number | null; space: JournalSpace | null } | null
  freshness: Freshness | null
  /** Contracts that the minute job gave up in the last day: { results, tapes }. */
  givenUp: GivenUp
  /** What the owner has to hear of once and what is no fault of a job: { id, ts, title, text }. */
  news: OwnerNews[]
}
```

- A job is late when no run of it has ended well for 10 minutes (minute), 15 minutes
  (news), 30 minutes (record), an hour (history, factory), two and a half hours (pack) or three
  hours (archive, bench-moves, books, bot-records, candidates, nights, odds-skill, repair, scores, search, shepherd, track, underlying-values, watch). Kalshi's weekly maintenance takes two hours. No odds can be
  written down in it, so the minute job is late then.
- A job that is new has as long for its first good run, from the moment that it is known: when the first run
  of any job ends in the new version (`knownSince`), a minute after the deploy at the latest. One that never
  runs is late after that. Where no run of any job ever ended, all of them are late.
- It is late as well when its runs count as good and something that it reads has not come for more than a day
  (`unread` of its report, `UNREAD_LATE_MS`), such as a damaged document. So far the bench-moves job says what it could not read.
- It is also late when its runs end well and its work falls behind all the same:
  learning by more than six hours, the journal's copy by more than one, finished days
  of the datasets or the archive by more than twelve, a coin's night by more than three, and
  a test of the strategies by more than 36 behind its dataset.
- The minute job is late too when learning from a series goes on and takes in no market: a
  whole UTC day on which its contracts closed lies between the newest market that taught
  something and how far the learning has come (`isUntaught` in `trust.ts`). The learning
  also moves on past markets that are not to be had, so nothing else says that the weights
  grow old.
- The odds of the nightly numbers have a trust of their own, so the six hours count for it as
  well, up to the end of the newest night. They run from when the minute job could learn: from
  when a late night came (`freshness.came`) or the trust began (`freshness.nightlyBegun`).
  `freshness.nightly` has how far it has come. Null
  is a series whose trust has not begun, and no alarm. `freshness.earlierDays` has how far back
  "The days before learning began" have come: `from` is the oldest day that is done, `empty` 7
  the end, and `failures` counts the runs in which the next day could not be read.
- What the bot's server learns in place of a job hides nothing: the minute job is late when it
  has learned nothing by itself for six hours, and the nights job when the server has made two
  nights in a row (`standInFrom`). One night proves nothing, because the job cannot make it
  again.
- The factory is late as well when it is on and stands still (`factoryProblems` in `factory-loop/settings.ts`).
- The watch is late as well when a gap sign is silent for a reason that no run notices
  (`silentSigns` in `jobs/health.ts`). A saved day that it has not taken ended more than
  four days ago, while its dataset is not behind: time and no count of days, because the
  history job saves several days at once after a day without a market and while it catches
  up. Or its newest three days in a row had no reading (`gapSignUnreadDays` in
  `gap-signs.ts`): too few of the saved markets carry our odds, or the series had no market.
  Such a sign takes every day and can never ring. A day on which the price of the series is
  not made is none of the three. A day with a reading and too few days of its kind raises no
  alarm: it joins the sign's window, so that passes by itself.
- The candidates job is late as well when its runs end well and it judges nothing
  (`silentJudge` in `jobs/health.ts`). The check asks the judge itself which day is next
  (`readCandidatesDue`), and names that day once it ended more than eight days ago: longer
  than a judge that never stopped waits for a part, and a run that waits fails long before. A
  part that the judge leaves out right now and that could have come is named too, with its
  reason and whose rounds it takes, for thirty days from its first day and only while a
  candidate on the series takes rounds (`seriesJudgedOnLastDay`). A series can end for
  good, and an alarm that never ends would hide the next one. After that `candidates_list`
  goes on saying for each candidate what it is left out for. What cannot come is no alarm: a
  day that is set aside for a test, or one whose calendar nobody kept.
- The minute job is late as well when a finished event has waited more than two hours
  for a result, because the lookups fail or because Kalshi has none. An event is given
  up after three, so while no results come in there is always one that says so.
- `news` is what the owner has to hear of and what is no fault of a job, so it does not change
  `ok`. Each has an `id` that stays the same, and the bots' server mails each id once. What has
  to be mailed again needs a new one. That one is no longer named says nothing. It has three
  sources:
  - The books (`booksNews` in `jobs/books-news.ts`): a day whose books differ from Kalshi's, with
    real money or on paper, and the cash of a bot that does. Nothing says when a difference is
    over, and as one more problem under one name the first would hide the second. Each is named
    until four days after the last look at it. The text names the day or the bot and what
    differs, and no amounts.
  - The watch (`readWatchNews` in `watch-state.ts`): an edge that may have faded, or a
    strategy's odds that may lie too far from the price. Each is named for a week.
  - The calendars of the underlyings (`calendarNews` in `underlyings-kept.ts`): prices whose
    holidays are not looked up for the next 14 days, with the document that has them. Its
    `id` is another one each week, until they are there.
- The underlying-values job is late as well when the newest saved price of an underlying is
  too old while its market is open (`lateUnderlyings` in `underlyings-kept.ts`): more than five
  hours of trading ago, and where charts draw minutes alone, what one chart covers on top. One
  of which nothing is saved is late once Kalshi has nothing older or has an error for two of its events, and not before: after the
  first deploy it can take a week. The job is late too while it has saved no state, as when it
  never gets its turn at the lease: such runs count as good.
- A day with missing events is listed in `incompleteDays` and does not change `ok`:
  nothing brings the events back, and an alarm that never ends would hide the next one.
- `ok` is also false once the database holds 70% of what the journal may fill.
- It needs the owner's session, or `CRON_SECRET` sent the way the jobs get it.
  The sign-in gate (`apps/web/lib/owner/gate.ts`) lets that secret through to this
  address and to the recorder's health, and to nothing else but the jobs themselves.

## What is stored where

Private Blob store. Every document is JSON unless said otherwise.

| Name                                        | Written by               | Shape, and how fresh                                                                                                                             |
| ------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `journal/<yyyy-mm-dd>/<hh-mm>.json`         | minute, news             | `Minute` (`@ktrader/db`): the rows of one minute. Kept 8 hours                                                                                   |
| `journal-archive/<day>/<hh>.json.gz`        | minute                   | Every minute of one hour, gzip (`readArchivedHour`). Kept for good                                                                               |
| `journal-packed/<day>.json.gz`              | repair                   | The rows of one old UTC day that are no longer in Postgres, gzip (`PackedDay`). Kept for good, the only copy in this form                        |
| `journal-progress.json`                     | minute                   | Which minutes are in Postgres, and how full it is (`readJournalState`)                                                                           |
| `journal-payouts.json`                      | minute                   | What markets paid that settled between yes and no, until Postgres has it                                                                         |
| `journal-damaged/<day>/<hh-mm>.json`        | minute                   | Minutes that could not be copied. Removed after 30 days                                                                                          |
| `jobs/minute.json`                          | minute                   | `ResultsState`: events waiting for a result, order sizes by series, and what was given up in the last day                                        |
| `jobs/tapes/<ticker>/<to>-<from>.json`      | minute                   | Trades of a contract that is not counted yet. Removed once it is                                                                                 |
| `trust/<series>.json`                       | minute                   | `TrustState`: what was learned. Changes when a market finishes. `standInFrom` in it: the bot's server learned last                               |
| `trust/earlier/<series>.json`               | by hand                  | `Learned` of the days before learning began. Added once                                                                                          |
| `trust/nightly/<series>.json`               | history, minute          | `TrustState` of the odds of the nightly numbers. The nights job puts earlier days in front                                                       |
| `trust/nightly/earlier/<series>.json`       | nights                   | The same as `trust/earlier/`, learned on the odds of the nightly numbers. Grows backwards                                                        |
| `strategies/<userId>/nightly/<series>.json` | minute                   | What the versions made that go by the nightly numbers                                                                                            |
| `strategies/<userId>/<series>.json`         | minute                   | What every strategy version made. Read it with `readStrategies`                                                                                  |
| `strategies/<userId>/scores/<id>.json`      | scores                   | What each version made on the saved days of a dataset (`ScoresRecord`)                                                                           |
| `strategies/<userId>/scores/sets.json`      | scores                   | What each set of strategies made in one account (`SetScoresRecord`)                                                                              |
| `strategies/<userId>/scores/offers.json`    | scores                   | What the best price offered at the newest signals of the bots, by series, each with its runs. Read it with `readOffers`                          |
| `strategies/<userId>/deleted.json`          | the owner                | What the owner deleted from the lists. The Strategies page and two capabilities write it, no job reads it (`apps/web/app/strategies/deleted.ts`) |
| `skill/<version>/<day>.json`                | odds-skill               | `SkillDay`: the sums of one whole UTC day by slice, for our odds and for Kalshi's price. Read it with `readSkill`                                |
| `strategies/<userId>/track/<month>.json`    | track                    | `TrackMonth`: `{ lines }`, a `TrackLine` for each bot, strategy, series and day with a trade. Read it with `readTrack`                           |
| `lake/v1/date=…/hour=…/stream=bots/*`       | bot-records              | One hour of all bots' records, zstd, in the recorders' line format. `apps/lake/sql/bot_frames.sql` reads it                                      |
| `lake/bots.json`                            | bot-records              | How far the copy has come: `Copied` in `jobs/bot-records.ts`                                                                                     |
| `lake/health.json`                          | the lake's server        | How the lake is, for `system_health`: `terraform/live/lake/server/state.sh`                                                                      |
| `news/latest.json`                          | news                     | `NewsDocument`: `{ ts, events, items, sources }`. A minute old at most                                                                           |
| `jobs/news.json`                            | news                     | What the poller remembers between runs                                                                                                           |
| `news/days/<yyyy-mm-dd>.json`               | news                     | `NewsDay`: `{ readings: { ts, events }[] }`, what the calendar said of the day and from when. Never removed                                      |
| `datasets/manifests/<id>.json`              | history                  | `DatasetManifest`: `{ info, shards, emptyDays, retired }`                                                                                        |
| `datasets/earlier/<id>.json`                | history, nights          | `DatasetManifest` of the days from before the dataset began, for backtests alone. Grows backwards                                                |
| `datasets/shards/<id>/<hash>.bin`           | history, nights          | One day of markets, packed (`unpackBars`). Never changes: a day that gets something later is a new file                                          |
| `jobs/history.json`                         | history                  | `HistoryState`: `{ through, lockedFrom, nightly, strikes }` by dataset                                                                           |
| `index/<coin>/<yyyy-mm-dd>.json`            | nights                   | `IndexDay`: `{ to, moved, closes }`, by the minute. Kept 80 days, and what the next earlier day needs                                            |
| `model/nights/<coin>.json`                  | nights                   | `CoinNights`: `{ through, nights }`. A night never changes                                                                                       |
| `jobs/nights.json`                          | nights                   | `NightsState`: `{ nights, stuck, standInFrom, came }` by coin. `standInFrom`: the bot's server made the night. `came`: when                      |
| `jobs/earlier-days.json`                    | nights                   | `EarlierDays` by series: `{ from, empty, failures }`, how far back it has come                                                                   |
| `archive/<series>/<day>.json.gz`            | archive                  | `ArchiveDay`, gzip: `{ series, day, savedTs, markets }`. Never changes                                                                           |
| `jobs/archive.json`                         | archive                  | `ArchiveState`: `{ through, days, cleanedTs, waiting }`                                                                                          |
| `jobs/repair.json`                          | repair                   | `{ through }`: how far it has looked for missing results                                                                                         |
| `bot/<userId>/books-check.json`             | books                    | `BooksCheck`: the days on paper, both sides of each difference. Under `real/` those with real money. The newest 400. Cash: per bot               |
| `underlyings/<id>/<yyyy-mm-dd>.json.gz`     | underlying-values        | `UnderlyingDay`, gzip: `{ source, closed, events, without, seconds, minutes }`. A saved value never changes                                      |
| `jobs/underlying-values.json`               | underlying-values        | `UnderlyingsKept`: `{ pausedUntil, kept }`, how far it has come with each underlying                                                             |
| `jobs/runs/<job>.json`                      | every job                | `JobRun`: `{ lastTs, goodTs, failed, kalshi, unread, known }`                                                                                    |
| `jobs/leases/kalshi.json`                   | bulk readers             | `{ holder, until, wantedUntil, line }`: who reads Kalshi's past right now, and who waits                                                         |
| `jobs/earlier-datasets.json`                | history                  | `FilledDay` by dataset: `{ coin, to, failures }`, the earlier day that is next                                                                   |
| `jobs/leases/<job>.json`                    | minute, history, archive | `{ holder, until }` under `learning`, `history` and `archive`: which run of the job is at work                                                   |
| `jobs/learning.json`                        | minute                   | By series: `{ ts, isBehind }`, when learning last read it from Kalshi                                                                            |
| `jobs/parts/<dataset>/<end>.json`           | minute, history          | `{ bars, waiting }`: a part of a day that is in no dataset yet, also from a bot's server. The history job removes it                             |
| `jobs/parts/archive/<series>/<end>.json.gz` | archive                  | `ArchiveDay` of the three hours until then, until the day is whole                                                                               |
| `watch/gap-signs.json`                      | watch                    | `GapSignsRecord`: by dataset, the sign's state, its newest days and the days it rang on                                                          |
| `watch/results.json`, `watch/odds.json`     | watch                    | `ResultSignsRecord`: how far each bot's log is read, and by bot, series and strategy the sign's state and its newest rounds                      |
| `watch/fall-signs.json`                     | watch                    | `FallSignsRecord`: by dataset, the newest days of the sign on the fall of the gap and the days it rang on                                        |
| `watch/signal-days.json`                    | watch                    | `SignalDaysRecord`: how far each bot's log is read, and by bot, series and strategy the sign on its signals a day                                |
| `watch/verdicts.json`                       | `watch_judge`            | `{ verdicts }`: whether an alarm of a sign on the markets was false. Only added to                                                               |
| `watch/failed-signs.json`                   | watch, `watch_judge`     | `{ failed }`: when each sign that failed its test did so. Only added to, and no job can make it again                                            |
| `watch/state.json`                          | watch, settings          | `WatchState`: the owner's number of false alarms, how many signs share it, and what the owner has to hear of                                     |
| `jobs/leases/watch.json`                    | watch                    | `{ holder, until }`: which run feeds the signs right now                                                                                         |
| `watch/candidates.json`                     | `candidate_write`        | `{ entries }`: the list of candidate rules (`CandidateEntry`). Only added to                                                                     |
| `watch/candidate-tests.json`                | candidates               | `CandidateTestsRecord`: the test of each candidate, the day up to which they are judged, and the days on which a series was left out             |
| `jobs/leases/candidates.json`               | candidates               | `{ holder, until }`: which run judges the candidates right now                                                                                   |
| `search/settings.json`                      | `search_set`             | `SearchSettings`: whether the search is on, how much it computes, its plan and the proof that it may run                                         |
| `search/state.json`                         | search                   | `SearchState`: the round under way, all counts so far, the survivors and the newest 200 rounds. Never delete it: the bar rests on it             |
| `search/scored/<part>.json`                 | search                   | The hash of every rule that was ever scored. Each part is written once                                                                           |
| `search/tracks/<round>.json`                | search                   | `StoredTrack`: by day and window, what the rules did that got a place in a round                                                                 |
| `jobs/leases/search.json`                   | search                   | `{ holder, until }`: which run searches right now                                                                                                |
| `agent/<userId>/shepherd/state.json`        | shepherd                 | `ShepherdState`: the reasons that are over, the wake that is open, and why the last one ended badly                                              |
| `agent/<userId>/shepherd/wakes/<name>.json` | shepherd                 | `ShepherdWake`: why it woke, what it knew and asked, its report and its cost. The newest name comes first. Never removed                         |
| `jobs/leases/shepherd.json`                 | shepherd                 | `{ holder, until }`: which run is awake right now                                                                                                |
| `variables/settings.json`                   | the variables            | `TallySettings`: of which series and indexes, and for which registries. `variables configure` writes it                                          |
| `variables/status.json`                     | the variables            | What the last run of `packages/live/src/variables/nightly.ts` found wrong. The health check says it                                              |
| `variables/tallies/…/<asset>/<day>.json`    | the variables            | `DayTally`: what one finished UTC day was like (`variables/tallies.ts`). Made once and never written again                                       |
| `variables/models/<hash>.json`              | `variable_model_save`    | A model over variables (`@ktrader/core/models/model`) under the SHA-256 of its text. Made once and never written again or removed                |
| `variables/model-stamps/<hash>.json`        | `variable_model_save`    | `{ savedTs }`: when that model was first saved. Made once                                                                                        |
| `factory/settings.json`                     | `factory_set`            | `FactorySettings`: whether the factory is on, its workers and what it may spend                                                                  |
| `factory/workers.json`                      | `factory_take`, shepherd | Which workers asked for a ticket in the last two hours, of which kind and for which jobs. Losing it costs no more than one critique              |
| `factory/status.json`                       | factory                  | `FactoryStatus`: what the last run found wrong with the factory as a whole                                                                       |
| `factory/ledger/<day>.json`                 | factory                  | `{ day, rows, links }`: the rows of the factory's ledger of one UTC day. Made once and never written again                                       |

Postgres, schema `ktrader`. Rows arrive with `flushJournal`, so they are up to
a quarter of an hour behind the Blob store.

| Table            | Rows                                            |
| ---------------- | ----------------------------------------------- |
| `predictions`    | The predictions that a page reads. Never edited |
| `outcomes`       | One per finished contract that ended yes or no  |
| `market_payouts` | One per contract that was settled in between    |
| `tier_results`   | One per finished contract and size class        |
| `whale_orders`   | Orders of the two biggest size classes          |
| `news_items`     | Headlines, once each                            |
| `packed_days`    | The days that moved to `journal-packed/`        |

The minute job writes about 51 predictions a minute: the window, and 25 levels
and 25 ranges of the hour that is open. That is about 73,000 a day, too many for the
database. `isForPostgres` in `packages/db/src/journal.ts` picks the ones that go there:
every minute of a 15-minute window, every call to buy, and for each hourly contract
the prediction that is scored, made with five minutes left, and the one before it. That
one is never scored. It keeps a trace of the contract, so that its result is still
asked for when the job missed the minute after. That is about 3,900 rows a day, and
the calls. The Blob store has all of them, in `journal-archive/`.
`flushJournal` stops copying when the database holds `JOURNAL_LIMIT_MB` (900 when it is
not set) and reports `database_full`. Then the minutes wait in the Blob store and the
minute job answers `500` each time it tries. From 70% on every copy says so in the
minute job's `problems`, and `/api/jobs/health` answers `503`. The limit is below
what the disk holds, so that the bots can still write their runs when the journal
may not. That holds for a while only: the tables of the bots grow without an end, and a full disk
refuses their rows too. A bot then goes on trading and keeps the newest 2,000 rows of
each kind for later (`MOST_UNSAVED` in `apps/bot/src/trader.ts`), and what is older is missing in its
history. Learning and trading do not read these tables: they go on. "The repair job" says how
to make room.

900 is for a small database. Our own (`terraform/live/data`) has a disk that holds far more, and an alarm
when that disk is 80% full (`server/health.sh`). The backend needs `JOURNAL_LIMIT_MB`
set, or the journal stops at 900 MB with almost all of the disk free. `50000` leaves the warning, at 70%
of it, well before the disk's alarm.

## Readers for the pages

All in `packages/live/src/jobs/readers.ts` (`@ktrader/live/jobs/readers`). They are
plain functions, ready for a GET handler or a server component. A page or handler
that uses one has to `await connection()` first.

A reader that takes `store` (`getDocuments()`) reads the Blob store. A reader that
takes `db` (`getDb()`, null when there is none) reads Postgres: keep its answer for a
quarter of an hour, the data does not change faster. One that takes both reads old days
from the Blob store, where the repair job put them. It asks the Blob store for nothing that
Postgres still has, so while that is down only old days are missing.

- The sums of a page go back 30 days and open no file.
- A page of a list opens the file of each day that it reaches into: none for the newest page.
- The list of the calls to buy opens none, however far it goes back.
- A new list with a filter that few rows pass would open the files of every day. Keep its rows
  in Postgres as the calls are (`LEAVES`), or end a page early, as `listPredictions` does for chosen
  series (`MOST_OPENED`): the page may be empty then and still have a next one.

| Reader                                            | For                | Reads | Returns                                                                                |
| ------------------------------------------------- | ------------------ | ----- | -------------------------------------------------------------------------------------- |
| `loadNews(store)`                                 | News               | Blob  | `{ ts, page }`, `page` is exactly `NewsData`. Null before the first run                |
| `loadRecentJournal(store, now, caller, minutes?)` | Journal, Flow      | Blob  | `{ entries, tierResults, whaleOrders, ts }` of the last minutes                        |
| `loadJournal(db, store, now, caller, query?)`     | Journal            | both  | `JournalPage`: fits `JournalData`, plus `next`, `ts` and `oldDaysMissing`              |
| `loadScores(db, store, now, caller, query?)`      | Lab, Odds; Journal | both  | `{ scores, score, bins, scored }`. `scores` fits `LabView`                             |
| `loadFlowHistory(db, store, now, caller, query?)` | Flow               | both  | `{ from, totals, days, whales }`, without the sealed weeks                             |
| `loadWeights(store, now, caller)`                 | Lab, Odds          | Blob  | `{ series, nights, held }[]`: the learner's trust, night by night                      |
| `backtestHistory(store, caller)`                  | Backtest           | Blob  | `{ manifest, through, whole, isComplete }[]`, `whole` with the earlier days            |
| `loadArchive(store)`                              | no page yet        | Blob  | `ArchiveState`                                                                         |
| `loadArchiveDay(store, series, day, now, caller)` | no page yet        | Blob  | `ArchiveDay`. Null when missing or sealed                                              |
| `loadFreshness(store)`                            | jobs' health       | Blob  | `Freshness`: how far each job has come, and how far back the earlier days were learned |

Readers that existed before and that the jobs keep fresh:

| Reader                                                                           | For            | Returns                                  |
| -------------------------------------------------------------------------------- | -------------- | ---------------------------------------- |
| `readLearned(store)` in `@ktrader/live/trust`                                    | Now; Lab, Odds | What the engine needs, by series         |
| `readTrust(store, series)`                                                       | Lab, Odds      | `TrustState` with the last 100 nights    |
| `readStrategies(store, viewer, series, caller)`                                  | Strategies     | `StrategiesRecord`: each version's days  |
| `loadDataset`, `readShard`, `isLocked` (`@ktrader/db`)                           | Backtest       | A dataset, a shard, whether it is locked |
| `readUnderlyingValues(store, id, from, to)` in `@ktrader/live/underlying-values` | studies        | Values, others, closed time and gaps     |
| `listPredictions`, `listTierDays`, `listWhaleOrders`, `sumTiers` (`@ktrader/db`) | Journal, Flow  | Pages of rows, old days included         |

Notes for whoever wires a page:

- **Journal.** `loadJournal` scores one prediction per finished contract: the one
  made with five to six minutes left (`SCORED_SECONDS_LEFT`). Pass `secondsLeft`
  for another moment, `days` for another stretch (30 by default) and `entries` for
  which predictions to list. In the scores and the calibration the predictions about
  one event (a window, or all price levels of an hour) count as one result between
  them (`Resolved.weight`); `n` and `scored` count predictions. For the newest minutes, which Postgres does not have yet,
  add `loadRecentJournal`.
- **Flow.** `sumTiers` (in `packages/db/src/tier-totals.ts`) adds a size class
  up over any stretch of time, in Postgres, with the move after 60 seconds weighed
  by dollars. `loadFlowHistory` covers 30 New York trading days, today included,
  so its totals and its days are about the same markets.
- **The sealed weeks.** Markets on Bitcoin's price that run 15 minutes or less, also those with Bitcoin among several coins (`jobs/seal-series.ts`), that closed after 6 December 2026,
  00:00 UTC, are kept for one test of the strategy. The owner's decision of 1 January 2027:
  "Keep Bitcoin 15-minute data from 6 December sealed for all agents until the January test has
  run and its result is recorded." (No ADR number: cloud session.) `jobs/seal.ts` is the one
  place that says so, and every reader of history takes a `Caller`:
  - `"agent"`: everything that comes through a capability (`apps/web/server/capabilities`): the
    app's agent, the shepherd, coding sessions, MCP, the CLI and HTTP with a token. It gets
    nothing of those weeks, and `sealed` in the answer says why. `backtest_run` ends before them
    and names the days under `sealedDaysLeftOut`; `backtest_look` is refused and the rule keeps
    its look; results, K scores and journal entries that rest on them are withheld.
    So is the trial of a candidate on those markets, with what the other trials would tell of it
    (`candidate-sealed.ts`). The same goes for the log of moves of the bench (`bench-moves-sealed.ts`).
    What the bots saw offered in the order books of those markets is sealed too, and that holds for
    every test, also a person's and a nightly one: `book-offers.ts` leaves it out, so that the page and
    a program get the same result. Until the seal is lifted, a test on Bitcoin's 15 minutes cuts no order
    to what a book offered, and says how many were larger than usual.
  - `"person"`: the pages of the signed-in owner, who opened those weeks there on 28 December 2026.
  - `"job"`: what a job or a bot works with. It hands nothing out.
  - A command that cannot tell who types it counts as an agent: `read` of the recorder and the
    `variables` command.
  - **Left open for agents:** the live market while it is open, what the bots themselves traded
    and made, the coin's index, and Bitcoin's hourly contracts.
  - **To lift it,** a pull request writes the result of the January test into
    `packages/live/src/jobs/seal-lifted.ts`. No date does it.
  - Which series that is, a row of `series-rows.ts` says, and the name of the series where there is
    none. A name that leaves it open counts as sealed. One that says neither a price nor a length is
    looked up by `market_read` and `chart_draw`: a market that ran 15 minutes or less is refused.
  - Beside a sum of money that lacks the sizes of order books, the Backtest page and the capabilities
    say that it is too large (`apps/web/lib/backtest/left-out-sizes.ts`).
  - A new capability that reads history fails `packages/platform-tests/src/sealed-readers.test.ts`
    until it goes through the seal.
- **How the readers leave them out.** `loadJournal`, `loadScores`, `loadRecentJournal`,
  `loadFlowHistory` and `loadWeights` go by `now` and the caller, on
  the server: contracts that closed after the dates in `jobs/seal.ts` are in no
  score, total, day, chart or list of orders, a prediction about one is listed
  without its result (`held: true`), and nights that learned from them are not handed
  out. An order counts by the moment its market closed, not by when
  it was placed: in `loadFlowHistory` and in the `whaleOrders` of
  `loadRecentJournal` alike. `heldBack(now)` says what is held back and until
  when, for the page to say it. A page that keeps an answer must keep it by the
  `now` it was read for: Flow keeps one per quarter of an hour
  (`apps/web/app/flow/kept.ts`).
- **The sealed weeks in Postgres.** The journal's rows of the sealed weeks are in
  Postgres like any others. `listPredictions`, `sumTiers`, `listTierDays` and
  `listWhaleOrders` take `leftOut`: by series, the moment after which its markets
  are left out (`packages/db/src/left-out.ts`). `sealedSeries(now, caller)` in
  `jobs/seal.ts` is what to pass: the rows then never leave Postgres. The readers above
  do it by themselves, going by the `now` and the caller they are given.
- **Backtest.** The trials of a rule are personal: `listTrials` and `countTried` in
  `@ktrader/db`.
- **Bot.** `readBotStatus`, `readBotControl` and `listEquity` in `@ktrader/db`. No
  job writes them.

## Settings

| Variable                                  | Needed for                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `CRON_SECRET`                             | Every job. Vercel sends it by itself once it is set                                                    |
| `KTRADER_JOBS`                            | Which jobs this server runs. All when not set                                                          |
| `BLOB_STORE_ID`                           | Everything the jobs keep                                                                               |
| `DOCUMENTS_BUCKET`, `AWS_REGION`          | The same in an S3 bucket, in place of the Blob store                                                   |
| `DATABASE_URL`                            | The permanent journal, with the login `ktrader_runtime` (`packages/db/scripts/README.md`)              |
| `JOURNAL_LIMIT_MB`                        | How far the database may fill. 900 when not set                                                        |
| `JOURNAL_KEEP_DAYS`                       | How many days of the journal stay in Postgres, at least 31. Not set: all of them. See "The repair job" |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY` | Live prices for the desk. Without it prices are polled                                                 |
|                                           | The books job, once a bot has traded with real money                                                   |
| `KALSHI_TRADE_SUBACCOUNT`                 | The books job, for a bot that does not name its own                                                    |
| `RECORDER_*`                              | The record and pack jobs: `docs/recorder-on-vercel.md`                                                 |
| `SOURCE_CONTACT`                          | News and release dates from BLS, see "The news job"                                                    |
| `SHEPHERD_WAKE_LIMIT_USD`                 | The shepherd, see "The shepherd's job"                                                                 |
| `SHEPHERD_RESEARCH_HOURS`                 | Its research around the clock, see the same                                                            |
| `SHEPHERD_TAKES_TICKETS`                  | `yes`: a ticket of the factory wakes it, see the same                                                  |

To run a job by hand:

```sh
curl -H "Authorization: Bearer $CRON_SECRET" https://<the app>/api/cron/minute
```

## `vercel.json`

`apps/web` is the project's root directory on Vercel, so the file is
`apps/web/vercel.json`. It has no crons, the redirect from the old address, the time limit of
every function (the same number each route exports as `maxDuration`), and
`supportsCancellation` for `/api/stream` and `/api/agent/chat`, so each hears when its
reader is gone. Both only read: an answer of the agent goes on without a reader.
