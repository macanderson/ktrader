/**
 * What the Live tab says about the 15-minute contract that trades right now: the
 * call, the bot's own decisions, what it holds and what waits. It joins three
 * sources that know nothing of each other: the bot's status, its signal log, and
 * the prices that this browser reads by itself, which are Bitcoin's alone.
 *
 * A bot can trade several strategies on several coins. The tab shows one of them at
 * a time, a `LivePart`, and lists what each one did on its contract (`partsNow`).
 *
 * A ladder rule trades an hour in place of a contract. Its window is the last quarter of
 * the hour, and each of its decisions names the strike that it was about.
 */
import type { MarketKind, Order, Position, Rule, Side } from "@ktrader/core"
import { botsPositions, defaultPlan } from "@ktrader/core/bot"
import type { WindowView } from "@ktrader/core/desk"
import { quoteAge } from "@ktrader/core/market"
import { EVERY_SERIES, legsOf } from "@ktrader/core/plan-legs"
import {
  type Decision,
  decisionsOf,
  isOfMarket,
} from "@ktrader/core/records/decisions"
import { ownTradeOf } from "@ktrader/core/records/own-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { type HeldWorth, heldWorth } from "@ktrader/core/risk/worth"
import { isLadder, tradingWindow } from "@ktrader/core/rules/ladder"
import {
  buys,
  nextTurn,
  type TurnReading,
  turnsOf,
} from "@ktrader/core/sim/turn-reading"
import type { Price } from "@ktrader/core/units"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import {
  currentWindow,
  isHourly,
  nextEvents,
  parseMarket,
  pauseOf,
} from "@ktrader/kalshi/tickers"
import type { Pause } from "@ktrader/kalshi/tickers"

import { kindOf, tradeWords } from "../../lib/records"

import type { BotHistory, BotReading } from "./api"
import { isSilent, strategyNow } from "./words"

/** A price older than this may be gone. The bot goes by a limit that its owner sets. */
export const FRESH_MS = 2_000
/** When this browser's own prices have not moved on for so long, they have stopped. */
const STOPPED_MS = 5_000
/** What a position would sell for is an estimate, so it may be a little older. */
const WORTH_MS = 10_000
/** The bot's decision is in its status a few seconds after its turn. */
const DECIDING_MS = 12_000

/** One strategy of the bot on one of its series. */
export interface LivePart {
  /** Names it on the page. */
  key: string
  /** `PlanLeg.id`. Null for a plan of one rule. */
  leg: string | null
  rule: Rule
  series: string
}

/** What a part trades now. */
export interface LiveWindow {
  /** The contract, or for a ladder rule the event of the hour: the rule's `marketKey`. */
  market: string
  openTs: number
  closeTs: number
}

/** What a part decided in the window that is on. */
export interface PartNow {
  part: LivePart
  /** Its newest buy. */
  bought: Decision | null
  /** Its newest decision of any kind. */
  last: Decision | null
}

/** The part of the desk that counts here. */
type Current = Pick<WindowView, "spec" | "quote">

/** What the page can say in one glance. `buy`: the rule buys at the price of this moment. `called`: the bot has bought. */
export type Call =
  | { kind: "buy"; side: Side; price: Price }
  | { kind: "called"; side: Side; decision: Decision }
  | { kind: "none"; isOver: boolean }

export interface Cell {
  turn: number
  minutesLeft: number
  /** `deciding`: its moment has just come. `unknown`: its moment is over and nobody wrote down what was decided. */
  state: Decision["outcome"] | "deciding" | "unknown" | "ahead"
  decision: Decision | null
}

export interface Holding {
  ticker: string
  kind: MarketKind
  position: Position
  worth: HeldWorth
  /** The prices of YES that this browser reads by itself and that `worth` went by. Null when it reads none of this contract, or they are old. */
  quote: { bid: Price | null; ask: Price | null } | null
  closeTs: number | null
  /** The contract has closed and waits for its result. */
  isOver: boolean
  /** The price that Bitcoin has to reach for UP. Null where this page does not know it. */
  target: number | null
  /** How many decimals of a dollar that price has: `MarketSpec.decimals`. Left out it is 2. */
  decimals?: number
}

