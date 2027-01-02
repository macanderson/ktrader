/**
 * Two bots with the same rule at two paces (`Rule.pace`), on the same windows: what deciding at
 * every change is worth, after fees, for one window at the same stake. A rule that waits for
 * its minute (`entry.waitsForMinute`) is held the same way against the one that does not: it
 * stands in the place of the fast one.
 *
 * The unit is the window, which is one contract, and not the trade: a faster rule trades where
 * the slow one does not, and those trades are most of what it is about. A window in which
 * neither traded counts as zero, so the difference is what a whole window more is worth.
 *
 * Only windows that both bots watched count, and only once every trade of both there is over.
 * Windows that close together share their luck, as coins rise and fall together: they are one
 * observation (`moments`). Both bots need the same stake, or the difference is that of the
 * stakes: `PairedArm.stake` shows it.
 *
 * It is the tool of a test that is written down before its first result: how many windows there
 * are to be (`windowsNeeded`), and the bars. So it gives no verdict. Read before its end, it only
 * says how far the test is.
 */
import { normInv } from "../math/normal"
import { studentCdf, studentInv } from "../math/student"
import type { Micros, Qty } from "../units"
import { readRuns } from "./bot-look"
import type { LookedRun, LookSpan } from "./bot-look"
import type { KeptTurn } from "./turn-counts"

/** What closes in the same quarter of an hour closes together. No series here is shorter. */
const TOGETHER_MS = 15 * 60_000
/** When the windows of a moment close. */
const closeOf = (moment: number): number => (moment + 1) * TOGETHER_MS

export interface PacedBot {
  runs: readonly LookedRun[]
  /** The turns it kept: they name the windows that it watched. */
  turns: readonly Pick<KeptTurn, "ticker" | "turn">[]
}

export interface PairedArm {
  /** The windows in which it sent an order to buy, and those in which it bought something. */
  asked: number
  bought: number
  /** Its orders to buy: what they asked for and what they got. A bid that is followed by a purchase asks twice. */
  orders: number
  contractsAsked: Qty
  contracts: Qty
  /** What a contract cost on average, in price units and without the fee. Null when it bought nothing. */
  price: number | null
  /** What it put on a window in which it bought, on average, without the fees. Null the same way. */
  stake: Micros | null
  fees: Micros
  /** What it made after fees. */
  net: Micros
  /** The largest fall of `net` from a high, window after window. */
  fall: Micros
}

export interface PairedDifference {
  /** What the fast one made more in a window, on average, over all windows. */
  average: Micros
  /** How far that can be off, with 95% certainty. */
  margin: Micros
  /** It is at least this much, with 95% certainty. This is what a bar of the test is held against. */
  atLeast: Micros
  /** How likely luck alone puts the fast one this far ahead when the pace is worth nothing. */
  luck: number
  /** How much the difference of one moment scatters, for `windowsNeeded`, in the same unit for a window. */
  spread: Micros
}

export interface Paired {
  /** Windows that both watched and that are over. */
  windows: number
  /** The moments at which they closed. */
  moments: number
  /** Windows that both watched with a trade that waits for its result. They are in nothing else here. */
  waiting: number
  /** The windows in which both bought, and those of one alone with what it made there. */
  both: number
  onlyFast: { windows: number; net: Micros }
  onlySlow: { windows: number; net: Micros }
  fast: PairedArm
  slow: PairedArm
  /** Null below two moments, and while nothing differs. */
  difference: PairedDifference | null
}

/** What a bot did in one window. */
interface Window {
  orders: number
  contractsAsked: Qty
  contracts: Qty
  value: Micros
  fees: Micros
  /** Null while some of it is open. */
  net: Micros | null
}

const NOTHING: Window = {
  ...{ orders: 0, contractsAsked: 0, contracts: 0 },
  ...{ value: 0, fees: 0, net: 0 },
}

function windowsOf(
  runs: readonly LookedRun[],
  span: LookSpan
): Map<string, Window> {
  const found = new Map<string, Window>()
  const change = (ticker: string, by: (one: Window) => Window): void => {
    found.set(ticker, by(found.get(ticker) ?? NOTHING))
  }
  const { orders, trades } = readRuns(runs, span)
  for (const { line } of orders)
    change(line.ticker, (one) => ({
      ...one,
      orders: one.orders + 1,
      contractsAsked: one.contractsAsked + line.order.qty,
    }))
  for (const { trade } of trades)
    change(trade.ticker, (one) => ({
      ...one,
      contracts: one.contracts + trade.bought.qty,
      value: one.value + trade.bought.value,
      fees: one.fees + trade.fees,
      net: one.net === null || trade.pnl === null ? null : one.net + trade.pnl,
    }))
  return found
}

