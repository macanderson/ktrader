/**
 * The capture ledger of one day: every signal of every strategy, and what became of it.
 * Taken, or missed with exactly one cause (`causes.ts`).
 *
 * All signals are those of the replay (`signals.ts`) and those that the bot wrote down and
 * the replay did not see, because bars show one price a minute. Each counts at one contract,
 * so a cause costs what the signals behind it made, and money and stakes play no part.
 *
 * Versions of one strategy repeat each other: ten of them can want the same contract at the
 * same moment, and it can be bought once. So the totals count one side of one contract at one
 * moment once. It is taken when one of the strategies took it, and otherwise the strategy
 * that came nearest to a trade says why it was missed.
 */
import type { SignalEntry } from "../bot"
import { paidFor } from "../market"
import type { Ending, Side } from "../market"
import { isSaleOrder } from "../orders"
import { delayOf, delaySums } from "../records/order-delay"
import type { DelaySums, OrderDelay } from "../records/order-delay"
import type { LedgerFill, LedgerTrade } from "../records/run-ledger"
import type { KeptTurn } from "../records/turn-counts"
import { bestOffer, onYesScale } from "../rules/side"
import { CONTRACT } from "../units"
import type { Micros } from "../units"
import { causeOfLine, causeOfTurn, MISS_CAUSES } from "./causes"
import type { MissCause, OrderEnd } from "./causes"
import { minuteOf } from "./looks"
import type { KeptLook } from "./looks"
import { capturedMarket, lookOf, profitOf } from "./signals"
import type { CapturedVersion, PossibleSignal } from "./signals"

/** What one run of the bot left of the day. */
export interface CapturedRun {
  /** While it traded. */
  fromTs: number
  toTs: number
  /** Its strategies, each with the series that it traded there. */
  legs: readonly {
    id: string | null
    version: CapturedVersion
    /** True for a series that the leg trades. */
    trades: (series: string) => boolean
  }[]
  /** Its lines of the signal log about contracts of the day: the signals, and how their orders ended. */
  signals: readonly SignalEntry[]
  /** Its trades and fills on those contracts: `runLedger`. */
  trades: readonly LedgerTrade[]
  fills: readonly Pick<
    LedgerFill,
    "clientId" | "ticker" | "price" | "qty" | "fee" | "isSale"
  >[]
  /**
   * What it kept of its turns, and since when. Null for a bot from before it kept them. A
   * signal of a time without them that is not in the log either has `isAssumed`.
   */
  turns: { sinceTs: number; list: readonly KeptTurn[] } | null
  /**
   * For its strategies without turns: what each made of a market in a minute (`looks.ts`). Left
   * out where nobody read them. Before the first look of a strategy nobody knows, so a signal
   * from then has `isAssumed`. `isWhole` is false when the bot lost some, and then so has one
   * that falls into a minute without a look.
   */
  looks?: { list: readonly KeptLook[]; isWhole: boolean }
}

export interface CapturedSignal {
  version: string
  series: string
  ticker: string
  closeTs: number
  ts: number
  side: Side
  /** Null for a signal that was taken. */
  cause: MissCause | null
  /**
   * The bot wrote nothing about it, and nobody can tell more than that its rule saw no signal. Or
   * it wrote several refusals with different causes, and nobody can tell which one held then.
   */
  isAssumed: boolean
  /** What one contract made after fees: the bot's own when it was taken. Zero where nobody sold at the price, and null while nobody knows the result. */
  profit: Micros | null
  /** The milliseconds of each order that bought it, as they left. Where nothing was bought, of the last order, which says why. Without those that the log has no times of. */
  delays: OrderDelay[]
}

export interface CauseSum {
  cause: MissCause
  signals: number
  /** How many of them are `CapturedSignal.isAssumed`. */
  assumed: number
  /** What those signals would have made. Below zero when it was good to miss them. */
  cost: Micros
}

export interface CaptureSums {
  signals: number
  taken: number
  /** All causes, in the order of `MISS_CAUSES`. `taken` and their signals add up to `signals`. */
  missed: CauseSum[]
  /** Signals of the bot on contracts whose result nobody knows yet. They count as zero in every sum of money. */
  unsettled: number
  /** What was taken made. */
  profit: Micros
  /** What all signals made: `profit` and the cost of every cause. */
  possible: Micros
  /** `profit` as a part of `possible`. Null when there was nothing to win. */
  capture: number | null
  /** The cause that cost most. Null when no cause cost anything. */
  largest: MissCause | null
  /** `CapturedSignal.delays` of what was taken, and of what was missed as `too_slow`. */
  delays: { taken: DelaySums; tooSlow: DelaySums }
}

