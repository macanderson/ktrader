/**
 * The bot's state document as the trader works on it.
 *
 * `BotSaved` in `@ktrader/db` says what every state document holds. What this
 * file adds is optional there: a reader that does not know it leaves it alone,
 * and a document without it, written by an older bot, still loads.
 */
import type {
  EquityPoint,
  Fill,
  LimitChange,
  Micros,
  Order,
  Qty,
  RiskLimits,
} from "@ktrader/core"
import { isSubaccount } from "@ktrader/core"
import type { EndedPaperRun } from "@ktrader/core/go-live/ended-paper-runs"
import { readEndedPaperRuns } from "@ktrader/core/go-live/ended-paper-runs"
import type { PaperRecord } from "@ktrader/core/go-live/paper-record"
import { NEW_RUN_SIZES } from "@ktrader/core/money"
import type { SizeChoices } from "@ktrader/core/money"
import { readSpeed } from "@ktrader/core/records/speed"
import type { SpeedCounts } from "@ktrader/core/records/speed"
import { readCounts } from "@ktrader/core/records/turn-counts"
import type { TurnCounts } from "@ktrader/core/records/turn-counts"
import { openPositions, totalPnl } from "@ktrader/core/risk/account"
import { readLossBase } from "@ktrader/core/risk/loss-base"
import type { LossBase } from "@ktrader/core/risk/loss-base"
import type { BotHistory, BotSaved, SavedRun } from "@ktrader/db"
import { CRYPTO_SHARD } from "@ktrader/kalshi/portfolio"

import type { Shares } from "./books"
import type { CashBooks, LeftCash } from "./cash-lists"
import type { VenueSwitches } from "./config"
import { gainsOf, isOrderOf, partsOf } from "./legs"
import type { LegGains, Parts } from "./legs"
import { edgeBooksOf } from "./edge"
import type { EdgeBooks } from "./edge"

export type RunRow = BotHistory["run"]

/**
 * How the bot goes on after a run that ended over something it could not know.
 * It reads the exchange again until the books and the exchange agree, and then
 * starts the next run by itself.
 */
export interface Comeback {
  /** How often it has read the exchange again so far. */
  tries: number
  /** When it does so next. */
  nextTs: number
}

/** A run as this bot starts it. */
export interface TradedRun extends SavedRun {
  /** The limits it started with: a share of the account as the sum that it stood for then. Changes that the owner makes later do not change them. */
  limits?: RiskLimits
  /** The owner's limits and shares as they were last written down. A change of them is a change of limits. A share that stands for another sum because the account moved is none. */
  limitsKey?: string
  /** Those changes, oldest first. */
  limitChanges?: LimitChange[]
  /** What is in the account and is not this run's: what it has booked since the run started for orders of other runs, profit after fees, and fees. The fees of earlier runs too, when the run went on with their books. */
  elsewhere?: { pnl: Micros; fees: Micros }
  /** How its stakes become orders, written by the owner's start. Left out by a bot from before there was a choice, so `sizesOf` then says what it did. */
  sizes?: SizeChoices
  /** `behaviourChecksum` of the rule at the start. It notices more than `checksum` does. */
  behaviour?: string
  /** `armedTs` of the owner's start that it goes by: the last one that came while it was on. */
  armedTs?: number
  /** The same at its end: that start begins no other run. See `isNewStart`. */
  usedArmedTs?: number
  /** `tenthsChecksum` of the rule at the start. Only for a rule that `needsTenths`, and never from a bot before that name. */
  tenths?: string
  /** True when it only ended because the owner chose something else to trade. Then the next run needs no new start. */
  isReplaced?: boolean
  /** What each strategy of a run that trades several has made so far, after fees. By the strategy's id. */
  gains?: LegGains
  /** Set when it ended over something the bot could not know, and not over money or by the owner's word. Then the next run needs no new start either, only books that agree with the exchange. */
  comeback?: Comeback
  /** For a run that the bot started by itself after such an end: how often it had read the exchange by then. When it ends the same way soon after, the count goes on from there, so the waits keep growing. */
  cameBackAfter?: number
}