/** When each window that the bot watched was over, about. */
function watchedBy(turns: PacedBot["turns"]): Map<string, number> {
  const last = new Map<string, number>()
  for (const { ticker, turn } of turns)
    last.set(ticker, Math.max(last.get(ticker) ?? 0, turn))
  return last
}

const add = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0)

function armOf(windows: readonly Window[]): PairedArm {
  const sumOf = (of: (one: Window) => number): number => add(windows.map(of))
  const bought = windows.filter(({ contracts }) => contracts > 0).length
  const contracts = sumOf((one) => one.contracts)
  const value = sumOf((one) => one.value)
  let [net, high, fall] = [0, 0, 0]
  for (const one of windows) {
    net += one.net ?? 0
    high = Math.max(high, net)
    fall = Math.max(fall, high - net)
  }
  return {
    asked: windows.filter(({ orders }) => orders > 0).length,
    bought,
    orders: sumOf((one) => one.orders),
    contractsAsked: sumOf((one) => one.contractsAsked),
    contracts,
    price: contracts === 0 ? null : value / contracts,
    stake: bought === 0 ? null : Math.round(value / bought),
    fees: sumOf((one) => one.fees),
    net,
    fall,
  }
}

/** The average of the differences, where those of one moment are one observation. */
function differenceOf(
  windows: readonly { moment: number; more: Micros }[]
): PairedDifference | null {
  const count = windows.length
  const average = add(windows.map(({ more }) => more)) / count
  const moments = new Map<number, number>()
  for (const { moment, more } of windows)
    moments.set(moment, (moments.get(moment) ?? 0) + more - average)
  const free = moments.size - 1
  if (free < 1) return null
  const squares = add([...moments.values()].map((off) => off * off))
  const error = Math.sqrt((squares * moments.size) / free) / count
  if (!(error > 0)) return null
  const both = studentInv(0.975, free)
  const one = studentInv(0.95, free)
  return {
    average: Math.round(average),
    margin: Math.round(both * error),
    atLeast: Math.round(average - one * error),
    luck: 1 - studentCdf(average / error, free),
    spread: Math.round(error * Math.sqrt(count)),
  }
}

/**
 * @param span The windows that close in it. One that closes later is left out, whatever was seen
 * of it: its trades are not in the span, so it would count as a window in which nobody traded.
 */
export function pairedOf(
  fast: PacedBot,
  slow: PacedBot,
  span: LookSpan
): Paired {
  const [quick, steady] = [fast, slow].map(({ runs }) => windowsOf(runs, span))
  const [seenByFast, seenBySlow] = [fast, slow].map(({ turns }) =>
    watchedBy(turns)
  )
  const shared = [...(seenByFast ?? [])]
    .flatMap(([ticker, last]) => {
      const other = seenBySlow?.get(ticker)
      if (other === undefined) return []
      return [
        {
          // The one that watched longer knows better when it was over.
          moment: Math.floor(Math.max(last, other) / TOGETHER_MS),
          fast: quick?.get(ticker) ?? NOTHING,
          slow: steady?.get(ticker) ?? NOTHING,
        },
      ]
    })
    .filter(({ moment }) => closeOf(moment) < span.toTs)
    .sort((a, b) => a.moment - b.moment)
  const over = shared.filter(
    (one) => one.fast.net !== null && one.slow.net !== null
  )
  const has = ({ contracts }: Window): boolean => contracts > 0
  const alone = (own: "fast" | "slow", other: "fast" | "slow") => {
    const windows = over.filter((one) => has(one[own]) && !has(one[other]))
    return {
      windows: windows.length,
      net: add(windows.map((one) => one[own].net ?? 0)),
    }
  }
  return {
    windows: over.length,
    moments: new Set(over.map(({ moment }) => moment)).size,
    waiting: shared.length - over.length,
    both: over.filter((one) => has(one.fast) && has(one.slow)).length,
    onlyFast: alone("fast", "slow"),
    onlySlow: alone("slow", "fast"),
    fast: armOf(over.map((one) => one.fast)),
    slow: armOf(over.map((one) => one.slow)),
    difference: differenceOf(
      over.map((one) => ({
        moment: one.moment,
        more: (one.fast.net ?? 0) - (one.slow.net ?? 0),
      }))
    ),
  }
}

/**
 * How many windows a test needs, so that `atLeast` ends above its bar as often as `power` says
 * when the truth lies `above` that bar. `spread` is that of `PairedDifference`, in the same unit.
 * The number is fixed before the first result, and the test ends there.
 */
export function windowsNeeded({
  spread,
  above,
  power = 0.8,
}: {
  spread: number
  above: number
  power?: number
}): number {
  if (!(spread > 0 && above > 0 && power > 0.5 && power < 1))
    throw new Error(
      "The spread and the distance to the bar have to be above zero."
    )
  return Math.ceil((((normInv(0.95) + normInv(power)) * spread) / above) ** 2)
}