export interface CaptureLedger extends CaptureSums {
  /** By strategy and series, in the order of the catalog, and then those that only the bot has. */
  parts: (CaptureSums & {
    version: string
    series: string
    /** `CaptureInput.isReplayed`. */
    isReplayed: boolean
  })[]
  /** Every signal of every strategy, in the order of the closes. */
  list: CapturedSignal[]
}

export interface CaptureInput {
  versions: readonly CapturedVersion[]
  possible: readonly PossibleSignal[]
  runs: readonly CapturedRun[]
  results: ReadonlyMap<string, Ending>
  seriesOf: (ticker: string) => string
  /**
   * Whether `possible` has all that this strategy wanted on this series. Where it has not, the
   * ledger knows only what the bot wrote down itself, and not what was missed unseen.
   */
  isReplayed: (version: string, series: string) => boolean
}

/** One signal of the bot: all lines of one look at one side of one contract. */
interface OwnSignal {
  version: CapturedVersion
  ticker: string
  closeTs: number
  ts: number
  look: number
  side: Side
  cause: MissCause | null
  profit: Micros | null
  delays: OrderDelay[]
}

/** How near to a trade: taken comes first. */
const nearness = (cause: MissCause | null): number =>
  cause === null ? MISS_CAUSES.length : MISS_CAUSES.indexOf(cause)

const keyOf = (
  { hash, rule }: CapturedVersion,
  one: Pick<PossibleSignal, "ticker" | "look" | "side">
): string =>
  `${hash} ${capturedMarket(rule, one.ticker)} ${one.look} ${one.side}`

/** What one contract of these fills made. */
function madeBy(
  {
    ticker,
    fills,
    trade,
  }: {
    ticker: string
    fills: CapturedRun["fills"]
    trade: LedgerTrade | undefined
  },
  side: Side,
  results: ReadonlyMap<string, Ending>
): Micros | null {
  // Sold before the close: nobody can say which order bought what was sold.
  if (trade?.sold)
    return trade.pnl === null
      ? null
      : Math.round((trade.pnl * CONTRACT) / trade.bought.qty)
  const result = results.get(ticker) ?? trade?.result
  if (result == null) return null
  let [qty, all] = [0, 0]
  for (const fill of fills) {
    qty += fill.qty
    all +=
      (paidFor(side, result) - onYesScale(side, fill.price)) * fill.qty -
      fill.fee
  }
  return qty === 0 ? null : Math.round((all * CONTRACT) / qty)
}

/** What the log of one run says of its signals. */
function ownSignals(
  { legs, signals, trades, fills, turns }: CapturedRun,
  results: ReadonlyMap<string, Ending>
): OwnSignal[] {
  const outcomes = byTurnKey(legs, turns?.list ?? [])
  const found = new Map<string, OwnSignal>()
  const nth = new Map<string, number>()
  const ends = new Map<string, OrderEnd>()
  for (const { line } of signals)
    if (line.kind === "order") ends.set(line.clientId, line)
  for (const { line } of signals) {
    if (line.kind !== "signal") continue
    if (isSaleOrder({ reduceOnly: false, reason: line.reason })) continue
    const leg = legs.find(({ id }) => id === (line.leg ?? null))
    if (!leg) continue
    const { version } = leg
    const { ticker, closeTs, ts, side, order } = line
    const place = `${leg.id ?? ""} ${ticker} ${side}`
    const before = nth.get(place) ?? 0
    nth.set(place, before + 1)
    const look = lookOf(version.rule, closeTs, ts, before)
    const own = order
      ? fills.filter((one) => one.clientId === order.clientId && !one.isSale)
      : []
    const trade = trades.find(
      (one) => one.leg === leg.id && one.ticker === ticker && one.side === side
    )
    const result = results.get(ticker)
    const offer = bestOffer(side, line.quote)
    const end = order ? ends.get(order.clientId) : undefined
    const cause =
      own.length > 0
        ? null
        : causeOfLine(
            line,
            outcomes.get(turnKey(leg.id, version, ticker, look))?.outcome,
            end
          )
    const signal: OwnSignal = {
      ...{ version, ticker, closeTs, ts, look, side, cause },
      delays: end?.times ? [delayOf(end.times)] : [],
      profit:
        cause === null
          ? madeBy({ ticker, fills: own, trade }, side, results)
          : result === undefined
            ? null
            : offer === null
              ? 0
              : profitOf(side, offer, result),
    }
    const key = `${leg.id ?? ""} ${keyOf(version, signal)}`
    const known = found.get(key)
    // The bid of a turn and the order for the rest are one signal. Where neither bought, the last
    // one that left says why: a bid that waits for some seconds is never what the turn was missed by.
    const isLastWord = order !== null && known?.cause !== null
    if (!known || isLastWord || nearness(cause) > nearness(known.cause))
      found.set(key, { ...signal, ts: known?.ts ?? ts })
    else if (cause === null) known.delays.push(...signal.delays)
  }
  return [...found.values()]
}