/** An earlier run that the history has not heard the last of. */
export interface PastRun {
  row: RunRow
  /** True once the history has this row. Then it is kept for late news about its orders. */
  isSaved: boolean
  /** What each of its strategies made, for a run that traded several. */
  gains?: LegGains
}

/** A row that waits for the history, with the run it belongs to. */
type OfRun<T> = T & { runId: string }

/** The signal log held a line that this bot did not write, so a new log has to begin. */
export interface SignalBreak {
  ts: number
  /** One sentence. */
  why: string
}

export interface Books extends Omit<BotSaved, "run" | "unsaved"> {
  run: TradedRun | null
  unsaved: { orders: OfRun<Order>[]; fills: OfRun<Fill>[] }
  pastRuns: PastRun[]
  /** Points of the profit curve that wait for the history. */
  equity: OfRun<EquityPoint>[]
  /** Set until the lines of the old signal log are put aside. */
  signalBreak: SignalBreak | null
  /** `openedTs` of the money settings that the paper account was opened with. 0 for the account there was before the owner could ask for one. */
  paperOpenedTs: number
  /** What the paper run has shown so far. Null while the paper account is not one of a run. */
  paperRecord: PaperRecord | null
  endedPaperRuns: readonly EndedPaperRun[]
  /** What each run has traded on the markets that have no result yet. */
  shares: Shares
  /**
   * By market: what a person holds there by hand, so the account's position less
   * what the shares add up to. Below zero for the other side, and zero once a
   * person holds nothing there any more. With it the shares still fit the account
   * after a restart. Without it they would be thrown away, and the bot would take
   * a person's contracts for its own and sell them.
   */
  byHand: Readonly<Record<string, Qty>>
  /** What the losses are measured against once money was paid in or taken out. Null while the account alone says it. */
  lossBase: LossBase | null
  /** The same for each strategy of a run that trades several: `legs.ts`. */
  parts: Parts
  /** By our own order id: the line of its signal in the log. Kept as long as the order, because a fill can come late. */
  signalOf: Record<string, number>
  /** The ids of the order groups that this bot made at the exchange. It never touches another one. */
  groups: string[]
  /** Which of Kalshi's exchanges these books are about: `MarketSpec.shard` of the markets that the bot trades. Read it with `shardOf`. Left out until the bot went to another one than `CRYPTO_SHARD`. */
  shard?: number
  /** The cash that the bot brings to that exchange from the others: `cash-moves.ts`. Left out until there is something to note, and always on paper. */
  cashMoves?: CashBooks
  /** Which account at Kalshi these books are about, once one was picked (`BotControl.subaccount`). Read it with `kalshiAccountOf`. */
  subaccount?: number
  /** True from the moment that the books go to another account or exchange until the first balance there: `account.cash` is still what lay in the place before. Left out otherwise. */
  awaitsCash?: true
  /** What the rule expected of the bot's trades and what they made: `edge.ts`. */
  edge: EdgeBooks
  /** How many turns were taken and what came of them. Null before the first one. */
  counts: TurnCounts | null
  /** How late the numbers of its turns were. Null before the first measure. */
  speed: SpeedCounts | null
}

/** The one of Kalshi's exchanges that these books are about. Without a meaning on paper. */
export const shardOf = ({ shard }: Pick<Books, "shard">): number =>
  shard ?? CRYPTO_SHARD

/** The account at Kalshi that these books are about: the one that was picked, or else the one that the server names. Without a meaning on paper. */
export const kalshiAccountOf = (
  { subaccount }: Pick<Books, "subaccount">,
  { tradeSubaccount = 0 }: Pick<VenueSwitches, "tradeSubaccount">
): number => subaccount ?? tradeSubaccount

/** Which of these runs an order id belongs to. An order that sells what a stopped run held has an x after the run's id. */
export const runIdOf = (
  clientId: string,
  runIds: readonly string[]
): string | null => runIds.find((id) => isOrderOf(id, clientId)) ?? null

