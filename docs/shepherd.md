# The shepherd

ktrader has to keep earning when an edge fades, for as long as anybody runs it. Three things make that
possible, and this document is the design that each of them is built against:

1. **The watch.** Code that notices a change with a known rate of false alarms.
2. **One list of capabilities.** Everything that can be read, set or asked in ktrader, with the same name on
   every door: the web app, an API, an MCP server and a command line.
3. **The shepherd.** An agent that reads the watch, looks for the cause, researches the next edge and answers
   an account's questions. It uses the same doors as any other agent and has no rights of its own.

`docs/architecture.md` describes what runs today. Where this document differs, that part is not built yet.

| Part                                                      | Lives in                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| The rule for who may use a capability                     | `packages/core/src/platform/capability.ts`                                            |
| The alarm math, and the bar for a new rule                | `packages/core/src/watch/`                                                            |
| The list of capabilities, its runner, and the doors       | `docs/agent.md`                                                                       |
| Mandates that a person gives, and the trail               | no code yet                                                                           |
| The list of candidate rules, its judge and what they tell | `packages/live/src/candidate-store.ts`, `jobs/candidates.ts`, `candidate-standing.ts` |
| The signs that read a running bot                         | `packages/live/src/result-signs.ts`, `jobs/watch-results.ts`                          |
| The shepherd                                              | no code yet                                                                           |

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

Later the same day the owner loosened two of those guards: "remove the restrictions placed on agents related to
starting and stopping runs upgrading strategies and setting trade run settings". And the owner added one: "we
shouldn't let anyone manipulate the data collected for a run", only a whole run on paper may be deleted, and "it
requires the user to delete the whole run data".

How this document reads those words, the later ones first:

| The owner's words                         | What is built against them                                                                                                                                              |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "everything you can configure in the app" | The app itself sets things through the list of capabilities, so nothing in it can lack one                                                                              |
| "starting and stopping runs"              | An agent starts, stops and restarts a bot and moves it to another version, with real money and on paper                                                                 |
| "upgrading strategies"                    | An agent chooses what a bot trades, with real money and on paper                                                                                                        |
| "setting trade run settings"              | An agent sets the money, the size and the limits of a bot                                                                                                               |
| "give itself permission"                  | Only a signed-in person gives, widens or ends a permission. No agent does, for itself or for another                                                                    |
| "withdraw"                                | No capability moves money out. A customer's Kalshi key that could is refused: `docs/platform.md`, D2                                                                    |
| "manipulate the records of the profits"   | Records are only added to, the database refuses a change, and booked money is compared with Kalshi's own account. An agent can only ask for a change of effect `record` |
| "delete the whole run data"               | A person deletes a whole run on paper. The database refuses to delete a part of one, or a run on an exchange (`packages/db/src/deleted-runs.ts`). An agent can only ask |

What stays with a person is `PERSON_ONLY` in `capability.ts`. Only a decision of the owner changes it.

The locks bind agents and take nothing from a signed-in person. So the rule "The owner's choices" in
`AGENTS.md`, which removes a lock that protects the owner from the owner's own choices, leaves them standing.
Only the owner loosens one.

## 1. Capabilities

A capability is one thing that can be done: `bot_status`, `bot_set_limits`, `backtest_run`.
`Capability` in `capability.ts` is its declaration, and `callProblem` there is the only rule for who may use
it. No other code decides that, and no prompt does: an agent that ignores its instructions gets the same
refusal as one that follows them.

### Callers

| Caller   | Who                                                                                                                                                         | What decides                                             |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `person` | Somebody signed in to the web app, in a browser                                                                                                             | The sign-in, and `isAllowed` for what the account bought |
| `agent`  | Every key and every token: an API key, the token of the command line, the token an MCP client got when a person signed in for it, the shepherd's credential | `callProblem`: the locks first, then the mandates        |

So nothing that a program holds can open a lock.

### Effects

Each capability has exactly one effect. A command that can do two is two capabilities, or it takes the one
further down.

| Effect       | What it does                                                             | A person | An agent                                       |
| ------------ | ------------------------------------------------------------------------ | -------- | ---------------------------------------------- |
| `ask`        | Asks: what may I do, may I have a mandate, will you decide this proposal | yes      | yes, without a mandate                         |
| `read`       | Shows something of the account                                           | yes      | inside a mandate                               |
| `study`      | Research that touches no bot: a backtest, a saved rule, a candidate      | yes      | inside a mandate                               |
| `setting`    | Changes how a bot trades or how the account is set up                    | yes      | inside a mandate, each number inside its range |
| `strategy`   | Chooses what a bot trades                                                | yes      | inside a mandate                               |
| `power`      | Starts, stops, arms, restarts, or moves a bot to another version         | yes      | inside a mandate                               |
| `permission` | Changes what somebody may do: a mandate, a key, a member, access, a gate | yes      | never                                          |
| `money`      | Moves money out of an account or between accounts                        | yes      | never                                          |
| `record`     | Changes or removes what was recorded                                     | yes      | never                                          |

