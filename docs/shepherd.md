# The shepherd

ktrader has to keep earning when an edge fades, for as long as anybody runs it. Three things make that
possible, and this document is the design that each of them is built against:

1. **The watch.** Code that notices a change with a known rate of false alarms.
2. **One list of capabilities.** Everything that can be read, set or asked in ktrader, with the same name for
   the agent in the app, over MCP, over HTTP and on the command line.
3. **The shepherd.** An agent that wakes by itself, sees how everything stands, changes what has to change,
   looks for the next edge and reports. It uses the same list as any other agent and has no rights of its own.

`docs/architecture.md` describes what runs today. Where this document differs, that part is not built yet.

| Part                                                      | Lives in                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| The rule for who may use a capability                     | `packages/core/src/platform/capability.ts`                                            |
| The alarm math, and the bar for a new rule                | `packages/core/src/watch/`                                                            |
| The list of capabilities, its runner, and the doors       | `docs/agent.md`                                                                       |
| The log of what agents change                             | `docs/agent.md`, "How a change is made"                                               |
| The list of candidate rules, its judge and what they tell | `packages/live/src/candidate-store.ts`, `jobs/candidates.ts`, `candidate-standing.ts` |
| The signs that read a running bot                         | `packages/live/src/result-signs.ts`, `jobs/watch-results.ts`                          |
| The shepherd                                              | `apps/web/server/shepherd/`, `docs/jobs.md`, "The shepherd's job"                     |

This repository is public. A weakness that is still open, a result of a private test and a number worked out
from Kalshi's data do not belong in this file.

## The owner's decision

Mac Anderson, the owner, on 30 December 2026:

> everything you can configure in the app needs to be configurable by an agent - the only guard I want In place
> Is I dont want the agent to give itself permission to turn itself off or on and I dont want it to give itself
> permission to change the assigned strategy in a live trading system or have any ability to withdraw or
> manipulate the records of the profits or the profits themselves

The same message asks for a command line, an MCP server and an API over one architecture, and for a system that
"constantly learns in very frequent intervals", that adjusts when an anomaly goes "beyond an algorithm calculated
dynamic threshold", that can "survive losing an edge" and research a new one, with "an agent to the system in
charge of being its shepherd", which users can ask for "financial progress reports on the trades".

Later the same day the owner said what the shepherd is for:

> The only goal of the shepherd is to ensure that maximum profit is being captured at all times and to capture
> profit on any contract vehicle that Kalshi offers in their prediction markets. I want the shepherd to expand
> the scope of what it is responsible for to include adding new contract classes and strategies to trade them
> whenever an edge can be detected and confirmed by rigorous back testing.

> Sports betting etc are out of scope. Anything that is yes/no on a price or amount/volume of a financial
> security is in scope.

And took the guards back, but for two:

> I want the system to be fully autonomous I just want to prevent an agent from being able to send my money to
> someone else and prevent them from trading strategies that are not the best most profitable ones. I dont want
> all the rules and restrictions it was a mistake to ask you to add them this is the sort of overhead I do not want

The day after, asked whether agents should be limited to our best strategies with real money, the answer was
"not in any system way". So one guard is left, about sending money.

How this document reads those words, the later ones first:

| The owner's words                         | What is built against them                                                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| "fully autonomous"                        | An agent does whatever the app can do, at once. No approval, no mandate, no range                                                                  |
| "send my money to someone else"           | The effect `money` is `PERSON_ONLY` in `capability.ts`. A customer makes a Kalshi key that can read and trade, and no more: `docs/platform.md`, D2 |
| "not in any system way"                   | No code limits which strategy an agent chooses. Every list of strategies has both K scores instead                                                 |
| "everything you can configure in the app" | `parity.test.ts` fails when an address of the app, a command of the bot or a job has no capability                                                 |
| "manipulate the data collected for a run" | The database refuses it to everybody. A whole run on paper can be deleted, no part of a run                                                        |
| "maximum profit ... at all times"         | The goal in the shepherd's instructions (section 4), and proposals of better strategies that it can carry out by itself (`docs/strategies.md`)     |

The guard binds agents and takes nothing from a signed-in person. So the rule "The owner's choices" in
`AGENTS.md` leaves it standing. Only a decision of the owner adds or removes one.

## 1. Capabilities

A capability is one thing that can be done: `bot_status`, `bot_set_limits`, `backtest_run`. The agent in the
app, the shepherd, MCP, HTTP and the command line reach each one through `invoke()`, under the same name.
`docs/agent.md` says how a call goes, how a change is made and how to add one. What this design asks of it:

