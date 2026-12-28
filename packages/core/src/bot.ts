/**
 * The trading bot as the rest of the app sees it.
 *
 * The bot is a separate always-on process. The web app never places orders: it
 * writes a `BotControl` document and reads `BotStatus`. A stop is carried out by
 * the bot. If the bot itself is gone nobody can carry it out, so waiting orders
 * expire at the exchange within seconds unless the bot renews them.
 */
import type {
  Fill,
  Order,
  Position,
  RiskLimits,
  RunMode,
  StopReason,
} from "./orders"
import type { Rule } from "./rule"
import type { Micros } from "./units"

/** One rule all the time, or before every window the one that the playbook picks. */
export type BotPlan = { kind: "rule"; rule: Rule } | { kind: "playbook" }

/** What the owner wants. The bot polls it every few seconds. */
export interface BotControl {
  /** Increases with every change. */
  revision: number
  updatedTs: number
  /** False stops the bot: cancel every order, open nothing. This is also what a missing document means. */
  enabled: boolean
  mode: RunMode
  /** Null trades nothing. */
  plan: BotPlan | null
  limits: RiskLimits
  /** Permission to trade runs out at this time and has to be given again. */
  armedUntil: number
  /** Also sell open positions when stopping, instead of holding them to the result. */
  flattenOnStop: boolean
}

export type BotState =
  /** No permission to trade. */
  | "off"
  | "starting"
  | "running"
  /** Told to stop: canceling orders and, if asked, selling positions. */
  | "stopping"
  /** Stopped itself. Needs the owner to look and arm it again. */
  | "halted"

export interface BotStatus {
  runId: string | null
  /** Epoch ms of the last sign of life. The page calls the bot offline after 30 seconds of silence. */
  heartbeatTs: number
  revision: number
  mode: RunMode
  state: BotState
  stopReason: StopReason | null
  /** One plain sentence about what it is doing or why it stopped. */
  note: string
  /** True only when the process itself was started with real-money trading allowed. */
  liveAllowed: boolean
  /** The limits in force after the bot's own ceilings are applied. */
  limits: RiskLimits
  cash: Micros
  /** Most that open positions and orders could still lose. */
  atRisk: Micros
  pnlToday: Micros
  pnlTotal: Micros
  feesTotal: Micros
  openOrders: Order[]
  positions: Position[]
}

export type BotEvent =
  | { type: "state"; ts: number; state: BotState; note: string }
  | { type: "order"; ts: number; order: Order }
  | { type: "fill"; ts: number; fill: Fill }
  /** An order the rule wanted and the limits refused. */
  | { type: "refused"; ts: number; ticker: string; reason: string }
  | { type: "settled"; ts: number; ticker: string; pnl: Micros }

export interface EquityPoint {
  ts: number
  pnl: Micros
}

/** Deliberately small. The bot's environment sets its own ceilings on top. */
export const DEFAULT_LIMITS: RiskLimits = {
  maxOrderContracts: 10,
  maxMarketLoss: 10_000_000,
  maxOpenLoss: 25_000_000,
  maxDailyLoss: 25_000_000,
  maxTotalLoss: 100_000_000,
  // The same as the total loss: a run that is ahead may give back as much as a new run may lose, and no more.
  maxDrawdown: 100_000_000,
  maxOrdersPerMinute: 30,
  maxOpenOrders: 10,
  maxQuoteAgeMs: 2_000,
  minSecondsToClose: 20,
}
