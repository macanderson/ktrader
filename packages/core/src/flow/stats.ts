/** Live totals per market: who is buying which side, by order size. */
import { SIZE_TIERS } from "../flow"
import type {
  FlowStats,
  ParentOrder,
  SizeTier,
  TierFlow,
  TierThresholds,
} from "../flow"
import type { MarketSpec, Print } from "../market"
import type { Micros } from "../units"
import { createOrderGrouper } from "./parents"
import type { OrderGrouper } from "./parents"
import { countSizes, newSizeHistory, tierThresholds } from "./tiers"
import type { SizeHistory } from "./tiers"

export interface FlowTracker {
  /** The markets to keep track of from now on. Everything about the others is forgotten. */
  follow(markets: readonly MarketSpec[]): void
  /**
   * Returns the orders these prints created or enlarged, oldest first. An order
   * that grew keeps its id. Prints of markets that are not followed are skipped.
   */
  add(prints: readonly Print[]): ParentOrder[]
  /**
   * The last `spanMs` milliseconds up to `now`, or everything since the open
   * when it is 0. Nothing newer than `now` is counted. "Since the open" is only
   * complete when the prints from before the page was loaded were added too.
   */
  stats(ticker: string, spanMs: number, now: number): FlowStats | null
  /** Dollars spent by whales and larger on YES minus NO over the last `seconds`. */
  bigNet(ticker: string, seconds: number, now: number): Micros
  /** Where the size classes of a series start right now. */
  limits(seriesTicker: string): TierThresholds
  /** Recent order sizes by series, to save and start from next time. */
  sizes(): Record<string, SizeHistory>
}

interface Totals {
  tiers: Record<SizeTier, TierFlow>
  /** Effective size bought on each side. */
  size: { yes: Micros; no: Micros }
  sweeps: number
  tailCost: Micros
  orders: number
}

/** Orders are kept by the second. A finished second is added up once, however often it is looked back on. */
interface Second {
  /** When it began. */
  at: number
  orders: ParentOrder[]
  /** Null after a change, until somebody asks. */
  totals: Totals | null
}

interface Followed {
  spec: MarketSpec
  grouper: OrderGrouper
  /** Seconds in which something was traded, oldest first. */
  seconds: Second[]
}

const SECOND = 1_000

function noTotals(): Totals {
  const none = (): TierFlow => ({ yes: 0, no: 0, orders: 0 })
  return {
    tiers: { retail: none(), mid: none(), whale: none(), mega: none() },
    size: { yes: 0, no: 0 },
    sweeps: 0,
    tailCost: 0,
    orders: 0,
  }
}

function addOrder(totals: Totals, order: ParentOrder): void {
  totals.orders += 1
  // A $165,000 order at 99.9¢ can win $165. Mixed in with the rest it would hide everything else.
  if (order.tail) {
    totals.tailCost += order.cost
    return
  }
  const tier = totals.tiers[order.tier]
  tier[order.taker] += order.cost
  tier.orders += 1
  totals.size[order.taker] += order.effective
  if (order.sweep) totals.sweeps += 1
}

function addTotals(totals: Totals, more: Totals): void {
  for (const name of SIZE_TIERS) {
    const tier = totals.tiers[name]
    tier.yes += more.tiers[name].yes
    tier.no += more.tiers[name].no
    tier.orders += more.tiers[name].orders
  }
  totals.size.yes += more.size.yes
  totals.size.no += more.size.no
  totals.sweeps += more.sweeps
  totals.tailCost += more.tailCost
  totals.orders += more.orders
}

function totalsOf(second: Second): Totals {
  if (second.totals) return second.totals
  second.totals = noTotals()
  for (const order of second.orders) addOrder(second.totals, order)
  return second.totals
}

