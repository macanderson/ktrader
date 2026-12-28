/**
 * The trades of the contracts being followed: grouped into orders, added up by
 * size, and since when none of them is missing.
 *
 * A page that is opened in mid-window, or loses its connection for a while, has
 * holes in its list of trades. Totals over a hole look like real totals, so the
 * holes are tracked and shown.
 */
import type { FlowStats, ParentOrder } from "../flow"
import { createFlowTracker } from "../flow/stats"
import type { MarketSpec, Print } from "../market"
import type { Micros } from "../units"

/** An order can arrive in two parts. After this long it is complete. */
const SETTLE_MS = 500
/** Being this late for the open is not worth a remark. */
const LATE_MS = 5_000

/** By contract: trades from before this moment can be missing. Contracts that are not in it stay as they were. */
export type CompleteFrom = Readonly<Record<string, number>>

export interface Trades {
  /** The contracts to keep from now on. Everything about the others is forgotten. */
  follow(markets: readonly MarketSpec[], now: number): void
  /** The connection was new at `now`: whatever was traded since the last trade seen can be missing. */
  interrupt(now: number): void
  /** Repeated trades change nothing. Older ones only close a hole when the sender says so in `completeFrom`. */
  add(prints: readonly Print[], completeFrom?: CompleteFrom): void
  /** Orders completed since the last call, oldest first. One that grows later is handed out again with the same id. */
  completed(now: number): ParentOrder[]
  /** Null while nobody has said anything about this contract's trades: no news is not the same as no trades. */
  stats(ticker: string, spanMs: number, now: number): FlowStats | null
  bigNet(ticker: string, seconds: number, now: number): Micros
  /** Trades of this contract from before this moment can be missing. Null when none is. */
  missingBefore(spec: MarketSpec): number | null
}

/** A stretch of time without missing trades. */
interface Stretch {
  from: number
  /** The newest trade in it. */
  to: number
}

interface Seen extends Stretch {
  /** What was seen before the connection broke, as long as there is a hole in between. */
  before: Stretch | null
  /** Whether a trade has arrived, or word that there are none. */
  isHeard: boolean
}

export function createTrades(): Trades {
  const flow = createFlowTracker()
  let seen = new Map<string, Seen>()
  let growing = new Map<string, ParentOrder>()

  return {
    follow(markets, now) {
      flow.follow(markets)
      seen = new Map(
        markets.map(({ ticker }) => [
          ticker,
          seen.get(ticker) ?? {
            from: now,
            to: now,
            before: null,
            isHeard: false,
          },
        ])
      )
    },
    interrupt(now) {
      for (const [ticker, { from, to, isHeard }] of seen)
        seen.set(ticker, { from: now, to: now, before: { from, to }, isHeard })
    },
    add(prints, completeFrom = {}) {
      for (const order of flow.add(prints)) growing.set(order.id, order)
      for (const { ticker, ts } of prints) {
        const stretch = seen.get(ticker)
        if (!stretch) continue
        stretch.to = Math.max(stretch.to, ts)
        stretch.isHeard = true
      }
      for (const [ticker, from] of Object.entries(completeFrom)) {
        const stretch = seen.get(ticker)
        if (!stretch) continue
        const { before } = stretch
        const isJoined = before !== null && from <= before.to
        stretch.from = isJoined ? Math.min(from, before.from) : from
        if (isJoined) stretch.before = null
        stretch.isHeard = true
      }
    },
    completed(now) {
      const orders = [...growing.values()]
      const isComplete = (order: ParentOrder) => now - order.ts >= SETTLE_MS
      growing = new Map(
        orders
          .filter((order) => !isComplete(order))
          .map((order) => [order.id, order])
      )
      return orders.filter(isComplete).sort((a, b) => a.ts - b.ts)
    },
    stats: (ticker, spanMs, now) =>
      seen.get(ticker)?.isHeard ? flow.stats(ticker, spanMs, now) : null,
    bigNet: (ticker, seconds, now) => flow.bigNet(ticker, seconds, now),
    missingBefore({ ticker, openTs }) {
      const from = seen.get(ticker)?.from ?? openTs
      return from - openTs > LATE_MS ? from : null
    },
  }
}
