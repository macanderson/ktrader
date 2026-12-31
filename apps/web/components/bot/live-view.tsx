"use client"

import type { Desk } from "@ktrader/core"
import type { Decision } from "@ktrader/core/records/decisions"
import {
  DIRECTION_TEXT,
  type Direction,
  DirectionMark,
  directionOf,
} from "@ktrader/ui/kit/direction"
import { cn } from "@ktrader/ui/lib/utils"
import { callWord } from "@ktrader/ui/lib/words"
import * as React from "react"
import type { BotHistory, BotReading } from "@/app/bot/api"
import {
  type Holding,
  livePartsOf,
  NO_PART,
  type LiveView,
  liveView,
} from "@/app/bot/live"
import { signedPaidDollars } from "@/app/bot/small-money"
import { useClock } from "@/components/live-provider"
import { useCall, useDesk } from "@/lib/live"

/** What the pages of the bot know about one strategy at a time, and the small marks that all of them use. */
export type Side = Decision["side"] & string

export const directionFor = (side: Side): "up" | "down" =>
  side === "yes" ? "up" : "down"

/** "▲ UP" in its colour, so that a side is never a colour alone. */
export function SideMark({
  kind = "updown",
  side,
  className,
}: {
  kind?: Holding["kind"]
  side: Side
  className?: string
}) {
  const direction = directionFor(side)
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 font-medium whitespace-nowrap",
        DIRECTION_TEXT[direction],
        className
      )}
    >
      <DirectionMark direction={direction} className="size-2" />
      {callWord(kind, side)}
    </span>
  )
}

/** Money that was made or lost. The sign and the mark say which, not only the colour. */
export function Amount({ amount }: { amount: number }) {
  const direction: Direction = directionOf(amount)
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 whitespace-nowrap",
        DIRECTION_TEXT[direction]
      )}
    >
      <DirectionMark direction={direction} className="size-2" />
      {signedPaidDollars(amount)}
    </span>
  )
}

/** One strategy of the bot at a time is followed closely: the one whose row is open in "What it trades". */
interface Live {
  view: LiveView
  /** The key of the part whose row is open. Null while all are closed. */
  opened: string | null
  open: (key: string | null) => void
}

const LiveContext = React.createContext<Live | null>(null)

const currentOf = (desk: Desk) => desk.current

/**
 * Follows the rule of the strategy that is open on this browser's own prices, and
 * joins that with what the bot has said. Only what reads it is drawn again when a
 * price moves.
 */
export function LiveViewProvider({
  reading,
  history,
  now,
  children,
}: {
  reading: BotReading
  history: BotHistory | null
  now: number
  children: React.ReactNode
}) {
  const [opened, open] = React.useState<string | null>(null)
  const parts = livePartsOf(reading)
  const part = parts.find(({ key }) => key === opened) ?? parts[0] ?? NO_PART
  const call = useCall(part.rule)
  const current = useDesk(currentOf)
  const clock = useClock()
  const view = liveView({ reading, history, part, current, call, now, clock })
  return <LiveContext value={{ view, opened, open }}>{children}</LiveContext>
}

export function useLive(): Live {
  const live = React.use(LiveContext)
  if (live === null) throw new Error("There is no live view around this.")
  return live
}

export const useLiveView = (): LiveView => useLive().view
