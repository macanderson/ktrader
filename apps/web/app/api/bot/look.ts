/**
 * The look at what a bot traded in some days: what `bot_review` answers with. Joins the runs,
 * fills and signals of the bot (`runs-in.ts`) with the tests of its strategies. Only reads,
 * and keeps nothing, so a day can be looked at again while its runs are there.
 */
import type { Rule } from "@ktrader/core"
import { createRandom } from "@ktrader/core/math/random"
import { closesOf, lookAt } from "@ktrader/core/records/bot-look"
import type {
  BotLook,
  LookedRun,
  LookSpan,
} from "@ktrader/core/records/bot-look"
import { pairsOf } from "@ktrader/core/records/bot-pairs"
import type { LookPairs } from "@ktrader/core/records/bot-pairs"
import { pairedOf } from "@ktrader/core/records/paired"
import type { Paired } from "@ktrader/core/records/paired"
import { isDay } from "@ktrader/core/records/period"
import { againstTest } from "@ktrader/core/strategy/against-test"
import type { AgainstTest } from "@ktrader/core/strategy/against-test"
import { can, readTurns } from "@ktrader/db"
import type { Db } from "@ktrader/db"
import { coinOfTicker, seriesOf } from "@ktrader/kalshi/coins"
import { seriesOfPlan } from "@ktrader/core/plan-legs"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { isSealedTicker } from "@ktrader/live/jobs/seal"
import { readVersionTests, testedParts } from "@ktrader/live/version-tests"

import { logError } from "@/server/log"

import { withDatabase } from "../bots/runs"
import { readRunsIn } from "./runs-in"
import type { RunIn } from "./runs-in"
import type { Answer, BotTools } from "./service"
import { no, NOT_ALLOWED, yes } from "./service"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** An order goes out this long before its market closes at most. */
const BEFORE = 2 * HOUR
const WEEK = 7
/** Long enough for a test of two paces that needs a month of windows. */
export const MOST_LOOK_DAYS = 45
/** The throws of luck are the same for the same days, whoever asks. */
const SEED = 101

export interface LookRequest {
  /** Days in UTC, "2026-12-30", both in the look. Without `to` it is the last day that is over, and without `from` the look has a week. */
  from: string | null
  to: string | null
  /** Another bot, to hold the prices of both side by side. */
  against: BotTools | null
}

export interface Look extends BotLook {
  from: string
  to: string
  /** Each run in the span with its trades there against the tests from before it, the newest first. */
  runs: { id: string; fromTs: number; toTs: number; tests: AgainstTest }[]
  /** Series that the bot traded and whose prices after a signal are not told, because a test waits. */
  waiting: string[]
  pairs: LookPairs | null
  /** This bot as the fast one and the other as the slow one, window by window. Null unless one of them traded a rule with a pace of its own, or one that waits for its minute. */
  windows: Paired | null
}

/**
 * Whether the price after a signal may be told to the one who asks. Not that of a sealed market
 * (`jobs/seal.ts`), and not that of a series of no coin: as in the capture ledger
 * (`@ktrader/live/capture/day`), the currencies among them are under a running test.
 */
const opennessFor =
  ({ now, caller }: BotTools) =>
  (ticker: string): boolean =>
    coinOfTicker(ticker) !== null && !isSealedTicker(ticker, now(), caller)

const looked = ({ legs, ...run }: RunIn): LookedRun => ({
  ...run,
  legs: legs.map(({ id, version, trades }) => ({
    ...{ id, trades, hash: version.hash },
  })),
})

const nameOfDay = (ts: number): string =>
  new Date(ts).toISOString().slice(0, 10)
const startOf = (day: string): number => Date.parse(`${day}T00:00:00Z`)

/** The days that are asked for, or why nobody can look at them. */
function spanOf(
  { from, to }: Pick<LookRequest, "from" | "to">,
  now: number
): Answer<LookSpan> {
  const bad = (error: string) => no(400, "bad_request", error)
  for (const day of [from, to])
    if (day !== null && !isDay(day)) return bad(`There is no day ${day}.`)
  const last = to === null ? Math.floor(now / DAY) * DAY - DAY : startOf(to)
  const first = from === null ? last - (WEEK - 1) * DAY : startOf(from)
  if (first > last)
    return bad(
      `The first day, ${nameOfDay(first)}, is after the last day, ${nameOfDay(last)}.`
    )
  if (last - first >= MOST_LOOK_DAYS * DAY)
    return bad(`One look has ${MOST_LOOK_DAYS} days at most. Ask for fewer.`)
  return yes({ fromTs: first, toTs: last + DAY })
}