type Unread = Record<
  | "pastRuns"
  | "equity"
  | "signalBreak"
  | "paperOpenedTs"
  | "paperRecord"
  | "endedPaperRuns"
  | "shares"
  | "byHand"
  | "lossBase"
  | "parts"
  | "signalOf"
  | "groups"
  | "shard"
  | "cashMoves"
  | "subaccount"
  | "awaitsCash"
  | "edge"
  | "counts"
  | "speed",
  unknown
>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isPastRun = (value: unknown): value is PastRun =>
  isRecord(value) &&
  typeof value.isSaved === "boolean" &&
  isRecord(value.row) &&
  typeof value.row.id === "string" &&
  typeof value.row.startedTs === "number"

const isPoint = (value: unknown): value is OfRun<EquityPoint> =>
  isRecord(value) &&
  typeof value.runId === "string" &&
  typeof value.ts === "number" &&
  typeof value.pnl === "number"

const isSignalBreak = (value: unknown): value is SignalBreak =>
  isRecord(value) &&
  typeof value.ts === "number" &&
  typeof value.why === "string"

const isPaperRecord = (value: unknown): value is PaperRecord =>
  isRecord(value) &&
  ["openedTs", "peak", "fall"].every((key) => Number.isFinite(value[key])) &&
  Array.isArray(value.tallies) &&
  Array.isArray(value.verdicts)

const isText = (value: unknown): value is string => typeof value === "string"

const isShard = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0

const isOpenMove = (value: unknown): value is CashBooks["open"] =>
  isRecord(value) &&
  typeof value.id === "string" &&
  [value.from, value.to].every(isShard) &&
  [value.amount, value.decidedTs].every(Number.isSafeInteger)

const isLeftCash = (value: unknown): value is LeftCash =>
  isRecord(value) &&
  isShard(value.shard) &&
  [value.amount, value.ts].every(Number.isSafeInteger)

/** What the bot noted about moves of cash. A note that cannot be read is left out: Kalshi's list of the transfers says what happened. */
function cashBooksOf(value: unknown): CashBooks | null {
  if (!isRecord(value)) return null
  const { open, seen, left } = value
  return {
    open: isOpenMove(open) ? open : null,
    seen: isText(seen) ? seen : null,
    left: Array.isArray(left) ? left.filter(isLeftCash) : [],
  }
}

const isLimitChange = (value: unknown): value is LimitChange =>
  isRecord(value) && typeof value.ts === "number" && isRecord(value.limits)

const listOf = <T>(value: unknown, is: (one: unknown) => one is T): T[] =>
  Array.isArray(value) ? value.filter(is) : []

const isPosition = (value: unknown): boolean =>
  isRecord(value) &&
  ["qty", "cost", "realized", "fees"].every((key) =>
    Number.isSafeInteger(value[key])
  )

/**
 * The shares as they were saved, and what a person holds by hand, as far as the
 * two together fit the account. An older bot does not keep them, and one that ran
 * in between leaves them behind. What is held on a market where they do not fit
 * counts to the last run, as it did then.
 */
function sharesOf(
  { account, markets, run }: BotSaved,
  { shares: value, byHand: noted }: Pick<Partial<Unread>, "shares" | "byHand">
): Pick<Books, "shares" | "byHand"> {
  const saved = isRecord(value) ? (value as Shares) : {}
  // Zero is kept: the person holds nothing there any more, and the cost in the account is still the exchange's (`ownOfBooked`).
  const theirs = Object.fromEntries(
    Object.entries(isRecord(noted) ? noted : {}).filter(
      (one): one is [string, number] =>
        Number.isSafeInteger(one[1]) &&
        !account.results[one[0]] &&
        markets[one[0]] !== undefined
    )
  )
  const heldOn = (ticker: string): number => account.positions[ticker]?.qty ?? 0
  const fitting = Object.entries(saved).filter(
    ([ticker, runs]) =>
      !account.results[ticker] &&
      // An older bot forgets a market, and its result with it. Nothing would clear a share that adds up to nothing then.
      (heldOn(ticker) !== 0 || markets[ticker] !== undefined) &&
      isRecord(runs) &&
      Object.values(runs).every(isPosition) &&
      Object.values(runs).reduce((sum, { qty }) => sum + qty, 0) +
        (theirs[ticker] ?? 0) ===
        heldOn(ticker)
  )
  const shares = Object.fromEntries(fitting)
  const byHand = Object.fromEntries(
    Object.entries(theirs).filter(
      ([ticker, qty]) => shares[ticker] !== undefined || qty === heldOn(ticker)
    )
  )
  if (run)
    for (const position of openPositions(account))
      if (byHand[position.ticker] === undefined)
        shares[position.ticker] ??= { [run.id]: position }
  return { shares, byHand }
}

