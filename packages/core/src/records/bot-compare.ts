/**
 * Bots side by side: what one contract made and how far that can be off, growth, deepest fall,
 * and how alike the days of each are with those of the main paper bot.
 *
 * WHOEVER COMPARES MANY BOTS FINDS ONE THAT LOOKS GOOD BY LUCK. So the margin of each grows with
 * the number that is compared (`triesBar`), and a result is called a profit or a loss only once it
 * is further from zero than that. Before, it is too early to tell. The bots that were put away
 * count too: otherwise those that are left look better with every loser that goes.
 *
 * NEVER ADDED UP. Each bot has an account of its own, and many make the same trade.
 *
 * All from statistics that were there: whole New York days (`summarize`), the bar for many tries
 * (`triesBar`), and the correlation with its range that the search uses (`search/together.ts`).
 */
import type { BacktestStats } from "../backtest"
import type { BotSide } from "../bot"
import { MAIN_PAPER_BOT } from "../bots/list"
import { eventOf } from "../capture/growth"
import {
  correlationOf,
  FEWEST_SHARED_DAYS,
  rangeOf,
  type Ranged,
} from "../search/together"
import { summarize, tallyDays } from "../sim/stats"
import {
  COMPARE_DAYS,
  COMPARE_TRADES,
  replayedLedger,
} from "../strategy/compare"
import { triesBar } from "../tries"
import { type Micros, PRICE_ONE } from "../units"
import { ledgerTotals, type LedgerTrade, overTs } from "./run-ledger"

/**
 * What the account was worth before its trades. `start`: when the run began. It is enough on paper, where
 * no money comes or goes during a run. `log`: before each result, by `eventOf`, from the signal log
 * (`worthByResult`), for money that moves. Null when nobody knows.
 */
export type WorthBefore =
  | { kind: "start"; worth: Micros }
  | { kind: "log"; worth: ReadonlyMap<string, Micros | null> }
  | null

/** One run of one bot. */
export interface RunToCompare {
  bot: string
  trades: readonly LedgerTrade[]
  /** How long it has lasted. */
  lastedMs: number
  worth: WorthBefore
}

export type Standing =
  /** No trade is over. */
  | "no_trades"
  /** Too few trades or days, or a result within its margin. */
  | "too_early"
  /** Clear of its margin, above or below zero. */
  | "makes"
  | "loses"

export type Alike =
  /** It is the one that the others are held against. */
  | { kind: "main" }
  /** Too few days on which both traded, or days that do not differ. */
  | { kind: "too_early"; days: number }
  | ({ kind: "known"; days: number } & NonNullable<Ranged>)

export interface ComparedRun {
  bot: string
  /** Trades that are over, and those that wait for a result. */
  settled: number
  open: number
  /** New York days with a trade that is over. */
  days: number
  /**
   * What one contract made after fees, in price units (100 = 1¢), and how far that can be off for
   * the number of bots compared. Null without a trade that is over. The margin is null while the
   * trades are all of one day.
   */
  each: { net: number; margin: number | null } | null
  standing: Standing
  /** What the account grew by in a day, as a part of it: 0.01 is 1%. Null when its worth is not known. */
  growth: number | null
  /** The deepest fall from a top: as a part of the account, null when that is not known, and in money. */
  fall: { share: number | null; money: Micros }
  alike: Alike
}

const DAY = 86_400_000

/**
 * The result seen from the other side of each trade. `summarize` widens the margin of a profit by the
 * losses that have not come yet (`lossesAhead`). A bot that buys at 3¢ and has not won yet needs the
 * same for the wins, or its loss looks certain after a few days. What one side loses the other wins.
 */
const mirrored = (
  trades: ReturnType<typeof replayedLedger>
): BacktestStats => {
  const stats = summarize(
    trades.map((trade) => ({
      ...trade,
      entryPrice: PRICE_ONE - trade.entryPrice,
      pnl: -trade.pnl,
    }))
  )
  return { ...stats, net: -stats.net, t: -stats.t }
}

/** How far the average can be off: by its own days, or by the number of bots, whichever is more. */
function marginOf(stats: BacktestStats, tries: number): number | null {
  const { margin } = triesBar(stats, tries)
  return margin === null
    ? null
    : Math.min(PRICE_ONE, Math.max(margin, stats.margin))
}