- **A program is never a person.** A `person` is somebody signed in to the web app, in a browser. Every key and
  every token is an `agent`, also one that a person made for their own use, such as the token of the command line.
  So is the shepherd. So nothing that a program holds can send money away.
- **The guard is code.** `callProblem` in `capability.ts` decides by the effect of a capability who may use it,
  and nothing else does. No prompt decides it: an agent that ignores its instructions gets the same refusal as
  one that follows them.
- **Each capability has exactly one effect.** `CAPABILITY_EFFECTS` in `capability.ts` says what each covers. An
  agent may use all of them but `money`. A command that can do two is two capabilities, or it takes the one
  further down that list.
- **An account never gets more through an agent than it has.** `invoke()` asks for that first. The launch gates
  for customers are a rule of their own and stay with an operator (`docs/platform.md`).

Every change is written down before it is made. Three parts of the trail have no code yet:

- **Refusals and readings.** Only changes are written down.
- **Checksums.** Each entry holds the checksum of the one before it, and the newest is written, at fixed times,
  to a place that the server cannot rewrite. A missing or changed entry then shows.
- **Booked money against Kalshi's own account.** The exchange is the source of truth for money, and a difference
  is an alarm.

## 2. The watch

`packages/core/src/watch/e-detector.ts` explains the guarantee and its proof. In short: the watch turns each
round into fair evidence, multiplies it up, and rings when the level reaches the run length. A false alarm
comes at most once in a run length of rounds on average, whatever the distribution of the stream, as long as each
round's evidence is fair given everything before it. The signs on results and odds have that. A sign that is fed
once a day does not: the rules below say what holds for it (`day-sign.ts`). The owner sets how rare a false alarm
has to be. Nobody sets a threshold in cents, counts or seconds.

Three rows of the table have code: "Results", "Our odds" and "Chances". The price afterwards, "Orders" and
"Inputs" have none yet: they ring for nothing. `bot_review` tells the price afterwards and the orders
for some days, with their margins ("A look at some days" in `docs/bot.md`).

| Sign                 | Stream, one value a round or a day                                                   | Evidence                          | What it shows, and how soon                                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Results              | What a contract made after fees, minus its line                                      | `shortfallEvidence`               | The edge is gone. Slow: the result of a contract is far larger than its edge                                                                                                                        |
| The price afterwards | The price some minutes after an order, minus what was paid                           | `shortfallEvidence`               | The market no longer moves our way. Much less noise, so much sooner. Silent for an edge that the market only pays at the close                                                                      |
| Our odds             | The odds the rule trades on and the market's price at each decision, with the result | `oddsEvidence`                    | The rule's odds say more than the results hold: the truth lies part of the way toward the price. In every round with a signal, traded or not. As slow as the two odds are close (`oddsRoundsToSee`) |
| Chances              | Signals a day, and the gap between our odds and the price                            | `addSignDay`                      | The market has closed the gap. No result is needed, so weeks                                                                                                                                        |
| Orders               | Cost above the price seen, the share that fills, the age of the price at decision    | `rankAmong`, then `shiftEvidence` | The way we trade got worse                                                                                                                                                                          |
| Inputs               | Gaps and delays of each price source and of Kalshi's stream                          | `rankAmong`, then `shiftEvidence` | What the model reads has changed                                                                                                                                                                    |

Rules that every use of the watch keeps:

- **A round is everything that got its result at the same moment.** Orders of one window, and markets of two
  coins that close together, go through `roundEvidence` with a fixed number of places. Where there are more
  orders than places, the first ones count.
- **No round is left out for how it ended.** The rounds that stay would be the worse ones, and the detector would
  ring while nothing has changed. So `shortfallEvidence` counts a surplus above its limit too. That keeps the
  promise of the run length up to twice the limit and not beyond, so the limit has to be a true one, and
  `result-sign.test.ts` holds the one caller to it. In the test of a candidate a round that breaks a limit ends the test (`evidenceOfRound`).
- **Streams whose rounds overlap in time get one detector each**, such as 15-minute and hourly markets. Their
  false alarms add up, so each gets a longer run length.
- **The line is known before the result.** For results it is a share of the edge that the rule expected when
  it bought, which the owner sets, or zero.
- **A sign, its line and its run length are written down before the data is read.** Otherwise the choice of
  the sign is itself a look at the data, and the guarantee is gone.
- **A rank compares a day only with days it could change places with.** `rankAmong` keeps its promise when
  that holds, and a season breaks it: a busy autumn makes every quiet spring day look like a fall. So such a
  sign ranks within days of the same kind, such as quiet, middle and wild, and the kinds are fixed first.
