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

/**
 * Whether a stop can be told to sell as well. On paper only, both where the bot is
 * told to trade and where it last did: what it holds is there. A bot without a status
 * has nothing to sell, and a status that cannot be read says nothing about where it trades.
 */
export const choosesSale = ({
  control,
  controlProblem,
  status,
  statusUnreachable,
}: Pick<
  BotReading,
  "control" | "controlProblem" | "status" | "statusUnreachable"
>): boolean =>
  // Commands that cannot be read look like paper, whatever they say.
  (controlProblem === null || controlProblem === "missing") &&
  !statusUnreachable &&
  control.mode === "paper" &&
  status?.mode === "paper"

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