/** What the account was multiplied by with each result, the first one first. Null when its worth is not known before one of them. */
function factorsOf(
  trades: readonly LedgerTrade[],
  before: WorthBefore
): number[] | null {
  if (before === null) return null
  const results = new Map<string, { ts: number; pnl: Micros }>()
  for (const trade of trades) {
    if (trade.pnl === null) continue
    const event = eventOf(trade.ticker)
    const known = results.get(event)
    results.set(event, {
      ts: Math.max(known?.ts ?? 0, overTs(trade)),
      pnl: (known?.pnl ?? 0) + trade.pnl,
    })
  }
  const factors: number[] = []
  let made = 0
  for (const [event, { pnl }] of [...results].sort(
    ([, a], [, b]) => a.ts - b.ts
  )) {
    const worth =
      before.kind === "start"
        ? before.worth + made
        : (before.worth.get(event) ?? null)
    if (worth === null || worth <= 0) return null
    factors.push(Math.max(0, 1 + pnl / worth))
    made += pnl
  }
  return factors
}

/** Growth and deepest fall as parts of the account. */
function pathOf(
  factors: readonly number[] | null,
  lastedMs: number
): { growth: number | null; fall: number | null } {
  if (factors === null) return { growth: null, fall: null }
  let [value, top, fall] = [1, 1, 0]
  for (const factor of factors) {
    value *= factor
    top = Math.max(top, value)
    fall = Math.max(fall, 1 - value / top)
  }
  // A run of an hour says nothing about a day, so a day is the least.
  return { growth: value ** (1 / Math.max(1, lastedMs / DAY)) - 1, fall }
}

/** What each day made for each dollar that was paid, so that accounts of any size can be held against each other. */
const daysOf = (run: RunToCompare | undefined): Map<string, number> =>
  new Map(
    tallyDays(replayedLedger(run?.trades ?? [])).flatMap(
      ({ day, pnl, paid }) => (paid > 0 ? [[day, pnl / paid] as const] : [])
    )
  )

function alikeOf(
  own: ReadonlyMap<string, number>,
  main: ReadonlyMap<string, number>
): Alike {
  const shared = [...own].flatMap(([day, made]) => {
    const other = main.get(day)
    return other === undefined ? [] : [[made, other] as const]
  })
  const days = shared.length
  const range =
    days < FEWEST_SHARED_DAYS
      ? null
      : rangeOf(
          correlationOf(
            shared.map(([made]) => made),
            shared.map(([, other]) => other)
          ),
          days
        )
  return range ? { kind: "known", days, ...range } : { kind: "too_early", days }
}

function compared(
  run: RunToCompare,
  tries: number,
  main: ReadonlyMap<string, number>
): ComparedRun {
  const replayed = replayedLedger(run.trades)
  const plain = summarize(replayed)
  const stats = plain.net < 0 ? mirrored(replayed) : plain
  const { stats: counts, open, maxDrawdown } = ledgerTotals(run.trades)
  const { growth, fall } = pathOf(
    factorsOf(run.trades, run.worth),
    run.lastedMs
  )
  const { net, days } = stats
  const isAny = counts.settled > 0
  const margin = isAny ? marginOf(stats, tries) : null
  const isClear =
    margin !== null &&
    counts.settled >= COMPARE_TRADES &&
    days >= COMPARE_DAYS &&
    Math.abs(net) > margin
  return {
    bot: run.bot,
    settled: counts.settled,
    open: open.trades,
    days,
    each: isAny ? { net, margin } : null,
    standing: !isAny
      ? "no_trades"
      : !isClear
        ? "too_early"
        : net > 0
          ? "makes"
          : "loses",
    growth: isAny ? growth : null,
    fall: { share: fall, money: maxDrawdown },
    alike:
      run.bot === MAIN_PAPER_BOT
        ? { kind: "main" }
        : alikeOf(daysOf(run), main),
  }
}

export interface ComparedRuns {
  /** How many bots have a trade that is over. The margins are for that many. */
  tries: number
  /** In the order of `runs`. */
  runs: ComparedRun[]
}

/** @param runs One of every bot, also of those that were put away and of those that are not shown. */
export function compareRuns(runs: readonly RunToCompare[]): ComparedRuns {
  const tries = runs.filter(({ trades }) =>
    trades.some(({ pnl }) => pnl !== null)
  ).length
  const main = daysOf(runs.find(({ bot }) => bot === MAIN_PAPER_BOT))
  return {
    tries,
    runs: runs.map((run) => compared(run, Math.max(1, tries), main)),
  }
}

const CERTAINTY: Record<Standing, number> = {
  makes: 0,
  loses: 1,
  too_early: 2,
  no_trades: 3,
}

/**
 * The order of a table: real money, the main paper bot, then the others, those of which something
 * can be said first. Within each in the order of the list, and never by profit: the top of
 * such a list is whoever was luckiest.
 */
export const inTableOrder = <
  T extends { bot: { id: string; side: BotSide }; standing: Standing },
>(
  rows: readonly T[]
): T[] => {
  const place = ({ bot: { id, side }, standing }: T): number =>
    side === "real" ? -2 : id === MAIN_PAPER_BOT ? -1 : CERTAINTY[standing]
  return rows.toSorted((a, b) => place(a) - place(b))
}
