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
 *   buy there, less what the account took before at that price. That is gone for as long as the
 *   book shows the price, as at the bot's paper exchange: also behind a better one, until the
 *   best price is a worse one. The data has no other price than the best one, so a book counts
 *   here as one that shows every price behind it.
 *   The size of a trade is held against the look before anything else is, as the bot
 *   does with its book (`withinBook`): that is the whole order, also the part that sets off
 *   what is held, and for a rule that bids first all that the turn buys. An order that waits
 *   for somebody takes nothing from a book, so it is not held to one. What a bid left is bought
 *   when its time is over, from what the others have left of the look by then. For a series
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
 * The range and the K scores say what the same days could have brought in another order. A day
 * is not played again as a growth factor: a day that doubled a small account does not double a
 * large one that buys all that the books offer, and it does nothing for one that cannot pay for
 * a hundredth of a contract. So the account writes down what its rules asked for (`day-book.ts`),
 * and a day that is drawn again is traded again, order by order (`day-again.ts`).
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
import { tradeFee } from "../fees"
import type { FeeSchedule, Side } from "../market"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import {
  askedTrade,
  DEFAULT_MONEY,
  edgeFollowing,
  followsEdge,
  stakeBeside,
  stakeOn,
  stakesOfHour,
} from "../money"
import type { BotMoney } from "../money"
import type { Order, OrderRequest, Position } from "../orders"
import { growsFrom, stakeShares } from "../plan-legs"
import type { PlanMarket } from "../plan-legs"
import { applyFill, flatPosition, settlePosition } from "../risk/account"
import { leavesOnlyAtLine } from "../rule"
import type { Rule } from "../rule"
import { onYesScale } from "../rules/side"
import { isStakeProbe, stakeLimit, takeLimit } from "../rules/signal"
import { newYorkDay, newYorkDayStart } from "../time"
import { CONTRACT, MOST_QTY, qtyFromContracts } from "../units"
import type { Micros, Qty } from "../units"
import { standingOf } from "./contract-books"
import { dayBook, leftOf } from "./day-book"
import type {
  BookLook,
  DayAsk,
  DayBook,
  DayContract,
  DayOrder,
  DayOutcome,
  DaySeat,
  Opened,
  Taker,
} from "./day-book"
import { kScoresOf } from "./k-scores"
import { contractsOf, hourName } from "./ladder-hour"
import { asideFor, letOut, paidBy, sideOf } from "./order-cash"
import type { ReplaySettings, ReplaySteps } from "./replay"
import { sinceTurn } from "./rule-engine"

const HOUR = 3_600_000
/** Days are drawn again in runs of a week, so that a weekend stays next to its Friday. */
export const DAYS_IN_A_ROW = 7
/** How many times the days are drawn again. */
export const PATHS = 2_000
/** With fewer days that traded, drawing them again says nothing. */
export const MIN_DAYS_TO_DRAW = 20
const MAX_CURVE_POINTS = 400
/** Mixed into the run's seed, so that picking looks at the book moves no number that draws days. */
const OFFER_MARK = 0x4f46_4652
type Hooks = Required<Pick<ReplaySettings, "sizeOf" | "fit">>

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

/** What `qty` of an order costs at its own price, with its fee. */
function stakeOf(order: Priced, qty: Qty, fees: FeeSchedule): Micros {
  const paid = paidBy(order)
  const liquidity = order.postOnly ? "maker" : "taker"
  return paid * qty + tradeFee(paid, qty, fees, liquidity)
}

/** What made an order smaller: the largest order, the cash at hand, or what the book offered. */
type Cut = "capped" | "trimmed" | "book" | null

/** What the account wrote down about an order that went out, for the moment it trades. */
interface Sent {
  order: DayOrder
  /** For an order that opens a position, or takes from one of the other side in a turn. Null for any other. */
  buys: {
    qty: Qty
    /** The edge that the rule expected of one contract. Null when it had no odds. */
    edge: Micros | null
    /** For the part of it that opens a position. Null when all of it sets off what is held. */
    opens: {
      opened: Opened
      cut: Cut
      /** Whether it is larger than the best price usually offers. */
      isBeyond: boolean
    } | null
  } | null
}

