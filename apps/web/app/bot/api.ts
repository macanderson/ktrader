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
  Micros,
  Order,
  OwnChoice,
  Permission,
  Qty,
  RiskLimits,
  Rule,
  RunMode,
  Side,
  SignalCost,
  SignalEntry,
  SignalHead,
  StopDistance,
  StopReason,
} from "@ktrader/core"
import type { RunMoney } from "@ktrader/core/account"
import type {
  BooksAgreement,
  BooksCheck,
} from "@ktrader/core/records/books-check"
import type {
  BotTrade,
  OrderStats,
  TradeStats,
} from "@ktrader/core/records/bot-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import type { Fall, PeriodDay } from "@ktrader/core/records/period"
import type { BotRelease, PicksOn, StrategyPicks } from "@ktrader/core/release"
import type { TradedPart } from "@ktrader/core/strategy/traded-parts"

import type { SetLeg } from "./plan-set"
import type { BotSide } from "./side"

/** Each takes `side=real` for the bot with real money. Without it the bot on paper is meant. */
export const PATHS = {
  reading: "/api/bot",
  history: "/api/bot/history",
  activity: "/api/bot/activity",
  commands: "/api/bot/commands",
  /** Both bots in one answer. It takes no `side`. */
  accounts: "/api/bot/accounts",
  ownTrades: "/api/bot/own-trades",
  deleteRun: "/api/bot/runs/delete",
  report: "/api/bot/report",
  /** `PositionMarks` of `marks.ts`: both sides, the book and the coin for what one bot holds. */
  marks: "/api/bot/marks",
  /** The signs of the watch: `WatchStanding` for one bot. */
  watch: "/api/bot/watch",
} as const

/** What one of the two accounts is worth, for the bar at the top of every page. */
export interface AccountTotal {
  /** Cash, and what is open at what it cost. Null while the bot has not said it yet. */
  total: Micros | null
  /**
   * The part of `total` that Kalshi keeps where the bot cannot use it yet: `cashElsewhere` of
   * its status. To explain `total` with, never to add to it. Only in `Accounts`.
   */
  elsewhere?: Micros
  /** When the bot said so. Null while it never has. */
  ts: number | null
  /** The bot has gone quiet, or its status could not be read just now. The total may be out of date. */
  isOld: boolean
}

/** Both accounts, and the rule that the bar gives its buy signal by. */
export interface Accounts {
  real: AccountTotal
  paper: AccountTotal
  /** What the bot with real money trades while it is started, and else what the one on paper trades. */
  signal: { side: BotSide; rule: Rule; name: string }
}

/** The size of the trades and, on paper, the account. The server adds when an account was opened. */
export type MoneySettings = Omit<BotMoney, "openedTs">

/**
 * A command with the `revision` of the commands that it was made for (`onRevision`). It is
 * refused when they have changed since. A stop is never refused for it. Without one it is
 * carried out on whatever there is.
 *
 * Limits and money replace settings as a whole, so whoever sends one has to say which ones it
 * saw: undefined only when they could not be read.
 */
export type SentCommand =
  | (Extract<BotCommand, { kind: ReplacesSettings }> & {
      onRevision: number | undefined
    })
  | (Exclude<BotCommand, { kind: ReplacesSettings }> & { onRevision?: number })
type ReplacesSettings = "limits" | "money"

/** What the owner can tell the bot from the page. */
export type BotCommand =
  /**
   * Starts the bot on the strategy that is assigned to it, for `forMs` from now. Null
   * lasts until it is stopped. The paper run ends with it.
   */
  | { kind: "arm"; forMs: number | null }
  /**
   * Starts the bot on the paper run. One that is under way goes on, any other
   * start begins one, in a new paper account.
   */
  | { kind: "paper_run"; starts: true }
  /**
   * Puts a strategy on duty: `strategy` names it (`app/strategies/names.ts`). A bot that
   * is on changes over by itself, and one that is off trades it from the next start on. A
   * paper run ends with it. With `onPlan` (`planKey` in `@ktrader/core/plan-key`) it is refused
   * unless the bot still has that plan. A press that is repeated because its answer was lost
   * finds what it asks for in place, and then it is done and changes nothing.
   */
  | { kind: "assign"; strategy: string; onPlan?: string }
  /**
   * Starts the paper bot over, all as one change: a new paper account with the money and
   * the limits of a first start, one strategy or several on duty in it, and the bot on
   * until it is stopped. `strategy` names one as in `assign`, `legs` several as in
   * `assign_set`. Not for real money.
   */
  | { kind: "start_over"; strategy: string }
  | { kind: "start_over"; legs: SetLeg[] }
  /**
   * Puts several strategies on duty, side by side. Each names its rule the way `assign`
   * does, or as a rule that the bot's plan holds already (`plan-set.ts`), and trades the
   * coins it lists with its share of the stake. One strategy with the whole stake on
   * Bitcoin is assigned as `assign` would. The paper run ends with it. `onPlan` as in `assign`.
   */
  | { kind: "assign_set"; legs: SetLeg[]; onPlan?: string }
  /**
   * Switches the bot off. `sells` says whether it then sells what it holds. That
   * can be chosen on paper only. Without it the bot does what was set before.
   */
  | { kind: "stop"; sells?: boolean }
  /** The limits alone, for a plan whose rule names the size of its trades. */
  | { kind: "limits"; limits: RiskLimits }
  /**
   * The size of the trades, the limits and the paper account, all at once. They
   * apply at the bot's next look, and a bot that is on goes on with a new account. With real money the account is the one at Kalshi, so
   * there the account value is 0 and nothing starts over.
   */
  | {
      kind: "money"
      money: MoneySettings
      limits: RiskLimits
      /** Starts over with the account value, also when it is the same as before. */
      newAccount: boolean
    }
  /**
   * The account at Kalshi that real money trades in: 0 is the main one. A bot that is on
   * ends its run and goes on there, and one that is off trades there from the next start
   * on. Only for the bot with real money.
   */
  | { kind: "kalshi_account"; subaccount: number }
  /** Gives an order up for lost that nobody can find. `clientId` is our own id for it. */
  | { kind: "clear"; clientId: string }
  /**
   * Moves both bots to another version that is ready on their server. Each keeps its
   * strategy, unless `strategies` names a version of the catalog for it. `onPlan` as in
   * `assign`, for each bot that gets one: the new version looks at it again at the end of
   * the move, and a bot with another plan by then keeps it.
   */
  | {
      kind: "move"
      commit: string
      /** `AskedVersion.package`: which of the versions of that commit. */
      package?: string | null
      strategies: StrategyPicks
      onPlan?: PicksOn
    }

