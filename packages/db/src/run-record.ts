/**
 * Everything that was recorded of the trades of one run, for `runLedger` of
 * `@ktrader/core/records/run-ledger`: its fills from the database, and what the bot saw
 * when it bought from the signal log.
 */
import type { BotPlan, Price, RunMode, SignalEntry } from "@ktrader/core"
import { botOfRun } from "@ktrader/core/bots/run-id"
import type { Ending } from "@ktrader/core/market"
import { endingAt } from "@ktrader/core/market"
import { isSaleOrder } from "@ktrader/core/orders"
import type { StrikeEdges } from "@ktrader/core/records/position-marks"
import type { LedgerFill } from "@ktrader/core/records/run-ledger"
import { and, desc, eq, inArray } from "drizzle-orm"

import type { DocumentStore } from "./blob"
import type { BotOwner } from "./bot-owner"
import { readSignals, SEGMENT } from "./bot-signals"
import type { Db } from "./client"
import { payoutsOf } from "./payouts"
import { planOfRun } from "./run-rows"
import { botFills, botOrders, botRuns, outcomes } from "./schema"
import type { Viewer } from "./viewer"

export interface RunFills {
  /** The fills of a run, and those that other runs of its bot had on the same markets: the stop of a later run can sell what this one bought. */
  of: (runId: string) => LedgerFill[]
  /** What each run traded that has a fill here. */
  plans: Map<string, BotPlan>
  /** How the markets ended whose result is known. */
  results: Map<string, Ending>
  /** The strikes of the markets that ended with one. A market that is still open has none here: its ticker or Kalshi says it. */
  strikes: Map<string, StrikeEdges>
}

/** More than all bots bring in months. Beyond it the newest fills are read. */
const MOST_FILLS = 50_000

/**
 * What these runs bought and sold, in one question to the database however many they are.
 *
 * @param noted The payouts that are not in the database yet (`notedPayouts`).
 */
export async function listRunFills(
  db: Db,
  { userId }: Viewer,
  runs: readonly { id: string; mode: RunMode }[],
  noted: ReadonlyMap<string, Price> = new Map()
): Promise<RunFills> {
  const plans = new Map<string, BotPlan>()
  const results = new Map<string, Ending>()
  const strikes = new Map<string, StrikeEdges>()
  if (runs.length === 0) return { of: () => [], plans, results, strikes }
  const { runId, clientId, ticker, book, price, qty, fee, ts } = botFills
  const markets = db
    .selectDistinct({ ticker })
    .from(botFills)
    .where(
      and(
        eq(botFills.userId, userId),
        inArray(
          runId,
          runs.map(({ id }) => id)
        )
      )
    )
  const rows = await db
    .select({
      ...{ runId, clientId, ticker, book, price, qty, fee, ts },
      reduceOnly: botOrders.reduceOnly,
      reason: botOrders.reason,
      mode: botRuns.mode,
      plan: botRuns.plan,
      result: outcomes.result,
      kind: outcomes.kind,
      floor: outcomes.floorStrike,
      cap: outcomes.capStrike,
    })
    .from(botFills)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botFills.userId), eq(botRuns.id, runId))
    )
    .leftJoin(
      botOrders,
      and(
        eq(botOrders.userId, botFills.userId),
        eq(botOrders.runId, runId),
        eq(botOrders.clientId, clientId)
      )
    )
    .leftJoin(outcomes, eq(outcomes.ticker, ticker))
    .where(
      and(
        eq(botFills.userId, userId),
        inArray(botRuns.mode, [...new Set(runs.map(({ mode }) => mode))]),
        inArray(ticker, markets)
      )
    )
    .orderBy(desc(ts), desc(botFills.id))
    .limit(MOST_FILLS)
  const open = new Set<string>()
  /** By bot and market. Two bots can trade the same market, each in an account of its own. */
  const held = new Map<string, LedgerFill[]>()
  const placeOf = (run: { id: string; mode: RunMode }, market: string) =>
    `${run.mode} ${botOfRun(run)} ${market}`
  const traded = new Map<string, Set<string>>()
  for (const row of rows) {
    const { mode, plan, result, reduceOnly, reason, kind, ...rest } = row
    const { floor, cap, ...fill } = rest
    if (!plans.has(fill.runId)) plans.set(fill.runId, planOfRun(plan))
    if (floor !== null || cap !== null)
      // An hourly level pays only above it: `specFrom` of packages/kalshi says the same of a market that is open.
      strikes.set(fill.ticker, {
        ...{ floor, cap },
        ...(kind === "above" && { floorInclusive: false }),
      })
    if (result === null) open.add(fill.ticker)
    else results.set(fill.ticker, result)
    const place = placeOf({ id: fill.runId, mode }, fill.ticker)
    const there = held.get(place) ?? []
    // A fill whose order was never saved is a purchase: every sale of the bot is saved first.
    const isSale =
      reduceOnly !== null &&
      reason !== null &&
      isSaleOrder({ reduceOnly, reason })
    there.push({ ...fill, isSale })
    held.set(place, there)
    const places = traded.get(fill.runId) ?? new Set()
    traded.set(fill.runId, places.add(place))
  }
  // Few markets have no result, so only those are looked up.
  const paid = await payoutsOf(db, [...open])
  for (const market of open) {
    const payout = noted.get(market) ?? paid.get(market)
    if (payout !== undefined) results.set(market, endingAt(payout))
  }
  return {
    of: (id) =>
      [...(traded.get(id) ?? [])].flatMap((place) => held.get(place) ?? []),
    plans,
    results,
    strikes,
  }
}

