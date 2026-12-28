"use client"

import type { Alert, Desk, ParentOrder } from "@ktrader/core"
import { createClock, useNow } from "@ktrader/ui/hooks/use-now"
import * as React from "react"

/** What the page knows about the market right now. */
export type Live =
  /** Nothing is connected. The page says so and shows no numbers. */
  | { state: "off" }
  /** Asked for, not here yet. The page shows its layout with placeholders. */
  | { state: "connecting" }
  /** Both lists are newest first. The orders are those of every contract on the desk. */
  | {
      state: "ready"
      desk: Desk
      alerts: readonly Alert[]
      orders: readonly ParentOrder[]
    }

const LiveContext = React.createContext<Live>({ state: "off" })
const FrozenClock = React.createContext<number | null>(null)
/** One for the whole page, so that no two places disagree about the time. */
const clock = createClock()

/** The one place live data enters the interface. Everything below reads it with `useLive()`. */
export function LiveProvider({
  live,
  frozenAt = null,
  children,
}: {
  live: Live
  /** Stops the clock at one moment, for samples. Leave it out to go by the real time. */
  frozenAt?: number | null
  children: React.ReactNode
}) {
  const desk = live.state === "ready" ? live.desk : null
  React.useEffect(() => {
    // The desk goes by the server's clock. Samples come from another time.
    if (desk && frozenAt === null) clock.heard(desk.ts)
  }, [desk, frozenAt])
  return (
    <FrozenClock value={frozenAt}>
      <LiveContext value={live}>{children}</LiveContext>
    </FrozenClock>
  )
}

export const useLive = (): Live => React.useContext(LiveContext)

/** The time every countdown on the page uses. Null until the browser has taken over. */
export function useClock(): number | null {
  const frozenAt = React.useContext(FrozenClock)
  const now = useNow(clock)
  return frozenAt ?? now
}
