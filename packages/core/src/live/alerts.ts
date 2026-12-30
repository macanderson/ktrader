/**
 * Decides what deserves a line in the feed, a sound or a notification.
 *
 * An edge that flickers for a moment is noise: it is announced only after it has
 * held for two seconds, and reported gone only after it has been away for five.
 */
import type { Alert, ContractView, Desk } from "../desk"
import type { ParentOrder } from "../flow"
import { endingOf } from "../market"
import type { MarketSpec, Side } from "../market"

export const CONFIRM_MS = 2_000
export const GONE_MS = 5_000
export const EVENT_WARNING_MS = 600_000

export interface AlertInput {
  /** Orders completed since the last update, any size. */
  orders: readonly ParentOrder[]
  /** Contracts whose result became known since the last update. */
  settled: readonly MarketSpec[]
}

export interface AlertTracker {
  update(desk: Desk, input: AlertInput): Alert[]
}

interface Edge {
  side: Side
  since: number
  seen: number
  announced: boolean
}

export function createAlertTracker(): AlertTracker {
  const edges = new Map<string, Edge>()
  /** Side of the last announced edge, kept until the result is in. */
  const calls = new Map<string, Side>()
  const events = new Set<string>()
  let window: string | null = null

  function watchEdge(view: ContractView, ts: number): Alert | null {
    const { spec, score } = view
    const { verdict } = score
    const edge = edges.get(spec.ticker)
    if (verdict.kind === "trade") {
      const same = edge?.side === verdict.side ? edge : null
      const next = same ?? {
        side: verdict.side,
        since: ts,
        seen: ts,
        announced: false,
      }
      next.seen = ts
      edges.set(spec.ticker, next)
      if (next.announced || ts - next.since < CONFIRM_MS) return null
      next.announced = true
      calls.set(spec.ticker, verdict.side)
      return {
        id: `edge:${spec.ticker}:${ts}`,
        ts,
        kind: "edge",
        spec,
        verdict,
        model: score.blended ?? score.model ?? 0.5,
      }
    }
    if (!edge) return null
    if (edge.announced && ts - edge.seen < GONE_MS) return null
    edges.delete(spec.ticker)
    return edge.announced
      ? { id: `gone:${spec.ticker}:${ts}`, ts, kind: "edge_gone", spec }
      : null
  }

  return {
    update(desk, { orders, settled }) {
      const { ts } = desk
      const alerts: Alert[] = []
      const views = new Map<string, ContractView>()
      for (const view of [
        desk.current,
        desk.next,
        ...desk.hours.flatMap((hour) => [...hour.above, ...hour.ranges]),
      ])
        if (view) views.set(view.spec.ticker, view)

      for (const spec of settled) {
        const call = calls.get(spec.ticker) ?? null
        calls.delete(spec.ticker)
        const result = endingOf(spec)
        if (result !== null && (spec.kind === "updown" || call))
          alerts.push({
            id: `settled:${spec.ticker}`,
            ts,
            kind: "settled",
            spec,
            result,
            call,
          })
      }

      const current = desk.current?.spec
      if (current && current.floorStrike !== null) {
        if (window !== null && window !== current.ticker)
          alerts.push({
            id: `opened:${current.ticker}`,
            ts,
            kind: "opened",
            spec: current,
          })
        window = current.ticker
      }

      const event = desk.nextEvent
      if (
        event &&
        !events.has(event.id) &&
        event.ts > ts &&
        event.ts - ts <= EVENT_WARNING_MS
      ) {
        events.add(event.id)
        alerts.push({ id: `event:${event.id}`, ts, kind: "event", event })
      }

      for (const order of orders) {
        const view = views.get(order.ticker)
        // Near-certain contracts attract large, uninformative orders.
        if (view && !order.tail && isBig(order))
          alerts.push({
            id: `order:${order.id}`,
            ts: order.ts,
            kind: "big_order",
            spec: view.spec,
            order,
          })
      }

      for (const view of views.values()) {
        const alert = watchEdge(view, ts)
        if (alert) alerts.push(alert)
      }
      // A contract that left the desk has closed: its edge ends without a line of its own.
      for (const ticker of edges.keys())
        if (!views.has(ticker)) edges.delete(ticker)

      return alerts
    },
  }
}

function isBig(order: ParentOrder): boolean {
  return order.tier === "whale" || order.tier === "mega"
}
