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
import type { CompleteFrom, TradesReadAt } from "../stream"
import type { Micros } from "../units"
import { QUOTE_MS } from "./hour"

/** An order can arrive in two parts. After this long it is complete. */
const SETTLE_MS = 500
/** Being this late for the open is not worth a remark. */
const LATE_MS = 5_000
/** Trades that nobody has vouched for in this long are not known any more. A price lasts as long. */
const SILENCE_MS = QUOTE_MS

/**
 * Whether a contract's trades are known at one moment.
 *
 * - `waiting`: they were asked for and the answer has not come yet.
 * - `unknown`: the sender has gone quiet, so what was traded since is not known.
 * - `known`: every trade since `missingBefore` is counted. None means that nobody traded.
 */
export type TradesState = "waiting" | "unknown" | "known"

export interface Trades {
  /** The contracts to keep from now on. Everything about the others is forgotten. */
  follow(markets: readonly MarketSpec[], now: number): void
  /** The connection was new at `now`: whatever was traded since the last trade seen can be missing. */
  interrupt(now: number): void
  /** Repeated trades change nothing. Older ones only close a hole when the sender says so in `completeFrom`. */
  add(
    prints: readonly Print[],
    completeFrom?: CompleteFrom,
    readAt?: TradesReadAt
  ): void
  /** Orders completed since the last call, oldest first. One that grows later is handed out again with the same id. */
  completed(now: number): ParentOrder[]
  /** Null while nobody has said anything about this contract's trades: no news is not the same as no trades. */
  stats(ticker: string, spanMs: number, now: number): FlowStats | null
  bigNet(ticker: string, seconds: number, now: number): Micros
  /** Trades of this contract from before this moment can be missing. Null when none is. */
  missingBefore(spec: MarketSpec): number | null
  /**
   * Whether the newest trades of this contract are known at `now`. A sender
   * that has to ask for trades says when it did. One that hears of each trade
   * at once vouches for them with every sign of life, the last one at `aliveTs`.
   */
  state(ticker: string, now: number, aliveTs: number): TradesState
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
  /** Since when that word is being waited for. Nobody can give it before the open. */
  askedTs: number
  /** When the sender last read the trades, if it has to ask for them. */
  readTs: number | null
}

export function createTrades(): Trades {
  const flow = createFlowTracker()
  let seen = new Map<string, Seen>()
  let growing = new Map<string, ParentOrder>()

  return {
    follow(markets, now) {
      flow.follow(markets)
      seen = new Map(
        markets.map(({ ticker, openTs }) => [
          ticker,
          seen.get(ticker) ?? {
            from: now,
            to: now,
            before: null,
            isHeard: false,
            askedTs: Math.max(now, openTs),
            readTs: null,
          },
        ])
      )
    },
    interrupt(now) {
      // Whether the new connection has to ask for trades is for it to say.
      for (const [ticker, { from, to, isHeard, askedTs }] of seen)
        seen.set(ticker, {
          from: now,
          to: now,
          before: { from, to },
          isHeard,
          askedTs: Math.max(now, askedTs),
          readTs: null,
        })
    },
    add(prints, completeFrom = {}, readAt = {}) {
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
      for (const [ticker, ts] of Object.entries(readAt)) {
        const stretch = seen.get(ticker)
        if (!stretch) continue
        stretch.readTs = Math.max(stretch.readTs ?? 0, ts)
        // Somebody has looked. Nothing new means that there was nothing.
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
    state(ticker, now, aliveTs) {
      const stretch = seen.get(ticker)
      if (!stretch) return "unknown"
      const { isHeard, askedTs, readTs } = stretch
      const wordTs = isHeard ? (readTs ?? aliveTs) : askedTs
      if (now - wordTs > SILENCE_MS) return "unknown"
      return isHeard ? "known" : "waiting"
    },
  }
}