export interface Waiting {
  order: Order
  kind: MarketKind
  verb: "Buy" | "Sell"
  side: Side
  price: Price
}

export interface LiveView {
  part: LivePart
  /** Every strategy of the bot on every one of its series, in the order of its plan. */
  parts: PartNow[]
  /** The newest buy of each part on the contract that trades now, newest first. */
  calls: Decision[]
  /** Whether this browser reads prices of this contract by itself. */
  readsPrices: boolean
  /** Null while no contract trades: `pause` says why. */
  window: LiveWindow | null
  /** Null while a contract trades, and for a series that nobody here knows. */
  pause: Pause | null
  /** What its sides are called by: `callWord`. */
  kind: MarketKind
  /** The contract that the call, the numbers and the link are about. Of an hour it is the strike that the bot bought, or else the one that it looked at last. Null before its first look there. */
  contract: string | null
  /** The rule that the live call goes by. */
  rule: Rule
  call: Call
  /** What the rule makes of the prices right now. Null without prices of this contract. */
  live: TurnReading | null
  /** What the bot itself saw at its last turn on this contract. */
  told: TurnReading | null
  /** The prices are too old to act on. */
  isOld: boolean
  /** Whether a bot is at work that will decide on this contract. */
  isDeciding: boolean
  /** The newest decision on this contract. */
  last: Decision | null
  /** The newest one that bought. */
  bought: Decision | null
  /** When the bot decides next. Null when it does not any more. */
  nextTs: number | null
  cells: Cell[]
  /** An older bot tells only what it buys. */
  tellsTurns: boolean
  /** The run under way goes by another rule than the live call, so the two can differ. */
  isOtherRule: boolean
  holdings: Holding[]
  waiting: Waiting[]
  /** What the owner paid for the side that the bot bought last. */
  own: OwnTrade | null
  target: number | null
  /** How many decimals of a dollar the target has: `MarketSpec.decimals`. Left out it is 2. */
  decimals?: number
}

function holdingOf(
  position: Position,
  current: Current | null,
  now: number,
  clock: number | null
): Holding | null {
  const { ticker } = position
  const here = current?.spec.ticker === ticker ? current : null
  const quote = here?.quote ?? null
  const isPriced =
    here !== null &&
    quote !== null &&
    quoteAge(quote, clock ?? quote.ts) <= WORTH_MS
  const worth = heldWorth(
    position,
    isPriced ? quote : { bid: null, ask: null },
    here?.spec.fees ?? STANDARD_FEES
  )
  if (worth === null) return null
  const closeTs = parseMarket(ticker)?.closeTs ?? null
  return {
    ticker,
    kind: kindOf(ticker),
    position,
    worth,
    quote: isPriced ? { bid: quote.bid, ask: quote.ask } : null,
    closeTs,
    isOver: closeTs !== null && closeTs <= now,
    target: here?.spec.floorStrike ?? null,
    decimals: here?.spec.decimals,
  }
}

/** An order that may only close does. Otherwise an offer of YES closes when YES is held, a bid for it when NO is held. */
function waitingOf(order: Order, positions: readonly Position[]): Waiting {
  const { ticker, book, price, reduceOnly } = order
  const held = positions.find((each) => each.ticker === ticker)?.qty ?? 0
  const closes = reduceOnly || (book === "ask" ? held > 0 : held < 0)
  return { order, kind: kindOf(ticker), ...tradeWords(book, price, closes) }
}

/** The contract that is still open comes first, then the one that closed last. */
const byClose = (now: number) => (a: Holding, b: Holding) =>
  Number(a.isOver) - Number(b.isOver) ||
  Math.abs((a.closeTs ?? now) - now) - Math.abs((b.closeTs ?? now) - now)

const everyMsOf = ({ every }: Rule): number | null =>
  every === undefined ? null : every * 1_000

