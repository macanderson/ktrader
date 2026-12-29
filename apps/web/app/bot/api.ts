/**
 * What the Bot page and its server say to each other. Types and paths only, so
 * this file is at home on both sides.
 *
 * The page never places an order and never talks to the bot. It reads what the
 * bot wrote into file storage, and it writes commands there for the bot to read.
 */
import type {
  ActivityLine,
  BotMoney,
  BotControl,
  BotPlan,
  BotStatus,
  BotStatusDetails,
  EquityPoint,
  LimitChange,
  Order,
  Permission,
  RiskLimits,
  RunMode,
  Side,
  SignalCost,
  SignalEntry,
  SignalHead,
  StopDistance,
  StopReason,
} from "@ktrader/core"
import type {
  BotTrade,
  OrderStats,
  TradeStats,
} from "@ktrader/core/records/bot-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"

export const PATHS = {
  reading: "/api/bot",
  history: "/api/bot/history",
  activity: "/api/bot/activity",
  commands: "/api/bot/commands",
  ownTrades: "/api/bot/own-trades",
} as const

/** The paper account and the size of its trades. The server adds when an account was opened. */
export type MoneySettings = Omit<BotMoney, "openedTs">

/** What the owner can tell the bot from the page. */
export type BotCommand =
  /** Lets the bot open positions for `forMs` from now, and switches it on. */
  | { kind: "arm"; forMs: number }
  /** Takes the permission back. */
  | { kind: "disarm" }
  /**
   * Switches the bot off. `sells` says whether it then sells what it holds. That
   * can be chosen on paper only. Without it the bot does what was set before.
   */
  | { kind: "stop"; sells?: boolean }
  /** The limits alone, for a bot that does not trade on paper. */
  | { kind: "limits"; limits: RiskLimits }
  /**
   * The paper account, the size of its trades and the limits, all at once. A new
   * account ends the run and takes the permission back. Anything else applies
   * at the bot's next look.
   */
  | {
      kind: "money"
      money: MoneySettings
      limits: RiskLimits
      /** Starts over with the account value, also when it is the same as before. */
      newAccount: boolean
    }
  /**
   * Starts the 90-day paper run, or ends it. Both open a new paper account, end the
   * run under way and take the permission back.
   */
  | { kind: "paper_run"; starts: boolean }
  /** Gives an order up for lost that nobody can find. `clientId` is our own id for it. */
  | { kind: "clear"; clientId: string }

export type CommandKind = BotCommand["kind"]

/** A command in the list. An older list also has one that is no longer given: the contracts in every buy. */
export type PastCommand = BotCommand | { kind: "size"; contracts: number }

/** How a command ended. */
export type CommandOutcome =
  /** It is in the bot's commands, under this revision. */
  | { kind: "done"; ts: number; revision: number }
  /** It was not carried out, and why. */
  | { kind: "refused"; ts: number; problem: string }
  /** File storage did not take it. Whether it arrived is not known. */
  | { kind: "failed"; ts: number }

/** One line of the list of commands. Written before the command is carried out. */
export interface CommandEntry {
  id: string
  /** When it was given, by the server's clock. */
  ts: number
  /** Who gave it. */
  userId: string
  command: PastCommand
  /** Null when the answer was never written down: the command may or may not have been carried out. */
  outcome: CommandOutcome | null
}

/** Where the commands and the status are kept. `memory` forgets them, and no bot can read it. */
export type Storage = "blob" | "folder" | "memory"

/** The bot as it stands: its commands and its last status. Read again every few seconds. */
export interface BotReading {
  /** The stand-in that was read, by name. Null for the deployment's own storage. */
  sample: string | null
  /** The server's clock when this was read. Every age on the page is counted from it. */
  now: number
  storage: Storage
  /** The commit of main that this app runs, in full. Null when it is not known or not on main. */
  commit: string | null
  /** What the owner wants. Reads as "off" whenever `controlProblem` is set. */
  control: BotControl
  controlProblem: "missing" | "damaged" | "unreachable" | null
  /** The bot's last status. Null when it never wrote one, or when it could not be read. */
  status: (BotStatus & BotStatusDetails) | null
  /** True when file storage did not answer for the status. */
  statusUnreachable: boolean
  /** With no sign of life by this moment, the bot is not running. Null without a status. */
  silentAfter: number | null
  /** Whether the commands as they stand let the bot open positions, and if not, what is missing. */
  permission: Permission
  /** Why the plan cannot be traded as it is. Null when it can. */
  planProblem: string | null
  /** The plan's rule as this version of the code names it. Null without a rule. */
  checksum: string | null
  /** How far the run is from each stop. Null without a status. */
  stops: StopDistance[] | null
}