/**
 * A command in the list. An older list also has some that are no longer given: the
 * contracts in every buy, the permission taken back, and the end of the paper run.
 */
export type PastCommand =
  | BotCommand
  | { kind: "size"; contracts: number }
  | { kind: "disarm" }
  | { kind: "paper_run"; starts: false }

/** How a command ended. */
export type CommandOutcome =
  /** It is in the bot's commands, under this revision. */
  | { kind: "done"; ts: number; revision: number }
  /** It was not carried out, and why. */
  | { kind: "refused"; ts: number; problem: string }
  /** File storage did not take it. Whether it arrived is not known. */
  | { kind: "failed"; ts: number }

/** `Caller` of `@ktrader/core/platform/capability` as the record keeps it. The account is the one that the record belongs to. */
export type GivenBy =
  | { kind: "person"; userId: string }
  /** `change` is the id of its entry in the log of changes (`approvals_list`), when it has one. */
  | { kind: "agent"; agentId: string; change: string | null }

/** One line of the list of commands. Written before the command is carried out. */
export interface CommandEntry {
  id: string
  /** When it was given, by the server's clock. */
  ts: number
  /** The account it was given for. */
  userId: string
  /**
   * How it was given: "page" by the owner on the Bot page, or the `WayIn` of an agent. An
   * entry from before the list said it has none. Any word is good here: an older app has to
   * read what a newer one wrote. `givenBy` has the words.
   */
  by?: string
  /** The person or the agent, with the agent's entry in the log of changes. An older entry has none. */
  caller?: GivenBy
  command: PastCommand
  /** Null when the answer was never written down: the command may or may not have been carried out. */
  outcome: CommandOutcome | null
}

/** Where the commands and the status are kept. `memory` forgets them, and no bot can read it. */
export type Storage = "s3" | "blob" | "folder" | "memory"

/** The bot as it stands: its commands and its last status. Read again every few seconds. */
export interface BotReading {
  /** Its id on the list of bots. */
  bot: string
  /** Its name on the list. Null for the two from before the list: `side` says which. */
  name: string | null
  /** Which of the two bots this is. */
  side: BotSide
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
  /** What a damaged document lost and the owner has to save again before a start. Empty or left out when that is nothing. */
  lost?: readonly OwnChoice[]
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
  /** The versions on the bot's server, for both bots. Null when no server says, or when it could not be read. */
  release: BotRelease | null
  /**
   * What each of the two bots that a move can give a new strategy trades. Left out while
   * there is none to pick. A bot whose plan nobody can tell is missing in it.
   */
  plans?: Partial<Record<BotSide, BotPlan | null>>
}

/** The newest nightly test of one of our setups: one new account that trades all of it. */
export type SetupTest =
  | {
      /** How many days of prices it had, with the first open and the last close of them. */
      days: number
      from: number
      through: number
      /** For each strategy of the setup, in its order: since when it is in the test when its data begins later, and null for the others. Left out, all were in it from the start. */
      joined?: readonly (number | null)[]
      /** `kScores` is null when those are too few days to score. */
      account: RunMoney
    }
  /** Why it cannot be tested, in plain words. */
  | { problem: string }