function cellsOf(
  rule: Rule,
  { openTs, closeTs }: { openTs: number; closeTs: number },
  decisions: readonly Decision[],
  isDeciding: boolean,
  now: number
): Cell[] {
  const made = new Map(decisions.map((each) => [each.turn, each]))
  return turnsOf(rule, { openTs, closeTs }).map((turn) => {
    const decision = made.get(turn) ?? null
    const state = ((): Cell["state"] => {
      if (decision !== null) return decision.outcome
      if (turn > now) return "ahead"
      return isDeciding && now - turn < DECIDING_MS ? "deciding" : "unknown"
    })()
    return {
      turn,
      minutesLeft: Math.round((closeTs - turn) / 60_000),
      state,
      decision,
    }
  })
}

/** What the tab shows of a plan without a strategy. Nothing writes one, and the page has to stand all the same. */
export const NO_PART: LivePart = {
  key: "",
  leg: null,
  rule: defaultPlan().rule,
  series: BITCOIN_15M.series,
}

/** Every strategy that the bot trades, on every one of its series. */
export const livePartsOf = ({
  control: { plan },
}: Pick<BotReading, "control">): LivePart[] =>
  legsOf(plan ?? defaultPlan(), DEFAULT_SERIES).flatMap(
    ({ id, rule, markets }) =>
      markets.map(({ series }) => ({
        key: `${id ?? ""} ${series}`,
        leg: id,
        rule,
        series,
      }))
  )

/**
 * The 15-minute contracts that the tab shows for a part. A rule for the hourly ladders is
 * shown beside Bitcoin's, and so is one for every series. Null for a series that has no
 * row: the bot trades nothing there.
 */
const upDownFor = ({ series }: LivePart): UpDownSeries | null =>
  upDownOf(series) ??
  (series === EVERY_SERIES || isHourly(series) ? BITCOIN_15M : null)

/** What a part trades now. A ladder rule waits for the last quarter of the hour, so that is its window from the start of the hour on. */
function windowOf(part: LivePart, now: number): LiveWindow | null {
  const { rule, series } = part
  if (isLadder(rule) && isHourly(series)) {
    const [hour] = nextEvents(series, now, 1)
    return hour === undefined
      ? null
      : { market: hour.eventTicker, ...tradingWindow(rule, hour) }
  }
  const of = upDownFor(part)
  const contract = of && currentWindow(now, of)
  return (
    contract && {
      market: contract.ticker,
      openTs: contract.openTs,
      closeTs: contract.closeTs,
    }
  )
}

/** The part's decisions in the window that is on, oldest first. */
function decisionsOn(
  part: LivePart,
  { status }: Pick<BotReading, "status">,
  history: Pick<BotHistory, "log"> | null,
  now: number
): Decision[] {
  const window = windowOf(part, now)
  if (window === null) return []
  return decisionsOf(window.market, {
    turns: status?.turns ?? [],
    log: history?.log.state === "ready" ? history.log.entries : [],
    everyMs: everyMsOf(part.rule),
    leg: part.leg,
  })
}

const isBuy = ({ outcome }: Decision): boolean => outcome === "bought"

/** Every buy on the contracts that trade now, for the alert, also where the history is narrowed to others. */
export const buysNow = (
  reading: BotReading,
  history: BotHistory | null,
  now: number
): Decision[] => {
  const log = history?.log
  const every =
    log?.state === "ready" && log.orderLines
      ? { log: { ...log, entries: log.orderLines } }
      : history
  return livePartsOf(reading).flatMap((part) =>
    decisionsOn(part, reading, every, now).filter(isBuy)
  )
}

const partsNow = (
  reading: BotReading,
  history: BotHistory | null,
  now: number
): PartNow[] =>
  livePartsOf(reading).map((part) => {
    const decisions = decisionsOn(part, reading, history, now)
    return {
      part,
      bought: decisions.findLast(isBuy) ?? null,
      last: decisions.at(-1) ?? null,
    }
  })