/** The signal lines of the orders. An older bot knows only those that it still follows. */
function signalLinesOf(
  { signals }: BotSaved,
  value: unknown
): Record<string, number> {
  const watched = signals.watching.flatMap(({ clientId, seq }) =>
    clientId === null ? [] : [[clientId, seq] as const]
  )
  const saved = Object.entries(isRecord(value) ? value : {}).filter(
    (one): one is [string, number] => Number.isSafeInteger(one[1])
  )
  return Object.fromEntries([...saved, ...watched])
}

/** A mark for the way back that cannot be read counts as a new one: the bot reads the exchange at once. */
function comebackOf(saved: unknown): Comeback {
  const { tries, nextTs } = isRecord(saved) ? saved : {}
  const isRead =
    typeof tries === "number" &&
    Number.isSafeInteger(tries) &&
    tries >= 0 &&
    typeof nextTs === "number" &&
    Number.isFinite(nextTs)
  return isRead ? { tries, nextTs } : { tries: 0, nextTs: 0 }
}

/** The last run as it was saved. What only the trader knows of was not checked yet, and a number that is none would end up in the status. */
function runOf(saved: BotSaved["run"]): TradedRun | null {
  if (saved === null) return null
  const run: TradedRun = { ...saved }
  const { gains, comeback, armedTs, usedArmedTs }: Record<string, unknown> = {
    ...saved,
  }
  if (gains !== undefined) run.gains = gainsOf(gains) ?? {}
  if (comeback !== undefined) run.comeback = comebackOf(comeback)
  if (!Number.isFinite(armedTs)) delete run.armedTs
  if (!Number.isFinite(usedArmedTs)) delete run.usedArmedTs
  return run
}

/**
 * A state document as it was read, with everything the trader needs. A row that
 * an older bot saved names no run; its order's id does. One that belongs to no
 * run in the document cannot be saved anywhere: it is counted in `lost`.
 */
export function booksOf(saved: BotSaved): { books: Books; lost: number } {
  const more = saved as BotSaved & Partial<Unread>
  const pastRuns = listOf(more.pastRuns, isPastRun).map(
    ({ gains: kept, ...past }) => {
      const gains = gainsOf(kept)
      return {
        ...past,
        ...(gains && { gains }),
        // An older bot did not note them.
        row: {
          ...past.row,
          limitChanges: listOf(past.row.limitChanges, isLimitChange),
        },
      }
    }
  )
  const runIds = pastRuns.map(({ row }) => row.id)
  if (saved.run) runIds.unshift(saved.run.id)
  const known = <T extends { clientId: string; runId?: unknown }>(
    rows: readonly T[]
  ): OfRun<T>[] =>
    rows.flatMap((row) => {
      const runId =
        typeof row.runId === "string" && runIds.includes(row.runId)
          ? row.runId
          : runIdOf(row.clientId, runIds)
      return runId === null ? [] : [{ ...row, runId }]
    })
  const { orders, fills } = saved.unsaved
  const unsaved = { orders: known(orders), fills: known(fills) }
  const { shard, subaccount, awaitsCash, cashMoves, ...others } = more
  const moves = cashBooksOf(cashMoves)
  const { shares, byHand } = sharesOf(saved, more)
  return {
    books: {
      ...others,
      ...(isShard(shard) && { shard }),
      ...(moves && { cashMoves: moves }),
      ...(isSubaccount(subaccount) && { subaccount }),
      ...(awaitsCash === true && { awaitsCash }),
      run: runOf(saved.run),
      unsaved,
      pastRuns,
      equity: listOf(more.equity, isPoint).filter(({ runId }) =>
        runIds.includes(runId)
      ),
      signalBreak: isSignalBreak(more.signalBreak) ? more.signalBreak : null,
      paperOpenedTs:
        typeof more.paperOpenedTs === "number" ? more.paperOpenedTs : 0,
      paperRecord: isPaperRecord(more.paperRecord) ? more.paperRecord : null,
      endedPaperRuns: readEndedPaperRuns(more.endedPaperRuns) ?? [],
      shares,
      byHand,
      lossBase: readLossBase(more.lossBase, saved.account),
      parts: partsOf(shares, more.parts),
      signalOf: signalLinesOf(saved, more.signalOf),
      groups: listOf(more.groups, isText),
      edge: edgeBooksOf(more.edge),
      counts: readCounts(more.counts),
      speed: readSpeed(more.speed),
    },
    lost:
      orders.length +
      fills.length -
      unsaved.orders.length -
      unsaved.fills.length,
  }
}

