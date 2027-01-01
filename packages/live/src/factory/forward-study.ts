/**
 * How many live days it takes to see that a first reading was wrong, and how good they have to be (`agreement.ts`), on
 * made-up days. The plan and its results are in the private repository, issue 253.
 *
 *   npx tsx src/factory/forward-study.ts run <seed> <count> >> run.jsonl
 *   cat pick.jsonl | npx tsx src/factory/forward-study.ts pick
 *   cat confirm.jsonl | npx tsx src/factory/forward-study.ts confirm <days> <bar>
 */
import { readFileSync } from "node:fs"

import type { BacktestTrade, MarketBars } from "@ktrader/core/backtest"
import { gapOf } from "@ktrader/core/factory/agreement"
import { plantsFor } from "@ktrader/core/factory/batch"
import { followsIndex } from "@ktrader/core/factory/planted-batch"
import { daysWithEdge } from "@ktrader/core/factory/planted-days"
import { runProgram } from "@ktrader/core/factory/program"
import { readingStats, wordOf } from "@ktrader/core/factory/reading"
import { ruleProgram } from "@ktrader/core/factory/rule-program"
import { createRandom } from "@ktrader/core/math/random"
import { BOT_REACTION } from "@ktrader/core/rule"
import type { Rule } from "@ktrader/core/rule"
import { MIN_TRADES } from "@ktrader/core/sim/stats"
// A study on made-up days. Nothing of the app imports this file.
// eslint-disable-next-line no-restricted-imports
import { fairMarkets } from "@ktrader/core/sim/testing"

const MINUTE = 60_000
const DAY = 86_400_000
const READ = 28
const LOOKS = [14, 21, 28, 35, 42, 49, 56]
const RULES = 3
/** 0.01 cents. */
const NOTHING = 1

type Kind = "true at 1" | "true at 24" | "worthless" | "early lab"
interface Passed {
  kind: Kind
  /** By look. Null where too little was bought by then. */
  gaps: (number | null)[]
  /** The live days alone, over their own error. */
  alone: (number | null)[]
}

const early = (markets: readonly MarketBars[]): MarketBars[] =>
  markets.map((market) => ({
    ...market,
    index: market.index.map((value, bar) => market.index[bar + 1] ?? value),
  }))

const tradesOf = (rule: Rule, trades: readonly MarketBars[]): BacktestTrade[] =>
  runProgram(ruleProgram(rule, BOT_REACTION), {
    ...{ trades, orders: "take", delayMs: BOT_REACTION.delayMs },
    resultWaitMs: MINUTE,
  }).trades

/** Null unless it passes on the days that are read. */
function lookAt(
  kind: Kind,
  tries: number,
  first: number,
  read: readonly BacktestTrade[],
  live: readonly BacktestTrade[]
): Passed | null {
  const { word, stats } = wordOf(read, tries, READ)
  if (word !== "passed") return null
  const looks = LOOKS.map((days) => {
    const until = first + (READ + days) * DAY
    const own = live.filter(({ entryTs }) => entryTs < until)
    return own.length < MIN_TRADES ? null : readingStats(own, days)
  })
  const gaps = looks.map((one) => one && gapOf(stats, one))
  // `readingStats` leaves the error as it is for a loss, and a loss never agrees.
  return { kind, gaps, alone: looks.map((one) => one && one.t) }
}

