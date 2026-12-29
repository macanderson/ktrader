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
import {
  judgePaperRun,
  type PaperRunProgress,
  paperRunStart,
} from "@ktrader/core/go-live/paper-run"
import { isHopeless } from "@ktrader/core/risk/order-machine"

import type { BotReading } from "./api"
import type { BotSide } from "./side"

export interface ReadingParts {
  /** The bot on paper when it is left out. */
  side?: BotSide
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

/** Whether the owner's permission to trade holds at this moment. One without an end holds until it is taken back. */
export const isArmed = (
  { enabled, armedUntil }: Pick<BotControl, "enabled" | "armedUntil">,
  now: number
): boolean => enabled && (armedUntil === null || armedUntil > now)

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

/** The 90-day paper run as the page shows it. */
export interface PaperRunReading extends PaperRunProgress {
  /** False until the bot has opened the paper account of the run. Its books say nothing about the run before that. */
  isOpen: boolean
  /** After fees, since the account was opened. */
  profit: number
  /** How far the profit is below its best point. */
  fall: number
}

/** Null while the bot's commands hold no 90-day run. */
export function paperRunOf(
  { control, status }: Pick<BotReading, "control" | "status">,
  now: number
): PaperRunReading | null {
  const startedTs = paperRunStart(control)
  if (startedTs === null) return null
  const isOpen = status?.mode === "paper" && status.paperOpenedTs === startedTs
  const profit = isOpen ? status.pnlTotal : 0
  const fall = isOpen ? status.drawdown : 0
  return {
    isOpen,
    profit,
    fall,
    ...judgePaperRun({ startedTs, now, profit, fall }),
  }
}

/**
 * Whether the bot can keep a 90-day run. One that has not reported may be an older
 * one, which would trade the plan in the paper account there is.
 */
export const keepsPaperRun = ({
  status,
}: Pick<BotReading, "status">): boolean => status?.paperOpenedTs !== undefined

export function readingOf(parts: ReadingParts): BotReading {
  const { control, status, now } = parts
  const { plan } = control
  return {
    ...parts,
    side: parts.side ?? "paper",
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