### Mandates

Until a person can give one, every program that the owner connected has the same one: it may read, run
backtests, and change the bots and the settings (`apps/web/server/capabilities/may-call.ts`). For a locked effect
it may ask, and the owner decides each.

A `Mandate` is what a signed-in person lets one agent do for one account: capabilities and bots by their ids,
a range for each number, a purpose, and an end or none. There is no pattern and no "all", so a mandate never
grows by itself when a capability is added. `mandateProblem` refuses one that names a locked capability.
`callProblem` checks the locks before it reads any mandate, so a mandate that
reached storage some other way opens nothing. One mandate has to cover a whole call: two do not add up.

A range is in the unit of its measure. A setting that is a share of the account keeps its meaning while the
account grows. A range in contracts or dollars does not, so a door offers the share where a setting has one.

### What a door does

A door turns its own form of a request into a `CapabilityCall` and the result into its own form of an answer.
It adds no rule. In this order:

1. Find the caller from the session or the credential. The account comes from there, never from the request.
2. Find the capability by its id and check the input against its schema.
3. Read what is stored: the bot with whether it trades real money, the measures as they are now, the mandates.
4. `callProblem`. A refusal is written to the trail and returned as it is.
5. `isAllowed`, and for a customer the launch gates: an agent never gets more than its account has.
6. Carry it out against the revision that step 3 read. If somebody changed it since, start again at step 3.
7. Write the trail: caller, capability, mandate, values before and after, outcome.

| Door         | Form                                                                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app      | Its Route Handlers call the runner with a `person`. A control without a capability fails a check                                                                           |
| API          | One address for each capability, JSON in and out, a bearer key. The description of the API is made from the list                                                           |
| MCP server   | One tool for each capability on the list. A tool with a locked effect writes a request and carries nothing out (`docs/agent.md`). The hints of a tool come from the effect |
| Command line | One command for each capability, made from the list. Signing in gives it a token, which is an agent                                                                        |

Each capability names the doors it is offered on and has a schema, a test and a line of help for each. A
check lists what is missing, so the four doors cannot drift apart.

### The trail

Every call and every refusal is one entry, added and never changed: who called, as a person or an agent, with
which mandate, what the values were before and after. Each entry holds the checksum of the one before it, and
the checksum of the newest is written, at fixed times, to a place that the server cannot rewrite. A missing or
changed entry then shows. Fills, results and statements follow the same rule, and booked money is compared
with what Kalshi's own account says: the exchange is the source of truth for money, and a difference is an alarm.

## 2. The watch

`packages/core/src/watch/e-detector.ts` explains the guarantee and its proof. In short: the watch turns each
round into fair evidence, multiplies it up, and rings when the level reaches the run length. A false alarm
comes at most once in a run length of rounds on average, whatever the distribution of the stream. The owner
sets how rare a false alarm has to be. Nobody sets a threshold in cents, counts or seconds.

| Sign                 | Stream, one value a round or a day                                                   | Evidence                          | What it shows, and how soon                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------ | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Results              | What a contract made after fees, minus its line                                      | `shortfallEvidence`               | The edge is gone. Slow: the result of a contract is far larger than its edge                                                                                                           |
| The price afterwards | The price some minutes after an order, minus what was paid                           | `shortfallEvidence`               | The market no longer moves our way. Much less noise, so much sooner. Silent for an edge that the market only pays at the close                                                         |
| Our odds             | The odds the rule trades on and the market's price at each decision, with the result | `oddsEvidence`                    | The rule's odds say more than the results hold: the truth lies part of the way toward the price. On every market, traded or not. As slow as the two odds are close (`oddsRoundsToSee`) |
| Chances              | Signals a day, and the gap between our odds and the price                            | `addSignDay`                      | The market has closed the gap. No result is needed, so days                                                                                                                            |
| Orders               | Cost above the price seen, the share that fills, the age of the price at decision    | `rankAmong`, then `shiftEvidence` | The way we trade got worse                                                                                                                                                             |
| Inputs               | Gaps and delays of each price source and of Kalshi's stream                          | `rankAmong`, then `shiftEvidence` | What the model reads has changed                                                                                                                                                       |

Rules that every use of the watch keeps:

- **A round is everything that got its result at the same moment.** Orders of one window, and markets of two
  coins that close together, go through `roundEvidence` with a fixed number of places.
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
- **The gap of a day is read from finished markets, by `gap-day.ts`.** `gapDaysOf` measures each UTC day of
  one series from the markets that `packages/live/src/bars.ts` loads: how far the gaps spread at the looks that
  learning reads (`learningGaps` in `packages/core/src/learning/trust.ts`), so the watch and the learner cannot
  read a market in two ways. A market carries the odds of the coin's fixed numbers and those of the nightly
  ones: each of these functions takes `numbers` and reads only those, so a sign belongs to one of the two and
  says nothing about a rule that trades on the other. The kind of a day is how far the coin was expected to
  move. `gapDayCuts` fixes the two cut points once, from the days that only fill the sign's past, and
  `gapSignDays` gives the days that `addSignDay` takes. The bot's signal log is no source for the gap: it has a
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
  before it. The sign's first day is the day after that test has run: one line at `WATCH_WAITS` in `gap-signs.ts`,
  which also opens the series for candidate rules (section 3).
- **Two signs read each running bot: its results and its odds.** `packages/core/src/watch/result-sign.ts` says
  what a round gives each of them, and `packages/live/src/result-signs.ts` keeps their state. There is one
  detector for each bot, strategy (`bodyHash` of its rule) and series, so a change of the strategy begins a new
  one. The series comes from the lines of the signal log, so a sign works for every kind of contract that a bot
  trades. A strategy that sells before the result has no sign on results, and one that buys by no odds of ours
  has none on its odds. The first signal of a round counts for the odds, with the odds and the prices that the
  log wrote down before the result was known. What a ring means is `RESULT_SIGN_SAYS` there, for every text that
  tells of one: the sign on the odds rings when the truth lies part of the way from our odds to the price, so
  also while ours are the better ones and the orders earn.
- **A round goes to these signs when nothing more will be known of it:** its orders are over and Kalshi has given
  every result, or a day has passed. Until then it holds back the later rounds of its own stream, so the
  order is the order of the closes. `watchWaitsUntil` holds for them as well: of Bitcoin's 15-minute windows they
  take nothing before the test of January 2027. The rounds that they pass until then are not lost: `waits` in
  the documents keeps where in the log they begin, and once the wait has an end, those after it are taken. Lines
  of a deleted run count nowhere, and a stream that had taken some begins again at zero.
- **The owner's one number is how many false alarms a year the watch may give** (`false-alarms.ts` in the core).
  Alarm rates add up, so it is divided among all detectors: one for each gap sign, and one for each sign of
  each stream that had a round in the last 30 days. A stream more or a new choice moves the lines of all the
  others, and never the evidence that they have. What the watch goes by is in `watch/state.json`. The job writes
  it, and so does whoever saves the setting (`saveWatchChoice`), so the pages and the capabilities show the lines
  that count, also while no bot trades.
- **What the owner has to hear of is `news` in `watch/state.json`** (`watchNews` in
  `packages/live/src/watch-state.ts`). It follows from the alarms that the signs keep in their documents and
  from no report of a run, which can miss one or name one twice. `GET /api/jobs/health` passes it on for a week without
  calling it a fault, and the bots' server sends each one once ("Messages" in `docs/bot-on-aws.md`).
- **No bot runs the watch or reads what it stores.** The watch tells, and what follows an alarm is the owner's
  setting. `.github/checks/bot-imports.test.mjs` walks every import from the bot's files through the packages
  and fails when one arrives at a file of the watch, with the way it took. The watch's documents all lie under
  `watch/` in the store, and the same check fails when a file that the bot loads names one. A new file or
  document of the watch goes into `WATCH` there.
- **How the signs stand is read with the capability `watch_read`**, by the agent, MCP, the command line and
  HTTP alike. For the signs that read a bot, `resultSigns` says how far each is on its way, its newest rounds, how
  many it could not use, and about how many rounds a lost edge takes to show. One is `idle` once its strategy has
  given no signal on the series for 30 days, and a strategy that has given none since the signs were set is not
  named. `readWatchStanding` in `packages/live/src/gap-sign-standing.ts` says for each sign whether it has
  begun, fills its past or watches, how far its level is on its way to the alarm, whether it is in doubt, on
  which days it rang, what its newest days measured and how many of them in a row had no reading. It reads only
  what the watch job stored, and it says so when that cannot be read. A sign starts again at zero on the day it rings, so the days of its alarms are part
  of the answer. The numbers are worked out from Kalshi's prices: the capability needs an account that may read
  the journal.