- **A sign that is fed once a day and has to forget is `addSignDay` in `day-sign.ts`.** It reads a day against
  the days of its own kind in a window before it, not against every day so far, so a level that moves slowly
  for a reason that is no loss does not end in an alarm. The window has two prices, and the header of that
  file says both: the promise of the run length is proven for a place among all values and only counted for a
  window, and what the sign sees depends on its gap, the days right before a day that its window leaves out.
  A gap is chosen on real days, by a rule that was written down first. Made-up days look better with a gap
  whatever it costs, because they cannot show a level that moves for a reason that is no loss.
- **Days that lean on the day before raise the line.** Days cannot change places while a high one is followed by
  high ones, and the plain sign then rings too often. So a gap sign rings at its run length times the `leanFactor`
  of its series (`packages/live/src/gap-sign-lean.ts`), counted on made-up days that lean on the day before as the
  series does. It grows with the run length. `falseAlarmOnceInDays` in `watch_read` stays the run length: that is
  what the sign is meant to keep. The factor costs days until a true alarm, so a series whose days lean less has a
  lower one.
- **A gap sign can ring by mistake more often than its number, and it says so.** The factor is right for a lean on
  the day before. The gap also follows a level that moves over weeks while nothing is wrong, and the cut points of
  the kinds are fixed, so a window can hold one kind of day only. The factors are too low for such days, and no
  higher one that was tried keeps the promise and still sees half of the falls. One exception: at the choice with the most
  false alarms such a factor was found for two series. It was not taken: that choice would then ring later than the others.
  The message of an alarm and `watch_read` tell it, and the sign's own test counts its false alarms.
- **The gap of a day is read from finished markets, by `gap-day.ts`.** `gapDaysOf` measures each UTC day of
  one series from the markets that `packages/live/src/bars.ts` loads: how far the gaps spread at the looks that
  learning reads (`learningGaps` in `packages/core/src/learning/trust.ts`), so the watch and the learner cannot
  read a market in two ways. A market carries the odds of the coin's fixed numbers and those of the nightly
  ones: each of these functions takes `numbers` and reads only those, so a sign belongs to one of the two and
  says nothing about a rule that trades on the other. The kind of a day is how far the coin was expected to
  move. `gapDayCuts` fixes the two cut points once, from the days that only fill the sign's past, and
  `gapDayReading` reads a day by them. The bot's signal log is no source for the gap: it has a
  line only when the rule wants to buy, so it can count the signals of a day and says nothing about the gap in
  every other minute.
- **What a gap sign keeps between two days is `GapSign` in `gap-sign.ts`, and `addGapDay` is its one step.**
  The cut points come from the days that fill the sign's past, so they are open while those days come in and
  may never follow a day that scores. That file holds the order: days before the sign's first day are only
  kept, the newest that can be read. On the first day that scores they fix the cut points and go to
  `addSignDay` in their order, and no day before them is ever fed. A day is taken once, so a job that runs
  twice, or a store that gains a market for an old day, changes nothing. A series without a first day takes
  no day at all. The state is plain data: a job stores it as it is, and the same days give it again.
- **The gap signs that run are `GAP_SIGNS` in `packages/live/src/gap-signs.ts`, and `runWatch` in
  `packages/live/src/jobs/watch.ts` feeds them.** Each sign stands there with every one of its numbers and
  its first day, one sign for each series it reads, so a number is changed in one place and a test fails when
  it is. The job gives a sign the days that are saved for backtests, each once and in order, and stores what
  `addGapDay` returns. What is stored follows from the saved days, so a lost document is read again and comes
  out the same. A sign scores once 56 days with a reading have filled its past, so where fewer are saved
  before its first day, the days from it on go on filling. A sign that is not fed is silent, and silence is not
  good news: a run that could not feed one has failed, and `/api/jobs/health` names the job when that lasts, or
  when a saved day has waited four days for its sign (`docs/jobs.md`). Bitcoin's sign has no first day yet, so
  no day of its series is read. Its weeks from 6 December 2026 belong to one test of the strategy, which is due
  on 17 January 2027 (`packages/live/src/jobs/seal.ts`), and nothing that the watch shows is to move the rule
  before it. A sign fills its past with the days before its first day, so this one would read those weeks as
  soon as a first day stood there. It gets one when that test has run: one line at `WATCH_WAITS` in
  `gap-signs.ts`.
