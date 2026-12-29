/**
 * What the page is told about the bot, put together from the two documents the
 * bot and its owner write. Every figure in it comes from `@ktrader/core`.
 */
import {
  BOT_SILENT_MS,
  type BotControl,
  type BotStatus,
  type BotStatusDetails,
  type Order,
  permission,
  planProblem,
  ruleChecksum,
  stopDistances,
} from "@ktrader/core"
import { isHopeless } from "@ktrader/core/risk/order-machine"

import type { BotReading } from "./api"

export interface ReadingParts {
  sample: string | null
  /** The clock of whoever read the documents. */
  now: number
  storage: BotReading["storage"]
  commit: string | null
  control: BotControl
  controlProblem: BotReading["controlProblem"]
  status: (BotStatus & BotStatusDetails) | null
  statusUnreachable: boolean
}

/** The orders that nobody can find any more and that the owner has not cleared yet. */
export const lostOrders = (
  { status, control }: Pick<BotReading, "status" | "control">,
  now: number
): Order[] =>
  (status?.openOrders ?? []).filter(
    (order) =>
      isHopeless(order, now) && !control.clearedOrders.includes(order.clientId)
  )

export function readingOf(parts: ReadingParts): BotReading {
  const { control, status, now } = parts
  const { plan } = control
  return {
    ...parts,
    silentAfter: status ? status.heartbeatTs + BOT_SILENT_MS : null,
    // Whether the demo exchange is allowed is not in the status. The bot's own note says so when it is not.
    // Nor is the end of the last run: an arm that is older than it reads as given here, and the note says more.
    permission: permission(
      control,
      { allowLive: status?.liveAllowed ?? false, allowDemo: true },
      0,
      now
    ),
    planProblem: planProblem(plan),
    checksum: plan?.kind === "rule" ? ruleChecksum(plan.rule) : null,
    stops: status ? stopDistances(status) : null,
  }
}