export interface RunSpan {
  id: string
  startedTs: number
  /** Null while it goes on. */
  endedTs: number | null
}

/** The clock of the run and that of its first line can lie this far apart. */
const EARLY_MS = 60_000
/** A price is noted up to five minutes after its signal, and an order ends within seconds. */
const LATE_MS = 10 * 60_000
/** Reads at once 100 files at most. Of a longer run the newest lines are read, and older trades then have no edge. */
export const MOST_RUN_LINES = 100 * SEGMENT

/**
 * The lines of the signal log about one run. The log has the runs of a bot one after the
 * other, so its place is found by the times of a few lines and the rest is not read.
 *
 * @param last The number of the newest line, from the status of the bot (`signals.seq`).
 */
export async function readRunSignals(
  store: DocumentStore,
  owner: BotOwner,
  run: RunSpan,
  last: number
): Promise<SignalEntry[]> {
  if (last < 1) return []
  /** When a file begins. Undefined when its first line is missing or damaged. */
  const beginOf = async (file: number): Promise<number | undefined> => {
    const seq = file * SEGMENT + 1
    const [first] = await readSignals(store, owner, seq, seq)
    return first?.line.ts
  }
  /**
   * The last file that begins before `ts`. A file that cannot be read never leaves lines
   * of the run out. For the start of the run it counts as later. For the end the nearest
   * file before it that can be read decides, so the answer is too far by the files that
   * cannot be read at most.
   */
  const fileAt = async (ts: number, isEnd: boolean): Promise<number> => {
    let [low, high] = [0, Math.floor((last - 1) / SEGMENT)]
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      let probe = middle
      let begins = await beginOf(probe)
      while (isEnd && begins === undefined && probe - 1 > low)
        begins = await beginOf(--probe)
      if (begins === undefined ? isEnd : begins < ts) low = middle
      else high = probe - 1
    }
    return low
  }
  const [begin, end] = await Promise.all([
    fileAt(run.startedTs - EARLY_MS, false),
    run.endedTs === null ? null : fileAt(run.endedTs + LATE_MS, true),
  ])
  const to = end === null ? last : Math.min(last, (end + 1) * SEGMENT)
  const from = Math.max(begin * SEGMENT + 1, to - MOST_RUN_LINES + 1)
  const entries = await readSignals(store, owner, from, to)
  const signals = new Set<number>()
  return entries.filter(({ seq, line }) => {
    if ("runId" in line) {
      if (line.runId !== run.id) return false
      if (line.kind === "signal") signals.add(seq)
      return true
    }
    return signals.has(line.signal)
  })
}