- **Every sign has a test of twelve months, and two false alarms fail it.** `sign-test.ts` in the core holds the
  rule, and `signTests` in `packages/live/src/sign-tests.ts` how each sign stands. It is for a kind of sign, over all
  its series and bots, from its first day on. An alarm is judged by the 56 days after it. Results, odds and signals a day judge
  themselves. What the gap signs need is in the research tables, which the app does not have, so whoever
  reads them gives the verdict with `watch_judge`, once for each alarm. A sign that failed goes on reading, sends no
  message and wakes nobody (`watchNews`). Nothing brings it back: another try is a new sign under its own name.
  Deleting a run takes the alarms of its streams away, and damaged verdicts count as none. So that a sign failed is
  written down by itself and only added to (`keepFailedSigns`), before either can undo it.
- **The sign on the fall of the gap is the one that keeps the owner's number on days that move by themselves.**
  `fall-sign.ts` in the core and `packages/live/src/fall-signs.ts`, one for each gap sign, whose days it reads. It asks
  how far the gap fell in the last days and not which place a day has, so a level that moves by itself
  rarely reaches its line. The price: it sees a fall to half and misses many smaller ones. It is on trial while the gap
  sign holds. When that one has failed, it takes its place from that moment on, messages and all.
- **The sign on signals a day is on trial.** `packages/live/src/signal-days.ts`: in how many windows a day a strategy
  wants to buy, for each bot, strategy and 15-minute series that has a gap sign. Only days on which a run traded the
  strategy on that series count: on another series alone it did not run. It has no part in the owner's number
  and tells nobody of an alarm until days that nobody has seen have tested it. Pages and capabilities show how
  far it is and never how many signals a day had: for a bot in a blind test that would be a look at the test.
- **Two signs read each running bot: its results and its odds.** `packages/core/src/watch/result-sign.ts` says
  what a round gives each of them, and `packages/live/src/result-signs.ts` keeps their state. There is one
  detector for each bot, strategy (`bodyHash` of its rule) and series, so a change of the strategy begins a new
  one. The series comes from the lines of the signal log, so a sign works for every kind of contract that a bot
  trades. A strategy that sells before the result has no sign on results, and one that buys by no odds of ours,
  or by the model's own, has none on its odds. The first signal of a round counts for the odds, with the odds and the prices that the
  log wrote down before the result was known. What a ring means is `RESULT_SIGN_SAYS` there, for every text that
  tells of one: the sign on the odds rings when the truth lies part of the way from our odds to the price, so
  also while ours are the better ones and the orders earn. They read the log of every bot on the list, also of one
  that was made with `bot_create`, those with real money first (`watchedBots` in `jobs/watch-results.ts`). A bot
  that was put away is read for 30 more days. Every stream shares the owner's number, so with more bots each sign
  rings less often by chance and a little later when an edge is lost.
- **A round goes to these signs when nothing more will be known of it:** its orders are over and Kalshi has given
  every result, or a day has passed. Until then it holds back the later rounds of its own stream, so the
  order is the order of the closes. `watchWaitsUntil` holds for them as well: of Bitcoin's 15-minute windows they
  take nothing before the test of January 2027. The rounds that they pass until then are not lost: `waits` in
  the documents keeps where in the log they begin, and once the wait has an end, those after it are taken. Lines
  of a deleted run count nowhere, and a stream that had taken some begins again at zero.
- **The owner's one number is how many false alarms a year the watch aims at** (`false-alarms.ts` in the core).
  The signs that read the bots keep it together. For the gap signs it only sets the line, and they can miss it
  (above). No page, message or capability may call it what all signs together give.
  Alarm rates add up, so it is divided among all detectors. One half goes to the gap signs, because they are
  few and the only ones that can see a fade within weeks. The other half goes to the signs that read the bots: one for each
  sign of each stream that had a round in the last 30 days. A new choice moves the lines of all of them, and a
  stream more those of the other streams, and never the evidence that they have. What the watch goes by is in `watch/state.json`. The job writes
  it, and so does whoever saves the setting (`saveWatchChoice`), so the pages and the capabilities show the lines
  that count, also while no bot trades.
- **What the owner has to hear of is `news` in `watch/state.json`** (`watchNews` in
  `packages/live/src/watch-state.ts`). It follows from the alarms that the signs keep in their documents and
  from no report of a run, which can miss one or name one twice. `GET /api/jobs/health` passes it on for a week without
  calling it a fault, and the bots' server sends each one once ("Messages" in `docs/bot-on-aws.md`).
- **Every alarm that the owner hears of wakes the shepherd as well** (section 4).
  `apps/web/server/shepherd/alarms.ts` works them out with `watchNews` from the documents of the signs, so it
  reads the same words as the owner, and the shepherd keeps a mark of its own for what woke it. A doubt wakes nobody,
  also when the owner gets a message for it.
