import type { WindowView } from "@ktrader/core"
import { timeOfDay } from "@ktrader/ui/lib/format"

export interface FlowNotice {
  title: string
  description: string
}

/**
 * What to say where a window's trades would be when there are none to show.
 * "Nobody traded" and "we do not know" look the same in an empty list, so each
 * gets its own words. Null when there are trades to show.
 *
 * @param window The window on the desk that trades now. Null when the desk has none.
 */
export function flowNotice(
  window: Pick<WindowView, "flowState" | "flowFrom"> | null,
  {
    isConnected,
    isWindowOpen,
  }: {
    /** False while no live prices arrive at all. */
    isConnected: boolean
    /** Whether Kalshi's timetable has a window open now. The desk can be behind it. */
    isWindowOpen: boolean
  }
): FlowNotice | null {
  if (!isConnected)
    return {
      title: "Trades are not connected",
      description: "Every order counts once live prices arrive.",
    }
  const waiting = {
    title: "Waiting for trades",
    description: "Kalshi has not sent this window's trades yet.",
  }
  // A window that is open by the clock and missing on the desk has trades that nobody here knows.
  if (!window) return isWindowOpen ? waiting : NO_WINDOW
  switch (window.flowState) {
    case "not_open":
      return NO_WINDOW
    case "waiting":
      return waiting
    case "unknown":
      return {
        title: "Trades are not known right now",
        description:
          "ktrader has heard nothing about this window's trades for a while. People may have traded since.",
      }
    case "none":
      return {
        title: "No trades yet",
        description:
          window.flowFrom === null
            ? "Nobody has traded in this window so far."
            : `Nobody has traded since ${timeOfDay(window.flowFrom)}. Trades from before are missing.`,
      }
    case "some":
      return null
  }
}

const NO_WINDOW: FlowNotice = {
  title: "No open window",
  description: "Every order counts from the moment a window opens.",
}