const turnKey = (
  leg: string | null,
  { rule }: CapturedVersion,
  ticker: string,
  turn: number
): string => `${leg ?? ""} ${capturedMarket(rule, ticker)} ${turn}`

/** What was kept, by `turnKey`. Of a turn that was told twice the last one counts. */
function byTurnKey<T extends KeptTurn>(
  legs: CapturedRun["legs"],
  turns: readonly T[]
): Map<string, T> {
  const versions = new Map(legs.map(({ id, version }) => [id, version]))
  const found = new Map<string, T>()
  for (const one of turns) {
    const version = versions.get(one.leg)
    if (version) found.set(turnKey(one.leg, version, one.ticker, one.turn), one)
  }
  return found
}

/** A run with what it kept of its turns and looks, by `turnKey`, and the minute of the first look of each strategy. */
interface KnownRun extends CapturedRun {
  outcomes: Map<string, KeptTurn>
  seen: Map<string, KeptLook>
  seenSince: Map<string | null, number>
}

function knownRun(run: CapturedRun): KnownRun {
  const { legs, turns, looks } = run
  const seenSince = new Map<string | null, number>()
  for (const { leg, turn } of looks?.list ?? [])
    seenSince.set(leg, Math.min(turn, seenSince.get(leg) ?? Infinity))
  return {
    ...run,
    outcomes: byTurnKey(legs, turns?.list ?? []),
    seen: byTurnKey(legs, looks?.list ?? []),
    seenSince,
  }
}

type Unseen = { cause: MissCause; isAssumed: boolean }

/**
 * The causes of the refusals of one side that held at a look, the newest first. The bot writes a
 * reason down once and forgets all of a market when an order leaves there, whichever strategy or
 * side it is of (`refuse` and `signal` in apps/bot/src/trader.ts). So one from before such an order
 * is over: it would have been written down again.
 */
function refusedFor(
  signals: CapturedRun["signals"],
  { leg, ticker, ts }: KeptLook,
  side: Side
): MissCause[] {
  const lines = signals.flatMap(({ line }) =>
    line.kind === "signal" && line.ticker === ticker && line.ts <= ts
      ? [line]
      : []
  )
  return lines
    .slice(lines.findLastIndex(({ order }) => order !== null) + 1)
    .filter(
      (line) =>
        (line.leg ?? null) === leg &&
        line.side === side &&
        !isSaleOrder({ reduceOnly: false, reason: line.reason })
    )
    .map((line) => causeOfLine(line))
    .reverse()
}

/** `whyUnseen` for a strategy without turns: by its look in the minute of the signal. */
function whyUnseenLook(
  { ts, ticker, side }: PossibleSignal,
  { id, version }: CapturedRun["legs"][number],
  { looks, seen, seenSince, signals }: KnownRun
): Unseen {
  const minute = minuteOf(ts)
  const look = seen.get(turnKey(id, version, ticker, minute))
  if (look === undefined) {
    const isKnown =
      looks?.isWhole === true && minute >= (seenSince.get(id) ?? Infinity)
    return isKnown
      ? { cause: "not_watched", isAssumed: false }
      : { cause: "filtered_out", isAssumed: true }
  }
  // The rule wanted to buy, and the log has nothing of it: a refusal that is written down already, or else the rule paused.
  const refused =
    look.outcome === "bought" ? refusedFor(signals, look, side) : []
  return {
    cause: refused[0] ?? causeOfTurn(look.outcome),
    isAssumed: new Set(refused).size > 1,
  }
}

/** Why the bot wrote no signal down that the replay saw. */
function whyUnseen(signal: PossibleSignal, runs: readonly KnownRun[]): Unseen {
  const { version, series, ticker, ts, look } = signal
  let nearest: Unseen = { cause: "not_watched", isAssumed: false }
  for (const run of runs) {
    const { fromTs, toTs, legs, turns, outcomes } = run
    if (ts < fromTs || ts > toTs) continue
    for (const leg of legs) {
      if (leg.version.hash !== version || !leg.trades(series)) continue
      const byTurn = (): Unseen => {
        const told = outcomes.get(turnKey(leg.id, leg.version, ticker, look))
        if (told) return { cause: causeOfTurn(told.outcome), isAssumed: false }
        return turns !== null && ts >= turns.sinceTs
          ? { cause: "not_watched", isAssumed: false }
          : { cause: "filtered_out", isAssumed: true }
      }
      const found =
        leg.version.rule.every === undefined
          ? whyUnseenLook(signal, leg, run)
          : byTurn()
      if (nearness(found.cause) > nearness(nearest.cause)) nearest = found
    }
  }
  return nearest
}