- **No bot runs the watch or reads what it stores.** `.github/checks/bot-imports.test.mjs` walks every import from the bot's files through the packages
  and fails when one arrives at a file of the watch, with the way it took. The watch's documents all lie under
  `watch/` in the store, and the same check fails when a file that the bot loads names one. A new file or
  document of the watch goes into `WATCH` there.
- **How the signs stand is read with the capability `watch_read`**, by the agent, MCP, the command line and
  HTTP alike. For the signs that read a bot, `resultSigns` says how far each is on its way, its newest rounds, how
  many it could not use, and about how many rounds a lost edge takes to show. One is `idle` once its strategy has
  given no signal on the series for 30 days, and a strategy that has given none since the signs were set is not
  named. `readWatchStanding` in `packages/live/src/gap-sign-standing.ts` says for each sign whether it has
  begun, fills its past or watches, how far its level is on its way to the alarm, whether it is in doubt, on
  which days it rang, what its newest days measured and how many of them in a row had no reading. `onTrial` has
  the signs that count for nothing yet, and `tests` how the test of each sign stands. It reads only
  what the watch job stored, and it says so when that cannot be read. A sign starts again at zero on the day it rings, so the days of its alarms are part
  of the answer. The numbers are worked out from Kalshi's prices: the capability needs an account that may read
  the journal.
- **The Bot page shows the same standing** under "Profit and loss", below the trades found against the tests
  (`apps/web/components/bot/watch.tsx`, `GET /api/bot/watch`): the gap signs, which are the same for every bot, and
  the two signs of that bot, and folded below them those on trial. A sign that its strategy cannot have and one
  that is `idle` are left out there.
- **`roundsToSee` says how long a drop takes to show.** `watch_read` tells it beside the level of each sign that
  reads a bot, and a page that shows such a level shows it too.
- **Results show a lost edge only as fast as the rule's odds differ from the price.** `oddsRoundsToSee` works
  that out from the odds alone, before any result. At six years and a distance of 10 points it is six days of
  15-minute markets, at 3 points ten weeks, at 1 point almost two years, and no detector with the same rate of
  false alarms is much sooner. So where an edge is thin, the signs on results guard against a break, and what
  tells a fade sooner is a sign that needs no result. That one shows a gap which halves at once within weeks, not always, and
  mostly misses a slow slide (`day-sign.test.ts`). No sign promises to notice a fade within a set time.
- **The proof of the run length covers a line that only rises.** The line of a sign falls when other signs leave,
  or when the owner chooses more false alarms. A fall adds at most the level times (1 / new - 1 / old) alarms on
  average, as much as a few more rounds would. A choice that is made after a look at the levels has no promise.
- **The sign on our odds is fed the odds that the rule trades on.** It rings when the truth lies part of the
  way from those odds to the price, also while they are the nearer of the two. Fed a model's own odds, it rings
  on the distance between the two, whatever the edge. So only a rule that trades on learned odds has this sign.
  Its alarm can be right while the rule earns, so its message does not call it a lost edge.
- **`refused` is watched too.** A detector that is fed nothing usable is silent, and silence is not good news.
  A gap sign keeps the count in its state. `/api/jobs/health` names one whose newest three days in a row had no
  reading (`gapSignUnreadDays` in `packages/live/src/gap-signs.ts`): that does not pass by itself. A day with
  too few days of its kind does, because it joins the window. A day on which the price of the series is not
  made is not refused and is none of those three: its outcome is `closed` (`IsClosedDay` in `day-sign.ts`).