export function liveView({
  reading,
  history,
  part,
  current,
  call: heard,
  now,
  clock,
}: {
  reading: BotReading
  history: BotHistory | null
  /** The one that is shown: one of `livePartsOf`. */
  part: LivePart
  /** The 15-minute contract that this browser reads prices of. */
  current: Current | null
  /** What the rule of the part makes of those prices. */
  call: TurnReading | null
  /** By the clock of the server that read the status. */
  now: number
  /** By the clock that the prices in this browser go by. Null until it runs. */
  clock: number | null
}): LiveView {
  const { status } = reading
  const { rule, leg } = part
  const window = windowOf(part, now)
  const of = upDownFor(part)
  // Practice prices, and those of the contract before, belong to another ticker.
  const here = window && current?.spec.ticker === window.market ? current : null
  const live = window && heard?.ticker === window.market ? heard : null
  const isOld =
    live !== null &&
    (live.ageMs === null ||
      live.ageMs > FRESH_MS ||
      (clock !== null && clock - live.ts > STOPPED_MS))
  const decisions = decisionsOn(part, reading, history, now)
  const bought = decisions.findLast(isBuy)
  const parts = partsNow(reading, history, now)
  const isDeciding = status?.state === "running" && !isSilent(reading, now)
  const nextTs = window && isDeciding ? nextTurn(rule, window, now) : null
  // After a buy the numbers stay with the strike that was bought: the looks go on over all of them.
  const about = bought?.ticker ?? window?.market ?? null
  const told =
    status?.turns?.findLast(
      (turn) =>
        about !== null &&
        isOfMarket(turn.ticker, about) &&
        (turn.leg === undefined || turn.leg === leg) &&
        turn.sides.length > 0
    ) ?? null
  const price = live?.sides.find(({ side }) => side === live.side)?.price
  const call = ((): Call => {
    if (live && !isOld && buys(live) && live.side !== null && price != null)
      return { kind: "buy", side: live.side, price }
    if (bought?.side)
      return { kind: "called", side: bought.side, decision: bought }
    // The rule does not buy in the last minutes of a contract.
    const lastTs = window ? turnsOf(rule, window).at(-1) : undefined
    return { kind: "none", isOver: lastTs !== undefined && now > lastTs }
  })()
  const positions = botsPositions(status)
  return {
    part,
    parts,
    calls: parts
      .flatMap((one) => one.bought ?? [])
      .sort((a, b) => b.turn - a.turn),
    readsPrices: !isLadder(rule) && of === BITCOIN_15M,
    window,
    pause: window || !of ? null : pauseOf(now, of),
    kind: isLadder(rule) ? "above" : "updown",
    contract: isLadder(rule)
      ? (bought?.ticker ?? told?.ticker ?? null)
      : (window?.market ?? null),
    rule,
    call,
    live,
    told,
    isOld,
    isDeciding,
    last: decisions.at(-1) ?? null,
    bought: bought ?? null,
    nextTs,
    cells: window ? cellsOf(rule, window, decisions, isDeciding, now) : [],
    tellsTurns: status === null || status.turns !== undefined,
    isOtherRule: strategyNow(reading).running !== null,
    holdings: positions
      .map((position) => holdingOf(position, here, now, clock))
      .filter((holding) => holding !== null)
      .sort(byClose(now)),
    waiting: (status?.openOrders ?? []).map((order) =>
      waitingOf(order, positions)
    ),
    own:
      bought?.side && history?.own?.state === "ready"
        ? ownTradeOf(history.own.trades, {
            ticker: bought.ticker,
            side: bought.side,
          })
        : null,
    target: here?.spec.floorStrike ?? null,
    decimals: here?.spec.decimals,
  }
}

/**
 * The name of one buy, so that nobody is told twice. Two strategies can buy one contract
 * at the same turn. A buy that names no strategy stands under every one on its contract.
 */
const nameOf = ({ leg, ticker, turn }: Decision): string =>
  `${leg ?? ""} ${ticker} ${turn}`

/** A buy that is older than this is no news. */
const NEWS_MS = 60_000

/**
 * Remembers which buys are known. The first look only learns what there already
 * is: nobody is alerted to what stood on the page when it opened.
 */
export function createBuyWatch(): (
  told: readonly Decision[],
  now: number
) => Decision[] {
  const known = new Set<string>()
  let isFirst = true
  return (told, now) => {
    const fresh = told.filter((buy) => {
      const name = nameOf(buy)
      const isNew = !known.has(name)
      known.add(name)
      return isNew
    })
    if (isFirst) {
      isFirst = false
      return []
    }
    return fresh.filter(({ turn }) => now - turn <= NEWS_MS)
  }
}
