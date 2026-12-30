/**
 * A rule, or a set of them, traded on one account.
 *
 * A backtest replays every market by itself, at the size that is written in the
 * rule. This replays the markets together on one sum of money. All of them take
 * their steps in the order of time. Every entry is sized the way the bot sizes it,
 * by what the account is worth at that moment, and every result is back in the
 * account before the next entry is sized. So the answer is in dollars: what the
 * sum would have become.
 *
 * - What the account is worth is its cash plus what is open at what it cost, the
 *   way the bot counts it. Nothing that happens later plays a part.
 * - An order never opens more than the largest order, when its owner set one, and
 *   never costs more than the cash at hand, at its own limit and with its fee. Cash
 *   that another order out there may still need is not at hand. What the cash does
 *   not cover is cut off, to the hundredth of a contract, and an order that cannot
 *   pay for a hundredth is not sent. The cash is counted as the bot's last check
 *   counts it, so both of them cut an order to the same size. An order that was cut
 *   to less than the smallest trade is not sent, as with the bot.
 * - The Kelly stake follows the edge that the run's own trades brought in, when the
 *   settings say so. The run keeps the tally that the bot keeps, by the same
 *   functions: every market goes into it once it has its result.
 * - The data does not say how many contracts the best price offered. The settings can
 *   bring what looks at the order books of a series showed (`offers`). Then each side of a
 *   contract shows one of those looks, picked by chance, at every moment that a rule wants to
 *   buy there. The size of a trade is held against it before anything else is, as the bot
 *   does with its book (`withinBook`): that is the whole order, also the part that sets off
 *   what is held, and for a rule that bids first all that the turn buys. An order that waits
 *   for somebody takes nothing from a book, so it is not held to one. For a series
 *   without a look no order is cut, and the result counts the orders that were larger than
 *   the best price usually offers.
 * - Markets that are open at the same time share the cash. At the same moment the
 *   one that opened first goes first.
 *
 * `runAccount` is one rule with the whole stake. `runSetAccount` is what a bot does
 * with several strategies at once (`plan-legs.ts`). Each is a part:
 *
 * - All parts trade the same cash, and every count is one of the whole account.
 * - Each part has its own share of the stake and its own tally, so one that loses its
 *   edge lowers its own stakes and no others. It sees and sells only what it bought.
 * - The account holds one position on a contract, as the exchange keeps it: YES of one
 *   part and NO of another pay their dollar at once. A stake counts what all parts
 *   hold and have on order there, so together they bet no more than one whole stake.
 * - For a ladder rule an hour is one market. It has a position on each strike and one
 *   stake for all of them, so its stake counts what lies on any strike of the hour
 *   (`stakesOfHour`). The 15-minute window that closes with the hour is another market.
 * - At the same moment the parts go in the order of the set, as in a look of the bot. They
 *   share one look at a book, and each finds what the orders before it leave.
 *
 * `apps/bot/src/parity-set.test.ts` holds the orders of a set to those of the bot.
 *
 * The range says what the same days could have brought in another order. A day is
 * not played again as a growth factor: a day that doubled a small account does not
 * double a large one whose orders stop at the largest order, and it does nothing
 * for one that cannot pay for a hundredth of a contract. So every order is written
 * down with the way its size answers to the size of the account, and a day that is
 * drawn again trades the sizes that the same settings give it there, to the hundredth.
 * It keeps the share of the stake that the measured edge left it when it was traded, and
 * the look at the book that it met, with the orders ahead of it there.
 */
import { USUAL_OFFER } from "../account"
import type {
  AccountMonth,
  AccountPartResult,
  AccountRange,
  AccountResult,
  AccountSettings,
  SetAccountResult,
  TestBasis,
} from "../account"
import type { BacktestTrade, MarketBars, TestMarket } from "../backtest"
import {
  addTrade,
  expectedEdge,
  NO_TALLY,
  readEdge,
  unboughtContract,
  unboughtMade,
} from "../edge-track"
import type { EdgeTally, SettledTrade, UnboughtContract } from "../edge-track"
import { feePerContract, tradeFee } from "../fees"
import type { FeeSchedule, Side } from "../market"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import {
  atStake,
  DEFAULT_MONEY,
  edgeFollowing,
  followsEdge,
  moneySizer,
  stakeOf as costOf,
  stakesOfHour,
} from "../money"
import type { BotMoney, StakeShares } from "../money"
import type { Order, OrderRequest, Position } from "../orders"
import { growsFrom, stakeShares } from "../plan-legs"
import type { PlanMarket } from "../plan-legs"
import {
  applyFill,
  flatPosition,
  ROUNDING,
  settlePosition,
} from "../risk/account"
import type { Rule } from "../rule"
import type { EntrySizer } from "../rules/signal"
import { newYorkDay, newYorkDayStart } from "../time"
import { CONTRACT, MOST_QTY, PRICE_ONE, qtyFromContracts } from "../units"
import type { Micros, Qty } from "../units"
import { kScoresOf } from "./k-scores"
import { contractsOf, hourName } from "./ladder-hour"
import { leftOf, NEARLY, scaleFor, sizeAt } from "./order-scaling"
import type { BookLook, Growth, Scaling } from "./order-scaling"
import type { ReplaySettings, ReplaySteps } from "./replay"

/**
 * A balance moves in steps of a hundredth of a cent, so a fill can cost that much more
 * than its price and its fee. An order can fill in as many pieces as it has hundredths
 * of a contract. The bot keeps room for all of them, up to `ROUNDING`, and so does the
 * account here, although an order of a backtest fills in one piece.
 */
const ROUNDING_OF_A_FILL: Micros = 100
/** An order that got smaller by no more than this made room for rounding. Neither the bot nor the account here calls it cut. */
const FOR_ROUNDING: Micros = 2 * ROUNDING
const HOUR = 3_600_000
/** Days are drawn again in runs of a week, so that a weekend stays next to its Friday. */
export const DAYS_IN_A_ROW = 7
/** How many times the days are drawn again. */
export const PATHS = 2_000
/** With fewer days that traded, drawing them again says nothing. */
export const MIN_DAYS_TO_DRAW = 20
const MAX_CURVE_POINTS = 400
/**
 * The sizes of account that a day's profit is worked out for ahead of time: from a
 * hundred millionth of what the account was to a hundred million times as much,
 * eight sizes for every power of ten. They bound no account: one that is smaller or
 * larger is counted order by order.
 */
const SCALE_POWERS = 8
const SCALE_STEPS = 8
const SCALES = Float64Array.from(
  { length: 2 * SCALE_POWERS * SCALE_STEPS + 1 },
  (_, i) => 10 ** (i / SCALE_STEPS - SCALE_POWERS)
)
/** The sizer is asked about accounts this many times as large, to see how its answer grows. */
const FINE = 1_024
const VAST = 2 ** 40
/** Mixed into the run's seed, so that picking looks at the book moves no number that draws days. */
const OFFER_MARK = 0x4f46_4652
/**
 * A day that buys less than this in an account is counted there hundredth by
 * hundredth. A day that buys more is read from the sizes worked out ahead of time.
 */