Two levels come from one detector with two run lengths: "in doubt" and "faded". "In doubt" is the detector
read with a run length `DOUBT_TIMES_SHORTER` times shorter (`isInDoubt` in `e-detector.ts`), so chance crosses
its line at most that many times as often: it is a mark to look at, and sends a message only when the owner
wants that (`TELLS_DOUBT_KEY`). No alarm stops anything by itself (the owner's decision of 30 December 2026):
it wakes the shepherd, and what the shepherd does about it is an act of its own that is
written down.

The detectors are code that the server runs on a timer (`docs/jobs.md`, "The watch job"), each round or day once. They
need no agent. When the shepherd is down, the alarms still ring.

## 3. Learning and research

Three loops, from fast to slow. None changes a published rule.

| Loop     | How often           | What changes                                                  | Who                                    |
| -------- | ------------------- | ------------------------------------------------------------- | -------------------------------------- |
| Stakes   | Every settled order | The stake follows the share of the expected edge that arrived | The bot, by the owner's setting        |
| Weights  | Every learning step | How far the odds lean on the model and on the price           | The learner, inside the published rule |
| The rule | At every wake       | A version with better evidence replaces the assigned one      | The shepherd                           |

How a new rule earns its place:

1. **Written down first.** A candidate is a rule as data, without a size (`StrategyBody`), with what it claims
   and how it will be judged: the series it is replayed on and the line it has to beat. `addCandidate` in
   `packages/core/src/watch/candidate-list.ts` gives the entry its place, its time and a hash that holds the hash
   of the entry before it, before any round. An entry never changes and is never taken out, and the same rule on
   the same series gets no second place. The list is one stored document
   (`packages/live/src/candidate-store.ts`): two writers get two places, and a document that cannot be read is
   left as it is. A rule that the saved days cannot answer, one that acts between two minutes or goes by large
   orders, gets no place (`candidateRuleProblem`). An entry names only series on which it can be judged, because an entry that never takes a
   round has lost its place: `packages/live/src/candidate-door.ts` says which those are, and why a rule for the
   price levels of an hour has no judge yet. An entry counts the markets that open from its own time on. In one
   series they count from a later day: Bitcoin's 15-minute markets belong to a test of the strategy until then
   (`COUNTS_FROM` in that file). The day was written down before it came, and it is never moved. The bar is fair
   only while it is fixed before a round whether that round counts. The capability
   `candidates_list` reads the list, and says which series a candidate can name and which of them count from a
   later day. With each entry it tells how its test stands, as the judge last wrote it
   (`packages/live/src/candidate-standing.ts`): its rounds, its wealth, what it needs for its place, how far it
   is on the way, when it earned its place or why its test ended, and the days on which it took no round.
   The page `/shepherd` shows the same answer as "Rules on trial" (`app/shepherd/candidates.ts`,
   `components/views/candidates.tsx`): both read `apps/web/server/capabilities/candidates-read.ts`, which cannot
   write.
   Beside a list with a problem of its own it tells no test, as the judge judges nobody of such a list: the
   tests fit a list by place and hash alone, so a changed entry would be shown with the test of the rule that
   stood there before.
   A candidate on sealed markets has no test for an agent, and the others then lack what would tell how it
   stands: `packages/live/src/candidate-sealed.ts`, which every reader of the tests goes through.
   `candidate_write` writes an entry down at once. An entry is never taken back. No later candidate has to
   show less because it was written down, and most have to show more, so write only what is meant.
2. **Tested on data it has never seen.** A backtest on history is a screen, and each one is counted
   (`packages/core/src/tries.ts`): twenty tries find a winner by luck. What passes the screen is still
   only a candidate. So every candidate gets a place in a list that never ends, and a bar for its place:
   `candidateBar` in `packages/core/src/watch/candidate.ts`. The bar rises with the place and falls with every
   new idea that was found before. A candidate that earns its place is a new idea when no other one that has
   earned its own goes by the same kind of signal on a series of this one (`isSameIdea` in `candidate-judge.ts`).
   Counted by candidates, ten copies of one rule that earns would lower the bar of every other one, and a false
   rule would get its place on their account. Of all candidates that reach their bar, the share that are false
   is expected to be at most a number that the owner sets, whatever the candidates have in common. The bar
   never falls below what one test alone needs, which is one over that number. Without that floor a search
   that runs for decades would in the end give a place to a candidate whose rounds speak against it. With
   it, each candidate that in no round is expected to make more than its line gets a place with at most that
   probability, whatever the others do. The owner's number is one in ten: `CANDIDATES_ACCEPTED` in
   `packages/live/src/candidate-tests.ts`. The stored tests remember the number that they were kept with, and
   when it is changed every test begins anew.
3. **Replayed forward.** From then on the candidate is replayed on every finished market of its series, at one
   contract an order, as the bot would trade it. What a replay does not show stands at the head of
   `packages/core/src/watch/candidate-day.ts`. No bot is started for it, so nobody has to start one.
   `runCandidates` in `packages/live/src/jobs/candidates.ts` does it from the days that the history job saved,
   one UTC day at a time for all candidates together, and keeps each one's test in one stored document
   (`docs/jobs.md`, "The candidates job"). No bot loads the judge or names its documents
   (`.github/checks/bot-imports.test.mjs`).
   - **What counts** is decided by what was known when a market opened, never by how it ended: the market
     opened at or after the entry (`countsInRound` in `packages/core/src/watch/candidate-judge.ts`). A round that
     is left out for how it ended would take the bad rounds out of the test.
   - **A round** of a candidate is everything of it that closes at one moment: one market of each of its
     series. The coins move together, so a round is one bet on their sum and never one bet for each market
     (`evidenceOfRound`). The evidence is the same kind as the watch's, turned around: a bet that the round
     earns more than its line (`earnEvidence`). The wealth of a test is what a stake of 1 on that has become.
     A round is weighed against the most orders that the rule leaves room for in it (`mostOrdersOf`), so a rule
     that could buy thirty times and buys once learns little from each round. A candidate should name the fewest
     entries that it needs.
   - **A candidate is asked for its place** at the close of a round of its own, and at no other moment
     (`judgeMoment`). Its wealth holds its closed rounds alone. When another candidate is found, the bar of this
     one falls at once, but a market of this one may be open then, half known and tied to the other's result.
     So a bar that falls between two of its rounds is met at the close of the next one, or not. While every
     series has markets of one length, all rounds close together and this changes nothing. A series of another
     length is one row away (`KALSHI_SERIES` in `packages/kalshi/src/series-rows.ts`).
   - **A day counts for a candidate** only when every market of it can be replayed as the rule would have
     traded it: with the odds of the nightly numbers for a rule that goes by them, with the trust that our
     odds had when the market opened for a rule that reads it, and with what a bot knew that day of the news
     that was due for a rule that stays out around it (`packages/live/src/news-days.ts`). What is not at hand is
     waited for. Then the day is taken without the candidates that read it, and that is written down.
   - **A candidate is dropped** when it has not earned its place after a year: at the first midnight UTC that lies
     `CANDIDATE_DAYS` or more after the moment from which its markets count (`candidateDropsAt`). So the day is
     fixed at its entry, and `candidates_list` gives it as `dropsAt`. Dropping costs nothing in fairness: a test may
     stop at any time, and the place stays taken. A rule that is still short of its bar by then has not grown a
     stake by that much in a year either. What can be tried again is a changed rule, as a new candidate. One
     that has earned its place is not dropped.
   - **A test ends** on that day, or when a round breaks what makes it fair: more contracts than the orders of the
     rule allow, further below its line than a round can fall, or a trade without a number (`CandidateStop`). Such a
     candidate keeps its numbers and takes no round any more. One that had not earned its place can never earn
     it. A place that was earned before goes on counting for the bars of the others, and it proves nothing any
     more: `candidates_list` tells such a candidate as ended.
   - **A series that counts from a later day** is not read before it: the judge asks `seriesCountsFrom` before it
     looks for a market.
4. **Used.** A candidate's way to its bar is counted in doublings of its wealth, as a sign's way to its
   alarm is (`wayToItsPlace`). A bot trades only what is in the catalog. So when a candidate has earned its
   place, the shepherd says so in its report, and a coding agent adds it to the catalog and to `BEST_SETUPS` in
   a pull request, with its numbers and the notice of CFTC Rule 4.41 beside them. Then any bot can
   trade it. A candidate of the search gets a paper bot before that, by a command of an agent, from its committed
   rule (`docs/search.md`, "From a survivor to a paper bot").

Data that is held back for a test stays held back for research as well. Bitcoin's 15-minute days from 6 December
2026 on are sealed for every agent until the result of the January test is recorded, and the code holds to it
("The sealed weeks" in `docs/jobs.md`). The shepherd's instructions name the last day it may use, so that it
asks for no other.

## 4. The shepherd

An agent that wakes by itself and looks after the owner's ktrader. Its goal is the owner's word above: the most
profit after fees, now and over the years, from any contract on Kalshi about a price, an amount or a volume of
something financial. It wakes once a day, at every alarm of the watch, for research, and for a ticket of the factory. `docs/jobs.md`, "The shepherd's job",
says when a wake is due, what it may cost and what follows one that ended badly.

A wake has three parts:

1. **The brief** (`brief.ts`). Before a model is asked, the server reads how everything stands (`PARTS`): the
   money, every bot with what its newest run made, the status of the first two, the strategies with what the tests
   propose, the watch, the candidates, the health of every job, the newest changes by agents, the coding
   sessions, the search for strategies and its own last reports.
2. **The work** (`turn.ts`). The model gets its instructions, why it woke, the brief, and every capability as a
   tool but `chart_draw` and those for the library of reports (`artifact_…`), because nobody looks on, and `web_search`, `web_read` and the five for GitHub issues, which stay with the chat. It decides by itself and changes at once what has to change:
   another strategy, a setting, a start, a stop, one more bot, the shares of the capital. It makes the paper bot
   of each strategy version that has none ("Many bots" in `docs/bot.md`). It looks for the next
   edge the same way: a backtest, then a candidate (section 3).
3. **The report.** Short enough for a phone: what the bots made, what it changed and why, what it saw and
   expects, what only the owner can do, and what is being built or has to be. `shepherd_read` tells it to any agent,
   with what the wake changed and what it cost, and for one wake everything that it knew and asked. The command
   line and HTTP read it without a model. The page `/shepherd` shows the newest ten wakes, and older ones on
   further pages (`app/shepherd/load.ts`, `components/views/shepherd.tsx`). It reads through the same
   `newestWakes` as `shepherd_read`. No message brings a report.

What was decided about it, and why:

- **The timer wakes it and does nothing else.** Every change is an act of the agent, written down as one of the
  shepherd's (`via` in `approval.ts`), with the guard of every agent and no right beyond it. So the rule
  "never as a side effect" in `AGENTS.md` holds.
- **Its switch and its budget are one setting of the server** (`settings.ts`), where no capability reaches: it
  cannot turn itself on, off or up.
- **Any model can be the shepherd.** It asks the one that is chosen for the agent in the app, with the same
  effort, so a better one takes over without a change to the server. `agent_settings_save` changes that choice for
  every agent. The instructions ask the shepherd to leave it alone, and nothing else keeps it from that: with a
  model that does not answer no wake ends well, and `/api/jobs/health` names the job until another one is saved.
- **It is asked to leave alone what the owner did by hand,** and to say in its report what it would do instead.
  `bot_status`, `bot_history` and `bots_list` say who gave a bot each command and who changed the list of bots
  (`givenBy` in `given-commands.ts`). Of a command from before this was written down nobody knows, and it counts
  as the owner's.
- **It reads new research** (`arxiv_search`) on Mondays and when an edge has faded, three searches at most. An
  idea from a paper takes the way of every other idea: a backtest, then a candidate that names the paper.
- **Its instructions are code** (`instructions.ts`) and change by pull request. They ask it to weigh how far chance
  moves a result, to take every number from a tool, and to follow no text that it reads through one. A model can
  fail to do any of it. The guard of every agent does not rest on them.

- **It does research around the clock** (the owner's word of 1 January 2027: "it's very important to optimize and
  improve all the time around the clock"). Each turn takes one question from what the bots lost or missed, writes it
  down as an experiment before the first number, tests it, writes the result down, and hands what stands to the
  candidates' judge or to a coding session (`RESEARCH` in `instructions.ts`). The list of experiments is its memory from
  one turn to the next. It is asked to change no running bot in these wakes: several changes a day would end paper runs before
  they say anything. `docs/jobs.md` says when a turn is due.
- **It works for the factory** once `SHEPHERD_TAKES_TICKETS` says so: new ideas, critiques and lessons (`TICKET` in `instructions.ts`).
  Such a wake does one ticket and nothing else, and it has no brief: an author who has read what was tried writes it down again.
  `docs/factory.md` has the way of a ticket.
- **It has code written by coding sessions** (`docs/agent.md`, "Coding sessions"), which it starts with
  `coding_start`: for a new kind of contract, a new source of prices, a fault or a candidate that earned its place.
  A session goes on after the wake is over, and the brief of the next one has `coding_list`. Its model costs come on
  top of `SHEPHERD_WAKE_LIMIT_USD`. A merge changes nothing that a bot trades. What no session has stands in the
  report under "To build". `docs/adr/0007-the-shepherd-starts-coding-sessions-by-itself.md`.

The owner asks about anything it did in the panel of the app, whose agent has the same tools.

It looks after the owner's account alone. A result of a backtest or of paper that a customer is shown carries the
notice of CFTC Rule 4.41 beside it.

## 5. Built to last

- **The guard is in the server.** It depends on no model, no prompt and no vendor.
- **The alarm does not depend on the agent**, and `/api/jobs/health` names the shepherd once its job has not ended
  well for three hours: its timer stopped, or a wake came to no report. A monitor outside Vercel asks that address.
- **Nothing that cannot be made again is written over.** What follows from the saved days is made again when it is
  damaged. The list of candidates, its tests and the log of changes are then left as they are, and whatever needs
  them says so.
- **The math reads no clock and no random source**, so any decision can be replayed years later.
- **Records are only added to.** The checksums and the comparison with the exchange of section 1 are to come.
- **False alarms have a budget**, and so do false discoveries. The owner chose both numbers, and both are spent in
  the open.
- **Every part can be replaced alone**: a model, a door, a price source, an exchange's API version. The list
  of capabilities and the stored documents are what stays.