function* passedOf(seed: number): Generator<Passed> {
  const random = createRandom(seed)
  const next = (): number => Math.floor(random.uniform() * 2 ** 32)
  const count = (READ + Math.max(...LOOKS)) * 96
  const markets = fairMarkets({
    ...{ seed: next(), count, bars: 15, stepMs: MINUTE },
  })
  const first = markets[0]?.openTs ?? 0
  const cut = first + READ * DAY
  const isRead = ({ openTs }: MarketBars): boolean => openTs < cut
  const halves = (all: readonly BacktestTrade[]) =>
    [
      all.filter(({ entryTs }) => entryTs < cut),
      all.filter(({ entryTs }) => entryTs >= cut),
    ] as const
  const known = {
    ...{ reaction: BOT_REACTION, resultWaitMs: MINUTE, from: 0, days: READ },
    ...{ trades: markets.filter(isRead), fakes: 20, plants: RULES },
    ...{ plantSize: 1, canaryBar: Infinity },
  }
  const input = {
    ...{ markets, reaction: BOT_REACTION, locked: false, tried: 1 },
    dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
  }
  // Few worthless ones pass, so they get every seed, and the others every tenth.
  const isWhole = seed % 10 === 0
  for (const tries of isWhole ? ([1, 24] as const) : ([1] as const))
    for (const { rule, edge } of plantsFor(known, tries, next)) {
      if (isWhole) {
        const made = daysWithEdge({ ...input, rule }, edge, next())
        const kind = tries === 1 ? "true at 1" : "true at 24"
        const one = lookAt(kind, tries, first, ...halves(tradesOf(rule, made)))
        if (one) yield one
      }
      if (tries !== 1) continue
      const none = daysWithEdge({ ...input, rule }, NOTHING, next())
      const two = lookAt(
        ...(["worthless", 1, first] as const),
        ...halves(tradesOf(rule, none))
      )
      if (two) yield two
    }
  const [start] = markets
  if (!start || !isWhole) return
  const follows = followsIndex(start)
  const lab = lookAt(
    ...(["early lab", 1, first] as const),
    tradesOf(follows, early(markets.filter(isRead))),
    tradesOf(
      follows,
      markets.filter((one) => !isRead(one))
    )
  )
  if (lab) yield lab
}

const KINDS = ["true at 1", "true at 24", "worthless", "early lab"] as const
const say = (text: string): void => void process.stdout.write(`${text}\n`)

/** The part of each kind whose live days alone reach `bar` at this look. Who bought too little has not shown it. */
function agreeing(all: readonly Passed[], look: number, bar: number) {
  return KINDS.map((kind) => {
    const own = all.filter((one) => one.kind === kind)
    return (
      own.filter(({ alone }) => (alone[look] ?? -Infinity) >= bar).length /
      own.length
    )
  })
}
const shares = (parts: readonly number[]): string =>
  KINDS.map((kind, n) => `${kind} ${(100 * (parts[n] ?? 0)).toFixed(1)}%`).join(
    ", "
  )

const [, , mode, ...args] = process.argv
if (mode === "run") {
  const [from = 0, count = 0] = args.map(Number)
  for (let seed = from; seed < from + count; seed++) {
    for (const one of passedOf(seed)) say(JSON.stringify(one))
  }
} else if (mode === "pick" || mode === "confirm") {
  const all = readFileSync(0, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Passed)
  say(
    KINDS.map(
      (kind) =>
        `${kind}: ${all.filter((one) => one.kind === kind).length.toString()} passed`
    ).join(", ")
  )
  if (mode === "confirm") {
    const [days = 0, bar = 0] = args.map(Number)
    say(shares(agreeing(all, LOOKS.indexOf(days), bar)))
  } else
    for (const [look, days] of LOOKS.entries()) {
      const bars = Array.from({ length: 50 }, (_, n) => n / 10)
      const fits = bars.filter((bar) => {
        const [one = 0, two = 0, none = 1, early = 1] = agreeing(all, look, bar)
        return one >= 0.96 && two >= 0.96 && none <= 0.04 && early <= 0.04
      })
      const low = bars.find((bar) => (agreeing(all, look, bar)[2] ?? 1) <= 0.04)
      say(
        `${days.toString()} days: bars that fit ${fits.join(" ") || "none"}. Lowest for the worthless ${(low ?? 9).toString()}: ${shares(agreeing(all, look, low ?? 9))}`
      )
    }
} else throw new Error("Say `run`, `pick` or `confirm`.")