/**
 * How a run sizes its orders. One that an older bot started has nothing written
 * down, and goes on as it did.
 */
export const sizesOf = (run: TradedRun | null): SizeChoices =>
  run === null ? NEW_RUN_SIZES : (run.sizes ?? {})

/**
 * How the run after `last` sizes its orders. The owner's start takes the new way. A
 * run that the bot starts by itself, after one that ended over something it could
 * not know, goes on with the way of the run before: nobody chose another.
 */
export const nextSizes = (
  last: TradedRun | null,
  armedTs: number | null
): SizeChoices =>
  last?.comeback && !isNewStart(last, armedTs ?? 0)
    ? sizesOf(last)
    : NEW_RUN_SIZES

/**
 * Whether the owner's start of `armedTs` came after the end of `run`. The two can be dated
 * by different clocks, or by one that was set back in between. So the dates are compared
 * only when an older version of the bot ended the run: it did not note which start that
 * run had used up.
 */
export const isNewStart = (
  { endedTs, usedArmedTs }: TradedRun,
  armedTs: number
): boolean =>
  usedArmedTs === undefined ? armedTs > (endedTs ?? 0) : armedTs !== usedArmedTs

/** What a run brought by itself, and its fees. Only while no later run has started: then its row is put aside. */
export function gainOfRun(
  saved: Pick<BotSaved, "mode" | "account" | "shelved">,
  run: TradedRun
): { pnl: Micros; fees: Micros } {
  const account = accountOf(saved, run)
  const { elsewhere = { pnl: 0, fees: 0 } } = run
  // The books of a run begin with what the day, or the paper run it goes on with, had brought before it.
  return {
    pnl: totalPnl(account) - run.carried - elsewhere.pnl,
    fees: account.fees - elsewhere.fees,
  }
}

/** The account that a run traded with. A change of mode puts it aside while the run is still the last one. */
export const accountOf = (
  { mode, account, shelved }: Pick<BotSaved, "mode" | "account" | "shelved">,
  run: Pick<SavedRun, "mode">
): BotSaved["account"] =>
  run.mode === mode ? account : (shelved[run.mode] ?? account)

/**
 * The earlier runs that are still of use: not saved yet, with rows that wait,
 * with an order that may still be heard of, or with a result to come. The last run stays until the next one
 * starts: its row is final, and nothing may work it out again from other books.
 */
export const usefulRuns = ({
  run,
  pastRuns,
  unsaved,
  equity,
  ledger,
  shares,
}: Pick<
  Books,
  "run" | "pastRuns" | "unsaved" | "equity" | "ledger" | "shares"
>): PastRun[] => {
  const waiting = new Set([
    ...[...unsaved.orders, ...unsaved.fills, ...equity].map(
      ({ runId }) => runId
    ),
    ...Object.values(shares).flatMap((runs) => Object.keys(runs)),
  ])
  return pastRuns.filter(
    ({ row: { id }, isSaved }) =>
      !isSaved ||
      id === run?.id ||
      waiting.has(id) ||
      Object.keys(ledger).some((clientId) => runIdOf(clientId, [id]) !== null)
  )
}
