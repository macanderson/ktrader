"use client"

import type { Desk } from "@ktrader/core"
import { createClock, useNow } from "@ktrader/ui/hooks/use-now"
import { Countdown } from "@ktrader/ui/kit/countdown"
import * as React from "react"

import { fixedSource, LiveSourceContext } from "@/lib/live"
import type { Live, LiveSource } from "@/lib/live"

export { useLive } from "@/lib/live"
export type { Live } from "@/lib/live"

const FrozenClock = React.createContext<number | null>(null)
/** One for the whole page, so that no two places disagree about the time. */
const clock = createClock()

/**
 * The one place live data enters the interface. Everything below reads it with
 * the hooks in `@/lib/live`, each component only the part it shows.
 */
export function LiveProvider({
  live,
  frozenAt = null,
  children,
}: {
  /** Where to read from, or one fixed picture for a sample. */
  live: Live | LiveSource
  /** Stops the clock at one moment, for samples. Leave it out to go by the real time. */
  frozenAt?: number | null
  children: React.ReactNode
}) {
  const source = React.useMemo(
    () => ("subscribe" in live ? live : fixedSource(live)),
    [live]
  )
  React.useEffect(() => {
    // Samples come from another time.
    if (frozenAt !== null) return
    let heard: Desk | null = null
    const hear = (): void => {
      const now = source.get()
      const desk = now.state === "ready" ? now.desk : null
      // The desk goes by the server's clock. One desk says so once: heard again later, it would seem late.
      if (desk && desk !== heard) clock.heard(desk.ts)
      heard = desk
    }
    hear()
    return source.subscribe(hear)
  }, [source, frozenAt])
  return (
    <FrozenClock value={frozenAt}>
      <LiveSourceContext value={source}>{children}</LiveSourceContext>
    </FrozenClock>
  )
}

/** The time every countdown on the page uses. Null until the browser has taken over. */
export function useClock(): number | null {
  const frozenAt = React.useContext(FrozenClock)
  const now = useNow(clock)
  return frozenAt ?? now
}

/** Time left until `until`, by the page's clock. Only this is drawn again every second, not what is around it. */
export function TimeLeft({
  until,
  className,
}: {
  until: number
  className?: string
}) {
  return <Countdown until={until} now={useClock()} className={className} />
}