const COUNTED: Qty = 1_024

type Hooks = Required<Pick<ReplaySettings, "sizeOf" | "fit">>

/** What an account holds on the two sides of a market where nobody traded: `held` and `own` of `StakeShares`. */
const NOTHING: Record<Side, null> = { yes: null, no: null }

/** One strategy that trades the account, on the markets of one series. */
export interface AccountPart extends Pick<PlanMarket, "share" | "grows"> {
  rule: Rule
  /** The markets in which the rule may want to trade, in any order. */
  markets: readonly TestMarket[]
  fees: FeeSchedule
  /** Starts the replay of one market with the sizes that the account gives it. */
  start: (market: TestMarket, hooks: Hooks) => ReplaySteps
}

interface AccountRun {
  /** The first open and the last close of the whole run. It may hold more markets than are listed here. */
  from: number
  to: number
  settings: AccountSettings
  /** For drawing the days again and for the looks at the book: the same seed draws the same. */
  seed: number
  /** What the K scores rest on, by `basisOf`. Without it they do not say. */
  basis?: Omit<TestBasis, "looks">
}

/** One rule with the whole stake. */
export interface AccountInput
  extends AccountRun, Omit<AccountPart, "share" | "grows"> {}

/** Several strategies in one account. */
export interface SetAccountInput extends AccountRun {
  /**
   * In the order of the set. A strategy that trades two series would be two parts, each
   * with a tally of its own. The bot keeps one tally for both, so while the stakes follow
   * the edge such a set comes out a little different here.
   */
  parts: readonly AccountPart[]
}

/** Why an account cannot be traded, in words for its owner. Null when it can. */
export function accountProblem({
  start,
  money,
  mostContracts,
  usualOffer = null,
}: AccountSettings): string | null {
  if (!(Number.isSafeInteger(start) && start > 0))
    return "The account has to start with some money."
  if (mostContracts !== null && !(qtyFromContracts(mostContracts) >= 1))
    return "The largest order has to be a hundredth of a contract or more."
  if (usualOffer !== null && !(usualOffer > 0))
    return "What the best price offers has to be more than nothing."
  const { sizing, minTrade, maxTrade } = money
  if (!(sizeIn(sizing) > 0 && sizeIn(sizing) < Infinity))
    return "The size of a trade has to be more than zero."
  if (!(minTrade >= 0 && minTrade < Infinity))
    return "The smallest trade has to be zero or more."
  if (maxTrade !== null && !(maxTrade > 0))
    return "The largest trade has to be more than zero."
  return null
}

/** The one number that a way of sizing is set by. */
function sizeIn(sizing: BotMoney["sizing"]): number {
  switch (sizing.kind) {
    case "kelly":
      return sizing.fraction
    case "percent":
      return sizing.percent
    case "dollars":
      return sizing.dollars
    case "contracts":
      return sizing.contracts
  }
}

type Priced = Pick<OrderRequest, "book" | "price" | "postOnly">

/** What the side that an order buys pays for one contract. */
const paidBy = ({ book, price }: Pick<Priced, "book" | "price">): number =>
  book === "bid" ? price : PRICE_ONE - price

/** What `qty` of an order costs at its own price, with its fee. */
function stakeOf(order: Priced, qty: Qty, fees: FeeSchedule): Micros {
  const paid = paidBy(order)
  const liquidity = order.postOnly ? "maker" : "taker"
  return paid * qty + tradeFee(paid, qty, fees, liquidity)
}

/** Whether an order works against what is held, so that it frees money before it costs any. */
const closes = (
  { book }: Pick<OrderRequest, "book">,
  { qty }: Pick<Position, "qty">
): boolean => (book === "ask" ? qty > 0 : qty < 0)

/** The side that an order buys. */
const sideOf = ({ book }: Pick<OrderRequest, "book">): Side =>
  book === "bid" ? "yes" : "no"

/**
 * How much of an order sets off what is held, after the orders that are out already.
 * The rest opens a position.
 */
function closingOf(
  order: Pick<OrderRequest, "book" | "qty">,
  held: Pick<Position, "qty">,
  entries: readonly Order[]
): Qty {
  if (!closes(order, held)) return 0
  let left = Math.abs(held.qty)
  for (const { book, qty } of entries) if (book === order.book) left -= qty
  return Math.min(order.qty, Math.max(0, left))
}

/**
 * The cash that the orders of one market have to find for each side, as `marketRisk`
 * counts it for the bot. An order counts at its own price, with the fee of one that
 * trades at once, also when it waits, and with room for rounding. A contract that it
 * sets off brings in its dollar, so a side can need less than nothing.
 */
function needsOf(
  orders: readonly Order[],
  { qty: held }: Pick<Position, "qty">,
  fees: FeeSchedule
): Record<Side, Micros> {
  const needs = {
    yes: Math.min(0, held) * PRICE_ONE,
    no: Math.min(0, -held) * PRICE_ONE,
  }
  for (const order of orders) {
    const [paid, { qty }] = [paidBy(order), order]
    const room = Math.min(ROUNDING, qty * ROUNDING_OF_A_FILL)
    needs[sideOf(order)] +=
      paid * qty + tradeFee(paid, qty, fees, "taker") + room
  }
  return needs
}

/** What one market needs: only one of the two results comes, so it is the side that needs more. */
const cashFor = ({ yes, no }: Record<Side, Micros>): Micros =>
  Math.max(0, yes, no)

/**
 * How large an order this much money pays for, counted as in `needsOf`. Not a whole
 * number: the part after the point is money that pays for no other hundredth.
 */
function paidForBy(
  money: Micros,
  order: Pick<OrderRequest, "book" | "price">,
  fees: FeeSchedule
): number {
  const paid = paidBy(order)
  const each = paid + feePerContract(paid, fees, "taker")
  return Math.max(
    0,
    (money - ROUNDING) / each,
    money / (each + ROUNDING_OF_A_FILL)
  )
}

/** What made an order smaller: the largest order, the cash at hand, or what the book offered. */
type Cut = "capped" | "trimmed" | "book" | null

/** What the account wrote down about an order that went out to buy, for the moment it trades. */
interface Sent {
  /** When it went out. */
  ts: number
  qty: Qty
  /** The edge that the rule expected of one contract. Null when it had no odds. */
  edge: Micros | null
  /** For the part of it that opens a position. Null when all of it sets off what is held. */
  opens: {
    sized: Sized
    cut: Cut
    /** Whether it is larger than the best price usually offers. */
    isBeyond: boolean
  } | null
}

/** What the sizer said the last time it was asked for one side. */
interface Answer {
  /** What the rule was told: no more than the look at the book had left. */
  qty: Qty
  /** The look, and how many orders were ahead there. Null when the size was held against none. */
  found: { look: BookLook; ahead: number } | null
  /** Whether the look made the size smaller. */
  isCut: boolean
  /**
   * How the size grows with the account before it is held against the book, and the edge
   * that the rule expects of a contract. Worked out when the first order goes out, by
   * what the market shows then, and the same for every order after it.
   */
  terms: () => { growth: Growth; edge: Micros | null }
  /** The signal as one contract, for when no order can go out. Null when nobody could say what an order would have made. */
  unbought: () => UnboughtContract | null
}

