/**
 * How many live days it takes to see that a first reading was wrong, and how good they have to be (`agreement.ts`), on
 * made-up days. The plan and its results are in the private repository, issue 253.
 *
 * Live days owe nothing to the days that were read, so they are the same for who passed and who did not: all are
 * counted, and not only the few that pass.
 *
 *   npx tsx src/factory/testing/forward-study.ts run <seed> <count> >> run.jsonl
 *   cat pick.jsonl | npx tsx src/factory/testing/forward-study.ts pick
 *   cat confirm.jsonl | npx tsx src/factory/testing/forward-study.ts confirm <days> <bar>
 */
import { readFileSync } from "node:fs"

import type { BacktestTrade, MarketBars } from "@ktrader/core/backtest"
import { plantsFor } from "@ktrader/core/factory/batch"
import { daysWithEdge } from "@ktrader/core/factory/planted-days"
import { runProgram } from "@ktrader/core/factory/program"
import { readingStats } from "@ktrader/core/factory/reading"
import { ruleProgram } from "@ktrader/core/factory/rule-program"
import { createRandom } from "@ktrader/core/math/random"
import { BOT_REACTION } from "@ktrader/core/rule"
import type { Rule } from "@ktrader/core/rule"
import { MIN_TRADES } from "@ktrader/core/sim/stats"
// In a folder `testing` because it reads the helpers of the tests: nothing of the app imports it.
import { fairMarkets } from "@ktrader/core/sim/testing"

const MINUTE = 60_000
const DAY = 86_400_000
const READ = 28
const LOOKS = [28, 35, 42, 49, 56, 63, 70]
const RULES = 3
const STEP = 20
/** 0.01 cents. */
const NOTHING = 1

const KINDS = ["true at 1", "true at 24", "worthless", "stops ahead"] as const
type Kind = (typeof KINDS)[number]
interface Seen {
  kind: Kind
  /** By look: how many errors the live days lie above nothing. Null where too little was bought by then. */
  errors: (number | null)[]
}

const tradesOf = (rule: Rule, trades: readonly MarketBars[]): BacktestTrade[] =>
  runProgram(ruleProgram(rule, BOT_REACTION), {
    ...{ trades, orders: "take", delayMs: BOT_REACTION.delayMs },
    resultWaitMs: MINUTE,
  }).trades

/** What is there at each look. `isStopping`: it knows the bar, and bets no more from its best moment on. */
function looksAt(
  kind: Kind,
  from: number,
  live: readonly BacktestTrade[],
  isStopping = false
): Seen {
  const inOrder = [...live].sort((a, b) => a.exitTs - b.exitTs)
  const errors = LOOKS.map((days) => {
    const own = inOrder.filter(({ entryTs }) => entryTs < from + days * DAY)
    if (own.length < MIN_TRADES) return null
    if (!isStopping) return readingStats(own, days).t
    const at = (end: number): number => readingStats(own.slice(0, end), days).t
    // First every STEP trades, then every one around the best of those.
    const ends = Array.from(
      { length: Math.floor((own.length - MIN_TRADES) / STEP) + 1 },
      (_, n) => MIN_TRADES + n * STEP
    )
    const near = ends.reduce((one, two) => (at(two) > at(one) ? two : one))
    const fine = Array.from({ length: 2 * STEP + 1 }, (_, n) => near - STEP + n)
    return Math.max(
      ...fine
        .filter((end) => end >= MIN_TRADES && end <= own.length)
        .map((end) => at(end))
    )
  })
  return { kind, errors }
}

function* seenIn(seed: number): Generator<Seen> {
  const random = createRandom(seed)
  const next = (): number => Math.floor(random.uniform() * 2 ** 32)
  const count = (READ + Math.max(...LOOKS)) * 96
  const markets = fairMarkets({
    ...{ seed: next(), count, bars: 15, stepMs: MINUTE },
  })
  const cut = (markets[0]?.openTs ?? 0) + READ * DAY
  const known = {
    ...{ reaction: BOT_REACTION, resultWaitMs: MINUTE, from: 0, days: READ },
    ...{ trades: markets.filter(({ openTs }) => openTs < cut), fakes: 20 },
    ...{ plants: RULES, plantSize: 1, canaryBar: Infinity },
  }
  const input = {
    ...{ reaction: BOT_REACTION, locked: false, tried: 1 },
    markets: markets.filter(({ openTs }) => openTs >= cut),
    dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
  }
  for (const tries of [1, 24] as const)
    for (const { rule, edge } of plantsFor(known, tries, next)) {
      const made = daysWithEdge({ ...input, rule }, edge, next())
      const kind = tries === 1 ? "true at 1" : "true at 24"
      yield looksAt(kind, cut, tradesOf(rule, made))
      if (tries !== 1) continue
      const none = daysWithEdge({ ...input, rule }, NOTHING, next())
      const trades = tradesOf(rule, none)
      yield looksAt("worthless", cut, trades)
      yield looksAt("stops ahead", cut, trades, true)
    }
}

const say = (text: string): void => void process.stdout.write(`${text}\n`)

/** The part of each kind that reaches `bar` at this look. Who bought too little has not shown it. */
const agreeing = (all: readonly Seen[], look: number, bar: number): number[] =>
  KINDS.map((kind) => {
    const own = all.filter((one) => one.kind === kind)
    const good = own.filter(({ errors }) => (errors[look] ?? -Infinity) >= bar)
    return good.length / own.length
  })
const shares = (parts: readonly number[]): string =>
  KINDS.map((kind, n) => `${kind} ${(100 * (parts[n] ?? 0)).toFixed(1)}%`).join(
    ", "
  )

const [, , mode, ...args] = process.argv
if (mode === "run") {
  const [from = 0, count = 0] = args.map(Number)
  for (let seed = from; seed < from + count; seed++) {
    for (const one of seenIn(seed)) say(JSON.stringify(one))
  }
} else if (mode === "pick" || mode === "confirm") {
  const all = readFileSync(0, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Seen)
  say(
    KINDS.map(
      (kind) =>
        `${kind}: ${all.filter((one) => one.kind === kind).length.toString()}`
    ).join(", ")
  )
  if (mode === "confirm") {
    const [days = 0, bar = 0] = args.map(Number)
    say(shares(agreeing(all, LOOKS.indexOf(days), bar)))
  } else
    for (const [look, days] of LOOKS.entries()) {
      const bars = Array.from({ length: 50 }, (_, n) => n / 10)
      const fits = bars.filter((bar) => {
        const [one = 0, two = 0, ...none] = agreeing(all, look, bar)
        return Math.min(one, two) >= 0.96 && Math.max(...none) <= 0.04
      })
      const low =
        bars.find((bar) => (agreeing(all, look, bar)[3] ?? 1) <= 0.04) ?? 9
      say(
        `${days.toString()} days: bars that fit ${fits.join(" ") || "none"}. Lowest for who stops ahead ${low.toString()}: ${shares(agreeing(all, look, low))}`
      )
    }
} else throw new Error("Say `run`, `pick` or `confirm`.")
