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
import { sinceTurn } from "@ktrader/core/sim/rule-engine"
import { parseMarket } from "@ktrader/kalshi/tickers"

import type { BotHistory, BotReading } from "./api"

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

const QUARTER_HOUR = 15 * 60_000
/** The bot decides within five seconds of its turn. Its order needs a moment more. */
const TURN_NEWS_MS = 12_000

/**
 * Whether the bot is deciding right about now and its status does not say yet what
 * came of it. A decision to buy is not the end of it: the order and the fill follow.
 */
export function expectsTurn(
  { control: { plan }, status }: Pick<BotReading, "control" | "status">,
  now: number
): boolean {
  if (status?.state !== "running" || plan?.kind !== "rule") return false
  const { every } = plan.rule
  if (every === undefined) return false
  // The turns are counted back from the close, and every contract closes on a quarter of an hour.
  const closeTs = Math.ceil(now / QUARTER_HOUR) * QUARTER_HOUR
  const since = sinceTurn(every * 1_000, closeTs, now)
  if (since > TURN_NEWS_MS) return false
  const told = status.turns?.findLast(({ turn }) => turn >= now - since)
  return told === undefined || (told.why === null && told.refused === null)
}

/** A result that has not come after this long is not waited for. */
const LONGEST_WAIT_MS = 2 * 60 * 60_000

/** Whether a trade of a market that has closed has no result yet. */
export function waitsForResult(
  history: Pick<BotHistory, "record"> | null,
  now: number
): boolean {
  const record = history?.record
  if (record?.state !== "ready") return false
  return record.all.recent.some(({ ticker, pnl }) => {
    if (pnl !== null) return false
    const age = now - (parseMarket(ticker)?.closeTs ?? Infinity)
    return age >= 0 && age <= LONGEST_WAIT_MS
  })
}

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