/** What the rule expected of all that a market bought. */
interface Expected {
  orders: number
  qty: Qty
  edge: Micros
}

/** One contract in the books of the account, whichever parts trade it. */
interface ContractInAccount {
  bars: MarketBars
  /** What the account holds there, with every fill until now. */
  position: Position
  /** The same as of the last step. The sums of the account are made of these. */
  counted: Position
  /** Cash set aside for the orders that are out, as of the last step. */
  aside: Micros
  /** The newest look at what a buyer of each side finds in its book. */
  looks: Partial<Record<Side, BookLook>>
  /** The parts that are not done with it. */
  seats: Seat[]
}

/** What a contract added to the worth of the account. */
const madeOn = ({
  realized,
  fees,
}: Pick<Position, "realized" | "fees">): Micros => realized - fees

/** The orders on a contract that are out and can still open a position. With `place`, without those of the part that sits there. */
const ordersOn = (
  { bars: { ticker }, seats }: Pick<ContractInAccount, "bars" | "seats">,
  place?: number
): Order[] =>
  seats
    .filter((seat) => seat.place !== place)
    .flatMap(({ steps }) => steps.entries())
    .filter((order) => order.ticker === ticker)

/** What is written down about one part on one market. */
interface Notes {
  /** Whether the money said no the last time the rule wanted to get in. For a rule that buys in turns: in this turn. */
  isRefused: boolean
  /** The newest size for each side. A turn that bids first sends both of its orders by one of them. */
  answers: Partial<Record<Side, Answer>>
  /** Its orders that went out to open a position and have not traded, by name. */
  sent: Map<string, Sent>
  /** How many of its fills are taken in. */
  taken: number
  /** The orders that opened its positions, and when the first of them went out. */
  sized: Sized[]
  firstTs: number
  /** Null once it bought without knowing the edge. Then nobody can tell which contracts made what, and the market is not measured. */
  expected: Expected | null
  /** Signals that no order went out for, because the cash did not pay for one. By turn, or by side for a rule that does not buy in turns. */
  unbought: Map<string, UnboughtContract & { side: Side; bars: MarketBars }>
}

const newNotes = (): Notes => ({
  isRefused: false,
  answers: {},
  sent: new Map(),
  taken: 0,
  sized: [],
  firstTs: 0,
  expected: { orders: 0, qty: 0, edge: 0 },
  unbought: new Map(),
})

/** A part while the account runs. */
interface Player {
  part: AccountPart
  /** What its own trades say so far of the edge that its rule expects. The bot keeps the same tally of each strategy. */
  tally: EdgeTally
  /** What `readEdge` said the last time, and of what. */
  read: { tally: EdgeTally; hour: number; share: number }
  /** The least that it said when the part bought something. */
  lowest: number
  made: Micros
  fees: Micros
  trades: number
}

const newPlayer = (part: AccountPart): Player => ({
  part,
  tally: NO_TALLY,
  read: { tally: NO_TALLY, hour: 0, share: growsFrom(part) },
  lowest: 1,
  made: 0,
  fees: 0,
  trades: 0,
})

/** One part at one market. */
interface Seat {
  /** Its place in the order of the set, and of one part in the order the markets open: at the same moment the lower one goes first. */
  place: number
  /** When its next step is due. */
  ts: number
  steps: ReplaySteps
  market: TestMarket
  player: Player
  /** The contract of the market, or of an hour each strike. */
  contracts: ContractInAccount[]
  notes: Notes
}

const isFirst = (a: Seat, b: Seat): boolean =>
  a.ts < b.ts || (a.ts === b.ts && a.place < b.place)

/** Adds a seat to the table. The one that moves next is always at the front. */
function sitDown(table: Seat[], seat: Seat): void {
  let at = table.length
  table.push(seat)
  while (at > 0) {
    const above = (at - 1) >> 1
    const other = table[above]
    if (!other || !isFirst(seat, other)) break
    table[at] = other
    at = above
  }
  table[at] = seat
}

/** Puts a seat in its place again, starting at the front, where a seat has just moved or left. */
function sink(table: Seat[], seat: Seat): void {
  let at = 0
  for (;;) {
    const left = 2 * at + 1
    const [a, b] = [table[left], table[left + 1]]
    if (!a) break
    const [below, other] = b && isFirst(b, a) ? [left + 1, b] : [left, a]
    if (!isFirst(other, seat)) break
    table[at] = other
    at = below
  }
  table[at] = seat
}

/** Whether an entry of the rule takes what a book offers. One that waits does not, and the bot holds it to no book (`reachOf` in `../rules/within-book.ts`). */
const takesFromBook = ({ order }: Rule): boolean => order.kind === "take"

/** "KXBTC15M-26DEC281215-15" is of the series "KXBTC15M". */
const seriesOf = (ticker: string): string => ticker.split("-", 1)[0] ?? ""

const byOpen = (a: TestMarket, b: TestMarket): number =>
  a.openTs - b.openTs ||
  a.closeTs - b.closeTs ||
  (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0)

/** One rule that trades the account alone, with the whole stake. */
export function runAccount({
  rule,
  markets,
  fees,
  start,
  ...run
}: AccountInput): AccountResult {
  const alone: AccountPart = { rule, markets, fees, start, share: 1 }
  const { parts, ...result } = runSetAccount({ ...run, parts: [alone] })
  const edge = parts[0]?.edge
  return { ...result, ...(edge && { edge }) }
}