/** By the `key` of a setup's plan (`planOfSetup`). A setup that no night has tested is not in it. */
export type SetupTests = Readonly<Record<string, SetupTest>>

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
  /** The check began at this line, up to which an earlier check had read the log. Null when it read every line. */
  checkpoint: number | null
  /** What else was not as it should be, one sentence each. */
  notes: string[]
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
      /**
       * Newest first, and always whole: profit and fees are of every contract of the run,
       * whatever was chosen. What the chosen ones made in a run is in `TradeRecord.runs`.
       */
      runs: RunView[]
      /** The run whose orders are listed. Null when there is no run yet. */
      runId: string | null
      /** Newest first. */
      orders: Order[]
      /** For the next page of orders. Null when these are the last. */
      older: string | null
      /**
       * The run's profit after fees over time, oldest first. For a choice of contracts it
       * is what their trades had made each time a market of theirs ended.
       */
      equity: EquityPoint[]
    }

/** How the trades of some runs turned out. */
export interface RecordView {
  trades: TradeStats
  orders: OrderStats
  /** The newest trades, newest first. */
  recent: BotTrade[]
  /**
   * What each strategy made on each series, the bot's plan first. Profit and fees of all
   * parts together are those of `trades`. `factsOf` in `@ktrader/kalshi/contract-kinds` says
   * the class, asset and kind of a series.
   */
  parts: TradedPart[]
}

/** The sums of a record, without what they are made of. */
export type RecordSums = Pick<RecordView, "trades" | "orders">

/** One run in a line: what it bought and what that brought. */
export interface RunSum {
  id: string
  startedTs: number
  /** Null while it trades. */
  endedTs: number | null
  stopReason: StopReason | null
  /** Markets in which it traded. */
  markets: number
  /** Orders that it sent, and those of them that filled in full or in part. */
  sent: number
  filled: number
  /** Contracts that changed hands. */
  qty: Qty
  /** Profit after fees, in micro-dollars, as the bot booked it. For a choice of contracts, what their trades with a result made. */
  pnl: Micros
}

/** The bot's record: wins, losses and what its orders came to. `all`, `run` and `runs` count the contracts that were chosen. */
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
      /** The sums of every contract, whatever was chosen. The same as those above while nothing is. */
      every: { all: RecordSums; run: RecordSums | null }
      /** The newest runs one by one, newest first. */
      runs: RunSum[]
      /** Every series that the plan or an order of these runs names, whatever was chosen: what can be chosen. Missing from a backend older than the pages. */
      series?: string[]
    }

/** What the trades of a bot made between two days, over all its runs. `bot_report` is made of the same. */
export interface PeriodReport {
  mode: RunMode
  trades: TradeStats
  /** Oldest first, only days with a trade. */
  days: PeriodDay[]
  /** Each strategy on each series with a trade in the period. Together they are `trades`. */
  parts: TradedPart[]
  fall: Fall | null
  /** Every series that the bot traded on any day, whatever was asked for: what can be chosen. */
  series: string[]
}

/** What the page is told: a database that is missing or away is no error of the address. */
export type PeriodAnswer =
  { state: "no_database" | "unreachable" } | ({ state: "ready" } & PeriodReport)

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

/** What the daily check of the books against Kalshi's found. */
export type BooksReading =
  /** The newest days, newest first. `agreement` covers every day that is kept. */
  | ({ state: "ready"; agreement: BooksAgreement | null } & BooksCheck)
  | { state: "unreachable" }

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
        /** The lines about an order among the newest of every contract, newest first: what the alert of a buy reads. Only where `entries` are narrowed to some contracts. */
        orderLines?: SignalEntry[]
        /** What each signal among them cost, by the number of its line. */
        costs: SignalCost[]
        /** The line to go on before, for older ones. Null at the start of the log. Left out where no page was asked for. */
        older?: number | null
      }
    | { state: "unreachable" }
  orders: OrderHistory
  /** Null in an answer that only brings older orders. */
  record: TradeRecord | null
  commands: CommandList
  /** Null in an answer that only brings older orders. */
  own: OwnTradeList | null
  /** Null in an answer that only brings older orders. */
  books: BooksReading | null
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
  | "bad_plan"
  | "plan_changed"
  | "settings_changed"
  | "bad_limits"
  | "bad_money"
  | "bad_account"
  | "lost_settings"
  | "old_bot"
  | "no_bot"
  | "not_paper"
  | "paper_run"
  | "no_such_order"
  | "no_such_run"
  | "run_open"
  | "no_database"
  | "no_such_strategy"
  | "bad_price"
  | "not_lost"
  | "not_ready"
  | "no_such_bot"
  | "bad_bot"
  | "series_taken"
  /** The bot's server runs no bots for this account. */
  | "no_server"

/** Why the server said no, in words for the person. */
export interface Refusal {
  reason: RefusalReason
  error: string
  /**
   * The bot as it stands now. Only with `plan_changed`, so that the page can show what it
   * trades and ask again about that. Left out when it could not be read.
   */
  botNow?: BotReading
}

/** What comes back after a command: how it ended, and the bot as it stands now. */
export interface CommandAnswer {
  entry: CommandEntry
  /** False when the command was carried out but could not be written to the list of commands. */
  logged: boolean
  reading: BotReading
  commands: CommandList
}