/** What the sizer said the last time it was asked for one side. */
interface Answer {
  ask: DayAsk
  /** What the rule was told: no more than the look at the book had left. */
  qty: Qty
  /** Whether the look made the size smaller. */
  isCut: boolean
  /** The edge that the rule expects of a contract, when the stakes follow it. */
  edge: Micros | null
  /** The order that buys it at once. Null for a rule whose orders wait. */
  take: TakeOrder | null
  /** The signal as one contract, for when no order can go out. Null when nobody could say what an order would have made. */
  unbought: () => UnboughtContract | null
}

type TakeOrder = Pick<OrderRequest, "ticker" | "book" | "price">

/** What the rule expected of all that a market bought. */
interface Expected {
  orders: number
  qty: Qty
  edge: Micros
}

/** One contract in the books of the account, whichever parts trade it. */
interface ContractInAccount {
  bars: MarketBars
  /** Its name in the book of days. */
  day: DayContract
  /** Whether its result has come to one of the parts. */
  isOver: boolean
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
  /** `signalOf` the turn whose order went out last. */
  sentTurn?: string
  /** The newest size for each side. A turn that bids first sends both of its orders by one of them. */
  answers: Partial<Record<Side, Answer>>
  /** Its orders that are out, by name. */
  sent: Map<string, Sent>
  /** How many of its fills are taken in. */
  taken: number
  /** The orders that opened its positions. */
  opened: Opened[]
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
  opened: [],
  expected: { orders: 0, qty: 0, edge: 0 },
  unbought: new Map(),
})