/** Several strategies that trade one account. The head of this file says what they share. */
export function runSetAccount(input: SetAccountInput): SetAccountResult {
  const { from, to } = input
  const { offers = {}, ...given } = input.settings
  const { start, usualOffer = USUAL_OFFER } = given
  const edge = edgeFollowing(given.money)
  const settings: AccountSettings = {
    ...given,
    money: { ...given.money, edge },
    usualOffer,
  }
  const { sizing, minTrade, maxTrade } = settings.money
  // The size of the account is its own: the bot's starting money plays no part here.
  // The smallest and the largest trade are sums here, and none of the bot's shares of the account comes along.
  const money: BotMoney = {
    ...DEFAULT_MONEY,
    sizing,
    minTrade,
    maxTrade,
    edge,
    bankroll: start,
    openedTs: 0,
  }
  const most =
    settings.mostContracts === null
      ? MOST_QTY
      : Math.min(qtyFromContracts(settings.mostContracts), MOST_QTY)
  /** An order of more than this is more than the best price usually offers. */
  const offered = usualOffer === null ? Infinity : qtyFromContracts(usualOffer)
  const looksAt = createRandom((input.seed ^ OFFER_MARK) >>> 0)
  /**
   * What a buyer of this side finds in the book of a contract at the moment `ts`: the same for
   * every part that asks then. Null where nobody looked at the books of its series.
   */
  const lookOn = (
    { bars: { ticker }, looks, seats }: ContractInAccount,
    side: Side,
    ts: number
  ): BookLook | null => {
    const last = looks[side]
    if (last?.ts === ts) return last
    const sizes = offers[seriesOf(ticker)] ?? []
    const offer = sizes[Math.floor(looksAt.uniform() * sizes.length)]
    if (offer === undefined) return null
    // The book does not show yet what an order takes that is still on its way.
    const takers = (last?.takers ?? []).filter(({ place, clientId }) =>
      seats.some(
        (seat) =>
          seat.place === place &&
          seat.steps.entries().some((order) => order.clientId === clientId)
      )
    )
    return (looks[side] = { ts, offer, takers })
  }
  const trading = input.parts.filter(({ markets }) => markets.length > 0)
  /** The series whose books the orders take from. */
  const taken = new Set(
    trading
      .filter(({ rule }) => takesFromBook(rule))
      .flatMap(({ markets: [first] }) =>
        first ? [seriesOf(first.ticker)] : []
      )
  )
  /** How many looks at the books of each of them. */
  const looks = [...taken].map((series) => offers[series]?.length ?? 0)
  /** Whether no order of the run can buy more than a look showed. */
  const isHeldToBooks =
    trading.every(({ rule }) => takesFromBook(rule)) &&
    looks.every((count) => count > 0)

  /** The account, with every market counted as of its last step. */
  let cash = start
  let worth = start
  let aside = 0
  let [orders, capped, trimmed, atBook, beyond] = [0, 0, 0, 0, 0]
  let [skipped, unstaked, missed] = [0, 0, 0]
  const moves: Move[] = []
  const trades: BacktestTrade[] = []
  const players = input.parts.map(newPlayer)
  /** The contracts that a part is at. By ticker and close, because made-up markets can follow one another under one ticker. */
  const accountOn = new Map<string, ContractInAccount>()

  /** A trade that is not made: the settings gave it no stake, or the money leaves less of it than can be bought or than the smallest trade. */
  const leaveOut = (notes: Notes, why: "no stake" | "no cash"): void => {
    // The rule asks again at every look, or for the rest of a turn whose bid was refused. That is still one trade.
    if (notes.isRefused) return
    if (why === "no stake") unstaked++
    else skipped++
    notes.isRefused = true
  }
  const count = (cut: Cut, by: number): void => {
    if (cut === "capped") capped += by
    else if (cut === "trimmed") trimmed += by
    else if (cut === "book") atBook += by
  }

  const follows = followsEdge(money)
  /** What the tally of a part says of its edge. Read at the full hour, as the bot does. */
  const arrivedAt = (player: Player, ts: number): number => {
    const { part, tally, read } = player
    const from = growsFrom(part)
    if (!follows) return from
    const hour = ts - (ts % HOUR)
    if (read.tally !== tally || read.hour !== hour)
      player.read = {
        tally,
        hour,
        share: readEdge(tally, hour, edge, from).share,
      }
    return player.read.share
  }

  const { kind } = money.sizing
  const isFixed = kind === "contracts" || kind === "dollars"
  const unbound: BotMoney = { ...money, minTrade: 0, maxTrade: null }
  /**
   * How the size that the sizer gave grows with the account. The sizer is asked
   * about the same market in accounts of other sizes, with what is held grown
   * alike. So none of its sums is written down a second time here: its answer in
   * a vast account without bounds says how fast the size grows, its answer in a
   * tiny account is the least it buys, and its answer in a vast one the most. It
   * gives no size above `MOST_QTY`, so a large one is not asked about a vaster account.
   */
  const growthOf = (
    qty: Qty,
    now: Micros,
    { held, own, ...shares }: StakeShares & Pick<Required<StakeShares>, "held">,
    [rule, side, price, view]: Parameters<EntrySizer>
  ): Growth => {
    if (isFixed) return { raw: 0, least: qty, most: Infinity }
    const { position } = view
    const ask = (settings: BotMoney, times: number): Qty => {
      const grown = (cost: Micros | null): Micros | null =>
        cost === null ? null : cost * times
      const both = ({ yes, no }: typeof held): typeof held => ({
        yes: grown(yes),
        no: grown(no),
      })
      return moneySizer(settings, now * times, {
        ...shares,
        held: both(held),
        ...(own && { own: both(own) }),
      })(rule, side, price, {
        ...view,
        position: {
          ...position,
          qty: position.qty * times,
          cost: position.cost * times,
        },
      })
    }
    const times = ask(unbound, 1) < MOST_QTY / FINE / 2 ? FINE : 1
    return {
      raw: ask(unbound, times) / times,
      least: ask(money, 1 / VAST),
      most: money.maxTrade === null ? Infinity : ask(money, VAST),
    }
  }

  /**
   * The least of an order that still goes out once the money has cut it: what the
   * smallest trade buys at the order's own limit, or a little less than the sizer
   * asks for at least, because room for rounding may come off.
   */
  const smallestOf = (
    order: Priced,
    { least, most: largest }: Growth,
    fees: FeeSchedule
  ): number => {
    const paid = paidBy(order)
    const each = paid + feePerContract(paid, fees, "taker")
    return Math.min(minTrade / each, least - FOR_ROUNDING / paid, largest)
  }

  /** How what is sold grows with the account: it is all that is held. */
  const scalingOfSale = (qty: Qty): Scaling => ({
    raw: isFixed ? 0 : qty,
    least: isFixed ? qty : 0,
    most: Infinity,
    cap: Infinity,
    cash: Infinity,
    floor: 0,
  })

  /**
   * Takes in what a part traded on a market since the last time: into what the
   * account holds there, and into the counts. An order that went out and bought
   * nothing is in no count, and no day of the range has it.
   */
  const takeIn = (
    { contracts, notes }: Pick<Seat, "contracts" | "notes">,
    steps: ReplaySteps
  ): void => {
    const fills = steps.fills()
    for (; notes.taken < fills.length; notes.taken++) {
      const fill = fills[notes.taken]
      if (fill === undefined) break
      const books = contracts.find(({ bars }) => bars.ticker === fill.ticker)
      if (books) books.position = applyFill(books.position, fill)
      const one = notes.sent.get(fill.clientId)
      // An order that sold what was held has nothing written down.
      if (one === undefined) continue
      notes.sent.delete(fill.clientId)
      const { expected } = notes
      notes.expected =
        expected === null || one.edge === null
          ? null
          : {
              orders: expected.orders + 1,
              qty: expected.qty + one.qty,
              edge: expected.edge + (one.edge * one.qty) / CONTRACT,
            }
      if (one.opens === null) continue
      const { sized, cut, isBeyond } = one.opens
      orders++
      count(cut, 1)
      if (isBeyond) beyond++
      if (notes.sized.length === 0) notes.firstTs = one.ts
      notes.sized.push(sized)
    }
  }

  /**
   * What lies on an hour already, for the one stake that a ladder rule has there. All
   * strikes count on which anybody holds or orders something, and `own` is what the
   * rule holds itself. The bot does the same (`lyingOnHour` in `apps/bot/src/ladder-hour.ts`).
   */
  const onHour = (
    { ticker: name }: Pick<TestMarket, "ticker">,
    place: number,
    own: readonly Position[]
  ): ReturnType<typeof stakesOfHour> =>
    stakesOfHour(
      Array.from(accountOn.values()).flatMap((one) => {
        const { bars, position } = one
        if (bars.kind !== "above" || hourName(bars) !== name) return []
        const { ticker } = bars
        return [
          {
            held: position,
            others: ordersOn(one, place),
            own:
              own.find((mine) => mine.ticker === ticker) ??
              flatPosition(ticker),
          },
        ]
      })
    )

  /**
   * @param catchUp Takes in what this seat traded in the step that is under way.
   * @param positions What the part holds itself.
   */
  const hooksOf = (
    { place, player, market, contracts, notes }: Omit<Seat, "ts" | "steps">,
    catchUp: () => void,
    positions: ReplaySteps["positions"]
  ): Hooks => {
    const { part } = player
    const { fees } = part
    const inTurns = part.rule.every !== undefined
    const on = (ticker: string): ContractInAccount => {
      const books = contracts.find(({ bars }) => bars.ticker === ticker)
      if (!books) throw new Error(`${ticker} is no contract of this market.`)
      return books
    }
    return {
      sizeOf(...asked) {
        const [rule, side, price, view] = asked
        catchUp()
        // A rule that buys in turns asks once a turn, and every turn is a trade of its own.
        if (inTurns) notes.isRefused = false
        const books = on(view.spec.ticker)
        const held = books.position
        const now = contracts.reduce(
          (sum, { position, counted }) =>
            sum - madeOn(counted) + madeOn(position),
          worth
        )
        const arrived = arrivedAt(player, view.ts)
        const lying: Pick<StakeShares, "own"> &
          Pick<Required<StakeShares>, "held"> =
          market.kind === "ladder"
            ? onHour(market, place, positions())
            : { held: atStake(held, ordersOn(books, place)) }
        const shares = { ...stakeShares(part, arrived), ...lying }
        const wanted = moneySizer(money, now, shares)(...asked)
        if (wanted > 0) {
          const look = takesFromBook(rule) ? lookOn(books, side, view.ts) : null
          const qty = look === null ? wanted : Math.min(wanted, leftOf(look))
          // The orders ahead take all of it. The bot asks for nothing then either, and it is no trade that the money left out.
          if (qty === 0) return 0
          player.lowest = Math.min(player.lowest, arrived)
          let known: ReturnType<Answer["terms"]> | null = null
          notes.answers[side] = {
            qty,
            found: look && { look, ahead: look.takers.length },
            isCut: qty < wanted,
            terms: () =>
              (known ??= {
                growth: growthOf(wanted, now, shares, asked),
                edge: follows ? expectedEdge(rule, side, view) : null,
              }),
            unbought: () => unboughtContract(rule, side, view),
          }
          return qty
        }
        // When enough is held already, the size is at work, and no trade is left out.
        const isEnough =
          moneySizer(money, now, {
            ...shares,
            held: NOTHING,
            ...(shares.own && { own: NOTHING }),
          })(rule, side, price, {
            ...view,
            position: flatPosition(held.ticker),
          }) > 0
        if (!isEnough) leaveOut(notes, "no stake")
        return 0
      },
      fit(order, ts, own, entries) {
        catchUp()
        const books = on(order.ticker)
        const held = books.position
        const out = [...ordersOn(books, place), ...entries]
        // How much of it sets off what the part holds, and how much what the account holds. The
        // second costs no cash. The two differ only where another part is on the other side.
        const ending = closingOf(order, own, entries)
        const closing = closingOf(order, held, out)
        const freed = Math.min(closing, MOST_QTY)
        const name = order.clientId
        const side = sideOf(order)
        /** Says at the look of this moment what the order takes there, for the orders after it. */
        const take = (qty: Qty, scaling: () => Scaling): void => {
          if (order.postOnly || qty === 0) return
          const look = lookOn(books, side, ts)
          look?.takers.push({ place, clientId: name, qty, scaling: scaling() })
        }
        // A rule that does not buy in turns only sells what it holds, and no more than the account has left of it.
        if (order.qty <= ending && !inTurns) {
          take(freed, () => scalingOfSale(freed))
          return freed
        }
        const asked = order.qty - closing
        const answer: Answer = notes.answers[side] ?? {
          qty: order.qty,
          found: null,
          isCut: false,
          terms: () => ({
            growth: { raw: 0, least: order.qty, most: Infinity },
            edge: null,
          }),
          unbought: () => null,
        }
        // Asked now, while the market looks as it did when the size was worked out.
        const { growth, edge: expects } = answer.terms()
        const bound = Math.min(most, MOST_QTY - freed)
        const wanted = Math.min(asked, bound)
        const mine = contracts.reduce(
          (sum, { position, counted }) =>
            sum +
            madeOn(position) -
            position.cost -
            (madeOn(counted) - counted.cost),
          0
        )
        const elsewhere = aside - books.aside
        const needed = needsOf(out, held, fees)[side]
        const free = cash + mine - elsewhere - needed
        const payable = Math.max(0, paidForBy(free, order, fees) - freed)
        const bought = Math.min(wanted, Math.floor(payable + NEARLY))
        const goes = freed + bought
        const { found } = answer
        /**
         * How so much of the order grows with the account. The rest of the size that the sizer gave sets
         * off what is held, or the bid of the turn has bought it.
         *
         * @param beside What of it comes on top of what the largest order and the cash allow, because it sets something off.
         */
        const scalingOf = (qty: Qty, beside: Qty): Scaling => {
          const share = qty / answer.qty
          const offered = found === null ? Infinity : found.look.offer * share
          const least = smallestOf(order, growth, fees) * share
          return {
            raw: growth.raw * share,
            least: growth.least * share,
            most: growth.most * share,
            cap: Math.min(bound + beside, offered),
            cash: payable + beside,
            floor: Math.ceil(Math.min(least, offered) - NEARLY),
            ...(found && found.ahead > 0 && { behind: { ...found, share } }),
          }
        }
        if (order.qty <= ending) {
          notes.sent.set(name, { ts, qty: goes, edge: expects, opens: null })
          take(goes, () => scalingOf(order.qty, freed))
          return goes
        }
        const cut: Cut =
          paidBy(order) * (wanted - bought) > FOR_ROUNDING
            ? "trimmed"
            : wanted < asked
              ? "capped"
              : answer.isCut
                ? "book"
                : null
        // The owner wants no trade below the smallest one. What only made room for rounding does not count as cut.
        // Nor does the book: the bot sends what it offers, however little that is.
        const isBelow =
          (cut === "trimmed" || cut === "capped") &&
          costOf({ ...order, qty: goes }, fees) < minTrade
        const opened = goes - ending
        if (opened <= 0 || isBelow) {
          const left = isBelow ? 0 : goes
          take(left, () => scalingOf(order.qty, freed))
          // What the bid of a turn left. The bid bought the rest of it, so the turn is no trade that was left out.
          if (order.qty < answer.qty) return left
          leaveOut(notes, "no cash")
          const signal = follows ? answer.unbought() : null
          if (signal !== null)
            notes.unbought.set(inTurns ? String(ts) : side, {
              ...signal,
              side,
              bars: books.bars,
            })
          return left
        }
        notes.isRefused = false
        // What the part itself holds is set off and opens nothing. What another part holds is set off too, and this part opens that.
        const sized: Sized = {
          stake: stakeOf(order, opened, fees),
          scaling: scalingOf(order.qty - ending, freed - ending),
        }
        take(goes, () => scalingOf(order.qty, freed))
        // Whether the order trades is not known yet. It is counted when it does.
        notes.sent.set(name, {
          ts,
          qty: goes,
          edge: expects,
          opens: { sized, cut, isBeyond: found === null && opened > offered },
        })
        return goes
      },
    }
  }

  /**
   * Takes a market that is over into the tally of the part: what it made of the edge
   * that the rule expected there. What rounding took is no part of it, as in the bot's
   * books: the account pays it, but it says nothing about the edge.
   */
  const measure = (
    { player, steps, market, notes: { expected, unbought } }: Seat,
    made: Micros
  ): void => {
    const add = (trade: Omit<SettledTrade, "ts">): void => {
      player.tally = addTrade(
        player.tally,
        { ts: market.closeTs, ...trade },
        edge.halfLifeDays
      )
    }
    if (expected !== null && expected.orders > 0)
      add({
        orders: expected.orders,
        qty: expected.qty,
        expected: expected.edge,
        made: made + steps.rounding(),
      })
    // A rule that does not buy in turns asks until its order leaves. Once it has bought, the order is the signal.
    const inTurns = player.part.rule.every !== undefined
    if (!inTurns && (expected === null || expected.orders > 0)) return
    for (const { side, cost, bars, expected: hoped } of unbought.values())
      add({
        orders: 1,
        qty: CONTRACT,
        expected: hoped,
        made: unboughtMade({ cost }, side, bars.result),
      })
  }

  /** Counts what a part did on a market in its last step, at the moment `ts`. */
  const book = (seat: Seat, ts: number): void => {
    const { steps, market, player, contracts } = seat
    takeIn(seat, steps)
    for (const books of contracts) {
      // The result pays for all that the account holds there, whichever part gets there first.
      if (ts >= market.closeTs && books.position.qty !== 0)
        books.position = settlePosition(books.position, books.bars.result)
      const { position, counted } = books
      const out = ordersOn(books)
      if (position === counted && out.length + books.aside === 0) continue
      const needs = cashFor(needsOf(out, position, player.part.fees))
      const made = madeOn(position) - madeOn(counted)
      if (made !== 0) moves.push({ ts, worth: made })
      cash += made + counted.cost - position.cost
      worth += made
      aside += needs - books.aside
      books.counted = position
      books.aside = needs
    }
  }

  const table: Seat[] = []
  const nameOf = ({ ticker, closeTs }: MarketBars): string =>
    `${ticker} ${closeTs}`

  /** Lets a part begin with one of its markets. */
  const enter = (player: Player, market: TestMarket, place: number): void => {
    const contracts = contractsOf([market]).map((bars) => {
      const flat = flatPosition(bars.ticker)
      return (
        accountOn.get(nameOf(bars)) ?? {
          bars,
          position: flat,
          counted: flat,
          aside: 0,
          looks: {},
          seats: [],
        }
      )
    })
    const about = { place, market, player, contracts, notes: newNotes() }
    const steps: ReplaySteps = player.part.start(
      market,
      hooksOf(
        about,
        () => {
          takeIn(about, steps)
        },
        () => steps.positions()
      )
    )
    const ts = steps.nextTs()
    if (ts === null) return
    const seat: Seat = { ...about, ts, steps }
    for (const books of contracts) {
      books.seats.push(seat)
      accountOn.set(nameOf(books.bars), books)
    }
    sitDown(table, seat)
  }

  const starts = dayStarts(from, to)
  const byDay = dayBook(starts.length)
  /** Closes the books of a part on a market that is over. */
  const leave = (seat: Seat): void => {
    const { player, contracts, steps, notes } = seat
    for (const books of contracts) {
      books.seats = books.seats.filter((one) => one !== seat)
      if (books.seats.length === 0) accountOn.delete(nameOf(books.bars))
    }
    const done = steps.result()
    const made = steps
      .positions()
      .reduce((sum, position) => sum + madeOn(position), 0)
    for (const trade of done.trades) {
      trades.push(trade)
      player.fees += trade.fees
    }
    player.trades += done.trades.length
    player.made += made
    missed += done.missed
    const { sized, firstTs } = notes
    if (sized.length > 0)
      byDay.add(dayAt(starts, firstTs), made, sized, {
        part: players.indexOf(player),
        fees: done.trades.reduce((sum, trade) => sum + trade.fees, 0),
      })
    if (follows) measure(seat, made)
  }

  const waiting = players
    .flatMap((player) =>
      player.part.markets.toSorted(byOpen).map((market) => ({ player, market }))
    )
    .map((one, place) => ({ ...one, place }))
    .sort((a, b) => a.market.openTs - b.market.openTs || a.place - b.place)
  let opened = 0
  for (;;) {
    const [first, next] = [table[0], waiting[opened]]
    // A market sits down before anything happens at or after its open.
    if (next && (!first || next.market.openTs <= first.ts)) {
      enter(next.player, next.market, next.place)
      opened++
      continue
    }
    if (!first) break
    first.steps.step()
    book(first, first.ts)
    const ts = first.steps.nextTs()
    if (ts !== null) {
      first.ts = ts
      sink(table, first)
      continue
    }
    leave(first)
    const last = table.pop()
    if (last && last !== first) sink(table, last)
  }

  const path = pathOf(start, moves, from, to)
  const tradesOn = new Map<string, number>()
  for (const { entryTs } of trades) {
    const day = newYorkDay(entryTs)
    tradesOn.set(day, (tradesOn.get(day) ?? 0) + 1)
  }
  const days = path.days.length
  const outcomes =
    tradesOn.size < MIN_DAYS_TO_DRAW ? null : byDay.outcomes(start)
  return {
    settings,
    end: path.end,
    lowest: path.lowest,
    highest: path.highest,
    worstFall: path.worstFall,
    worstFallShare: path.worstFallShare,
    days,
    tradingDays: tradesOn.size,
    trades: trades.length,
    orders,
    capped,
    trimmed,
    skipped,
    unstaked,
    ...(looks.some((count) => count > 0) && { cutToBook: atBook }),
    ...(usualOffer === null ? {} : { beyondOffer: beyond }),
    missed,
    fees: trades.reduce((sum, trade) => sum + trade.fees, 0),
    monthlyGrowth: days < 2 ? null : monthlyGrowth(start, path.end, days),
    byMonth: monthsOf(path.days, tradesOn),
    curve: path.curve,
    range: outcomes && rangeOf(start, outcomes, createRandom(input.seed)),
    kScores:
      outcomes &&
      kScoresOf(start, outcomes, input.seed, {
        weaker: {
          half: byDay.outcomes(start, "half"),
          none: byDay.outcomes(start, "none"),
        },
        ...(input.basis && {
          basis: {
            ...input.basis,
            looks: isHeldToBooks
              ? looks.reduce((sum, count) => sum + count, 0)
              : null,
          },
        }),
      }),
    parts: players.map((player): AccountPartResult => {
      const { part, tally, lowest, made, fees, trades } = player
      const from = growsFrom(part)
      const reading = readEdge(tally, to - (to % HOUR), edge, from)
      const last = stakeShares(part, follows ? reading.share : from)
      return {
        made,
        fees,
        trades,
        lastShare: last.edge * last.share,
        ...(follows && { edge: { lowest, reading } }),
      }
    }),
  }
}