- **`roundsToSee` says how long a drop takes to show.** A page that shows a level shows that number beside it.
- **Results show a lost edge only as fast as the rule's odds differ from the price.** `oddsRoundsToSee` works
  that out from the odds alone, before any result. At six years and a distance of 10 points it is six days of
  15-minute markets, at 3 points ten weeks, at 1 point almost two years, and no detector with the same rate of
  false alarms is much sooner. So where an edge is thin, the signs on results guard against a break, and what
  tells a fade in time is a sign that needs no result.
- **The sign on our odds is fed the odds that the rule trades on.** It rings when the truth lies part of the
  way from those odds to the price, also while they are the nearer of the two. Fed a model's own odds for a
  rule that trades on learned ones, it rings on the distance between the two, whatever the edge.
- **`refused` is watched too.** A detector that is fed nothing usable is silent, and silence is not good news.
  A gap sign keeps the count in its state. `/api/jobs/health` names one whose newest three days in a row had no
  reading (`gapSignUnreadDays` in `packages/live/src/gap-signs.ts`): that does not pass by itself. A day with
  too few days of its kind does, because it joins the window.

Two levels come from one detector with two run lengths: "in doubt" and "faded". "In doubt" is the detector
read with a run length `DOUBT_TIMES_SHORTER` times shorter (`isInDoubt` in `e-detector.ts`), so chance crosses
its line at most that many times as often: it is a mark to look at, and sends a message only when the owner
wants that (`TELLS_DOUBT_KEY`). What follows either one is a
setting of the owner, as every limit is (ADR 0002): by default the watch tells, and it stops nothing. The owner
can set that a strategy opens nothing new once its alarm has rung. That is the owner's standing order, carried
out by the bot, and no act of an agent.

The detectors are code that the server runs after each round. They need no agent. When the shepherd is down,
the alarms still ring.

## 3. Learning and research

Three loops, from fast to slow. Each is a setting or a click of the owner, and none changes a published rule.

| Loop     | How often            | What changes                                                      | Who                                           |
| -------- | -------------------- | ----------------------------------------------------------------- | --------------------------------------------- |
| Stakes   | Every settled order  | The stake follows the share of the expected edge that arrived     | The bot, by the owner's setting               |
| Weights  | Every learning step  | How far the odds lean on the model and on the price               | The learner, inside the published rule        |
| The rule | When the watch rings | A new version at the end of the catalog replaces the assigned one | Research proposes, a signed-in person assigns |

How a new rule earns its place:

1. **Written down first.** A candidate is a rule as data, without a size (`StrategyBody`), with what it claims
   and how it will be judged: the series it is replayed on and the line it has to beat. `addCandidate` in
   `packages/core/src/watch/candidate-list.ts` gives the entry its place, its time and a hash that holds the hash
   of the entry before it, before any round. An entry never changes and is never taken out, and the same rule on
   the same series gets no second place. The list is one stored document
   (`packages/live/src/candidate-store.ts`): two writers get two places, and a document that cannot be read is
   left as it is. A candidate is a rule for up-or-down contracts, on series that are kept
   (`candidateSeriesOf`). The test has to know before a round opens how many orders the round can hold, because
   that says how far it can fall. For the price levels of an hour that depends on how many levels Kalshi lists,
   and nothing reads that number yet, so such a rule is refused. A candidate cannot name a series that the
   watch waits with (`WATCH_WAITS` in `gap-signs.ts`: Bitcoin's 15-minute series, until its test has run).
   Nothing of the watch reads such a series before the end of its wait, so an entry taken earlier would count
   from that day on, and that day is written only after the test: a line outside the entry, written later
   than the entry, would say which finished rounds an entry counts. The bar is fair only while that is fixed
   before the rounds. So every entry says it by its own time, the markets that open from then on, and a rule
   for such a series is written down when the wait has ended. It then gets a later place, and a later place
   never has a lower bar. The capability
   `candidates_list` reads the list, and names the series that wait with the day from which each can be named.
   With each entry it tells how its test stands, as the judge last wrote it
   (`packages/live/src/candidate-standing.ts`): its rounds, its wealth, what it needs for its place, how far it
   is on the way, when it earned its place or why its test ended, and the days on which it took no round.
   Beside a list with a problem of its own it tells no test, as the judge judges nobody of such a list: the
   tests fit a list by place and hash alone, so a changed entry would be shown with the test of the rule that
   stood there before.
   `candidate_write` writes an entry down, and it asks the owner each time like
   every capability that reaches something saved: an entry is never taken back, and no later candidate has
   to show less because of it, and most have to show more.
2. **Tested on data it has never seen.** A backtest on history is a screen, and each one is counted
   (`packages/core/src/tries.ts`): twenty tries find a winner by luck. What passes the screen is still
   only a candidate. So every candidate gets a place in a list that never ends, and a bar for its place:
   `candidateBar` in `packages/core/src/watch/candidate.ts`. The bar rises with the place and falls with every
   candidate that earned its place before. Of all candidates that reach their bar, the share that are false
   is expected to be at most a number that the owner sets, whatever the candidates have in common. The bar
   never falls below what one test alone needs, which is one over that number. Without that floor a search
   that runs for decades would in the end give a place to a candidate whose rounds speak against it. With
   it, each candidate that in truth makes no more than its line gets a place with at most that probability,
   whatever the others do. `CANDIDATES_ACCEPTED` in `packages/live/src/candidate-tests.ts` stands in for the
   owner's number, which no setting holds, and the stored tests remember the number that they were kept with.
3. **Replayed forward.** From its entry on, the candidate is replayed on every finished market of its series,
   at one contract an order, as the bot would trade it. No bot is started for it, so nobody has to start one.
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
   - **A candidate is asked for its place** at the close of a round of its own, and at no other moment
     (`judgeMoment`). Its wealth holds its closed rounds alone. When another candidate is found, the bar of this
     one falls at once, but a market of this one may be open then, half known and tied to the other's result.
     So a bar that falls between two of its rounds is met at the close of the next one, or not. While every
     series has markets of one length, all rounds close together and this changes nothing. A series of another
     length is one row away (`UPDOWN_SERIES` in `packages/kalshi/src/coin-rows.ts`).
   - **A day counts for a candidate** only when every market of it can be replayed as the rule would have
     traded it: with the odds of the nightly numbers for a rule that goes by them, and with the trust that our
     odds had when the market opened for a rule that reads it. What is not at hand is waited for. Then the day
     is taken without the candidates that read it, and that is written down.
   - **A test ends** when a round breaks what makes it fair: more contracts than the orders of the rule allow,
     further below its line than a round can fall, or a trade without a number (`CandidateStop`). Such a
     candidate keeps its numbers and takes no round any more. One that had not earned its place can never earn
     it. A place that was earned before stays, and `candidates_list` shows both.
   - **The wait of the watch** holds here too: the judge asks `watchWaitsUntil` first and reads no market of a
     series from before the end of its wait, as the job of the gap signs does.
4. **Proposed.** A candidate's way to its bar is counted in doublings of its wealth, as a sign's way to its
   alarm is (`wayToItsPlace`). When its wealth reaches its bar, the shepherd proposes it with its numbers, and
   the notice of CFTC Rule 4.41 beside them. A signed-in person assigns it, or does not.

Data that is held back for a test stays held back for research as well. The owner's rule names the test and
the date.

## 4. The shepherd

The shepherd is an `agent` caller with a credential of its own and the mandates that the account's person
gave it. Its instructions are a file in this repository and change by pull request. Any model can be the
shepherd, and a better one replaces it without a change to the server, because the guard is `callProblem`.

What it does when it wakes, by a timer or by an alarm:

1. **Read.** The levels of the watch, the heartbeat of every part, the comparison with Kalshi's account.
2. **Find the cause.** Which sign rang first: the inputs, the orders, the chances, the odds or the results.
3. **Act inside its mandate.** A setting inside its range, when the owner allowed that. Otherwise it tells.
4. **Research.** New papers and changes of the exchanges, a candidate with its entry, a backtest, a replay.
5. **Propose.** What only a person may do, with the evidence: a strategy for a bot with real money, a start,
   a stop, a wider mandate.
6. **Report.** What it saw, did and proposes, to the trail.

An account's people reach it from the web app, and from their own agents through the MCP server and the
command line. A report is made of capabilities with the effect `read`. The shepherd never works out a number
about money: it quotes what `packages/core` worked out, with the range around it, and a result of a backtest
or of paper carries the notice of CFTC Rule 4.41.

## 5. Built to last

- **The guard is in the server.** No safety property depends on a model, a prompt or a vendor.
- **The alarm does not depend on the agent**, and a plain timer watches the shepherd's own heartbeat.
- **Every stored document has a version, and every old version keeps its reader.**
- **The math reads no clock and no random source**, so any decision can be replayed years later.
- **Records are only added to**, with checksums that reach outside the server, and money is checked against
  the exchange.
- **False alarms have a budget**, and so do false discoveries. Both are settings, both are spent in the open.
- **Every part can be replaced alone**: a model, a door, a price source, an exchange's API version. The list
  of capabilities and the stored documents are what stays.