/** Finds the second that contains `ts` or adds it. Almost always it is the newest one. */
function secondOf(seconds: Second[], ts: number): Second {
  const at = Math.floor(ts / SECOND) * SECOND
  const index = seconds.findLastIndex((second) => second.at <= at)
  const known = seconds[index]
  if (known?.at === at) return known
  const added: Second = { at, orders: [], totals: null }
  seconds.splice(index + 1, 0, added)
  return added
}

/** Everything after `start`, up to and including `end`. */
function totalsBetween(
  seconds: readonly Second[],
  start: number,
  end: number
): Totals {
  const totals = noTotals()
  // From the newest back, so that a short look-back is done soon.
  for (let i = seconds.length - 1; i >= 0; i--) {
    const second = seconds[i]
    if (!second || second.at + SECOND <= start) break
    if (second.at > start && second.at + SECOND - 1 <= end) {
      addTotals(totals, totalsOf(second))
    } else {
      // Only part of this second is in the look-back.
      for (const order of second.orders)
        if (order.ts > start && order.ts <= end) addOrder(totals, order)
    }
  }
  return totals
}

/** `saved` holds the order sizes seen earlier, by series. Without it the cold-start limits apply for a while. */
export function createFlowTracker(
  saved: Readonly<Record<string, SizeHistory>> = {}
): FlowTracker {
  const histories = new Map(Object.entries(saved))
  let followed = new Map<string, Followed>()

  const historyOf = (series: string) =>
    histories.get(series) ?? newSizeHistory()

  function addToMarket(market: Followed, prints: readonly Print[]) {
    const series = market.spec.seriesTicker
    const history = historyOf(series)
    const changes = market.grouper.add(prints, tierThresholds(history))
    for (const { now, before } of changes) {
      const second = secondOf(market.seconds, now.ts)
      if (before) second.orders[second.orders.indexOf(before)] = now
      else second.orders.push(now)
      second.totals = null
    }
    const changed = changes.map((change) => change.now)
    const replaced = changes.flatMap((change) => change.before ?? [])
    histories.set(series, countSizes(history, changed, replaced))
    return changed
  }

  function stats(ticker: string, spanMs: number, now: number) {
    const market = followed.get(ticker)
    if (!market) return null
    const { openTs } = market.spec
    const start = spanMs === 0 ? Number.NEGATIVE_INFINITY : now - spanMs
    const totals = totalsBetween(market.seconds, start, now)
    const { size, orders, tiers, sweeps, tailCost } = totals
    const traded = size.yes + size.no
    // At least a second, so the first trades after the open do not look like a stampede.
    const spanned = Math.max(SECOND, Math.min(now - openTs, spanMs || Infinity))
    return {
      ticker,
      ts: now,
      spanMs,
      tiers,
      imbalance: traded === 0 ? 0 : (size.yes - size.no) / traded,
      sweeps,
      ordersPerSecond: orders / (spanned / SECOND),
      tailCost,
    }
  }

  return {
    follow(markets) {
      const next = new Map<string, Followed>()
      for (const spec of markets) {
        const known = followed.get(spec.ticker)
        next.set(spec.ticker, {
          spec,
          grouper: known?.grouper ?? createOrderGrouper(spec),
          seconds: known?.seconds ?? [],
        })
      }
      followed = next
    },
    add(prints) {
      const byMarket = new Map<Followed, Print[]>()
      for (const print of prints) {
        const market = followed.get(print.ticker)
        if (!market) continue
        const own = byMarket.get(market)
        if (own) own.push(print)
        else byMarket.set(market, [print])
      }
      return Array.from(byMarket, ([market, own]) =>
        addToMarket(market, own)
      ).flat()
    },
    stats,
    bigNet(ticker, seconds, now) {
      const tiers = stats(ticker, seconds * SECOND, now)?.tiers
      if (!tiers) return 0
      return tiers.whale.yes + tiers.mega.yes - tiers.whale.no - tiers.mega.no
    },
    limits: (series) => tierThresholds(historyOf(series)),
    sizes: () => Object.fromEntries(histories),
  }
}