/** Growth in thirty days, had every day grown alike. An account that is empty lost all of it. */
export const monthlyGrowth = (
  start: Micros,
  end: Micros,
  days: number
): number => (end <= 0 ? -1 : (end / start) ** (30 / days) - 1)

/** A change in what the account is worth, at one moment. */
export interface Move {
  ts: number
  worth: Micros
}

/** One New York day of the account: what it was worth when the day began and when it ended. */
export interface AccountDay {
  /** As "2026-12-29". */
  day: string
  start: Micros
  end: Micros
}

export interface Path {
  end: Micros
  lowest: Micros
  highest: Micros
  worstFall: Micros
  worstFallShare: number
  /** Every New York day from the first market to the last, also the ones without a trade. */
  days: AccountDay[]
  curve: AccountResult["curve"]
}

/** Midnight in New York of every day that has a part between `from` and `to`. */
function dayStarts(from: number, to: number): number[] {
  if (!(from <= to && to < Infinity)) return []
  const starts = [newYorkDayStart(from)]
  for (;;) {
    // A day in New York has 23 to 25 hours, so a day and a half later it is always the next one.
    const next = newYorkDayStart((starts.at(-1) ?? from) + 36 * HOUR)
    if (next >= to) return starts
    starts.push(next)
  }
}