async function testsOf(
  { store, viewer, caller }: BotTools,
  runs: readonly RunIn[],
  { fromTs, toTs }: LookSpan
): Promise<Look["runs"]> {
  const testOn = await readVersionTests(
    store,
    viewer,
    runs.flatMap(({ run }) => seriesOfPlan(run.plan, DEFAULT_SERIES)),
    caller
  )
  const closeOf = closesOf(runs)
  return runs
    .map((one) => {
      const span = {
        startedTs: Math.max(one.fromTs, fromTs),
        untilTs: Math.min(one.toTs, toTs),
      }
      const trades = one.trades.filter((trade) => {
        const ts = closeOf(trade)
        return ts >= fromTs && ts < toTs
      })
      return {
        id: one.run.id,
        fromTs: span.startedTs,
        toTs: span.untilTs,
        tests: againstTest(
          testedParts(one.run.plan, testOn),
          trades,
          seriesOf,
          span
        ),
      }
    })
    .sort((a, b) => b.fromTs - a.fromTs)
}

/** Whether a rule says itself when it decides: by a pace of its own, or by a wait for the minute. No test on past days shows what that is worth. */
const saysWhen = ({ pace, entry }: Rule): boolean =>
  pace !== undefined || (entry.kind === "edge" && entry.waitsForMinute === true)

const tradesSuch = (runs: readonly RunIn[]): boolean =>
  runs.some(({ legs }) => legs.some(({ version }) => saysWhen(version.rule)))

/** The two bots window by window, for the test of when to decide. The turns are a file an hour, so nobody else waits for them. */
async function windowsOf(
  [tools, own]: [BotTools, RunIn[]],
  [against, other]: [BotTools, RunIn[]],
  { fromTs, toTs }: LookSpan
): Promise<Paired | null> {
  if (!tradesSuch(own) && !tradesSuch(other)) return null
  // Today is not over, and neither is the window that is open now.
  const span = { fromTs, toTs: Math.min(toTs, tools.now()) }
  const turnsOf = ({ store, viewer }: BotTools) =>
    readTurns(store, viewer, span)
  const [mine, theirs] = await Promise.all([turnsOf(tools), turnsOf(against)])
  return pairedOf(
    { runs: own.map(looked), turns: mine },
    { runs: other.map(looked), turns: theirs },
    span
  )
}

export async function readLook(
  tools: BotTools,
  { against, ...asked }: LookRequest
): Promise<Answer<Look>> {
  if (!can(tools.viewer, "practice_bot")) return NOT_ALLOWED
  const days = spanOf(asked, tools.now())
  if (!days.ok) return days
  const span = days.value
  return withDatabase<Look>(tools, async (db) => {
    const readIn = async (of: BotTools, from: Db): Promise<RunIn[]> => {
      const { runs } = await readRunsIn(of, from, {
        // The first order on a result says what the account was worth before it.
        fromTs: span.fromTs - BEFORE,
        toTs: span.toTs,
      })
      // One that had ended before the first day has nothing in the look.
      return runs.filter(({ toTs }) => toTs >= span.fromTs)
    }
    try {
      const own = await readIn(tools, db)
      const other = against && (await readIn(against, db))
      const runs = own.map(looked)
      const isOpen = opennessFor(tools)
      const look = lookAt(runs, span, isOpen, createRandom(SEED))
      const traded = own.flatMap(({ signals }) =>
        signals.flatMap(({ line }) =>
          line.kind === "signal" &&
          line.closeTs >= span.fromTs &&
          line.closeTs < span.toTs
            ? [line.ticker]
            : []
        )
      )
      return yes({
        ...look,
        from: nameOfDay(span.fromTs),
        to: nameOfDay(span.toTs - DAY),
        runs: await testsOf(tools, own, span),
        waiting: [
          ...new Set(traded.filter((one) => !isOpen(one)).map(seriesOf)),
        ].sort(),
        pairs: other && pairsOf(runs, other.map(looked), span, seriesOf),
        windows:
          other && against
            ? await windowsOf([tools, own], [against, other], span)
            : null,
      })
    } catch (error) {
      logError("looking at what a bot traded", error)
      return no(
        503,
        "unreachable",
        "The records of these days cannot be read right now. Try again in a minute."
      )
    }
  })
}