/** A part while the account runs. */
interface Player {
  part: Omit<AccountPart, "markets">
  /** The series of its first market. Null before it has one. */
  series: string | null
  /** How many of its markets have begun. */
  begun: number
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

const newPlayer = (part: Player["part"]): Player => ({
  part,
  series: null,
  begun: 0,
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
  /** Its name in the book of days. */
  day: DaySeat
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

/** More markets than a part ever has: a place is the part's number times this, and then its market's. */
const PLACES = 1e9

const takenBy = ({ qty }: Taker): Qty => qty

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
  return aloneIn(runSetAccount({ ...run, parts: [alone] }))
}

/** The result of an account with one part, without the list of parts. */
export function aloneIn({ parts, ...result }: SetAccountResult): AccountResult {
  const edge = parts[0]?.edge
  return { ...result, ...(edge && { edge }) }
}

/** Several strategies that trade one account. The head of this file says what they share. */
export const runSetAccount = (input: SetAccountInput): SetAccountResult =>
  playSetAccount(input).result

/** What a played account comes to, with its days to trade them again. */
interface Played {
  result: SetAccountResult
  days: DayBook
}

/** `runSetAccount`, with its days to trade them again. */
export function playSetAccount({ basis, ...input }: SetAccountInput): Played {
  const account = startSetAccount(input)
  account.add(input.parts.map(({ markets }) => markets))
  return account.end(basis)
}

/** An account whose markets come one day after another, so that nobody has to hold all of them. */
export interface RunningAccount {
  /**
   * Trades on to the first open of what is still to come.
   *
   * @param markets More markets of each part, in the order of the parts.
   * @param opensFrom No market that is added later opens before this. Infinity for the last ones.
   */
  add: (markets: readonly (readonly TestMarket[])[], opensFrom?: number) => void
  /** Trades what is left, and sums up. Once only. */
  end: (basis?: SetAccountInput["basis"]) => Played
}

/**
 * `playSetAccount` for markets that come day by day. However they are cut into days, the
 * result is the same (`day-by-day.test.ts`), as long as `opensFrom` is true.
 */
export function startSetAccount(
  input: Omit<SetAccountInput, "parts" | "basis"> & {
    parts: readonly Omit<AccountPart, "markets">[]
  }
): RunningAccount {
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
    { bars, looks }: ContractInAccount,
    side: Side,
    ts: number
  ): BookLook | null => {
    const last = looks[side]
    if (last?.ts === ts) return last
    const sizes = offers[seriesOf(bars.ticker)] ?? []
    const offer = sizes[Math.floor(looksAt.uniform() * sizes.length)]
    if (offer === undefined) return null
    const takers: Taker[] = []
    const behind: Taker[] = []
    const book = side === "yes" ? "bid" : "ask"
    for (const taker of last ? [...last.takers, ...last.behind] : []) {
      const { overTs, shown } = taker
      // The book does not show yet what an order takes that is still on its way.
      if (overTs >= ts) takers.push(taker)
      else if (shown !== null) {
        // What one took is gone for as long as the book shows its price: the bot's paper exchange counts so (`show` in `paper-exchange.ts`).
        const since = Math.max(overTs, last?.ts ?? 0)
        const at = standingOf(bars, { book, price: shown }, since, ts)
        if (at === "best") takers.push(taker)
        else if (at === "behind") behind.push(taker)
      }
    }
    return (looks[side] = { ts, offer, takers, behind })
  }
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

  const starts = dayStarts(from, to)
  const byDay = dayBook(
    starts.length,
    // A result that comes in at midnight belongs to the day that just ended.
    (closeTs) => dayAt(starts, closeTs - 1),
    { money, most, minTrade }
  )

  /**
   * Takes in what a part traded on a market since the last time: into what the
   * account holds there, and into the counts. An order that went out and bought
   * nothing is in no count.
   */
  const takeIn = (
    { contracts, notes }: Pick<Seat, "contracts" | "notes">,
    steps: ReplaySteps,
    ts: number
  ): void => {
    const fills = steps.fills()
    for (; notes.taken < fills.length; notes.taken++) {
      const fill = fills[notes.taken]
      if (fill === undefined) break
      const books = contracts.find(({ bars }) => bars.ticker === fill.ticker)
      if (books) books.position = applyFill(books.position, fill)
      const one = notes.sent.get(fill.clientId)
      if (one === undefined) continue
      notes.sent.delete(fill.clientId)
      byDay.over(one.order, ts, fill.price)
      const { buys } = one
      if (buys === null) continue
      const { expected } = notes
      notes.expected =
        expected === null || buys.edge === null
          ? null
          : {
              orders: expected.orders + 1,
              qty: expected.qty + buys.qty,
              edge: expected.edge + (buys.edge * buys.qty) / CONTRACT,
            }
      if (buys.opens === null) continue
      const { opened, cut, isBeyond } = buys.opens
      orders++
      count(cut, 1)
      if (isBeyond) beyond++
      notes.opened.push(opened)
    }
    if (notes.sent.size === 0) return
    const out = steps.entries()
    for (const [name, { order }] of notes.sent) {
      // A replay does not list the orders that sell.
      if (order.isSale) continue
      if (out.some(({ clientId }) => clientId === name)) continue
      notes.sent.delete(name)
      byDay.over(order, ts, null)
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
        const { bars, position, day } = one
        if (day.hour !== name) return []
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

  /** @param stepsOf The replay that the hooks are for. It is there by the time they are called. */
  const hooksOf = (
    about: Omit<Seat, "ts" | "steps">,
    stepsOf: () => ReplaySteps
  ): Hooks => {
    const { place, player, market, day, contracts, notes } = about
    const { part } = player
    const { fees } = part
    const inTurns = part.rule.every !== undefined
    const everyMs = (part.rule.every ?? 0) * 1_000
    /** One signal is one entry in `unbought`, whichever order of its turn was refused: `signalName` in the bot. */
    const signalOf = (side: Side, ts: number): string =>
      inTurns ? String(ts - sinceTurn(everyMs, market.closeTs, ts)) : side
    const on = (ticker: string): ContractInAccount => {
      const books = contracts.find(({ bars }) => bars.ticker === ticker)
      if (!books) throw new Error(`${ticker} is no contract of this market.`)
      return books
    }
    /** What the account is worth, with what this seat's contracts made since the last step. */
    const worthNow = (): Micros =>
      contracts.reduce(
        (sum, { position, counted }) =>
          sum - madeOn(counted) + madeOn(position),
        worth
      )
    /**
     * Writes down an order that does not go out: an account of another size may send it.
     *
     * @param later The look of this moment, for what the bid of a turn left.
     */
    const notSent = (
      ask: DayAsk,
      order: TakeOrder | null,
      ts: number,
      later: BookLook | null = null
    ): void => {
      // Nobody knows when a rule would have sold what it did not buy. A stop line is the one way out
      // that does not go by what was paid: the sale that the test made is the moment for any account.
      if (order === null || !leavesOnlyAtLine(part.rule)) return
      const met = stepsOf().meets(order)
      if (met === null) return
      const { book, price, ticker } = order
      const takers = later?.takers
      const one = { ts, book, price, postOnly: false, ask, takers }
      const over = { overTs: met.ts, met: met.price }
      const left = byDay.notSent(day, on(ticker).day, one, over)
      const { ts: overTs, shown } = met
      const taker = { order: left, qty: 0, overTs, shown }
      ;(later ?? ask.look)?.takers.push(taker)
    }
    return {
      sizeOf(...asked) {
        const [rule, side, price, view] = asked
        const { ts } = view
        takeIn(about, stepsOf(), ts)
        // A rule that buys in turns asks once a turn, and every turn is a trade of its own.
        if (inTurns) notes.isRefused = false
        const { ticker } = view.spec
        const books = on(ticker)
        const now = worthNow()
        const arrived = arrivedAt(player, ts)
        const shares = stakeShares(part, arrived)
        const trade = askedTrade(sizing.kind, ...asked)
        // `day-again.ts` reads it off the rule again.
        const { isByModel: _, ...kept } = trade
        const stake = (lying: Parameters<typeof stakeBeside>[3]): Qty =>
          stakeBeside(money, now, trade, lying, shares)
        const hour =
          market.kind === "ladder"
            ? onHour(market, place, stepsOf().positions())
            : null
        // Made-up odds of the stake: what a stake would be by them, and no ask of the rule.
        if (isStakeProbe(view)) return stake({ held: null, own: null })
        const wanted = stake({
          held: hour
            ? hour.held[side]
            : stakeOn(side, books.position, ordersOn(books, place)),
          own: hour ? hour.own[side] : stakeOn(side, view.position, []),
        })
        // What the bid of a turn left is sized again by its model (`afterBid`). `fit` goes by the
        // ask of the turn, and `day-again.ts` also by this one, for a size in another account.
        if (
          rule.stakeModelVersion !== undefined &&
          inTurns &&
          notes.sentTurn === signalOf(side, ts)
        ) {
          const turn = notes.answers[side]
          if (turn) {
            const rest = { ...kept, ...shares, ts, side, look: null }
            const { at: again } = byDay.ask(day, books.day, rest)
            turn.ask = { ...turn.ask, again }
          }
          return wanted
        }
        // Odds that do not beat the price have no stake in an account of any size.
        const isAsked = sizing.kind !== "kelly" || trade.kelly > 0
        const takes = takesFromBook(rule)
        const look = takes && isAsked ? lookOn(books, side, ts) : null
        const qty =
          look === null ? wanted : Math.min(wanted, leftOf(look, takenBy))
        const worst = takes ? takeLimit(rule, side, price, view) : null
        // As `entryOrder` caps it, for the order that the money kept back.
        const most =
          sizing.kind === "kelly" && rule.stakeModelVersion !== undefined
            ? stakeLimit(rule, side, price, view)
            : null
        const limit =
          worst === null || most === null ? worst : Math.min(worst, most)
        const take: TakeOrder | null =
          limit === null
            ? null
            : {
                ticker,
                book: side === "yes" ? "bid" : "ask",
                price: onYesScale(side, limit),
              }
        if (isAsked) {
          const ask = byDay.ask(day, books.day, {
            ...kept,
            ...shares,
            ts,
            side,
            look,
          })
          if (qty === 0) notSent(ask, take, ts)
          else
            notes.answers[side] = {
              ask,
              qty,
              isCut: qty < wanted,
              edge: follows ? expectedEdge(rule, side, view) : null,
              take,
              unbought: () => unboughtContract(rule, side, view),
            }
        }
        if (wanted > 0) {
          // When the orders ahead take all of it, the bot asks for nothing either, and it is no trade that the money left out.
          if (qty > 0) player.lowest = Math.min(player.lowest, arrived)
          return qty
        }
        // When enough is held already, the size is at work, and no trade is left out.
        if (!(stake({ held: null, own: null }) > 0)) leaveOut(notes, "no stake")
        return 0
      },
      fit(order, ts, own, entries) {
        takeIn(about, stepsOf(), ts)
        const books = on(order.ticker)
        const { book, price, postOnly, clientId, ticker } = order
        // The sale at a stop line is the one order of a rule in turns that only sells. It is no turn and no signal.
        const buysInTurns = inTurns && !order.reduceOnly
        const side = sideOf(order)
        const mine = contracts.reduce(
          (sum, { position, counted }) =>
            sum +
            madeOn(position) -
            position.cost -
            (madeOn(counted) - counted.cost),
          0
        )
        const allowed = letOut(
          order,
          {
            own,
            ownOut: entries,
            held: books.position,
            out: [...ordersOn(books, place), ...entries],
            cash: cash + mine - (aside - books.aside),
            inTurns: buysInTurns,
            fees,
          },
          { most, minTrade }
        )
        const { wanted, cut } = allowed
        // A rule that does not buy in turns opens a position or sells what it holds. A sale at the
        // stop line may go out while a bid of its turn is still there, and is no part of its ask.
        const answer =
          buysInTurns || (wanted > 0 && !order.reduceOnly)
            ? notes.answers[side]
            : undefined
        const ask = answer?.ask ?? null
        // What the bid of a turn left goes out later than the turn asked. By then others may have
        // taken from its look: the bot asks for all of it, and the exchange has only the rest.
        const asked = postOnly ? null : (ask?.look ?? null)
        const isLater = asked !== null && asked.ts !== ts
        const later = isLater ? lookOn(books, side, ts) : null
        const goes =
          asked === null || later === null
            ? allowed.goes
            : Math.min(
                allowed.goes,
                leftOf({ ...later, offer: asked.offer }, takenBy)
              )
        const isShort = goes < allowed.goes
        // What sets off what is held goes first.
        const opens = Math.max(0, allowed.opens - (allowed.goes - goes))
        const send = (buys: Sent["buys"]): Qty => {
          // Its turn had the money after all, even where the bid was refused.
          if (buysInTurns) {
            notes.unbought.delete(signalOf(side, ts))
            notes.sentTurn = signalOf(side, ts)
          }
          const takers = later?.takers
          const one = { ts, book, price, postOnly, ask, takers }
          const sent = byDay.out(day, books.day, one)
          notes.sent.set(clientId, { order: sent, buys })
          if (!postOnly) {
            // Says at the look of this moment what the order takes there, for the orders after it.
            const { ts: overTs, shown } = stepsOf().meets(order) ?? {
              ts,
              shown: null,
            }
            const taker = { order: sent, qty: goes, overTs, shown }
            lookOn(books, side, ts)?.takers.push(taker)
          }
          return goes
        }
        if (goes === 0 && answer)
          notSent(
            answer.ask,
            postOnly ? answer.take : { ticker, book, price },
            ts,
            later
          )
        // It had the money and found nothing, which is in no count.
        if (goes === 0 && isShort) {
          if (buysInTurns) notes.unbought.delete(signalOf(side, ts))
          return 0
        }
        const edge = answer?.edge ?? null
        if (wanted === 0) {
          if (goes === 0) return 0
          return send(buysInTurns ? { qty: goes, edge, opens: null } : null)
        }
        if (goes > 0 && opens === 0) {
          // It opens nothing, but it goes out, so the measured edge counts it. The bot does the same.
          notes.isRefused = false
          return send({ qty: goes, edge, opens: null })
        }
        if (goes === 0) {
          // What the bid of a turn left. The bid bought the rest of it, so the turn is no trade that was left out.
          if (answer && order.qty < answer.qty) return 0
          leaveOut(notes, "no cash")
          const signal = follows ? (answer?.unbought() ?? null) : null
          if (signal !== null)
            notes.unbought.set(signalOf(side, ts), {
              ...signal,
              side,
              bars: books.bars,
            })
          return 0
        }
        notes.isRefused = false
        // Whether the order trades is not known yet. It is counted when it does.
        return send({
          qty: goes,
          edge,
          opens: {
            // What the part itself holds is set off and opens nothing. What another part holds is set off too, and this part opens that.
            opened: {
              stake: stakeOf(order, opens, fees),
              qty: opens,
              worth: worthNow(),
            },
            // The book is no reason to keep an order back: the bot sends what it offers, however little that is.
            cut: cut ?? (answer?.isCut || isShort ? "book" : null),
            isBeyond: !ask?.look && opens > offered,
          },
        })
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
    const { steps, market, player, contracts, day } = seat
    takeIn(seat, steps, ts)
    for (const books of contracts) {
      if (ts >= market.closeTs) {
        // The result pays for all that the account holds there, whichever part gets there first.
        if (books.position.qty !== 0)
          books.position = settlePosition(books.position, books.bars.result)
        books.isOver = true
        byDay.result(books.day, day)
      }
      const { position, counted } = books
      const out = ordersOn(books)
      if (position === counted && out.length + books.aside === 0) continue
      const needs = asideFor(out, position, player.part.fees)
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
      const hour = bars.kind === "above" ? hourName(bars) : null
      return (
        accountOn.get(nameOf(bars)) ?? {
          bars,
          // Not the bars themselves: the book of days stays until the end, and they would stay with it.
          day: { bars: { result: bars.result, closeTs: bars.closeTs }, hour },
          isOver: false,
          position: flat,
          counted: flat,
          aside: 0,
          looks: {},
          seats: [],
        }
      )
    })
    const { part } = player
    const day: DaySeat = {
      part: players.indexOf(player),
      place,
      rule: part.rule,
      fees: part.fees,
      hour: market.kind === "ladder" ? market.ticker : null,
    }
    const about = { place, market, player, day, contracts, notes: newNotes() }
    const steps: ReplaySteps = part.start(
      market,
      hooksOf(about, () => steps)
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

  /** Closes the books of a part on a market that is over. */
  const leave = (seat: Seat): void => {
    const { player, contracts, steps, notes, day } = seat
    for (const books of contracts) {
      books.seats = books.seats.filter((one) => one !== seat)
      if (books.seats.length > 0) continue
      accountOn.delete(nameOf(books.bars))
      // A part that is done and holds nothing does not wait for the result. An account of another size may hold something.
      if (!books.isOver) byDay.result(books.day, day)
      byDay.made(books.day, madeOn(books.position))
    }
    const done = steps.result()
    const made = steps
      .positions()
      .reduce((sum, position) => sum + madeOn(position), 0)
    const paid = done.trades.reduce((sum, { fees }) => sum + fees, 0)
    trades.push(...done.trades)
    player.fees += paid
    player.trades += done.trades.length
    player.made += made
    missed += done.missed
    byDay.count(day.part, made, paid, notes.opened)
    if (follows) measure(seat, made)
  }

  /** Markets that have not begun, the first to open first. Of one moment in the order of the set, then by `byOpen`. */
  let waiting: { player: Player; market: TestMarket; at: number }[] = []

  /** Trades all that happens before `until`. */
  const tradeOn = (until: number): void => {
    let opened = 0
    for (;;) {
      const [first, next] = [table[0], waiting[opened]]
      // A market sits down before anything happens at or after its open.
      if (
        next &&
        next.market.openTs < until &&
        (!first || next.market.openTs <= first.ts)
      ) {
        const { player, market, at } = next
        enter(player, market, at * PLACES + player.begun++)
        opened++
        continue
      }
      if (!first || first.ts >= until) break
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
    waiting = waiting.slice(opened)
  }

  const add: RunningAccount["add"] = (markets, opensFrom = Infinity) => {
    for (const [at, player] of players.entries()) {
      const more = markets[at] ?? []
      const [first] = more
      if (first) player.series ??= seriesOf(first.ticker)
      for (const market of more) waiting.push({ player, market, at })
    }
    waiting.sort(
      (a, b) =>
        a.market.openTs - b.market.openTs ||
        a.at - b.at ||
        byOpen(a.market, b.market)
    )
    tradeOn(opensFrom)
  }

  const end: RunningAccount["end"] = (basis) => {
    tradeOn(Infinity)
    const trading = players.filter(({ series }) => series !== null)
    /** The series whose books the orders take from. */
    const taken = new Set(
      trading
        .filter(({ part }) => takesFromBook(part.rule))
        .flatMap(({ series }) => series ?? [])
    )
    /** How many looks at the books of each of them. */
    const looks = [...taken].map((series) => offers[series]?.length ?? 0)
    /** Whether no order of the run can buy more than a look showed. */
    const isHeldToBooks =
      trading.every(({ part }) => takesFromBook(part.rule)) &&
      looks.every((count) => count > 0)

    const path = pathOf(start, moves, from, to)
    const tradesOn = new Map<string, number>()
    for (const { entryTs } of trades) {
      const day = newYorkDay(entryTs)
      tradesOn.set(day, (tradesOn.get(day) ?? 0) + 1)
    }
    const days = path.days.length
    const outcomes =
      tradesOn.size < MIN_DAYS_TO_DRAW ? null : byDay.outcomes(start)
    const result: SetAccountResult = {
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
          ...(basis && {
            basis: {
              ...basis,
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
    return { result, days: byDay }
  }
  return { add, end }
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