/** Which of the days a moment is in: the last one that began at or before it. */
function dayAt(starts: readonly number[], ts: number): number {
  let [low, high] = [0, starts.length - 1]
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if ((starts[middle] ?? Infinity) <= ts) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * Walks the account through its moves, the first one first, from `from` to `to`.
 * A result that comes in at midnight belongs to the day that just ended. The
 * deepest fall in money and the deepest as a share of its high point need not be
 * the same fall: an account that grows falls further in money later on.
 */
export function pathOf(
  start: Micros,
  moves: readonly Move[],
  from: number,
  to: number
): Path {
  const starts = dayStarts(from, to)
  const days = starts.map((midnight): AccountDay => ({
    day: newYorkDay(midnight),
    start,
    end: start,
  }))
  /** One point at most for each of this many equal stretches of time: the last one in it. */
  const stretch = Math.max(1, (to - from) / MAX_CURVE_POINTS)
  const curve: AccountResult["curve"] = []
  if (days.length > 0) curve.push({ ts: from, worth: start })
  let slot = -1

  let worth = start
  let peak = start
  let [lowest, worstFall, worstFallShare] = [start, 0, 0]
  let today = 0
  const begin = (day: AccountDay | undefined): void => {
    if (!day) return
    day.start = worth
    day.end = worth
  }
  for (const move of moves) {
    while (today + 1 < days.length && move.ts > (starts[today + 1] ?? Infinity))
      begin(days[++today])
    worth += move.worth
    const day = days[today]
    if (day) day.end = worth
    peak = Math.max(peak, worth)
    lowest = Math.min(lowest, worth)
    worstFall = Math.max(worstFall, peak - worth)
    if (peak > 0)
      worstFallShare = Math.max(worstFallShare, (peak - worth) / peak)
    const at = Math.min(
      MAX_CURVE_POINTS - 1,
      Math.floor((move.ts - from) / stretch)
    )
    const point = { ts: move.ts, worth }
    if (at === slot) curve[curve.length - 1] = point
    else curve.push(point)
    slot = at
  }
  while (today + 1 < days.length) begin(days[++today])
  // The line ends where the run ends, also when the last trade came long before.
  if ((curve.at(-1)?.ts ?? to) < to) curve.push({ ts: to, worth })
  return {
    end: worth,
    lowest,
    highest: peak,
    worstFall,
    worstFallShare,
    days,
    curve,
  }
}

function monthsOf(
  days: readonly AccountDay[],
  tradesOn: ReadonlyMap<string, number>
): AccountMonth[] {
  const months = new Map<string, AccountMonth>()
  for (const { day, start, end } of days) {
    const month = day.slice(0, "2026-12".length)
    const one = months.get(month) ?? { month, start, end, trades: 0 }
    one.end = end
    one.trades += tradesOn.get(day) ?? 0
    months.set(month, one)
  }
  return [...months.values()]
}

/**
 * Which days a path is made of: runs of seven days in a row. Each run begins on a
 * day picked by chance, and after the last day comes the first one. As many days
 * as there were.
 */
export function drawDays(
  count: number,
  random: Random,
  wanted = count
): number[] {
  const drawn: number[] = []
  while (drawn.length < wanted) {
    const first = Math.floor(random.uniform() * count)
    for (let i = 0; i < DAYS_IN_A_ROW && drawn.length < wanted; i++)
      drawn.push((first + i) % count)
  }
  return drawn
}

/** One order that opened a position: what it cost with its fee, and how its size grows with the account. */
export interface Sized {
  stake: Micros
  scaling: Scaling
}

/** What a day makes of an account: what it is worth at the end of the day, given what it is worth at the start. */
export type DayOutcome = (worth: number) => number

/**
 * How much of the edge of a test the days have when they are played again: all of it, half
 * of it, or none. With half, every contract makes less by half of what a contract of its
 * strategy made on average. With none, by so much that a contract on average loses its fee
 * and no more, which is what buying at fair prices does. Where the test itself did no better
 * than that, nothing is taken off.
 */
export type Edge = "whole" | "half" | "none"

/** What the book keeps of one day with a trade. */
interface Day {
  /** What it made in the account as it was. */
  made: number
  /** Its orders that have a size: what each made for a hundredth of a contract, how its size grows, and whose it is. */
  orders: [made: number, scaling: Scaling, part: number][]
  /** What its orders without a size made. It is the same in every account. */
  fixed: number
}

/** The orders of one strategy: how many, and what each made and paid in fees for a hundredth of a contract, added up. */
interface Average {
  orders: number
  made: number
  fees: number
}

/**
 * Keeps what every market made, under the day it began on, so that the day can be
 * played again in an account of another size.
 *
 * A market's profit is shared among the orders that opened its positions, by what
 * they cost. In another account each order has the size that the same settings
 * give it there, to the hundredth of a contract, and it makes that much more or
 * less. The whole day is taken as that many times larger or smaller, from its first
 * trade to its last.
 *
 * Where the day buys less than `COUNTED`, every hundredth of a contract is counted:
 * an account that cannot pay for one does not trade. Where the day buys more, its
 * profit is read from a row of account sizes that were worked out ahead of time, on
 * the straight line between the two nearest. That is at most a hundredth of a
 * contract for each order off, a little more right where an order reaches a bound.
 * An account beyond either end of that row is counted order by order, and so is every
 * account that has a smallest trade: there an order jumps from nothing to that size. And so is
 * a day that buys less than `COUNTED` where orders share a look at a book: there a larger
 * account can leave a later order less.
 */
export function dayBook(days: number): {
  /**
   * A market that began on `day` and made `profit` in all, with the orders that opened its
   * positions. `by` says which strategy traded it and what it paid in fees.
   */
  add: (
    day: number,
    profit: Micros,
    orders: readonly Sized[],
    by?: { part: number; fees: Micros }
  ) => void
  /** One outcome for each day, for an account that started the run with `start`. */
  outcomes: (start: Micros, edge?: Edge) => DayOutcome[]
} {
  const book: (Day | undefined)[] = Array.from({ length: days })
  const averages: Average[] = []
  return {
    add(day, profit, orders, { part, fees } = { part: 0, fees: 0 }) {
      const staked = orders.reduce((sum, { stake }) => sum + stake, 0)
      if (!(staked > 0)) return
      const one = (book[day] ??= { made: 0, orders: [], fixed: 0 })
      const average = (averages[part] ??= { orders: 0, made: 0, fees: 0 })
      for (const { stake, scaling } of orders) {
        const share = (profit * stake) / staked
        const was = sizeAt(scaling, 1)
        one.made += share
        if (was === 0) {
          // It had no size that the account explains: it makes the same in every account.
          one.fixed += share
          continue
        }
        one.orders.push([share / was, scaling, part])
        average.orders++
        average.made += share / was
        average.fees += (fees * stake) / staked / was
      }
    },
    outcomes(start, edge = "whole") {
      const less = averages.map(({ orders, made, fees }) =>
        orders === 0 || edge === "whole"
          ? 0
          : Math.max(0, edge === "half" ? made / 2 : made + fees) / orders
      )
      let worth = start
      return book.map((day): DayOutcome => {
        if (!day) return (now) => now
        // What the account was worth when this day began, by the days before it.
        const was = worth
        worth += day.made
        const made = profitIn(
          day.orders.map(([each, scaling, part]) => [
            each - (less[part] ?? 0),
            scaling,
          ]),
          day.fixed
        )
        return (now) =>
          now > 0 && was > 0 ? Math.max(0, now + made(now / was)) : now
      })
    },
  }
}

/** What a day with these orders makes in an account `scale` times as large as it was. */
function profitIn(
  orders: readonly [made: number, scaling: Scaling][],
  fixed: number
): (scale: number) => number {
  const counted = (scale: number): number =>
    orders.reduce(
      (sum, [made, scaling]) => sum + made * sizeAt(scaling, scale),
      fixed
    )
  if (orders.some(([, { floor }]) => floor > 1)) return counted
  /** What it makes, and how much it buys, in an account of each of the sizes in `SCALES`. */
  const profits = new Float64Array(SCALES.length).fill(fixed)
  const bought = new Float64Array(SCALES.length)
  for (const [made, scaling] of orders)
    for (let i = 0; i < SCALES.length; i++) {
      const size = sizeAt(scaling, SCALES[i] ?? 1)
      profits[i] = (profits[i] ?? 0) + made * size
      bought[i] = (bought[i] ?? 0) + size
    }
  const last = profits.length - 1
  const [smallest, least] = [SCALES[0] ?? 1, profits[0] ?? 0]
  const largest = SCALES[last] ?? 1
  // From this size of account on the day buys so much that a hundredth of a contract hardly counts.
  const large = bought.findIndex((qty) => qty >= COUNTED)
  const limit = SCALES[large < 0 ? last : large] ?? 1
  // Below it: the account in which each hundredth of the day is first bought, and what that hundredth makes.
  const steps: [scale: number, made: number][] = []
  const isShared = orders.some(([, { behind }]) => behind !== undefined)
  for (const [made, scaling] of isShared ? [] : orders) {
    for (let qty = sizeAt(scaling, smallest) + 1; ; qty++) {
      const scale = scaleFor(scaling, qty)
      if (!(scale < limit)) break
      steps.push([scale, made])
    }
  }
  steps.sort((a, b) => a[0] - b[0])
  const from = Float64Array.from(steps, ([scale]) => scale)
  /** What the day has made once the account is large enough for this step. */
  const sums = new Float64Array(steps.length)
  let sum = least
  steps.forEach(([, made], i) => {
    sum += made
    sums[i] = sum
  })
  return (scale) => {
    if (!(scale >= smallest && scale < largest)) return counted(scale)
    if (scale < limit) {
      if (isShared) return counted(scale)
      // How many of the steps this account has reached.
      let [low, high] = [0, from.length]
      while (low < high) {
        const middle = (low + high) >>> 1
        if ((from[middle] ?? Infinity) <= scale) low = middle + 1
        else high = middle
      }
      return low > 0 ? (sums[low - 1] ?? least) : least
    }
    const at = (Math.log10(scale) + SCALE_POWERS) * SCALE_STEPS
    // A scale just below the largest can be the largest once its logarithm is rounded.
    const i = Math.min(last - 1, Math.max(0, Math.floor(at)))
    const [a, b] = [profits[i] ?? 0, profits[i + 1] ?? 0]
    const [below, above] = [SCALES[i] ?? 1, SCALES[i + 1] ?? 1]
    return a + ((b - a) * (scale - below)) / (above - below)
  }
}

/**
 * What the account could have ended with, had the same days come in another
 * order, some of them twice and some not at all. Each day that is drawn makes of
 * the account what `days` says for the worth it has by then.
 */
export function rangeOf(
  start: Micros,
  days: readonly DayOutcome[],
  random: Random,
  paths = PATHS
): AccountRange {
  const ends = Array.from({ length: paths }, () => {
    let worth: number = start
    for (const day of drawDays(days.length, random))
      worth = days[day]?.(worth) ?? worth
    return Math.round(worth)
  }).sort((a, b) => a - b)
  /** What this share of the paths ended at or below. */
  const at = (share: number): Micros =>
    ends[Math.max(0, Math.ceil(share * paths) - 1)] ?? start
  return {
    paths,
    low: at(0.05),
    middle: at(0.5),
    high: at(0.95),
    profitable: ends.filter((end) => end > start).length / paths,
  }
}