/** The chain check of the signal log, and when it was made. */
export interface LogCheck {
  ts: number
  ok: boolean
  /** Lines that were looked at. */
  count: number
  /** The end of the chain as the lines give it. */
  head: SignalHead
  /** The end of the chain as the bot's status had it. Null when there was no status to compare with. */
  expected: SignalHead | null
  /** The number of the first wrong line. Null when all is well, or when lines are missing at the end. */
  at: number | null
  /** One sentence that says what is wrong. Null when all is well. */
  problem: string | null
}

/** One run in the history, as the bot wrote it to the database. */
export interface RunView {
  id: string
  mode: RunMode
  plan: BotPlan
  /** The limits it started with. */
  limits: RiskLimits
  /** How they changed while it traded, oldest first. */
  limitChanges: LimitChange[]
  startedTs: number
  /** Null while it trades. */
  endedTs: number | null
  stopReason: StopReason | null
  /** Profit after fees, in micro-dollars. */
  pnl: number
  fees: number
}

export type OrderHistory =
  /** The bot's history is kept in the database, and none is connected. */
  | { state: "no_database" }
  | { state: "unreachable" }
  | {
      state: "ready"
      /** Newest first. */
      runs: RunView[]
      /** The run whose orders are listed. Null when there is no run yet. */
      runId: string | null
      /** Newest first. */
      orders: Order[]
      /** For the next page of orders. Null when these are the last. */
      older: string | null
      /** The run's profit after fees over time, oldest first. */
      equity: EquityPoint[]
    }

/** How the trades of some runs turned out. */
export interface RecordView {
  trades: TradeStats
  orders: OrderStats
  /** The newest trades, newest first. */
  recent: BotTrade[]
}

/** The bot's record: wins, losses and what its orders came to. */
export type TradeRecord =
  | { state: "no_database" }
  | { state: "unreachable" }
  | {
      state: "ready"
      /** Whose money these runs traded. Paper and real money are never counted together. */
      mode: RunMode
      /** Every run in this mode. */
      all: RecordView
      /** The newest run in this mode. Null when there is none. */
      run: RecordView | null
      /** True when there are more trades than were read, so the oldest are left out. */
      isCut: boolean
    }

export type CommandList =
  | { state: "ready"; entries: CommandEntry[] }
  /** A document of the list cannot be read. */
  | { state: "damaged"; name: string }
  | { state: "unreachable" }

/** What the owner paid when they bought by hand what the bot had called. */
export type OwnTradeList =
  /** Oldest first. */
  { state: "ready"; trades: OwnTrade[] } | { state: "unreachable" | "damaged" }

/** The price of one contract that the owner bought by hand. Null takes it away again. */
export interface OwnPrice {
  ticker: string
  side: Side
  price: number | null
}

/** Everything that is looked up on demand and not every few seconds. */
export interface BotHistory {
  now: number
  /** Null when the check was not asked for. */
  check: LogCheck | null
  log:
    | {
        state: "ready"
        /** The newest lines that are sound, newest first. */
        entries: SignalEntry[]
        /** What each signal among them cost, by the number of its line. */
        costs: SignalCost[]
      }
    | { state: "unreachable" }
  orders: OrderHistory
  /** Null in an answer that only brings older orders. */
  record: TradeRecord | null
  commands: CommandList
  /** Null in an answer that only brings older orders. */
  own: OwnTradeList | null
}

/** The bot's live log, as far as it is kept. */
export interface BotActivity {
  now: number
  /** `missing`: the bot has never written one. */
  state: "ready" | "missing" | "damaged"
  /** Newest first. Empty unless `ready`. */
  lines: ActivityLine[]
}

export type RefusalReason =
  | "not_allowed"
  | "bad_request"
  | "other_site"
  | "no_file_storage"
  | "unreachable"
  | "not_written_down"
  | "real_money_off"
  | "bad_plan"
  | "too_long"
  | "bad_limits"
  | "bad_money"
  | "old_bot"
  | "not_paper"
  | "paper_run"
  | "no_such_order"
  | "bad_price"
  | "not_lost"

/** Why the server said no, in words for the person. */
export interface Refusal {
  reason: RefusalReason
  error: string
}

/** What comes back after a command: how it ended, and the bot as it stands now. */
export interface CommandAnswer {
  entry: CommandEntry
  /** False when the command was carried out but could not be written to the list of commands. */
  logged: boolean
  reading: BotReading
  commands: CommandList
}