export function sumsOf(signals: readonly CapturedSignal[]): CaptureSums {
  const missed = MISS_CAUSES.map((cause): CauseSum => {
    const own = signals.filter((one) => one.cause === cause)
    return {
      cause,
      signals: own.length,
      assumed: own.filter(({ isAssumed }) => isAssumed).length,
      cost: madeOf(own),
    }
  })
  const taken = signals.filter(({ cause }) => cause === null)
  const profit = madeOf(taken)
  const possible = madeOf(signals)
  const largest = missed.reduce<CauseSum | null>(
    (most, one) => (one.cost > (most?.cost ?? 0) ? one : most),
    null
  )
  return {
    ...{ signals: signals.length, taken: taken.length, missed },
    unsettled: signals.filter((one) => one.profit === null).length,
    ...{ profit, possible, largest: largest?.cause ?? null },
    capture: possible > 0 ? profit / possible : null,
    delays: {
      taken: delaysOf(taken),
      tooSlow: delaysOf(signals.filter(({ cause }) => cause === "too_slow")),
    },
  }
}

const delaysOf = (signals: readonly CapturedSignal[]): DelaySums =>
  delaySums(signals.flatMap((one) => one.delays))

const madeOf = (signals: readonly CapturedSignal[]): Micros =>
  signals.reduce((sum, { profit }) => sum + (profit ?? 0), 0)

const MINUTE = 60_000

/** One of each: the same side of the same contract in the same minute. */
function onceEach(signals: readonly CapturedSignal[]): CapturedSignal[] {
  const once = new Map<string, CapturedSignal>()
  for (const one of signals) {
    const key = `${one.ticker} ${one.side} ${Math.floor(one.ts / MINUTE)}`
    const known = once.get(key)
    if (!known || nearness(one.cause) > nearness(known.cause))
      once.set(key, one)
  }
  return [...once.values()]
}

/** The same input gives the same ledger: nothing here depends on when it is asked. */
export function captureLedger({
  versions,
  possible,
  runs,
  results,
  seriesOf,
  isReplayed,
}: CaptureInput): CaptureLedger {
  const known = new Map(versions.map((one) => [one.hash, one]))
  const own = new Map<string, OwnSignal>()
  for (const run of runs)
    for (const signal of ownSignals(run, results)) {
      const { version } = signal
      if (!known.has(version.hash)) known.set(version.hash, version)
      const key = keyOf(version, signal)
      const before = own.get(key)
      if (!before || nearness(signal.cause) > nearness(before.cause))
        own.set(key, signal)
    }
  const kept = runs.map(knownRun)

  const list: CapturedSignal[] = []
  for (const signal of possible) {
    const version = known.get(signal.version)
    if (!version) continue
    const { series, ticker, closeTs, ts, side } = signal
    const key = keyOf(version, signal)
    const mine = own.get(key)
    own.delete(key)
    const isTaken = mine?.cause === null
    list.push({
      ...{ version: version.hash, series, closeTs, ts, side },
      ticker: mine?.ticker ?? ticker,
      ...(mine
        ? { cause: mine.cause, isAssumed: false }
        : whyUnseen(signal, kept)),
      profit: isTaken ? mine.profit : (signal.profit ?? 0),
      delays: mine?.delays ?? [],
    })
  }
  for (const {
    version,
    ticker,
    closeTs,
    ts,
    side,
    cause,
    profit,
    delays,
  } of own.values())
    list.push({
      ...{ version: version.hash, series: seriesOf(ticker), ticker, closeTs },
      ...{ ts, side, cause, isAssumed: false, profit, delays },
    })

  const order = new Map([...known.keys()].map((hash, at) => [hash, at]))
  const place = ({ version }: CapturedSignal): number => order.get(version) ?? 0
  const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  list.sort(
    (a, b) =>
      a.closeTs - b.closeTs ||
      a.ts - b.ts ||
      byText(a.ticker, b.ticker) ||
      place(a) - place(b) ||
      byText(a.side, b.side)
  )
  const parts = new Map<string, CapturedSignal[]>()
  for (const one of list) {
    const name = `${one.version} ${one.series}`
    const part = parts.get(name)
    if (part) part.push(one)
    else parts.set(name, [one])
  }
  return {
    ...sumsOf(onceEach(list)),
    parts: [...parts.values()]
      .flatMap((own) => {
        const [first] = own
        return first
          ? [
              {
                first,
                version: first.version,
                series: first.series,
                isReplayed: isReplayed(first.version, first.series),
                ...sumsOf(own),
              },
            ]
          : []
      })
      .sort(
        (a, b) => place(a.first) - place(b.first) || byText(a.series, b.series)
      )
      .map(({ first: _, ...part }) => part),
    list,
  }
}
