/**
 * The trader: the one part of the project that sends orders.
 *
 * It has no clock and no timer. Whoever runs it hands it every event of the
 * live stream (`hear`) and asks it to look a few times a second (`look`), each
 * time with the time. So a test can run a whole day in a moment, and the same
 * events at the same times always give the same orders.
 *
 * What it promises:
 *
 * - **One trader at a time.** It trades only while it holds the lease in the
 *   bot's state document, and every save is made on the condition that nobody
 *   else has written since. An order is only ever sent right after a save.
 * - **Saved before sent.** A look works on a copy of the state. The copy is
 *   saved, then the new lines go into the signal log, then the orders leave. A
 *   crash in between leaves an order on disk that was never sent, never one
 *   that was sent and is not on disk.
 * - **Getting out waits for nothing else.** Cancels and orders that can only
 *   close a position leave as soon as the state is saved, whatever becomes of the
 *   signal log. Their lines follow when the log can be written again.
 * - **No order twice.** An order's id follows from the run, the market and the
 *   rule's own count, and the ledger accepts an id once.
 * - **Every order passes the limits** of `packages/core/src/risk`, with the
 *   account and the ledger as that code wants them: a fill goes into both at
 *   once, the limits see the orders of `openOrders`, a result is booked only
 *   when `canSettle` says so.
 * - **The rule is the frozen one.** A run that counts starts only when the
 *   plan's checksum is the checksum of the rule as this code would trade it. When
 *   the code under a run changes, the run stays open: what it holds is managed
 *   to its end, and nothing new is opened.
 * - **A run gets what it bought.** The account counts everything that is held,
 *   whoever bought it, and the stops go by that. The profit of a run is made of the
 *   fills of its own orders and their results, also when those arrive later.
 * - **The history gets every row once it can.** What the database has not
 *   confirmed stays in the state document, with the run it belongs to.
 */
import { createHash, randomUUID } from "node:crypto"

import type {
  ActivityLine,
  BotAccounts,
  Book,
  BotControl,
  BotMoney,
  BotPlan,
  BotState,
  BotStatus,
  BotStatusDetails,
  BotSide,
  BotTurn,
  CashSplit,
  EdgeFollowing,
  EdgeStatus,
  Ending,
  Fill,
  KalshiAccount,
  LiveEvent,
  MarketSpec,
  MarketView,
  Micros,
  Order,
  OrderGateway,
  OrderRequest,
  Permission,
  LateMessagesReport,
  PingReport,
  Position,
  Price,
  Qty,
  Quote,
  RiskLimits,
  Rule,
  RunMode,
  Side,
  SignalHead,
  SignalLine,
  SizeChoices,
  StopReason,
} from "@ktrader/core"
import {
  accountName,
  accountValue,
  accountWorth,
  confirmedTs,
  asksNewAccount,
  atStake,
  canonicalJson,
  checksumLike,
  COMES_BACK,
  CONTRACT,
  contractsText,
  DAY_PAUSE,
  DEFAULT_EDGE,
  DOLLAR,
  edgeFollowing,
  edgeSentence,
  endingAt,
  endingOf,
  expectedEdge,
  fitTrade,
  followsEdge,
  hasSmallestTrade,
  isOlder,
  isShortOfCash,
  isWrongSize,
  limitsBeside,
  limitsInForce,
  lossesCounted,
  hasOldSizes,
  moneyOf,
  moneySizer,
  movesCash,
  needsTenths,
  NEW_RUN_SIZES,
  PAYOUT_MS,
  ruleSizer,
  sizeStep,
  permission,
  planProblem,
  PRICE_ONE,
  QUOTE_AFTER_MS,
  readEdge,
  stakeOf,
  tallyKey,
  tradeBounds,
  unboughtContract,
  UNKNOWN_SHARD,
  withTurn,
} from "@ktrader/core"
import { withEnded } from "@ktrader/core/go-live/ended-paper-runs"
import { openPaperRecord, summaryOf } from "@ktrader/core/go-live/paper-record"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import type { Engine, LiveView } from "@ktrader/core/live/engine"
import { waitForMinute } from "@ktrader/core/live/minute-wait"
import { NO_PEERS } from "@ktrader/core/bots/capital"
import type { Allotment, CashPeers } from "@ktrader/core/bots/capital"
import { newRunId } from "@ktrader/core/bots/run-id"
import {
  growsFrom,
  legsKey,
  legsOf,
  marketOf,
  orderPrefix,
  ruleKey,
  shardToTrade,
  shareSizer,
  stakeShares,
  sizedWith,
  tickerOfRuleKey,
} from "@ktrader/core/plan-legs"
import type {
  DefaultSeries,
  LegStatus,
  PlanLeg,
  PlanMarket,
  TradedLeg,
} from "@ktrader/core/plan-legs"
import { savedDecision } from "@ktrader/core/records/decision-log"
import type {
  DecisionMade,
  SavedDecision,
} from "@ktrader/core/records/decision-log"
import type { EngineSpeed } from "@ktrader/core/records/engine-speed"
import { numbersOf, onNight } from "@ktrader/core/pricing/nightly"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { coinOf } from "@ktrader/core/pricing/volatility-coins"
import {
  countSpeed,
  latenessOf,
  speedReport,
} from "@ktrader/core/records/speed"
import type { PredictionSeen } from "@ktrader/core/records/prediction-row"
import { turnInput } from "@ktrader/core/records/study-log"
import type { TurnNote } from "@ktrader/core/records/study-log"
import {
  countLeg,
  countRun,
  noCounts,
  turnReport,
} from "@ktrader/core/records/turn-counts"
import type { CountKey, TurnOutcome } from "@ktrader/core/records/turn-counts"
import type { Account, FeesOf } from "@ktrader/core/risk/account"
import {
  drawdown,
  flatPosition,
  freeCash,
  openAccount,
  openPositions,
  pnlOnDay,
  recordFill,
  recordResult,
  settlePosition,
  STANDARD_FEES,
  totalPnl,
  totalRisk,
} from "@ktrader/core/risk/account"
import { fitOrder } from "@ktrader/core/risk/fit"
import type { OrderContext } from "@ktrader/core/risk/limits"
import {
  checkOrder,
  lossStop,
  oldPriceProblem,
} from "@ktrader/core/risk/limits"
import {
  bookedLosses,
  followMoney,
  newRunBase,
} from "@ktrader/core/risk/loss-base"
import type { LostSoFar, OwnChange } from "@ktrader/core/risk/loss-base"
import {
  canSettle,
  commandsOf,
  endOrder,
  givenUp,
  isHopeless,
  isOver,
  isSaleOrder,
  noteFill,
  noteOrder,
  openOrders,
  ordersToRenew,
  PATIENCE,
  recoverLedger,
  startOrder,
} from "@ktrader/core/risk/order-machine"
import type { NewOrder } from "@ktrader/core/risk/order-machine"
import {
  isLadder,
  marketKey,
  tailsOf,
  tradingWindow,
} from "@ktrader/core/rules/ladder"
import { ruleHash } from "@ktrader/core/rules/schema"
import { bestBid } from "@ktrader/core/rules/side"
import { inWholeContracts } from "@ktrader/core/rules/signal"
import type { EntrySizer } from "@ktrader/core/rules/signal"
import { withinBook } from "@ktrader/core/rules/within-book"
import {
  NEW_RULE_STATE,
  TURN_MS,
  bidOverTs,
  hasBidBought,
  isTurnOpen,
  judgeTurn,
  sinceTurn,
  leavesAtLine,
  stepRule,
  withoutFuture,
} from "@ktrader/core/sim/rule-engine"
import type { RuleState } from "@ktrader/core/sim/rule-engine"
import { turnReading, turnsOf } from "@ktrader/core/sim/turn-reading"
import {
  fillWords,
  heldOverWords,
  refusedWords,
  sentWords,
  settledWords,
  withoutPrices,
} from "@ktrader/core/sim/turn-words"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { paceProblem, planPaceProblem } from "@ktrader/core/strategy/pace-gate"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import type {
  BotHistory,
  BotOwner,
  BotSaved,
  ControlReading,
  DocumentStore,
  LogTail,
  RunLeg,
  RunTurn,
  SavedRun,
  WatchedSignal,
} from "@ktrader/db"
import {
  appendSignals,
  chainSignal,
  changeBotControl,
  checkSignalLog,
  NO_SIGNALS,
  readBotControl,
  readBotState,
  readBotStatus,
  readBotSwitch,
  replaceBotState,
  SignalConflict,
  takeBotLease,
  writeBotStatus,
} from "@ktrader/db"
import { KalshiError } from "@ktrader/kalshi/rest"

import { bookLeft } from "./book-left"
import { carriedTurns } from "./carried-turns"
import {
  differences,
  flattenRequest,
  forgetMarkets,
  newRunAccount,
  ownOfBooked,
  positionMismatch,
  remainderFills,
  seenBook,
  sharedMarkets,
  shareFill,
  shareResult,
  unbookedPart,
  withCash,
  withoutHandProfit,
  withPosition,
  withUnbooked,
} from "./books"
import { CashWatch } from "./cash"
import { cashWords, exchangeName, NO_MOVES } from "./cash-lists"
import type { OpenMove } from "./cash-lists"
import { CashMoves } from "./cash-moves"
import type { LookMeter } from "./change-meter"
import { CLOCK_GAP_MS } from "./clock"
import type { VenueSwitches } from "./config"
import type { RunGain } from "./books"
import {
  forgetEdge,
  forgetUnbought,
  leaveOut,
  noteBought,
  noteOpening,
  noteRounding,
  noteUnbought,
  settleEdge,
  takeOutRuns,
  unnoteUnbought,
} from "./edge"
import type { UnboughtSignal } from "./edge"
import { hoursOf, lookAtHour, lyingOnHour, ordersOnHour } from "./ladder-hour"
import type { MarketLook } from "./ladder-hour"
import {
  heldByBot,
  heldByLeg,
  legOfOrder,
  legsOfRun,
  ordersOfLeg,
  ownChange,
  partFill,
  partResult,
  partSale,
  sellsAtLine,
  roleOf,
  sellable,
  together,
  unowned,
  withGain,
} from "./legs"
import type { LegGain, LegGains, LegRun } from "./legs"
import type { Level, Log, LogEvent } from "./log"
import { reasonOf, sentence } from "./log"
import { LogKeeper } from "./log-keeper"
import { nightsProblem } from "./nights"
import type { SeenOdds } from "./package-odds"
import { PackageProblems, withPackageOdds } from "./package-view"
import type { PackageView } from "./package-view"
import { isPaced, pacedView, triggerWords } from "./paced"
import type { LiveSource } from "./paced"
import { recordWith } from "./paper-record"
import {
  booksOf,
  gainOfRun,
  isNewStart,
  kalshiAccountOf,
  nextSizes,
  runIdOf,
  shardOf,
  sizesOf,
  usefulRuns,
} from "./saved"
import type { Books, Comeback, RunRow, TradedRun } from "./saved"
import { lineTimes, timesTaken } from "./order-times"
import type { OrderClock } from "./order-times"
import { SentDates } from "./sent-dates"
import { newChain, oldSignalsFolder, putSignalsAside } from "./signal-chain"
import { quietly } from "./study-log"
import { TurnTracer } from "./turn-trace"
import type { ToldTurn } from "./turn-trace"

/** Somewhere to trade, as the trader needs it. */
export interface Venue {
  gateway: OrderGateway
  /** For a gateway that fills on paper: the live stream. */
  hear?(event: LiveEvent, now: number): void
  /** For a gateway without a clock: the time, and by how much it was set back. */
  advance?(now: number): void
  setBack?(ms: number): void
  /** For a gateway that fills on paper: a result that the books took. The stream shows one for a few minutes only. */
  settle?(ticker: string, result: Ending, now: number): void
  /** For a gateway that goes by the live stream: since when it shows no prices. Null while it does. */
  quietSinceTs?(): number | null
  /** For a gateway that fills on paper: a book without what the bot's orders took of it. A real book shows that by itself. */
  left?(book: Book): Book
}

export interface TraderTiming {
  /** Between two reads of the commands. */
  controlMs: number
  /** The same while the list of bots says that nothing changed: `hasNewCommands`. */
  quietControlMs: number
  /** How long a look waits for the store to answer about the commands or the status. After that it goes on, and the answer counts when it comes. */
  storeWaitMs: number
  /** The state and the status are saved at least this often, as a sign of life. */
  heartbeatMs: number
  /** How long the lease holds without a save. Longer than `heartbeatMs`, by a wide margin. */
  leaseMs: number
  /** Between two tries to take the lease while somebody else holds it. */
  leaseRetryMs: number
  /** An order without an answer for this long counts as unknown. */
  answerMs: number
  /** News about an order waits this long for the trades it speaks of. After that the books and the exchange differ. */
  fillWaitMs: number
  /** An order that is still unknown this long after its last chance to trade stops the run. */
  doubtMs: number
  /** Between two comparisons of the positions with the exchange's. */
  positionsMs: number
  /** How soon the positions are compared again after they differed. Only a difference that is seen twice counts. */
  recheckMs: number
  /** Between two look-ups of a result that the stream no longer shows. */
  resultMs: number
  /** How long a shift waits for its orders to end before it gives the lease up anyway. */
  leaveMs: number
  /** How long after its close a market that is done with is kept in the books. */
  retireMs: number
  /** Between two tries to reach the exchange. */
  venueRetryMs: number
  /** How late a price may be written down, and how old it may be, to count as the price of its moment. */
  quoteSlackMs: number
  /** Between two saves of the history while nothing happens. A fill, a result and the end of a run are saved at once. */
  historyMs: number
  /** Between two tries to save the history after one that failed. */
  historyRetryMs: number
  /** Between two points of the profit curve while nothing happens. */
  equityMs: number
  /** After a run that ended over something the bot could not know: how long it waits before it reads the exchange again. The wait doubles with every try. */
  comebackMs: number
  /** The longest of those waits. A run that the bot started by itself and that lasts this long has left the fault behind. */
  comebackMaxMs: number
}

export const TIMING: TraderTiming = {
  controlMs: 5_000,
  quietControlMs: 60_000,
  storeWaitMs: 250,
  // Why the lease is not 30 seconds with a sign of life every 10 (decided on 2 January 2027):
  // - It would stop all buying. An order leaves only under a lease that holds for 35 more seconds
  //   (`ROOM_MS` of the journal), because Kalshi takes an order up to 30 seconds after its signature.
  //   With less, the next process could read the books and trade before the last order of a dead one
  //   has arrived. `journal-lease.test.ts` shows it.
  // - 60 and 10 would work, and the wait after a crash would be 50 to 60 seconds in place of 60 to 90.
  //   On the server a crash costs nothing anyway: a process that starts there in the place of a dead
  //   one does not wait for the lease at all (`restart-place.ts`).
  // - 90 and 10 would let the storage be away for 45 seconds in place of 25 before an order of a bot
  //   with a journal waits for it. That is rare, and longer troubles would cost orders all the same.
  // - It would cost 345,600 more writes a month for each bot, of the books and the status: about $1.73
  //   in S3, and as many old versions, which are kept for 35 days.
  // That never two processes trade at the same time is tested with these two: `handover.test.ts`.
  heartbeatMs: 30_000,
  leaseMs: 90_000,
  leaseRetryMs: 2_000,
  answerMs: PATIENCE.answerMs,
  fillWaitMs: 60_000,
  doubtMs: PATIENCE.doubtMs,
  positionsMs: 30_000,
  recheckMs: 5_000,
  resultMs: 30_000,
  leaveMs: 30_000,
  retireMs: 3_600_000,
  venueRetryMs: 30_000,
  quoteSlackMs: 5_000,
  // The database sleeps in between. It is paid for by the hour that it is awake.
  historyMs: 15 * 60_000,
  historyRetryMs: 15_000,
  equityMs: 60_000,
  comebackMs: 5_000,
  comebackMaxMs: 5 * 60_000,
}

/** Why an order that needs the signal log is not even tried where something is held. */
const NO_LOG = "The signal log cannot be written right now."
/** What follows a run that ended over something the bot could not know. */
const GOES_ON =
  "The bot reads its positions, its cash and its orders from the exchange again and goes on by itself."

/**
 * What is in the way of an order can be gone a second later: a price that is too
 * old, or an exchange that does not answer. So the bot lets the rule decide its
 * turn only once nothing is in the way, or this long after the turn began.
 */
const LAST_TRY_MS = TURN_MS - 1_000

/** Why something that is held cannot be sold when the other side of the market is empty. */
const NOBODY_BIDS = "Nobody bids for it right now."
const NO_PRICES = "The bot hears no prices of this market right now."

/** After this many position checks in a row without an answer, nothing new is opened. */
const MOST_MISSED_CHECKS = 3

/** A line for the live log, without its time and its number. */
export type TraceLine = Pick<ActivityLine, "level" | "kind" | "ticker" | "text">

export interface TraderOptions {
  store: DocumentStore
  /** Whose bot, and which of the two: the one for paper money or the one for real money. */
  viewer: BotOwner
  /** Names this process. A new one for every start. */
  holder: string
  /** Whether that process ran in this one's place before and was ended there: `RestartPlace.ranBefore`. Its lease is not waited for. Left out, every lease is. */
  ranBefore?: (holder: string) => boolean
  /** Which exchange this process is connected to, and the account there that its server names. */
  switches: VenueSwitches
  /** Paper money to start with, when there are no paper books yet. */
  paperCash: Micros
  /** When this shift hands over. Null for a process that runs until it is told to leave. */
  shiftEndsTs: number | null
  /**
   * The engine that turns the stream into what a rule sees. Whoever starts the
   * traders feeds it, once for all of them. It shows every contract that it hears
   * prices of, also while its series has a `seriesProblem`.
   */
  engine: Pick<Engine, "view">
  /** The odds of a contract from a package of contract types, for a rule that was made for that model. Asked for no other rule. Left out, such a rule has none. */
  packageOdds?: (view: LiveView, modelVersion: string) => SeenOdds
  /**
   * Until when the markets of a series had closed from which the engine's trust in the odds
   * of these numbers was learned, for the signal log alone. Left out, no line says it.
   */
  learnedThrough?: (series: string, numbers?: Numbers) => number | undefined
  /**
   * Why nothing may be opened on the contracts of a series right now, as one
   * sentence: nobody vouches for the price of its coin, or a member's bot may not open
   * anything with this rule (`shared-only.ts`). What is held there can still be sold.
   * Null when nothing is in the way. Left out, nothing ever is.
   */
  seriesProblem?: (series: string, now: number, rule: Rule) => string | null
  /**
   * The series that a plan trades when it names none, for each kind of market.
   * Left out, a plan with one rule trades every market of its kind that it is shown.
   */
  series?: DefaultSeries
  /** Opens the place to trade for a mode, at Kalshi on the exchange `shard`, and with real money in the account `subaccount`, or without one in the account that the server names. The gateway notes in `ownGroups` which order groups this bot makes. Throws one plain sentence when that is not possible here. */
  open(
    mode: RunMode,
    account: Account,
    now: number,
    ownGroups: Set<string>,
    shard: number,
    subaccount?: number
  ): Venue
  /**
   * Looks up what one YES contract paid on a market that the stream no longer lists:
   * $1 for yes, nothing for no, or a value in between. Null when there is no result yet.
   */
  findResult?: (
    market: Pick<MarketSpec, "ticker" | "eventTicker">
  ) => Promise<Price | null>
  /** For tests: what this code calls a rule, in the way of the frozen name. */
  checksumLike?: typeof checksumLike
  /** Writes the history to Postgres. Left out, there is none. */
  saveHistory?: (history: BotHistory) => Promise<void>
  /** The ids of the runs that were deleted, from Postgres. Left out, there are none. */
  deletedRuns?: () => Promise<readonly string[]>
  /** Of which coins Kalshi sends the official index, for the status. Null while Kalshi has not said. */
  indexes?: () => string | null
  /** What this bot has of the account that it shares, for the status alone: `shareCapital` works it out. Null before the first look at the account. Left out for an account of its own. */
  allotment?: () => Allotment | null
  /** Where the other bots with real money in this account at Kalshi trade, and which bot brings cash: `cashPeers`. Left out for an account of its own. */
  cashPeers?: (account: number) => CashPeers
  /** Whether the commands changed since the revision that was read. While they did not, they are read once in `quietControlMs`. Left out, they are read every time. */
  hasNewCommands?: (revision: number) => boolean
  /** When each order left, and which index reading it rests on. Left out, no line and no count says it. */
  orderClock?: OrderClock
  /** When the process that learns in place of the web app ran out of memory, for the status alone: `Crew.learnerOutOfMemoryTs`. */
  learnerOutOfMemoryTs?: () => number | null
  /** How far Kalshi's clock is ahead of the computer's, for the status alone: `KalshiClock.gapMs`. Every time that the trader is given is Kalshi's already. */
  clockGapMs?: () => number
  /** How Kalshi answers the pings of this process, for the status alone. */
  pings?: () => PingReport
  /** Whether Kalshi's messages come in time, for the status alone. */
  lateMessages?: () => LateMessagesReport
  log?: Log
  /** Hears what the rule decides in every turn, and what becomes of every order. */
  trace?: (line: TraceLine, runId: string | null) => void
  /** Hears once the state is saved what every turn is counted as, for the capture ledger. A turn that is taken again is told again. */
  turns?: (turn: RunTurn) => void
  /** What the live feed has brought, for the rules with a pace of their own. Left out where nobody listens to it. */
  live?: LiveSource
  /** Measures how fast the bot follows the market: `change-meter.ts`. */
  meter?: LookMeter & { report(now: number): EngineSpeed | null }
  /** Hears once the state is saved what a rule with a pace saw when it sent or canceled an order. */
  decisions?: (decision: SavedDecision) => void
  /** Hears with it what every turn was decided by, and one look a minute of a rule without turns. For studies alone: `StudyLog`. */
  study?: (note: TurnNote) => void
  /**
   * Hears what every decision was made from, once the orders of that look are on their way: `PredictionLog`. At every turn, every
   * order and every cancel of a strategy, and one look a minute of a rule without turns. Nothing it does can reach an order.
   */
  predictions?: (seen: PredictionSeen) => void
  timing?: Partial<TraderTiming>
}

type Phase =
  /** Somebody else holds the lease, or it was not asked for yet. */
  | "waiting"
  | "holding"
  /** The shift is over: nothing new is sent, and what waits is canceled. */
  | "leaving"
  /** The lease is given up. This trader does nothing any more. */
  | "gone"

/**
 * Proof that the exchange has been read since the last run ended: the place to
 * trade whose start got through after that. Such a start has said what became
 * of every open order, and has shown what is held and the cash. Only the news
 * of that start makes one. A start that failed has read nothing, so it makes
 * none, and nothing is concluded from it: the books are compared with the
 * exchange, and the next run starts, only with this in hand.
 */
interface FreshRead {
  readonly venue: Venue
}

type News =
  /** What the account at the exchange holds, read before the first start. */
  | { kind: "seen"; positions: Position[]; cash: Micros }
  | { kind: "not seen"; why: string }
  | { kind: "fill"; fill: Fill }
  | { kind: "order"; order: Order }
  | { kind: "halt"; why: string }
  | {
      kind: "started"
      /** The place to trade whose start got through. */
      venue: Venue
      answers: Order[]
      positions: Position[] | null
      cash: Micros | null
      /** Why it started stopped: the exchange still shows a stop that nobody has lifted. Null when it trades. */
      stopped: string | null
    }
  | { kind: "start failed"; why: string }
  | {
      kind: "positions"
      positions: Position[]
      /** The cash at the exchange. Null when it did not say. */
      cash: Micros | null
      askedAt: number
    }
  | { kind: "positions missed"; ask: number; why: string }
  | {
      kind: "saved history"
      /** The rows of the runs, in the words of `wordsOf`. */
      runs: string[]
      orders: string[]
      fills: string[]
      points: string[]
    }

/** News of the bot's own orders and of its history. It counts wherever the books go. All other news is about the place to trade that told it. */
const OF_THE_BOT: ReadonlySet<News["kind"]> = new Set([
  "fill",
  "order",
  "saved history",
])

/** A decision of one strategy about one market: what it saw, and what the rule remembered of the market before it. */
interface Judged {
  leg: TradedLeg
  view: MarketView
  before: RuleState
}

/** What an order that buys is counted under: its strategy, and the window of its market. */
interface Purchase {
  leg: string | null
  rule: Rule
  spec: MarketSpec
  at: Pick<MarketSpec, "openTs" | "closeTs">
}

/** A turn, or a purchase, of a look whose books could not be saved. */
interface Unbooked extends Omit<Purchase, "spec"> {
  runId: string
  turn: number | null
  /** The purchase never left. Null for the turn itself. */
  order: { ticker: string; until: number } | null
  outcome: TurnOutcome | null
}

/** One look: the copy of the state it works on, and what it wants done once that copy is saved. */
interface Look {
  now: number
  draft: Books
  /** The turns that this look counts, by strategy, market and turn. */
  turns: Map<string, Omit<Unbooked, "runId">>
  /** News in the inbox that this look takes in. */
  taken: number
  held: { order: Order; since: number }[]
  limits: RiskLimits
  /** What was lost so far, as each of these limits counts it. */
  lost: LostSoFar
  /** Cash of the account that is on its way here from another of Kalshi's exchanges: `Trader.coming`. */
  coming: Micros
  sends: OrderRequest[]
  cancels: Order[]
  renews: { order: Order; expiresTs: number }[]
  /** Run once the copy is saved. */
  after: (() => void)[]
  /** What this look decided by, for `TraderOptions.predictions`. */
  predicted: PredictionSeen[]
  /** Why the books and the exchange disagree, when they do. */
  mismatch: string | null
  /** Why the gateway stopped trading by itself, when it did. */
  halt: string | null
  /** True in the look that started a run: its first order waits for the next one. */
  started: boolean
  /** True in the look that leaves for another of Kalshi's exchanges: see `followMarkets`. */
  isMoving: boolean
  /** True when a fill, a result or the start or end of a run changed what the profit curve shows. */
  hasNews: boolean
  /** What the exchange showed when the gateway had started, to be compared once its answers are taken in. */
  shown: { positions: Position[] | null; cash: Micros | null } | null
  /** The newest list of what the exchange holds, for a bot that puts its books right. */
  list: PositionList | null
}

/** What a run trades with one of its strategies: a contract, or for a ladder rule an hour (`ladder-hour.ts`). */
interface TradedMarket {
  leg: TradedLeg
  /** The contract. Of an hour it is any that is open. */
  spec: MarketSpec
  /** What the strategy names for it: its share of the stake, and whether that grows. */
  market: PlanMarket
  /** All contracts of the hour. Null where the market is one contract. */
  hour: readonly MarketSpec[] | null
}

/** What the exchange holds, as one answer of the place to trade. */
interface PositionList {
  positions: readonly Position[]
  /** When it was asked for. A trade that the books took in later may be missing from it. Infinity for the list of a start: that one has everything from before. */
  since: number
  /** The news that brought it. A look that is done again sees the same one. */
  from: object
}

/** Whether this is the first look of the minute at a market with a strategy. `known` has the minute of the last one. */
function isFirstOfMinute(
  known: Map<string, number>,
  now: number,
  { id }: TradedLeg,
  { spec }: MarketView
): boolean {
  const key = `${id ?? ""} ${spec.ticker}`
  const minute = Math.floor(now / 60_000)
  if (known.get(key) === minute) return false
  known.set(key, minute)
  for (const [old, at] of known) if (at < minute - 60) known.delete(old)
  return true
}

/** The most rows that wait for the history. With more, the oldest go. */
const MOST_UNSAVED = 2_000
const AGAIN_MS = 2_000
const HOUR_MS = 3_600_000
/** The exchange tells its cash to a hundredth of a cent. */
const CASH_STEP: Micros = 100
const OWNER_STOPS: readonly StopReason[] = ["stopped_by_owner", "expired"]
const MODE_WORDS: Record<RunMode, string> = {
  paper: "paper",
  demo: "the demo exchange",
  live: "real money",
}

/** The command document has something in it that this code does not know, as after an update of the web app alone. */
const UNREAD_COMMANDS =
  "The commands were saved in a form that this version of the bot cannot read. Update the bot's program."

/** How long the bot waits before it tries again to put an old signal log aside. */
const ASIDE_RETRY_MS = 5_000

/** Not a stop either: the bot starts by itself after that. */
const ACCOUNT_WAITS =
  "The new paper account opens once everything the old one holds has its result."

const STOP_NOTES: Record<"total_loss" | "drawdown", string> = {
  total_loss: "The loss of the run reached its limit.",
  drawdown: "The run fell as far from its best point as the limit allows.",
}

/** The state of a bot that has never run. */
export const freshState = (
  paperCash: Micros,
  head: SignalHead = NO_SIGNALS,
  side: BotSide = "paper"
): Omit<BotSaved, "lease"> => ({
  version: 1,
  mode: side === "real" ? "live" : "paper",
  shelved: {},
  run: null,
  // Real money is at the exchange. The gateway reads how much it is.
  account: openAccount(side === "real" ? 0 : paperCash),
  ledger: {},
  booked: {},
  fills: {},
  rules: {},
  markets: {},
  results: {},
  signals: { head, outbox: [], watching: [], refused: {} },
  unsaved: { orders: [], fills: [] },
})

/** The state as text, without the part that changes with every heartbeat. */
const textOf = (saved: BotSaved): string =>
  JSON.stringify({ ...saved, lease: { ...saved.lease, leaseUntil: 0 } })

/** A run with real money on a rule whose gate is closed, as after a version from before the gate comes back. It gets out of what it holds and opens nothing. */
function paceWords({ mode, legs, rule }: TradedRun): string | null {
  if (mode !== "live") return null
  for (const one of legs ?? [{ rule }]) {
    const problem = paceProblem(one.rule)
    if (problem !== null) return problem
  }
  return null
}

/** The status as text, without the times that move on their own. They are written with the next sign of life. */
const newsOf = (status: BotStatus & BotStatusDetails): string =>
  JSON.stringify({
    ...status,
    heartbeatTs: 0,
    shift: { ...status.shift, leaseUntil: 0 },
    positionsCheckedTs: status.positionsCheckedTs == null ? null : 0,
    prices: status.prices && { source: status.prices.source },
    clockGapMs: Math.sign(status.clockGapMs ?? 0),
    pings: null,
    lateMessages: null,
    engineSpeed: null,
  })

/** Whether the cash is all that keeps an order from being sent. */
function lacksCash(request: OrderRequest, context: OrderContext): boolean {
  const { account } = context
  const rich = withCash(account, account.cash + request.qty * PRICE_ONE)
  return (
    !checkOrder(request, context).ok &&
    checkOrder(request, { ...context, account: rich }).ok
  )
}

/** For an order that is smaller, or is none, while the bot brings more cash: `Look.coming`. */
const moreWords = (coming: Micros): string =>
  coming > 0
    ? ` Another ${dollarWords(coming)} is on its way from another of Kalshi's exchanges.`
    : ""

/** How often it asks for the accounts of its key at Kalshi, for the same reason. */
const ACCOUNTS_MS = 60_000

const dollarWords = (micros: Micros): string =>
  `$${(micros / DOLLAR).toFixed(2)}`

/** The owner's limits and shares of the account, as one text. The sums that the shares stand for are not in it: they move with the account. */
const limitSettings = (control: BotControl): string =>
  canonicalJson({
    limits: control.limits,
    shares: moneyOf(control)?.shares ?? null,
  })

/** Why a strategy of several cannot sell what it bought: the account, which holds one position for all of them, has nothing there. */
const NETTED =
  "Another strategy of this bot holds the other side of this market, so the account has nothing there to sell. Each strategy gets the result of what it bought."

/** Why nothing can be sold after a person sold it by hand, or bought the other side, which is the same for the exchange. */
const SOLD_BY_HAND =
  "The account no longer holds what the bot bought here: someone traded there by hand. The strategy gets the result of what it bought."

/** A reason without its amounts and ages, so that the same one is known again. */
const withoutNumbers = (reason: string): string =>
  reason.replaceAll(/\$?\d[\d.,]*/g, "#")

const without = <T>(
  by: Readonly<Record<string, T>>,
  keys: ReadonlySet<string>
): Record<string, T> =>
  Object.fromEntries(Object.entries(by).filter(([key]) => !keys.has(key)))

/** When the turn of a rule that is open now began. Null for a rule that does not buy in turns. */
const turnOf = (
  { every }: TradedLeg["rule"],
  { closeTs }: MarketSpec,
  now: number
): number | null =>
  every === undefined ? null : now - sinceTurn(every * 1_000, closeTs, now)

/** What names a signal in the measure of the edge: its turn, or its side for a rule that does not buy in turns. */
function signalName(
  { mode }: Pick<TradedRun, "mode">,
  { id: leg, rule }: TradedLeg,
  spec: MarketSpec,
  side: Side,
  now: number
): Pick<UnboughtSignal, "key" | "id"> {
  const id = `${turnOf(rule, spec, now) ?? side}`
  return {
    key: tallyKey(mode, rule, leg ?? undefined),
    // Two strategies can come to the same market in the same turn.
    id: leg === null ? id : `${leg} ${id}`,
  }
}

/** An order as the exchange knows it, without what only the ledger knows. */
const plain = (order: Order & { mayHaveClosed?: number }): Order => {
  const { mayHaveClosed: _, ...rest } = order
  return rest
}

/** The newest turn of a strategy on a market, with why its order was not sent. The first reason stays. */
const refusedTurn = (
  turns: readonly BotTurn[],
  ticker: string,
  { id }: TradedLeg,
  reason: string
): BotTurn[] => {
  const newest = turns.findLastIndex(
    (one) => one.ticker === ticker && (one.leg ?? null) === id
  )
  return turns.map((one, i) =>
    i === newest && one.why === null && one.refused === null
      ? { ...one, refused: reason }
      : one
  )
}

/** What changes in a run's row of the history. */
const wordsOf = ({
  id,
  endedTs,
  stopReason,
  pnl,
  fees,
  limitChanges,
}: RunRow): string =>
  [id, endedTs, stopReason, pnl, fees, limitChanges.length].join()

/** Names one version of the state, to know it again when the store shows it. */
const nameOfSave = (saved: BotSaved): string =>
  createHash("sha256").update(JSON.stringify(saved)).digest("hex")

const pointId = ({ runId, ts }: { runId: string; ts: number }): string =>
  `${runId}:${ts}`

/** The row as the history knows it. */
const withoutRun = <T extends { runId: string }>(row: T): Omit<T, "runId"> => {
  const { runId: _, ...rest } = row
  return rest
}

/** The saved books cannot be used. The message says what is missing. */
class UnreadableBooks extends Error {
  override readonly name = "UnreadableBooks"
}

/** Why the place to trade did not open, in words that say what to do. */
function whyNotStarted(error: unknown): string {
  const words = sentence(reasonOf(error))
  const isKey =
    error instanceof KalshiError &&
    (error.status === 401 || error.status === 403)
  return isKey
    ? `Kalshi refused the key. It needs one that may trade. Kalshi says: ${words}`
    : words
}

export class Trader {
  private readonly timing: TraderTiming
  private phase: Phase = "waiting"
  private saved: Books | null = null
  /** The holder's books as last read while its lease runs. Only for `booksToHear`: nothing is decided or shown by them. */
  private peeked: Books | null = null
  private etag: string | null = null
  private savedText = ""
  private savedAt = -Infinity
  /** The saves since the last one that is known to have worked. The store gave no answer to them, so one of them may be there. */
  private readonly unanswered = new Set<string>()
  private startedTs: number | null = null

  private venue: Venue | null = null
  /** `watching`: the account at the exchange is only read, because this bot has never been started. */
  private venueState: "none" | "watching" | "starting" | "ready" = "none"
  private venueRetryAt = -Infinity
  private venueProblem: string | null = null
  private isResuming = false
  /** Set by the start that got through, and gone with its place to trade or with the end of a run there. See `freshRead`. */
  private fresh: FreshRead | null = null
  /** True while the tries after such an end decide when the place to trade is opened again. Every look that gets as far as these tries says so. */
  private isComingBack = false
  /** How many stops of a place to trade are still under way. */
  private stopping = 0
  /** While the bot puts its books right: what the exchange showed on a market where the books say something else, and the list that showed it. Two lists that say the same count. */
  private readonly shownApart = new Map<
    string,
    { qty: number; cost: Micros; from: object }
  >()
  /** The order groups that this bot made at the exchange. One set for every gateway, so that a late answer to one that is gone counts as well. */
  private readonly ownGroups = new Set<string>()

  private inbox: News[] = []
  private held: Look["held"] = []
  /** Orders that are saved and not sent yet, because the signal log could not be written. */
  private unsent: {
    request: OrderRequest
    since: number
    /** `savingMs` as it stood when the order was decided. */
    savingMs: number
  }[] = []
  /** How long the looks have waited so far until the books and the signal log were saved, tries that failed included. Stands still without an `orderClock`. */
  private savingMs = 0
  /** By order that has left: how long it waited for the saves. Nothing else that held it up is in it. */
  private readonly waited = new Map<string, number>()
  /** What the looks whose books could not be saved had counted, and is in no books. See `countUnbooked`. */
  private readonly unbooked = new Map<string, Unbooked>()
  /** How long ago an order left is worked out with this, never with its `createdTs`. */
  private readonly sent = new SentDates()

  private reading: ControlReading | null = null
  private controlAt = -Infinity
  /** The read of the commands that is under way. */
  private controlRead: Promise<void> | null = null
  /** The write of the status that is under way. */
  private statusWrite: Promise<void> | null = null
  private leaseAt = -Infinity
  private leaseHolder: string | null = null
  /** The lease of another process as it was last seen, and since when it has looked exactly like that. */
  private leaseSeen: {
    holder: string
    leaseUntil: number
    since: number
  } | null = null
  /** The time of the last look. A look with an earlier time means that the clock was set back. */
  private lookedAt = -Infinity
  private wantsToLeave = false
  private leaveBy = Infinity

  private specs = new Map<string, MarketSpec>()
  private readonly quotes = new Map<string, Quote>()
  private readonly books = new Map<string, Book>()
  /** When the newest price was quoted. */
  private lastPriceTs: number | null = null
  private readonly results = new Map<string, Ending>()

  /** For the status: by series, the night behind the odds of the strategies that go by the nightly numbers. */
  private readonly nights = new Map<string, number | null>()
  /** Why the strategies that go by a package have no odds. */
  private readonly packages = new PackageProblems((level, message, about) => {
    this.options.log?.(level, message, about)
  })

  /** When something was last asked for, so that it is not asked for at every look. */
  private readonly asked = new Map<string, number>()
  private readonly lastFillAt = new Map<string, number>()
  /** When a trade or a result was last booked. */
  private bookedAt = -Infinity
  /** When the cash at the exchange is asked for, and what a refusal for lack of money said about it. */
  private cash = new CashWatch()
  /** The cash of the account on Kalshi's other exchanges, and what brings it here. */
  private moves = new CashMoves()
  /** The accounts that the key may use, for the status alone. Null until Kalshi has said. */
  private usableAccounts: KalshiAccount[] | null = null
  /** Since when the books and the exchange hold something else on a market the bot follows. Null while they agree. */
  private apartSince: number | null = null
  /** By strategy and market: the last minute that `keepSample` kept a look of. */
  private readonly sampled = new Map<string, number>()
  /** The same for `predict`. */
  private readonly predictedAt = new Map<string, number>()
  /** By order that a turn sent: the rule's memory of its market before that turn, so that a refusal for lack of money gives the turn back. */
  private readonly tries = new Map<
    string,
    { memory: string; before: RuleState; turn: number }
  >()
  /** By the rule's memory: the last turn that was given back. It is decided twice and counted once. */
  private readonly againAt = new Map<string, number>()
  /** The markets that refused a part of a contract. They get whole ones. */
  private readonly wholeOnly = new Set<string>()
  /** By market: why the last sale of what is held did not go out. `key` is the reason without its numbers. */
  private readonly unsold = new Map<string, { key: string; words: string }>()
  private readonly checksums = new Map<string, string>()
  private isSavingHistory = false
  /** When the history was last saved, and when it may be tried again after a failure. */
  private historyAt = -Infinity
  private historyRetryAt = -Infinity
  /** True from a save of the history that failed to the next one that worked. */
  private isHistoryDown = false
  /** The row of the run on duty as the history has it. */
  private savedRow: string | null = null
  /** As last read: see `askDeletedRuns`. Their trades count in no tally of the edge. */
  private deletedIds: readonly string[] = []
  /** One for each strategy of the run, by its id. The one rule of a plan without several has the empty name. */
  private readonly tracers = new Map<string, TurnTracer>()
  /** The newest decisions, for the status. */
  private decided: BotTurn[] = []
  /** Turns that came while the bot was not trading, by market. Counted once they are over. */
  private readonly idle = new Map<string, number>()
  /** Orders that were given up before they left, and whether that was because the signal log could not be written. */
  private readonly neverSent = new Map<string, boolean>()
  /** By market: what the first list that differed from the books there held, and when it was asked for. See `seenTwice`. */
  private readonly differed = new Map<
    string,
    { qty: number; askedAt: number }
  >()
  /** Counts the questions for the positions. A question that has no answer when the next one is due was missed. */
  private positionAsk = 0
  private isAskingPositions = false
  private missedChecks = 0
  private positionsCheckedTs: number | null = null
  private isBusy = false
  /** Counts the times the lease was taken. News from before the last time is dropped. */
  private session = 0

  /** Why the run on duty may not trade although it is armed. */
  private blocked: string | null = null
  /** Why the run on duty may only get out of what it holds. */
  private closingOnly: string | null = null
  /** True while Kalshi lists what comes next on another of its exchanges, and something of the bot's own is still left on this one. */
  private isLeaving = false
  /** What went wrong at the last look, if anything. */
  private trouble: string | null = null
  /** Something that needs the owner: it stays until a new run starts. */
  private alarm: string | null = null
  /** Before the first run: how the positions at the exchange differ from the books. It is over once they fit, and nothing has to be started for that. */
  private unmatched: string | null = null
  /** What the signal log said when it held a line that is not ours. */
  private conflict: string | null = null
  /** True after a look that could not write what the signal log is owed. */
  private isLogDown = false
  /** Why the place to trade did not open, as it was last said. */
  private toldProblem: string | null = null
  /** The end of the signal log as this process wrote it, so that it is not read again before every line. */
  private readonly logTail: LogTail = { last: null }
  /** The break after which the files of the old signal log are put aside. */
  private asideSince: number | null = null
  /** The putting aside of an old signal log that is under way. It runs beside the looks. */
  private asideWork: Promise<void> | null = null
  /** Checks the signal log and joins its old files, next to the trading. */
  private readonly logKeeper: LogKeeper
  private statusText = ""
  private statusAt = -Infinity
  private lastStatus: (BotStatus & BotStatusDetails) | null = null

  constructor(private readonly options: TraderOptions) {
    this.timing = { ...TIMING, ...options.timing }
    if (this.timing.leaseMs < 2 * this.timing.heartbeatMs)
      throw new Error("The lease has to hold for two heartbeats at least.")
    this.logKeeper = new LogKeeper({
      store: options.store,
      owner: options.viewer,
      mayWork: () =>
        this.isHolding &&
        this.conflict === null &&
        this.saved?.signalBreak === null,
      say: (level, message) => {
        this.say(level, "signal_log_checked", message)
      },
    })
  }

  /** True once the lease is given up, or was never taken before the shift ended. */
  get isGone(): boolean {
    return this.phase === "gone"
  }

  /** True while this process is the one that trades. */
  get isHolding(): boolean {
    return this.phase === "holding" || this.phase === "leaving"
  }

  /** The state as it was last saved. For tests and for the log. */
  get state(): Books | null {
    return this.saved
  }

  /**
   * The books that say which prices to hear: the trader's own, or, while it waits
   * for the lease, the holder's. A standby so hears them before it takes over.
   */
  get booksToHear(): Books | null {
    return this.saved ?? this.peeked
  }

  /** The status as it was last written. */
  get status(): (BotStatus & BotStatusDetails) | null {
    return this.lastStatus
  }

  /** Asks the trader to hand over: it stops placing orders, cancels what waits and gives the lease up. */
  leave(): void {
    this.wantsToLeave = true
  }

  /** Takes in one event of the live stream at the moment it arrived. */
  hear(event: LiveEvent, now: number): void {
    this.venue?.hear?.(event, now)
    switch (event.type) {
      case "hello":
        this.quotes.clear()
        this.books.clear()
        return
      case "markets":
        this.specs = new Map(event.markets.map((spec) => [spec.ticker, spec]))
        for (const spec of event.markets) {
          const ending = endingOf(spec)
          if (ending !== null) this.results.set(spec.ticker, ending)
        }
        return
      case "quotes":
        for (const quote of event.quotes) {
          const last = this.quotes.get(quote.ticker)
          if (!last || !isOlder(quote, last))
            this.quotes.set(quote.ticker, quote)
          this.lastPriceTs = Math.max(this.lastPriceTs ?? 0, confirmedTs(quote))
        }
        return
      case "book":
        if (event.book.ts >= (this.books.get(event.book.ticker)?.ts ?? 0))
          this.books.set(event.book.ticker, event.book)
        return
      case "prints":
      case "index":
      case "health":
      case "bye":
        return
    }
  }

  /** One look at everything. Looks never overlap: one that comes while another runs does nothing. */
  async look(now: number): Promise<void> {
    if (this.isBusy) return
    this.isBusy = true
    try {
      if (now < this.lookedAt) this.clockSetBack(this.lookedAt - now)
      this.lookedAt = now
      await this.step(now)
      this.trouble = null
    } catch (error) {
      const trouble = sentence(reasonOf(error))
      if (trouble !== this.trouble) this.say("error", "look_failed", trouble)
      this.trouble = trouble
      if (this.isHolding) await this.writeStatus(now).catch(() => undefined)
      else if (error instanceof UnreadableBooks)
        await this.reportBooks(now, trouble).catch(() => undefined)
    } finally {
      this.isBusy = false
    }
  }

  /**
   * The clock of this computer was set back by `ms`, as a correction of a clock
   * that ran ahead does. Whatever only waits for a time moves back with it. Left
   * where it was, it would lie in the future: the bot would read no command, save
   * nothing and give no sign of life until the old time came round again.
   */
  private clockSetBack(ms: number): void {
    this.savedAt -= ms
    this.statusAt -= ms
    this.controlAt -= ms
    this.leaseAt -= ms
    this.leaveBy -= ms
    this.venueRetryAt -= ms
    this.historyAt -= ms
    this.historyRetryAt -= ms
    this.bookedAt -= ms
    this.cash.setBack(ms)
    this.moves.setBack(ms)
    if (this.apartSince !== null) this.apartSince -= ms
    for (const seen of this.differed.values()) seen.askedAt -= ms
    if (this.positionsCheckedTs !== null) this.positionsCheckedTs -= ms
    if (this.lastPriceTs !== null) this.lastPriceTs -= ms
    if (this.leaseSeen) this.leaseSeen.since -= ms
    for (const [what, at] of this.asked) this.asked.set(what, at - ms)
    for (const [ticker, at] of this.lastFillAt)
      this.lastFillAt.set(ticker, at - ms)
    this.unsent = this.unsent.map((one) => ({ ...one, since: one.since - ms }))
    this.held = this.held.map((one) => ({ ...one, since: one.since - ms }))
    if (this.saved) this.sent.setBack(this.saved.ledger, ms)
    this.venue?.setBack?.(ms)
    // A correction of a few milliseconds happens all the time and is not worth a line.
    if (ms >= 1_000)
      this.say(
        "warn",
        "clock_set_back",
        `The clock of this computer was set back by ${Math.round(ms / 1_000)} seconds. The bot's waiting times moved back with it.`
      )
  }

  /**
   * Nobody can trade on books that cannot be read, so nobody holds the lease
   * and nobody else would say so. The last status goes back with the problem
   * in it. Its numbers are the last ones that were known.
   */
  private async reportBooks(now: number, problem: string): Promise<void> {
    const { store, viewer, holder, shiftEndsTs } = this.options
    const last = await readBotStatus(store, viewer)
    if (last === null) return
    const isSaid = last.problem === problem && last.shift.holder === holder
    if (isSaid && now - last.heartbeatTs < this.timing.heartbeatMs) return
    await writeBotStatus(store, viewer, {
      ...last,
      heartbeatTs: now,
      state: "halted",
      note: problem,
      problem,
      shift: {
        holder,
        startedTs: this.startedTs ?? now,
        endsTs: shiftEndsTs,
        leaseUntil: now,
      },
    })
  }

  private say(
    level: Level,
    event: LogEvent,
    message: string,
    runId = this.saved?.run?.id ?? null
  ): void {
    this.options.log?.(level, message, { event, runId })
  }

  /** Told once the look is saved: before that, nothing it decided has happened. */
  private trace(
    look: Look,
    kind: ActivityLine["kind"],
    ticker: string,
    text: string,
    level: ActivityLine["level"] = "info",
    runId = look.draft.run?.id ?? null
  ): void {
    look.after.push(() => {
      this.options.trace?.({ level, kind, ticker, text }, runId)
    })
  }

  /** True when `what` was not asked for within the last `everyMs`. Asking counts. */
  private isDue(what: string, now: number, everyMs: number): boolean {
    if (now - (this.asked.get(what) ?? -Infinity) < everyMs) return false
    this.asked.set(what, now)
    return true
  }

  private async step(now: number): Promise<void> {
    const { shiftEndsTs } = this.options
    if (shiftEndsTs !== null && now >= shiftEndsTs) this.wantsToLeave = true
    if (this.phase === "gone") return
    if (this.phase === "waiting") {
      if (this.wantsToLeave) this.phase = "gone"
      else await this.takeOver(now)
      return
    }
    if (!this.saved)
      throw new Error("The trader holds the lease without a state.")
    if (this.phase === "holding" && this.wantsToLeave) {
      this.phase = "leaving"
      this.leaveBy = now + this.timing.leaveMs
      this.say(
        "info",
        "shift_ending",
        "The shift is over. Canceling what waits before handing over."
      )
    }
    this.venue?.advance?.(now)
    if (
      this.venueState === "none" &&
      this.phase === "holding" &&
      now >= this.venueRetryAt &&
      // After a run that ended over something the bot could not know, the tries have waits of their own.
      !this.isComingBack
    )
      this.startVenue(now)
    await this.readControl(now)
    this.giveUpUnsent(now)

    const look: Look = {
      now,
      // A new order group is saved before any order goes into it: orders leave after the save, and only once the group is there.
      draft: {
        ...this.saved,
        groups: [...this.ownGroups],
      },
      turns: new Map(),
      taken: this.inbox.length,
      held: [...this.held],
      limits: this.control.limits,
      lost: bookedLosses(this.saved.account, now),
      coming: 0,
      sends: [],
      cancels: [],
      renews: [],
      after: [],
      predicted: [],
      mismatch: null,
      halt: null,
      started: false,
      isMoving: false,
      hasNews: false,
      shown: null,
      list: null,
    }
    this.mendSignals(look)
    this.takeNews(look)
    this.settleOrders(look)
    this.clearLost(look)
    this.takeResults(look)
    look.draft.edge = takeOutRuns(look.draft.edge, this.deletedIds)
    this.decide(look)
    this.followMarkets(look)
    if (this.mayTrade(look)) {
      this.options.meter?.begins()
      this.trade(look)
      this.options.meter?.decided(look.sends.map(({ clientId }) => clientId))
      look.renews = ordersToRenew(look.draft.ledger, now).filter(({ order }) =>
        this.isDue(`renew:${order.clientId}`, now, AGAIN_MS)
      )
    } else {
      this.options.meter?.skipped()
      this.windDown(look)
    }
    this.bringCash(look)
    this.countUnbooked(look)
    this.countIdle(look)
    this.drawPoint(look)
    this.watchSignals(look)
    this.retire(look)
    this.askAround(look)

    const isReleased =
      this.phase === "leaving" &&
      (openOrders(look.draft.ledger).length === 0 || now >= this.leaveBy)
    const { savingMs } = this
    if (!(await this.saving(() => this.commit(look, isReleased)))) return
    this.unsent.push(
      ...look.sends.map((request) => ({ request, since: now, savingMs }))
    )
    for (const action of look.after) action()
    // What gets out of the market does not wait for the log. Everything else does.
    if (!isReleased) this.sendClosing(look)
    const isLogged = await this.saving(() => this.flushSignals(now))
    this.isLogDown = !isLogged
    if (isReleased) {
      this.phase = "gone"
      this.venue?.gateway.stop()
      this.say(
        "info",
        "lease_released",
        "The lease is given up. This shift has ended."
      )
    } else if (isLogged) {
      this.sendOpening(look)
      this.logKeeper.look(this.saved.signals.head, now)
    }
    this.tellPredictions(look)
    if (isReleased) {
      // The last word of this shift. Nothing comes after it that could be late.
      await this.statusWrite?.catch(() => undefined)
      await this.writeStatus(now)
    } else if (this.statusWrite === null) {
      const write = this.writeStatus(now).finally(() => {
        this.statusWrite = null
      })
      this.statusWrite = write
      await this.atMost(write)
    }
    this.saveHistory(now)
  }

  /* The lease */

  private async takeOver(now: number): Promise<void> {
    if (now < this.leaseAt) return
    this.leaseAt = now + this.timing.leaseRetryMs
    const { store, viewer, holder, shiftEndsTs, paperCash } = this.options
    const { ranBefore = () => false } = this.options
    const before = await readBotState(store, viewer)
    let head = NO_SIGNALS
    if (before.saved === null && before.problem === null) {
      // New books, but perhaps not a new signal log: the chain goes on where it ends.
      const check = await checkSignalLog(store, viewer)
      for (const words of check.notes)
        this.say("warn", "signal_log_checked", words)
      if (!check.ok)
        throw new Error(
          `The signal log does not add up, so nothing is added to it. ${check.problem ?? ""}`
        )
      head = check.head
    }
    this.startedTs ??= now
    const me = { holder, startedTs: this.startedTs, endsTs: shiftEndsTs }
    const last = before.saved?.lease ?? null
    const wasEnded = last !== null && ranBefore(last.holder)
    // A process that trades renews its lease several times in one lease time. One that was not renewed for that long has no holder any more, also when its end is hours away because a clock ran ahead.
    const seen = this.leaseSeen
    const isSilent = seen !== null && now - seen.since >= this.timing.leaseMs
    const abandoned = wasEnded ? last : isSilent ? seen : null
    const answer = await takeBotLease(
      store,
      viewer,
      me,
      now,
      this.timing.leaseMs,
      () => freshState(paperCash, head, viewer.side),
      abandoned
    )
    if (answer.kind === "unreadable") throw new UnreadableBooks(answer.problem)
    if (answer.kind === "held") {
      const { holder: other, leaseUntil } = answer.lease
      if (other !== this.leaseHolder)
        this.say(
          "info",
          "lease_waiting",
          "Another process trades. Waiting for its lease."
        )
      this.leaseHolder = other
      const isSame = seen?.holder === other && seen.leaseUntil === leaseUntil
      if (!isSame) this.leaseSeen = { holder: other, leaseUntil, since: now }
      this.peeked = before.saved && booksOf(before.saved).books
      return
    }
    if (abandoned !== null && abandoned.leaseUntil > now)
      this.say(
        "warn",
        "lease_abandoned",
        wasEnded
          ? `The process ${abandoned.holder} ran in this place before and ended without giving its lease back. This process takes over at once.`
          : `The process ${abandoned.holder} has not renewed its lease for ${Math.round(this.timing.leaseMs / 1_000)} seconds, although the lease names a later end. This process takes over.`
      )
    this.leaseSeen = null
    const decided = await this.decisionsBefore()
    // From here on nothing waits, so that nobody sees half of the change.
    // What had no answer when the last process ended may have been sent or not.
    const { books, lost } = booksOf(answer.saved)
    this.saved = { ...books, ledger: recoverLedger(books.ledger) }
    // Not before the wait above: a bot that looks meanwhile would have the desk drop these series.
    this.peeked = null
    this.sent.takeOver(this.saved.ledger, now)
    for (const id of books.groups) this.ownGroups.add(id)
    this.etag = answer.etag
    this.savedText = textOf(books)
    this.savedAt = now
    this.unanswered.clear()
    this.phase = "holding"
    this.session += 1
    this.inbox = []
    this.held = []
    this.unsent = []
    this.decided = decided
    this.forgetHistory()
    this.controlAt = -Infinity
    const waiting = openOrders(this.saved.ledger).length
    const held = openPositions(this.saved.account).length
    this.say(
      "info",
      "lease_taken",
      `Took the lease. Read back ${waiting} open orders and ${held} positions.`
    )
    if (lost > 0)
      this.say(
        "warn",
        "history_incomplete",
        `An older version of the bot left ${lost} orders and trades that name no run it still knew. They are in the signal log and not in the history.`
      )
    this.startVenue(now)
  }

  /** What the process before decided last, so that the page goes on listing it. Nothing else rests on it. */
  private async decisionsBefore(): Promise<BotTurn[]> {
    const { store, viewer } = this.options
    const last = await readBotStatus(store, viewer).catch(() => null)
    return last?.turns ?? this.decided
  }

  /**
   * Opens the place to trade. Before the first start with an exchange the account
   * there is only read: a gateway that starts makes an order group.
   */
  private startVenue(now: number): void {
    const { saved } = this
    if (!saved) return
    let venue: Venue
    try {
      venue = this.options.open(
        saved.mode,
        saved.account,
        now,
        this.ownGroups,
        shardOf(saved),
        saved.subaccount
      )
    } catch (error) {
      const problem = sentence(reasonOf(error))
      if (problem !== this.venueProblem)
        this.say("warn", "venue_failed", problem)
      this.venueProblem = problem
      this.venueRetryAt = now + this.timing.venueRetryMs
      return
    }
    this.venue = venue
    this.venueProblem = null
    this.isAskingPositions = false
    this.missedChecks = 0
    this.positionsCheckedTs = null
    // Also when the key cannot use the account of the books, so that another one can be picked.
    this.askAccounts(venue, now)
    const { gateway } = venue
    const isMine = (): boolean => this.venue === venue
    const tell = (news: News): void => {
      if (isMine()) this.inbox.push(news)
    }
    gateway.onFill((fill) => {
      tell({ kind: "fill", fill })
    })
    gateway.onOrder((order) => {
      tell({ kind: "order", order })
    })
    gateway.onHalt((why) => {
      tell({ kind: "halt", why })
    })
    // What the stream has shown so far, for a gateway that fills on paper.
    venue.hear?.({ type: "markets", markets: [...this.specs.values()] }, now)
    venue.hear?.({ type: "quotes", quotes: [...this.quotes.values()] }, now)
    for (const book of this.books.values())
      venue.hear?.({ type: "book", book }, now)

    if (saved.mode === "paper" || saved.run !== null)
      return this.startGateway(venue, saved)
    this.venueState = "watching"
    // This is the first question for the positions. The next one is due in its turn.
    this.asked.set("positions", now)
    Promise.all([gateway.positions(), gateway.balance()]).then(
      ([positions, cash]) => {
        tell({ kind: "seen", positions, cash })
      },
      (error: unknown) => {
        tell({ kind: "not seen", why: whyNotStarted(error) })
      }
    )
  }

  private startGateway(venue: Venue, saved: Books): void {
    this.venueState = "starting"
    const { gateway } = venue
    const tell = (news: News): void => {
      if (this.venue === venue) this.inbox.push(news)
    }
    const unsettled = openOrders(saved.ledger).map(plain)
    const isPaper = saved.mode === "paper"
    gateway
      .start(unsettled)
      .then(async (answers) => {
        // Right after its start a gateway refuses orders only for a stop that the exchange still shows. Paper has no exchange that could show one.
        const stopped = isPaper ? null : gateway.problem
        // On paper the gateway's books are these books. Elsewhere the exchange has its own.
        const [positions, cash] = isPaper
          ? [null, null]
          : await Promise.all([gateway.positions(), gateway.balance()])
        tell({ kind: "started", venue, answers, positions, cash, stopped })
      })
      .catch((error: unknown) => {
        tell({ kind: "start failed", why: whyNotStarted(error) })
      })
  }

  private dropVenue(now: number, why: string | null): void {
    this.venue?.gateway.stop()
    this.venue = null
    this.cash = new CashWatch()
    // The next place to trade is asked for the cash on the other exchanges at once.
    this.moves = new CashMoves()
    this.fresh = null
    this.venueState = "none"
    this.venueProblem = why
    this.venueRetryAt = why === null ? now : now + this.timing.venueRetryMs
    this.isResuming = false
  }

  /** Somebody else has written the state: this process no longer trades. */
  private lose(now: number): void {
    this.say(
      "warn",
      "lease_lost",
      "Another process has taken the lease. This one stops trading."
    )
    this.dropVenue(now, null)
    this.phase = "waiting"
    this.saved = null
    this.etag = null
    this.inbox = []
    this.held = []
    this.unsent = []
    this.unbooked.clear()
    this.forgetHistory()
    this.leaseAt = now + this.timing.leaseRetryMs
  }

  /** What this process knows about the history and the signal log. The next one to hold the lease finds out for itself. */
  private forgetHistory(): void {
    this.isSavingHistory = false
    this.historyAt = -Infinity
    this.historyRetryAt = -Infinity
    this.savedRow = null
    this.conflict = null
    this.isLogDown = false
    this.logTail.last = null
    this.asideSince = null
  }

  /* The commands */

  private async readControl(now: number): Promise<void> {
    // Without a first answer there is nothing to go by. After that a slow store must not cost a turn.
    const { hasNewCommands } = this.options
    const isQuiet =
      this.reading !== null &&
      hasNewCommands?.(this.reading.control.revision) === false
    const every = isQuiet ? this.timing.quietControlMs : this.timing.controlMs
    if (this.controlRead !== null || now - this.controlAt < every) return
    this.controlAt = now
    const read = this.askControl().finally(() => {
      this.controlRead = null
    })
    if (this.reading === null) return read
    this.controlRead = read
    await this.atMost(read)
  }

  /** Waits for work with the store, but not for long. When it fails later, that is said in the log. */
  private async atMost(work: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let isLate = false
    const wait = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        isLate = true
        resolve()
      }, this.timing.storeWaitMs)
    })
    const told = work.catch((error: unknown) => {
      if (!isLate) throw error
      this.say("error", "look_failed", sentence(reasonOf(error)))
    })
    try {
      await Promise.race([told, wait])
    } finally {
      clearTimeout(timer)
    }
  }

  private async askControl(): Promise<void> {
    const { store, viewer } = this.options
    const reading = await readBotControl(store, viewer)
    const last = this.reading
    let { problem } = reading
    if (problem === "damaged") {
      // A document that this code cannot read as a whole, as one that a newer web app wrote. Its switch still counts: a stop is obeyed, and it sells what is held when it says so.
      const lever = await readBotSwitch(store, viewer).then(
        (said) => ({ said }),
        () => null
      )
      if (lever === null) problem = "unreachable"
      else if (lever.said?.enabled === false) {
        const { control } = last ?? reading
        const flattenOnStop = lever.said.flattenOnStop ?? control.flattenOnStop
        this.reading = {
          control: { ...control, enabled: false, flattenOnStop },
          problem,
        }
        return
      }
      // Without a last word, a document whose switch cannot be read either reads as off, as a missing one does.
      else if (!last && lever.said === null) problem = null
    }
    // A store that does not answer says nothing about what the owner wants, and neither does a document that cannot be read. The last word stands.
    if (problem === "unreachable" || problem === "damaged") {
      if (!last) {
        // There is no last word yet. Nothing is decided until there is one.
        this.controlAt = -Infinity
        throw new Error(
          problem === "damaged"
            ? UNREAD_COMMANDS
            : "The commands cannot be read right now."
        )
      }
      this.reading = { ...last, problem }
      return
    }
    this.reading = reading
  }

  private get control(): BotControl {
    if (!this.reading) throw new Error("The commands were not read yet.")
    return this.reading.control
  }

  /** What this code calls a rule, in the way of the frozen name. */
  private checksumOf(
    rule: SavedRun["rule"],
    frozen: string,
    sizes: SizeChoices
  ): string {
    const key = `${frozen.slice(0, 3)}${sizeStep(sizes)} ${JSON.stringify(rule)}`
    const known = this.checksums.get(key)
    if (known !== undefined) return known
    const checksum = (this.options.checksumLike ?? checksumLike)(
      frozen,
      rule,
      ruleSizer(sizes)
    )
    this.checksums.set(key, checksum)
    return checksum
  }

  /** The names that a run freezes a rule under at its start. An older bot reads past `tenths`. */
  private namesOf(rule: SavedRun["rule"], sizes: SizeChoices) {
    return {
      checksum: this.checksumOf(rule, "r1-", sizes),
      behaviour: this.checksumOf(rule, "r2-", sizes),
      ...(needsTenths(rule) && {
        tenths: this.checksumOf(rule, "r3-", sizes),
      }),
    }
  }

  /** Why this code is not the code that the run started with. Null when it decides the same. */
  private codeChange(run: TradedRun): string | null {
    // A run of several strategies froze each of them.
    for (const { rule, checksum, behaviour, tenths } of run.legs ?? [run])
      for (const frozen of [checksum, behaviour, tenths]) {
        if (frozen === undefined) continue
        // The size in the rule is part of the name, so it is read the way this run reads it.
        const mine = this.checksumOf(rule, frozen, sizesOf(run))
        if (mine !== frozen)
          return `The bot's code has changed: this run froze its rule as ${frozen}, and this code would trade it as ${mine}. What the run holds is still managed, and nothing new is opened. Stop the bot and start it again to trade with the new code.`
      }
    return null
  }

  /* News from the gateway */

  private takeNews(look: Look): void {
    const { draft, now } = look
    for (const news of this.inbox.slice(0, look.taken))
      switch (news.kind) {
        case "fill":
          this.book(look, news.fill)
          break
        case "order":
          look.held.push({ order: news.order, since: now })
          break
        case "halt":
          look.halt = news.why
          break
        case "seen":
          // After a start in the meantime the gateway's own answer counts, which is newer.
          if (this.venueState !== "watching") break
          look.shown = { positions: news.positions, cash: news.cash }
          this.checkedPositions(now)
          break
        case "started":
          // A place to trade that is gone by now says nothing about the one in its place.
          if (news.venue !== this.venue) break
          this.venueState = "ready"
          this.fresh = { venue: news.venue }
          // A stop at the exchange that the books know nothing of, as after a process that ended right when its run began. The run ends over it like over any stop by the gateway, and the next run lifts it.
          if (news.stopped !== null && draft.run?.endedTs === null)
            look.halt ??= news.stopped
          for (const answer of news.answers) this.adopt(look, answer)
          look.shown = { positions: news.positions, cash: news.cash }
          if (news.positions !== null) {
            this.checkedPositions(now)
            look.list = {
              positions: news.positions,
              since: Infinity,
              from: news,
            }
          }
          this.toldProblem = null
          this.say(
            "info",
            "venue_ready",
            `Trading on ${MODE_WORDS[draft.mode]} is ready.`
          )
          break
        case "not seen":
        case "start failed":
          // A start in the meantime finds out for itself.
          if (news.kind === "not seen" && this.venueState !== "watching") break
          this.dropVenue(now, news.why)
          // It is tried again and again. Said each time, it would push everything else out of the live log.
          if (news.why !== this.toldProblem)
            this.say(
              "warn",
              "venue_failed",
              `The bot cannot trade on ${MODE_WORDS[draft.mode]} right now. ${news.why}`
            )
          this.toldProblem = news.why
          break
        case "positions missed":
          if (news.ask === this.positionAsk && this.isAskingPositions) {
            this.isAskingPositions = false
            this.cash.miss()
            this.missedPositions(news.why)
          }
          break
        case "positions": {
          this.checkedPositions(now)
          const { positions, askedAt } = news
          if (this.venueState === "ready")
            look.list = { positions, since: askedAt, from: news }
          const { bookedAt } = this
          const tickers = this.comparable(look, news.positions, news.askedAt)
          const problem = positionMismatch(
            draft.account,
            news.positions,
            tickers
          )
          const apart = this.seenTwice(look, news.positions, tickers, askedAt)
          if (apart.length > 0) {
            // Books that are the bot's own, on paper, can only differ by a fault. An account at an exchange has an owner who trades there too.
            if (draft.mode === "paper")
              look.mismatch ??= positionMismatch(
                draft.account,
                apart,
                apart.map(({ ticker }) => ticker)
              )
            else {
              for (const theirs of apart) this.takeByHand(look, theirs)
              look.after.push(() => {
                for (const { ticker } of apart) this.differed.delete(ticker)
              })
            }
          }
          if (problem === null) this.unmatched = null
          if (problem !== null) {
            const { positionsMs, recheckMs } = this.timing
            this.asked.set("positions", now - positionsMs + recheckMs)
          }
          // After a trade by hand that this answer showed: its cash has paid for that trade already.
          this.takeCash(look, news.cash, askedAt, positions, bookedAt)
          break
        }
        case "saved history": {
          const runs = new Set(news.runs)
          const orders = new Set(news.orders)
          const fills = new Set(news.fills)
          const points = new Set(news.points)
          // Only what was in the save is taken off. A row that changed in the meantime is another one.
          draft.unsaved = {
            orders: draft.unsaved.orders.filter(
              (order) => !orders.has(JSON.stringify(order))
            ),
            fills: draft.unsaved.fills.filter(({ id }) => !fills.has(id)),
          }
          draft.equity = draft.equity.filter((one) => !points.has(pointId(one)))
          draft.pastRuns = draft.pastRuns.map((past) =>
            // By its content: the run may have ended while the save was on its way.
            runs.has(wordsOf(past.row)) ? { ...past, isSaved: true } : past
          )
          draft.pastRuns = usefulRuns(draft)
          look.after.push(() => {
            this.isSavingHistory = false
          })
          break
        }
      }
  }

  private checkedPositions(now: number): void {
    if (this.missedChecks >= MOST_MISSED_CHECKS)
      this.say(
        "info",
        "positions_checked",
        "The positions are compared with the exchange's again."
      )
    this.isAskingPositions = false
    this.missedChecks = 0
    this.positionsCheckedTs = now
  }

  private missedPositions(why: string): void {
    this.missedChecks += 1
    if (this.missedChecks === MOST_MISSED_CHECKS)
      this.say(
        "error",
        "positions_unchecked",
        `${this.positionsProblem ?? ""} ${why}`.trim()
      )
  }

  /** Why nothing new may be opened while nobody can say whether the books are right. */
  private get positionsProblem(): string | null {
    return this.missedChecks < MOST_MISSED_CHECKS
      ? null
      : "The bot could not compare its positions with the exchange's several times in a row. It opens nothing until it can."
  }

  /**
   * The cash is the exchange's cash. Money is paid in and taken out at any time,
   * and a person trades by hand on the same account, so the books take the
   * exchange's number whenever it is newer than everything they booked: with or
   * without a position.
   *
   * Three moments have to pass first, because then the two numbers are not about
   * the same trades. Something was booked after the question. An order of the bot
   * is on its way, so what it trades may be in one of them alone. Or the two hold
   * something else on a market: a result that one of them has paid out and the
   * other not, a trade by hand that the books have not taken yet, or a fill that
   * is still to be reported. That last wait ends by itself after a while. An
   * order that waits in the book is no reason to wait: it moves no cash before it
   * trades. Two balances always count, because the books' number is known to be
   * wrong: the first after a refusal for lack of money, and the first of an account
   * or exchange that the books have just gone to (`Books.awaitsCash`). That one
   * comes with the answer that opens the place, so nothing is bought there before.
   *
   * @param bookedAt When something was last booked that this answer did not show itself.
   */
  private takeCash(
    look: Look,
    cash: Micros | null,
    askedAt: number,
    theirs: readonly Position[],
    bookedAt = this.bookedAt
  ): void {
    const { draft, held, now } = look
    if (draft.mode === "paper") return
    if (cash === null) {
      this.cash.miss()
      return
    }
    const wasShort = this.cash.hear(cash, askedAt, now)
    const isFirst = draft.awaitsCash === true
    delete draft.awaitsCash
    if (bookedAt > askedAt && !isFirst) return
    const isApart = this.holdsApart(look, theirs)
    // The exchange tells its cash to a hundredth of a cent, and the books count finer. Books that say the same are left alone.
    const { cash: mine } = draft.account
    if (
      cash === mine ||
      cash === mine - (((mine % CASH_STEP) + CASH_STEP) % CASH_STEP)
    )
      return
    const isBusy =
      held.length > 0 ||
      openOrders(draft.ledger).some(({ status }) => status !== "resting")
    if (!isFirst && !wasShort && (isBusy || isApart)) return
    this.moveCash(look, cash)
    look.hasNews = true
  }

  /** Books that the account holds this much cash now. A loss that was booked before keeps its share of the money. */
  private moveCash({ draft, now }: Look, cash: Micros): void {
    const before = draft.account
    draft.account = withCash(before, cash)
    draft.lossBase = followMoney(draft.lossBase, before, draft.account, now)
  }

  /** Whether the books and the exchange hold something else on a market that the bot follows, and have not done so for long. */
  private holdsApart(
    { draft, now }: Look,
    theirs: readonly Position[]
  ): boolean {
    const mine = new Map(
      openPositions(draft.account).map(({ ticker, qty }) => [ticker, qty])
    )
    const held = new Map(theirs.map(({ ticker, qty }) => [ticker, qty]))
    const followed = [...held.keys()].filter(
      (ticker) => draft.markets[ticker] !== undefined || this.specs.has(ticker)
    )
    const isApart = [...new Set([...mine.keys(), ...followed])].some(
      (ticker) => (mine.get(ticker) ?? 0) !== (held.get(ticker) ?? 0)
    )
    if (!isApart) this.apartSince = null
    else this.apartSince ??= now
    return this.apartSince !== null && now - this.apartSince < PAYOUT_MS
  }

  /**
   * The books take what the account holds on a market that the bot follows,
   * after a person traded there by hand. The run goes on. What the run's own
   * orders bought stays the run's, at the prices they paid, and is judged by the
   * result: the trade by hand changes what the account holds and its cash, and
   * nothing of the strategy's record. Contracts that an order of the bot bought
   * and no fill told of are the run's too.
   */
  private takeByHand(look: Look, theirs: Position): void {
    const { draft, now } = look
    const { ticker } = theirs
    const spec = draft.markets[ticker] ?? this.specs.get(ticker)
    if (!spec) return
    const mine = draft.account.positions[ticker]?.qty ?? 0
    const difference = theirs.qty - mine
    const own = unbookedPart(
      draft,
      ticker,
      difference,
      new Set(this.control.clearedOrders)
    )
    draft.account = withPosition(draft.account, theirs)
    draft.markets = { ...draft.markets, [ticker]: spec }
    if (own !== null && draft.run) {
      draft.shares = withUnbooked(draft.shares, draft.run.id, ticker, own)
      // Nobody knows what these contracts were expected to make, so the market is not measured.
      draft.edge = leaveOut(draft.edge, ticker)
      // Nobody noted which strategy they are of. They count to the run as a whole.
      draft.parts = without(draft.parts, new Set([ticker]))
    }
    draft.byHand = {
      ...draft.byHand,
      [ticker]: theirs.qty - heldByBot(draft.shares, ticker).qty,
    }
    this.lastFillAt.set(ticker, now)
    this.bookedAt = now
    this.cash.want(now)
    look.hasNews = true
    const why =
      own === null
        ? "someone traded there by hand"
        : own.qty === difference
          ? "an order of the bot traded more than the books knew"
          : "an order of the bot traded more than the books knew, and someone traded there by hand"
    const words = `On ${ticker} the account holds ${contractsText(theirs.qty)} contracts and the bot's books held ${contractsText(mine)}: ${why}. The books now hold what the account holds, and the bot goes on.`
    this.trace(look, "order", ticker, words)
    look.after.push(() => {
      this.say("info", "hand_trade", words)
    })
  }

  /**
   * The exchange's word on the markets where this list and an earlier one hold the
   * same other count than the books. One list can trail on any market, so each
   * market is judged by itself, and the two lists are asked for `recheckMs` apart
   * at least. A trade that was booked between them starts the count again.
   */
  private seenTwice(
    { draft }: Look,
    positions: readonly Position[],
    tickers: readonly string[],
    askedAt: number
  ): Position[] {
    const apart = differences(draft.account, positions, tickers)
    const still = new Set(apart.map(({ ticker }) => ticker))
    for (const ticker of tickers)
      if (!still.has(ticker)) this.differed.delete(ticker)
    return apart.filter(({ ticker, qty }) => {
      const seen = this.differed.get(ticker)
      // A look whose save failed is done again with the same list: no time has passed since it was noted.
      if (
        seen?.qty === qty &&
        (this.lastFillAt.get(ticker) ?? 0) <= seen.askedAt
      )
        return askedAt - seen.askedAt >= this.timing.recheckMs
      this.differed.set(ticker, { qty, askedAt })
      return false
    })
  }

  /** The markets on which the books and the exchange can be compared right now: open, and with nothing on its way. */
  private comparable(
    { draft, now }: Look,
    theirs: readonly Position[],
    since: number
  ): string[] {
    const busy = new Set(openOrders(draft.ledger).map(({ ticker }) => ticker))
    const known = new Map<string, MarketSpec>([
      ...this.specs,
      ...Object.entries(draft.markets),
    ])
    const tickers = new Set([
      ...Object.keys(draft.markets),
      ...theirs.map(({ ticker }) => ticker),
    ])
    return [...tickers].filter((ticker) => {
      const spec = known.get(ticker)
      // A market that this bot does not follow is not its business. One that has closed is paid out at a moment of the exchange's choosing.
      if (!spec || spec.closeTs <= now) return false
      return !busy.has(ticker) && (this.lastFillAt.get(ticker) ?? 0) <= since
    })
  }

  /** Books a fill that the account has not seen yet, in the account and the ledger at once. */
  private book(look: Look, fill: Fill): void {
    const { draft, now } = look
    const { ticker, clientId } = fill
    const spec = draft.markets[ticker]
    if (!spec) {
      const words = `A trade on ${ticker} was reported. The bot has no order on that market.`
      // On paper only the bot trades, so this is a fault. At an exchange the cash and the positions are read from the account itself.
      if (draft.mode === "paper") look.mismatch ??= words
      else {
        this.cash.want(now)
        this.trace(look, "order", ticker, words, "warn")
      }
      return
    }
    const before = draft.account
    const account = recordFill(before, fill)
    if (account === before) return
    draft.account = account
    const runId = this.runOf(draft, clientId)
    if (runId === null) this.credit(look, before, fill.ts, [])
    else {
      const result = before.results[ticker]
      // In a run of several strategies each one is measured by itself.
      const set = this.setOf(draft, runId)
      const leg = set === null ? null : legOfOrder(set, fill)
      const buyer = orderPrefix(runId, leg)
      const held = boughtOn(draft, ticker)
      const booked =
        set === null
          ? partSale(
              draft.parts,
              {
                id: runId,
                every: this.everyOf(draft, runId),
                sells: sellsAtLine(draft.ledger[clientId]),
              },
              fill,
              {
                byBot: heldByBot(draft.shares, ticker),
                byRun: draft.shares[ticker]?.[runId] ?? flatPosition(ticker),
              },
              result
            )
          : partFill(draft.parts, set, fill, result)
      draft.parts = booked.parts
      this.creditLegs(look, booked.gains)
      const { shares, gain } = shareFill(draft.shares, runId, fill, result)
      const change = ownChange(draft.shares, shares, ticker)
      draft.shares = shares
      // A fill after the result is not measured: the market has been counted.
      if (result === undefined)
        draft.edge = noteRounding(
          noteBought(
            draft.edge,
            { ticker, runId: buyer, clientId, qty: fill.qty },
            held[buyer] !== undefined
          ),
          fill,
          this.feesOf(draft)(ticker) ?? spec.fees,
          held,
          boughtOn(draft, ticker)
        )
      // After the result the shares keep nothing of the trade, and the run's gain says all of it.
      const left = result === undefined ? change.after : undefined
      this.credit(look, before, fill.ts, [gain], change, left)
    }
    draft.ledger = noteFill(draft.ledger, fill)
    draft.fills = {
      ...draft.fills,
      [ticker]: [...(draft.fills[ticker] ?? []), fill.id],
    }
    const tally = draft.booked[clientId] ?? { value: 0, fees: 0 }
    draft.booked = {
      ...draft.booked,
      [clientId]: {
        value: tally.value + fill.price * fill.qty,
        fees: tally.fees + fill.fee,
      },
    }
    this.lastFillAt.set(ticker, now)
    this.bookedAt = now
    this.cash.want(now)
    look.hasNews = true
    const filled = draft.ledger[clientId]
    const isSale = filled !== undefined && isSaleOrder(filled)
    this.trace(
      look,
      "order",
      ticker,
      fillWords(spec, fill, isSale),
      "info",
      runId
    )
    // The order may be over and no longer followed. Its fill still gets a line.
    const signal = draft.signalOf[clientId]
    if (signal !== undefined)
      this.line(look, {
        kind: "fill",
        ts: now,
        signal,
        clientId,
        price: fill.price,
        qty: fill.qty,
        fee: fill.fee,
        maker: fill.maker,
        fillTs: fill.ts,
      })
    if (this.options.saveHistory && runId !== null)
      draft.unsaved = {
        ...draft.unsaved,
        fills: this.newest(look, [...draft.unsaved.fills, { ...fill, runId }]),
      }
    const order = draft.ledger[clientId]?.order
    if (order) this.remember(look, order)
  }

  /**
   * Shares out what the account has just booked. A run that has ended gets its part
   * in its row. For the run on duty it is noted how much of it is not its own.
   *
   * @param ts When the trade or the result was.
   * @param booked What the bot's orders hold there with this trade or result, what it made still in it: `ownOfBooked`. Left out for a fill after the result.
   */
  private credit(
    look: Look,
    before: Account,
    ts: number,
    gains: readonly RunGain[],
    change?: OwnChange,
    booked?: Position
  ): void {
    const { draft, now } = look
    // What the account booked and no order of the bot made came from a trade by hand. It is no profit and no loss of the strategy, so no limit counts it.
    if (draft.mode !== "paper") {
      const made = totalPnl(draft.account) - totalPnl(before)
      const books = { before, after: draft.account }
      const own =
        change && booked
          ? (ownOfBooked(books, draft.byHand, change, booked) ?? made)
          : gains.reduce((sum, { pnl }) => sum + pnl, 0)
      if (made !== own)
        draft.account = withoutHandProfit(draft.account, before, own, ts)
    }
    const { run, account } = draft
    draft.lossBase = followMoney(draft.lossBase, before, account, now, change)
    if (run && !isPast(draft, run)) {
      const own = gains.find(({ runId }) => runId === run.id)
      const pnl = totalPnl(account) - totalPnl(before) - (own?.pnl ?? 0)
      const fees = account.fees - before.fees - (own?.fees ?? 0)
      const { elsewhere = { pnl: 0, fees: 0 } } = run
      if (pnl !== 0 || fees !== 0)
        draft.run = {
          ...run,
          elsewhere: { pnl: elsewhere.pnl + pnl, fees: elsewhere.fees + fees },
        }
    }
    for (const { runId, pnl, fees } of gains) {
      const past = draft.pastRuns.find(({ row }) => row.id === runId)
      if (!past || (pnl === 0 && fees === 0)) continue
      const row: RunRow = {
        ...past.row,
        updatedTs: now,
        pnl: past.row.pnl + pnl,
        fees: past.row.fees + fees,
      }
      draft.pastRuns = draft.pastRuns.map((one) =>
        one === past ? { ...one, row, isSaved: false } : one
      )
      this.addPoint(look, { runId, ts: now, pnl: row.pnl })
    }
  }

  /** A run of these books that trades several strategies. Null for a run of one rule, and for one that the books no longer know. */
  private setOf({ run, pastRuns }: Books, runId: string): LegRun | null {
    if (run?.id === runId) return run.legs ? run : null
    const plan: unknown = pastRuns.find(({ row }) => row.id === runId)?.row.plan
    return isSetPlan(plan) ? { id: runId, legs: plan.legs } : null
  }

  /** The seconds between two purchases of a run of one rule. Undefined when the rule also sells. A damaged document may have left its plan in any shape. */
  private everyOf({ run, pastRuns }: Books, runId: string): Rule["every"] {
    if (run?.id === runId) return run.rule.every
    const plan: { kind?: unknown; rule?: Pick<Rule, "every"> } | undefined =
      pastRuns.find(({ row }) => row.id === runId)?.row.plan
    return plan?.rule?.every
  }

  /**
   * Adds to what each strategy has made, in the run whose orders bought what the
   * gain is of: a sale after a stop also sells what the runs before bought. A run
   * whose row is put aside keeps it with the row.
   */
  private creditLegs({ draft }: Look, gains: readonly LegGain[]): void {
    for (const { leg, runId, ...gain } of gains) {
      if (gain.pnl === 0 && gain.fees === 0) continue
      const { run } = draft
      if (run?.id === runId && !isPast(draft, run))
        draft.run = { ...run, gains: withGain(run.gains, leg, gain) }
      else
        draft.pastRuns = draft.pastRuns.map((one) =>
          one.row.id === runId
            ? { ...one, gains: withGain(one.gains, leg, gain) }
            : one
        )
    }
  }

  /** Takes in what the gateway found out about an order that an earlier process left open. Its fills are in the totals only. */
  private adopt(look: Look, order: Order): void {
    if (!this.bookRest(look, order)) {
      if (!this.isMending(look.draft)) {
        look.mismatch ??= `The exchange's totals for an order on ${order.ticker} do not fit the trades in the bot's books.`
        return
      }
      this.trustTotals(look, order)
    }
    look.held.push({ order, since: look.now })
  }

  /** Books the trades that the totals of an order name and the books lack. False when the totals do not allow that. */
  private bookRest(look: Look, order: Order): boolean {
    const { draft } = look
    const booked = draft.ledger[order.clientId]?.booked ?? 0
    const tally = draft.booked[order.clientId] ?? { value: 0, fees: 0 }
    const fills = remainderFills(order, booked, tally)
    if (fills === null) return false
    for (const fill of fills) this.book(look, fill)
    return true
  }

  /**
   * Takes the exchange's word for what an order traded, although the books cannot
   * make its trades out. Only while the bot puts its books right: the contracts are
   * in what the exchange holds, and that is compared with the books before anything
   * else happens.
   */
  private trustTotals({ draft }: Look, order: Order): void {
    const tracked = draft.ledger[order.clientId]
    if (!tracked || tracked.booked >= order.filledQty) return
    draft.ledger = {
      ...draft.ledger,
      [order.clientId]: { ...tracked, booked: order.filledQty },
    }
  }

  /** True while the bot puts its books right after a run that ended over something it could not know, with a place to trade that has read everything again. */
  private isMending({ run }: Books): boolean {
    return run?.comeback !== undefined && this.freshRead !== null
  }

  /** The proof that the place to trade in use has read the exchange since the last run ended. Null while it has not: before its start got through, and after a run ended there. */
  private get freshRead(): FreshRead | null {
    const { fresh } = this
    const isInUse = fresh?.venue === this.venue && this.venueState === "ready"
    return isInUse ? fresh : null
  }

  /** Notes the last word on an order for the history. */
  private remember(look: Look, order: Order): void {
    if (!this.options.saveHistory) return
    const { unsaved } = look.draft
    const runId = this.runOf(look.draft, order.clientId)
    if (runId === null) return
    look.draft.unsaved = {
      ...unsaved,
      orders: this.newest(look, [
        ...unsaved.orders.filter(({ clientId }) => clientId !== order.clientId),
        { ...plain(order), runId },
      ]),
    }
  }

  /** The rows that may wait for the history. When there are too many the oldest go, and that is said. */
  private newest<T>(look: Look, rows: T[]): T[] {
    if (rows.length <= MOST_UNSAVED) return rows
    if (this.isDue("rows dropped", look.now, HOUR_MS))
      look.after.push(() => {
        this.say(
          "error",
          "history_incomplete",
          `More than ${MOST_UNSAVED} rows wait for the history. The oldest are left out of it. Orders and trades are still in the signal log.`
        )
      })
    return rows.slice(-MOST_UNSAVED)
  }

  /** The run that sent an order. Null for one that this bot did not send. */
  private runOf({ run, pastRuns }: Books, clientId: string): string | null {
    const past = pastRuns.map(({ row }) => row.id)
    return runIdOf(clientId, run ? [run.id, ...past] : past)
  }

  private note(look: Look, seen: Order): void {
    const { draft, now } = look
    const before = draft.ledger[seen.clientId]?.order
    draft.ledger = noteOrder(draft.ledger, seen)
    const after = draft.ledger[seen.clientId]?.order
    if (!after || JSON.stringify(before) === JSON.stringify(after)) return
    this.remember(look, after)
    if (!isOver(after) || (before && isOver(before))) return
    this.countEnd(look, after)
    const moments = this.options.orderClock?.momentsOf(after.clientId) ?? null
    const waited = this.waited.get(after.clientId) ?? null
    if (moments !== null || waited !== null)
      draft.speed = countSpeed(draft.speed, now, {
        ...(moments && timesTaken(moments)),
        waited,
      })
    look.after.push(() => this.waited.delete(after.clientId))
    if (after.status === "rejected" && isShortOfCash(after.error))
      this.ranShort(look, after)
    // A whole number of contracts is refused for something else, and sent again it would be refused again.
    if (
      after.status === "rejected" &&
      isWrongSize(after.error) &&
      after.qty % CONTRACT !== 0
    )
      this.takesWhole(look, after)
    look.after.push(() => this.tries.delete(after.clientId))
    if (after.filledQty < after.qty)
      this.trace(
        look,
        "order",
        after.ticker,
        `Order over: ${after.status}, ${contractsText(after.filledQty)} of ${contractsText(after.qty)} filled.${after.error === null ? "" : ` ${sentence(after.error)}`}`,
        after.status === "rejected" ? "warn" : "info",
        this.runOf(draft, after.clientId)
      )
    const { watching } = draft.signals
    const watched = watching.find((one) => one.clientId === after.clientId)
    if (!watched || watched.isOver) return
    const times = lineTimes(moments)
    this.line(look, {
      kind: "order",
      ts: now,
      signal: watched.seq,
      clientId: after.clientId,
      status: after.status,
      filledQty: after.filledQty,
      error: after.error,
      ...(times && { times }),
    })
    draft.signals = {
      ...draft.signals,
      watching: draft.signals.watching
        .map((one) => (one === watched ? { ...one, isOver: true } : one))
        .filter(isWatched),
    }
  }

  /**
   * The exchange refused an order because the cash did not pay for it: money was
   * taken out, or a person bought something, since the books last heard. That is
   * no fault and ends nothing. The balance is asked for at once, and the rule
   * gets its turn back, so that it buys what the cash covers while the turn is
   * still open.
   */
  private ranShort(look: Look, order: Order): void {
    const { draft, now } = look
    const fees = draft.markets[order.ticker]?.fees ?? STANDARD_FEES
    this.cash.refuse(now, stakeOf(order, fees))
    if (this.venue?.gateway.cashMover) this.moves.ranShort()
    this.giveTurnBack(look, order)
    this.trace(
      look,
      "order",
      order.ticker,
      "The exchange refused the order for lack of money. The bot reads the balance and sizes the order again.",
      "warn",
      this.runOf(draft, order.clientId)
    )
  }

  /**
   * The exchange refused an order for its part of a contract: this market takes
   * whole ones only. Nothing in the market itself says so. From now on every order
   * there is rounded down to whole contracts, and the rule gets its turn back, so
   * that it buys them while the turn is still open. It is not saved: after a
   * restart one more order is refused.
   */
  private takesWhole(look: Look, order: Order): void {
    const { ticker } = order
    this.wholeOnly.add(ticker)
    this.giveTurnBack(look, order)
    this.trace(
      look,
      "order",
      ticker,
      "This market takes whole contracts only. The bot rounds the order down to them, and every other one there.",
      "info",
      this.runOf(look.draft, order.clientId)
    )
  }

  /** The rule stands where it stood before this order, which bought nothing. A turn that is still open buys again. */
  private giveTurnBack(look: Look, { clientId }: Order): void {
    const { draft } = look
    const tried = this.tries.get(clientId)
    const state = tried === undefined ? undefined : draft.rules[tried.memory]
    if (tried === undefined || state === undefined) return
    const { memory, before, turn } = tried
    const { entries, pausedUntil, attempt } = before
    draft.rules = {
      ...draft.rules,
      [memory]: { ...state, entries, pausedUntil, attempt },
    }
    // Not after the save: the rule may buy again in this very look. A look that is done again writes the same.
    this.againAt.set(memory, turn)
  }

  /** The smallest order on a market, and what a larger one is made smaller by: as the run began, and one contract where the market takes no parts. */
  private stepOn(run: TradedRun | null, ticker: string): Qty {
    return this.wholeOnly.has(ticker) ? CONTRACT : sizeStep(sizesOf(run))
  }

  /** Adds to the counts, for one market. In a run of several strategies `leg` names the one that the count is about. */
  private count(
    { draft, now }: Look,
    spec: Pick<MarketSpec, "openTs" | "closeTs">,
    leg: string | null,
    ...keys: CountKey[]
  ): void {
    const counts = draft.counts ?? noCounts(now)
    draft.counts = countLeg(counts, now, spec, leg, ...keys)
  }

  /** Counts what a turn came to, and keeps that for the case that the look cannot be saved. */
  private countTurn(
    look: Look,
    memory: string,
    { id, rule }: TradedLeg,
    at: Purchase["at"],
    told: ToldTurn | null,
    outcome: TurnOutcome | null
  ): void {
    if (told === null || outcome === null) return
    const { turn } = told.reading
    this.count(look, at, id, outcome)
    look.turns.set(`${memory} ${turn}`, {
      ...{ at, leg: id, rule, turn, order: null, outcome },
    })
  }

  /** What an order of the last run is counted under. Null for one that only sells: it is no buy, so nobody counts it. */
  private purchaseOf(
    draft: Books,
    order: Pick<Order, "clientId" | "ticker" | "reduceOnly" | "reason">
  ): Purchase | null {
    const { clientId, ticker } = order
    const spec = draft.markets[ticker]
    const tracked = draft.ledger[clientId]
    if (!spec || isSaleOrder(tracked ?? { order })) return null
    const runId = this.runOf(draft, clientId)
    const { run } = draft
    if (runId === null || !run || runId !== run.id) return null
    const leg = legOfOrder(run, order)
    const { rule } = this.legsOf(run).find(({ id }) => id === leg) ?? run
    return { leg, rule, spec, at: tradingWindow(rule, spec) }
  }

  /** Counts how an order of the last run ended. */
  private countEnd(look: Look, order: Order): void {
    const { draft } = look
    const { clientId, filledQty, expiresTs } = order
    const { run } = draft
    const purchase = this.purchaseOf(draft, order)
    if (purchase === null || !run) return
    const { leg, rule, spec, at } = purchase
    if (filledQty > 0) {
      const isSameMarket = (other: string): boolean => {
        const one = draft.markets[other]
        return one ? marketKey(rule, one) === marketKey(rule, spec) : false
      }
      const isFirst = !Object.values(draft.ledger).some(
        ({ order: other, isSale }) =>
          isSameMarket(other.ticker) &&
          other.clientId !== clientId &&
          other.filledQty > 0 &&
          !isSaleOrder({ order: other, isSale }) &&
          isOver(other) &&
          this.runOf(draft, other.clientId) === run.id &&
          legOfOrder(run, other) === leg
      )
      const filled = filledQty < order.qty ? "partly" : "filled"
      this.count(
        look,
        at,
        leg,
        filled,
        ...(isFirst ? ["markets" as const] : [])
      )
      return
    }
    const isUnsaved = this.neverSent.get(clientId)
    if (isUnsaved !== undefined) {
      look.after.push(() => this.neverSent.delete(clientId))
      this.count(look, at, leg, "not_sent")
      if (isUnsaved) this.countLostToSaves(look, at, leg, order)
    } else if (order.status !== "rejected")
      this.count(look, at, leg, "unfilled")
    else {
      const isLate = expiresTs !== null && order.updatedTs >= expiresTs
      this.count(look, at, leg, isLate ? "too_late" : "rejected")
      // A look that took long to decide, or a thread that stood still before the save, is not the fault of the saves.
      const waited = this.waited.get(clientId) ?? 0
      if (isLate && waited > (expiresTs - order.createdTs) / 2)
        this.countLostToSaves(look, at, leg, order)
    }
  }

  /** Runs a save that the orders of a look wait for, and adds up how long it takes. */
  private async saving<T>(save: () => Promise<T>): Promise<T> {
    const { orderClock } = this.options
    if (!orderClock) return save()
    const since = orderClock.now()
    try {
      return await save()
    } finally {
      // The clock can be set back in between.
      this.savingMs += Math.max(0, orderClock.now() - since)
    }
  }

  /** The books of this look are not saved, so nothing of it may leave and none of its counts is kept. */
  private keepUnbooked({ draft, sends, turns, now }: Look): void {
    const runId = draft.run?.id
    if (runId === undefined) return
    for (const [key, turn] of turns) this.unbooked.set(key, { ...turn, runId })
    for (const request of sends) {
      const { clientId, ticker, expiresTs } = request
      const purchase = this.purchaseOf(draft, request)
      if (purchase === null) continue
      const { at, leg, rule } = purchase
      const turn = this.tries.get(clientId)?.turn ?? null
      const until = expiresTs ?? now + this.timing.answerMs
      // The next look takes the same number again, also for another turn.
      this.unbooked.set(`${clientId} ${turn}`, {
        ...{ at, leg, rule, runId, turn, outcome: null },
        order: { ticker, until },
      })
    }
  }

  /**
   * Counts what was lost because the books could not be saved until its time was over. A turn
   * that passes while a look still waits for its save is none of these: nobody knows whether
   * it would have bought, so it is `not_seen`.
   */
  private countUnbooked(look: Look): void {
    const { draft, now } = look
    for (const [key, lost] of this.unbooked) {
      const { runId, rule, turn, order, outcome, at, leg } = lost
      const isInTime =
        turn === null
          ? order !== null && now < order.until
          : isTurnOpen(rule, now - turn)
      const isAgain = look.turns.has(key)
      // The rule may not have answered again yet.
      if (order === null && isInTime && !isAgain) continue
      // Until this look is saved, nothing of it has happened.
      look.after.push(() => this.unbooked.delete(key))
      // In time the rule decides again, and that answer counts.
      if (isInTime || isAgain || runId !== draft.run?.id) continue
      if (outcome !== null) this.count(look, at, leg, outcome)
      if (order === null) continue
      this.count(look, at, leg, "ordered", "not_sent")
      this.countLostToSaves(look, at, leg, order)
    }
  }

  /** The bot looks healthy meanwhile. So it says what the saves cost: in the count, and once an hour in the log. */
  private countLostToSaves(
    look: Look,
    at: Pick<MarketSpec, "openTs" | "closeTs">,
    leg: string | null,
    { ticker }: Pick<Order, "ticker">
  ): void {
    this.count(look, at, leg, "lost_to_saves")
    look.after.push(() => {
      if (this.isDue("lost to saves", look.now, HOUR_MS))
        this.say(
          "warn",
          "order_lost_to_saves",
          `An order on ${ticker} bought nothing, because it was not saved in time. The Bot page counts such orders under "How fast it is".`
        )
    })
  }

  /** Counts the turns that went by while the bot was not trading: off, starting, or only closing what it holds. */
  private countIdle(look: Look): void {
    const { draft, now } = look
    const { run } = draft
    const inTurns = (run ? this.tradedMarkets(run, now) : []).filter(
      ({ leg }) => leg.rule.every !== undefined
    )
    if (inTurns.length === 0) return
    const isTrading = this.mayTrade(look) && this.closingOnly === null
    for (const { leg, spec } of inTurns) {
      const { rule } = leg
      if (rule.every === undefined) continue
      const { closeTs } = spec
      const name = marketKey(rule, spec)
      const turns = this.tracer(leg.id)
      const key = ruleKey(leg.id, name)
      const waiting = this.idle.get(key)
      if (waiting !== undefined && turns.knows(name, waiting))
        this.idle.delete(key)
      else if (waiting !== undefined && now - waiting > TURN_MS) {
        this.count(look, tradingWindow(rule, spec), leg.id, "off")
        look.after.push(() => this.idle.delete(key))
      }
      if (isTrading || now >= closeTs || spec.status !== "open") continue
      const turn = now - sinceTurn(rule.every * 1_000, closeTs, now)
      if (
        now - turn <= TURN_MS &&
        !turns.knows(name, turn) &&
        turnsOf(rule, spec).includes(turn)
      )
        look.after.push(() => this.idle.set(key, turn))
    }
    for (const key of this.idle.keys())
      if (!this.isListed(tickerOfRuleKey(key))) this.idle.delete(key)
  }

  /** An order may only change once all of its fills are in the account. */
  private settleOrders(look: Look): void {
    const { draft, now } = look
    const { answerMs, fillWaitMs } = this.timing
    const isMending = this.isMending(draft)
    look.held = look.held.filter(({ order, since }) => {
      const booked = draft.ledger[order.clientId]?.booked ?? 0
      if (booked < order.filledQty) {
        if (!isMending) {
          if (now - since >= fillWaitMs)
            look.mismatch ??= `An order on ${order.ticker} is reported as filled, but its trades were not.`
          return true
        }
        // A place to trade that has just started tells no trade of an earlier order one by one. The totals of the order say what it traded.
        if (!this.bookRest(look, order)) this.trustTotals(look, order)
      }
      this.note(look, order)
      return false
    })
    for (const order of openOrders(draft.ledger))
      if (order.status === "pending" && now - this.sent.of(order) >= answerMs)
        this.note(look, { ...plain(order), status: "unknown", updatedTs: now })

    // The gateway has just started, and what the last process left open is taken in. Or the account was read before the first start.
    const { shown } = look
    if (!shown) return
    // Nothing is shown on paper. At an exchange a person trades on the same account, also while the bot is not running. The lists that follow take what the account holds.
    if (shown.cash !== null && shown.positions !== null)
      this.takeCash(look, shown.cash, now, shown.positions)
  }

  /**
   * Ends the orders that the owner has given up for lost. The bot goes by its own
   * books: only an order without an answer, long after its last chance to trade, and
   * only once the run it belongs to has ended over it. Nothing is sent, and a trade
   * that turns up later is still booked.
   */
  private clearLost(look: Look): void {
    const { draft, now } = look
    if (draft.run?.endedTs === null) return
    for (const clientId of this.control.clearedOrders) {
      const order = draft.ledger[clientId]?.order
      if (!order) continue
      if (!isHopeless(this.sent.dated(order), now, this.timing)) continue
      this.note(look, givenUp(order, now))
      look.after.push(() => {
        this.say(
          "warn",
          "order_cleared",
          `The owner cleared an order on ${order.ticker} that nobody could find.`
        )
      })
    }
  }

  /* Results */

  private takeResults(look: Look): void {
    const { draft, now } = look
    for (const [ticker, result] of this.results)
      if (
        draft.markets[ticker] &&
        !draft.account.results[ticker] &&
        !draft.results[ticker]
      )
        draft.results = { ...draft.results, [ticker]: { result, ts: now } }
    // A result is booked once every order of its market is over, so that no fill can come after it.
    for (const [ticker, { result, ts }] of Object.entries(draft.results)) {
      if (!canSettle(draft.ledger, ticker)) continue
      const before = draft.account
      draft.account = recordResult(before, ticker, result, ts)
      // A venue that opens later takes it over with the books.
      look.after.push(() => this.venue?.settle?.(ticker, result, now))
      this.bookedAt = now
      this.cash.want(now)
      draft.edge = settleEdge(
        draft.edge,
        ticker,
        boughtOn(draft, ticker),
        result,
        now,
        this.following.halfLifeDays
      )
      const { shares, gains } = shareResult(draft.shares, ticker, result)
      const change = ownChange(draft.shares, shares, ticker)
      const own = heldByBot(draft.shares, ticker)
      draft.shares = shares
      const parts = partResult(draft.parts, ticker, result)
      draft.parts = parts.parts
      this.creditLegs(look, parts.gains)
      const paid = settlePosition(change.before, result)
      this.credit(look, before, ts, gains, change, paid)
      draft.byHand = without(draft.byHand, new Set([ticker]))
      this.countForRecord(look, ticker)
      draft.results = without(draft.results, new Set([ticker]))
      look.hasNews = true
      const spec = draft.markets[ticker]
      if (spec)
        this.trace(
          look,
          "order",
          ticker,
          // The account can hold more or less there: a person trades by hand too.
          settledWords(spec, result, own),
          "info",
          // One run alone bought there. Otherwise the run on duty tells it.
          gains.length === 1 ? gains[0]?.runId : undefined
        )
    }
    // A market where a signal was counted and no order ever went out has nothing else to wait for.
    for (const ticker of Object.keys(draft.edge.signals)) {
      const result = this.results.get(ticker)
      if (result === undefined || draft.markets[ticker]) continue
      draft.edge = settleEdge(
        draft.edge,
        ticker,
        {},
        result,
        now,
        this.following.halfLifeDays
      )
    }
  }

  /** Counts a finished market to the paper run. A verdict is told once it is saved. */
  private countForRecord(look: Look, ticker: string): void {
    const { draft, now } = look
    const given = draft.paperRecord?.verdicts.length ?? 0
    draft.paperRecord = recordWith(draft, ticker, now)
    for (const { result, orders } of draft.paperRecord?.verdicts.slice(given) ??
      [])
      look.after.push(() => {
        this.say(
          "info",
          "paper_verdict",
          `The paper run was judged after ${orders} orders: ${result}. It goes on.`
        )
      })
  }

  /* The run */

  /**
   * Writes a change of limits down, in the signal log and with the run. The first
   * look that goes by the new ones does it. A change is one that the owner made. A
   * share of the account that stands for another sum because the account moved is
   * none, and what is written down is the sum that each share stands for right now.
   */
  private noteLimits(look: Look, run: TradedRun): void {
    const { draft, now, limits } = look
    const { limitChanges = [] } = run
    const known = limitChanges.at(-1)?.limits ?? run.limits
    const settings = limitSettings(this.control)
    // A run of an older bot noted the sums alone. There were no shares then, so the sums say whether the owner changed something.
    const noted =
      run.limitsKey ?? (known && canonicalJson({ limits: known, shares: null }))
    if (noted === settings) return
    // A run of an older bot did not note what it started with, so nobody can say that this is a change.
    if (!known) {
      draft.run = { ...run, limits, limitsKey: settings }
      return
    }
    draft.run = {
      ...run,
      limitsKey: settings,
      limitChanges: [...limitChanges, { ts: now, limits }],
    }
    this.line(look, { kind: "limits", ts: now, runId: run.id, limits })
  }

  /**
   * The limits in force at that moment, and what was lost so far as each of them
   * counts it. Cash that is on its way here is part of what the account is worth
   * right now. The losses count in the money that is in the books, and cash that
   * arrives is money paid in there (`followMoney`).
   */
  private limitsOf(
    books: Books,
    now: number
  ): Pick<Look, "limits" | "lost" | "coming"> {
    const { account, lossBase } = books
    const money = moneyOf(this.control)
    const worth = accountWorth(account, now, lossBase)
    const coming = this.coming(books, now)
    return {
      limits: limitsInForce(this.control.limits, money, {
        ...worth,
        now: worth.now + coming,
      }),
      lost: lossesCounted(account, money, worth, now),
      coming,
    }
  }

  private decide(look: Look): void {
    // From here on the limits are the ones in force: a share of the account is the sum that it stands for after this look's news.
    Object.assign(look, this.limitsOf(look.draft, look.now))
    const { draft, now, limits, lost } = look
    const { switches } = this.options
    const { control } = this
    let { run } = draft
    this.blocked = null
    this.isComingBack = false
    const wasClosingOnly = this.closingOnly
    this.closingOnly = null

    if (run?.endedTs === null) {
      // The run goes by this start already, so it is past, whatever its date says: the clock may have been set back since.
      const isKnown = run.armedTs === control.armedTs
      const armedTs = Math.min(control.armedTs, isKnown ? now : Infinity)
      const allowed = permission({ ...control, armedTs }, switches, 0, now)
      const { plan } = control
      const doubt = openOrders(draft.ledger).find((order) =>
        isHopeless(this.sent.dated(order), now, this.timing)
      )
      const loss = lossStop(draft.account, limits, now, lost)
      if (!allowed.ok)
        return this.endRun(
          look,
          allowed.stop ?? "stopped_by_owner",
          allowed.reason
        )
      if (!isKnown) run = draft.run = { ...run, armedTs: control.armedTs }
      if (!plan) return
      if (control.mode !== run.mode)
        return this.replaceRun(
          look,
          `The bot was told to trade on ${MODE_WORDS[control.mode]}.`
        )
      const next = this.accountPicked(draft)
      if (next !== null)
        return this.replaceRun(
          look,
          `The bot was told to trade in ${accountName(next)} at Kalshi. It goes on there.`
        )
      // Before the stops: the new limits can be why the run ends.
      this.noteLimits(look, run)
      // Settings are compared with settings. What the code makes of them is another question, asked below.
      if (!tradesPlan(run, plan))
        return this.replaceRun(
          look,
          "Another strategy was chosen. The bot goes on with that one."
        )
      if (asksNewAccount(accountAsked(control), draft.paperOpenedTs))
        return this.replaceRun(
          look,
          "A new paper account was asked for. The bot goes on with that one."
        )
      if (look.mismatch !== null)
        return this.endRun(look, "position_mismatch", look.mismatch)
      if (this.alarm !== null)
        return this.endRun(look, "too_many_errors", this.alarm)
      if (look.halt !== null)
        return this.endRun(
          look,
          "too_many_errors",
          `The gateway stopped trading. ${look.halt}`
        )
      if (loss !== null && loss !== "daily_loss")
        return this.endRun(look, loss, STOP_NOTES[loss])
      if (doubt)
        return this.endRun(
          look,
          "unknown_order",
          `It cannot be found out what became of an order on ${doubt.ticker}.`
        )
      // The code under a run can change between two shifts. Then the run gets out of what it holds, and that is all.
      const change = this.codeChange(run) ?? paceWords(run)
      this.closingOnly = change ?? (loss === null ? null : DAY_PAUSE)
      if (this.closingOnly === wasClosingOnly) return
      if (this.closingOnly === null)
        this.say("info", "run_goes_on", "The bot opens new trades again.")
      else
        this.say(
          "warn",
          change === null ? "run_paused" : "run_code_changed",
          this.closingOnly
        )
      return
    }

    if (look.mismatch !== null) {
      if (run === null) this.unmatched = look.mismatch
      else this.alarm = look.mismatch
    }
    if (this.phase !== "holding") return
    const mayStart = this.mayStart(run, now).ok
    // Also while the bot is off, so that the page shows what lies in the account that was picked.
    const account = this.accountPicked(draft)
    if (account !== null) {
      this.changeAccount(look, account)
      if (mayStart) this.settleFirst(look, run)
      return
    }
    if (!mayStart) return
    const { plan } = control
    if (!plan || this.planTrouble() !== null) return
    // Before the place to trade is ready: it may be the old one that cannot be opened here.
    if (control.mode !== draft.mode) {
      this.changeMode(look)
      return this.settleFirst(look, run)
    }
    const money = accountAsked(control)
    if (money !== null && asksNewAccount(money, draft.paperOpenedTs)) {
      this.openPaper(look, money)
      return this.settleFirst(look, run)
    }
    // The last run ended over something the bot could not know. First the books and the exchange have to agree.
    if (run?.comeback) {
      this.isComingBack = true
      if (!this.comeBack(look, run, run.comeback)) return
    }
    if (this.venueState === "watching")
      look.after.push(() => {
        // The first start. From here on the bot may change something at the exchange.
        if (this.venue && this.saved) this.startGateway(this.venue, this.saved)
      })
    if (this.venueState !== "ready") return
    // A new run belongs into a log that can be written.
    if (draft.signalBreak !== null) return
    if (plan.kind === "set") {
      // The run is named after its first strategy, so that a reader from before sets still finds a rule.
      const [first] = plan.legs
      if (first) this.startRun(look, first.rule, false, null, plan.legs)
      return
    }
    // A plan that counts names the rule in its own way, and `planProblem` has just agreed with it.
    const frozen = plan.counted ? plan.checksum : null
    this.startRun(look, plan.rule, plan.counted, frozen)
  }

  /**
   * @param frozen The checksum of a plan that counts. Null for any other: then this code names the rule.
   * @param set The strategies of a run that trades several. Each is frozen the way the one rule of a run is.
   */
  private startRun(
    look: Look,
    rule: SavedRun["rule"],
    counted: boolean,
    frozen: string | null,
    set?: readonly PlanLeg[]
  ): void {
    const { draft, now, limits } = look
    this.closeRun(look)
    const sizes = nextSizes(draft.run, this.control.armedTs)
    const { behaviour, tenths, ...names } = this.namesOf(rule, sizes)
    const checksum = frozen ?? names.checksum
    const legs: RunLeg[] | undefined = set?.map(
      ({ id, rule: own, markets }) => ({
        id,
        rule: own,
        markets,
        ...this.namesOf(own, sizes),
      })
    )
    const { account, run: last } = draft
    // The paper run goes on after a pause, with its profit, its fees and its best point. A new permission is no fresh start.
    const goesOn =
      paperRunStart(this.control) !== null &&
      last?.mode === "paper" &&
      last.counted &&
      last.checksum === checksum
    const run: TradedRun = {
      id: newRunId(
        this.options.viewer.side === "real",
        now,
        this.options.viewer.botId
      ),
      mode: draft.mode,
      startedTs: now,
      endedTs: null,
      stopReason: null,
      note: "",
      rule,
      checksum,
      counted,
      carried: goesOn ? totalPnl(account) : pnlOnDay(account, now),
      ...(goesOn && { elsewhere: { pnl: 0, fees: account.fees } }),
      limits,
      limitsKey: limitSettings(this.control),
      behaviour,
      armedTs: this.control.armedTs,
      ...(tenths && { tenths }),
      ...(legs && { legs }),
      ...(last?.comeback && { cameBackAfter: last.comeback.tries }),
      sizes,
    }
    draft.run = run
    draft.counts = countRun(draft.counts ?? noCounts(now), run.id)
    if (!goesOn) {
      draft.account = newRunAccount(account, now)
      draft.lossBase = newRunBase(draft.lossBase, draft.account, now)
    }
    // With the new run id the ids of the rule's orders start over. What a rule that buys in turns has bought of a window stays counted.
    draft.rules = carriedTurns(draft, last, legs ?? [{ id: null, rule }])
    draft.signals = { ...draft.signals, refused: {} }
    this.tracers.clear()
    this.unsold.clear()
    this.nights.clear()
    this.packages.clear()
    this.alarm = null
    this.unmatched = null
    this.differed.clear()
    this.shownApart.clear()
    look.started = true
    look.hasNews = true
    const named = { checksum: run.checksum, counted, behaviour }
    this.line(look, {
      kind: "run",
      ts: now,
      runId: run.id,
      mode: run.mode,
      rule: named,
      limits,
      ...(legs && {
        legs: legs.map((leg) => ({
          id: leg.id,
          checksum: leg.checksum,
          markets: leg.markets,
        })),
      }),
    })
    const gateway = this.venue?.gateway
    look.after.push(() => {
      this.isResuming = true
      gateway
        ?.resume()
        .then(() => {
          this.isResuming = false
        })
        .catch((error: unknown) => {
          this.isResuming = false
          this.inbox.push({
            kind: "halt",
            why: `Trading could not be resumed. ${sentence(reasonOf(error))}`,
          })
        })
    })
    for (const { ticker, qty } of openPositions(draft.account)) {
      const spec = draft.markets[ticker]
      if (spec) this.trace(look, "order", ticker, heldOverWords(spec, qty))
    }
    const byItself = last?.comeback
      ? " The bot started it by itself, after its books and the exchange agreed again."
      : ""
    look.after.push(() => {
      this.say(
        "info",
        "run_started",
        `Run ${run.id} started on ${MODE_WORDS[run.mode]} with ${legs ? `the strategies ${legs.map((leg) => `${leg.id} (${leg.checksum})`).join(", ")}` : `the rule ${run.checksum}`}.${byItself}`,
        run.id
      )
    })
  }

  /** Puts the row of an ended run aside, with its profit as these books have it, before other books take their place. */
  private closeRun(look: Look): void {
    const { draft, now } = look
    const { run } = draft
    if (!this.options.saveHistory || !run || isPast(draft, run)) return
    this.drawPoint(look)
    look.hasNews = false
    const row = this.historyRun(draft, run, now)
    const isSaved = wordsOf(row) === this.savedRow
    draft.pastRuns = [
      ...draft.pastRuns,
      { row, isSaved, ...(run.gains && { gains: run.gains }) },
    ]
  }

  /** The owner wants something else traded. That needs no new arm: the next run starts at the next look. */
  private replaceRun(look: Look, note: string): void {
    this.endRun(look, "stopped_by_owner", note)
    const { run } = look.draft
    if (run) look.draft.run = { ...run, isReplaced: true }
  }

  private endRun(look: Look, reason: StopReason, note: string): void {
    const { draft, now } = look
    const { run } = draft
    if (!run) return
    const comesBack = COMES_BACK.includes(reason)
    draft.run = {
      ...run,
      endedTs: now,
      stopReason: reason,
      note,
      usedArmedTs: this.control.armedTs,
      ...(comesBack && { comeback: this.firstComeback(run, now) }),
    }
    look.hasNews = true
    this.line(look, { kind: "stop", ts: now, runId: run.id, reason, note })
    const gateway = this.venue?.gateway
    const { store, viewer } = this.options
    const { armedTs } = this.control
    look.after.push(() => {
      if (gateway) {
        this.stopping += 1
        gateway
          .halt()
          .catch((error: unknown) => {
            this.say(
              "warn",
              "stop_unconfirmed",
              `The stop is not confirmed. ${reasonOf(error)}`
            )
          })
          .finally(() => {
            this.stopping -= 1
          })
      }
      if (OWNER_STOPS.includes(reason)) return
      if (comesBack) {
        // Nothing here is about money or the owner's word, so the bot stays switched on. What this place to trade knows is what went wrong: the next one reads everything again.
        this.fresh = null
        this.shownApart.clear()
        return
      }
      // The bot stopped itself over the owner's money settings. It stays off until the owner arms it again, and a newer arm is left alone.
      changeBotControl(store, viewer, now, (current) =>
        current.enabled && current.armedTs === armedTs
          ? { enabled: false }
          : null
      ).catch((error: unknown) => {
        this.say(
          "warn",
          "switch_off_failed",
          `The bot could not switch itself off. ${reasonOf(error)}`
        )
      })
    })
    look.after.push(() => {
      this.say(
        OWNER_STOPS.includes(reason) ? "info" : "warn",
        "run_ended",
        `Run ${run.id} ended: ${reason}. ${note}${comesBack ? ` ${GOES_ON}` : ""}`,
        run.id
      )
    })
  }

  /** How long the bot waits before it reads the exchange again, after so many tries. */
  private comebackWait(tries: number): number {
    const { comebackMs, comebackMaxMs } = this.timing
    return Math.min(comebackMaxMs, comebackMs * 2 ** Math.min(tries, 30))
  }

  /**
   * The owner asked for other books, and what the old ones still hold stands in the
   * way. After a run that ended over something the bot could not know, that can be
   * just what it does not know: an order without an answer, or contracts that the
   * exchange no longer shows. So the exchange is read again as on the way back, and
   * the books take its word. No run starts here: the other books come first.
   */
  private settleFirst(look: Look, run: TradedRun | null): void {
    if (this.blocked === null || !run?.comeback) return
    this.isComingBack = true
    this.comeBack(look, run, run.comeback)
  }

  /** A run that the bot started by itself and that ends the same way soon after goes on counting, so that the waits keep growing while the fault lasts. */
  private firstComeback(run: TradedRun, now: number): Comeback {
    const isSoon = now - run.startedTs < this.timing.comebackMaxMs
    const tries = isSoon ? (run.cameBackAfter ?? 0) : 0
    return { tries, nextTs: now + this.comebackWait(tries) }
  }

  /**
   * After a run that ended over something the bot could not know. The bot reads the
   * exchange again, as a new process would: a place to trade that starts finds out
   * what became of every open order, and shows what is held and the cash. Where the
   * exchange holds something else than the books, its word counts. True once the
   * two agree and nothing is on its way: then the next run starts.
   *
   * A try that does not get there is followed by the next one, after a wait that
   * doubles up to `comebackMaxMs`, for as long as it takes.
   *
   * The bot never ends an order here by itself. An order stays open until the
   * exchange has said what became of it, and a start that fails or says nothing
   * is no answer. Otherwise a trade that did happen would be missing from the
   * books for good once its market has paid out. Only three things end an order:
   * an answer of the exchange, the knowledge that it never left this program
   * (`giveUpUnsent`), and the owner's own clearing (`clearLost`).
   */
  private comeBack(look: Look, run: TradedRun, comeback: Comeback): boolean {
    const { draft, now } = look
    // A new run belongs into a log that can be written. Until then there is nothing to read again for.
    if (draft.signalBreak !== null) return false
    const isStarting = this.venueState === "starting"
    // Only a start that got through has read the exchange. One that failed says nothing about the books.
    if (this.freshRead !== null && look.list !== null) {
      if (this.agrees(look, run, look.list)) return true
      // The next list is asked for soon, as after any difference.
      const { positionsMs, recheckMs } = this.timing
      this.asked.set("positions", now - positionsMs + recheckMs)
    }
    // A moment further ahead than the wait itself was set by a clock that has been put back since.
    const isEarly =
      now < comeback.nextTs &&
      comeback.nextTs - now <= this.comebackWait(comeback.tries)
    // The stop of the old place to trade would stop the next one too while it is under way. It is waited for, but not for longer than the longest wait: a stop that never answers must not hold the bot.
    const sinceEnd = now - (run.endedTs ?? now)
    const isStopping =
      this.stopping > 0 && sinceEnd >= 0 && sinceEnd < this.timing.comebackMaxMs
    if (isEarly || isStarting || isStopping) return false
    const tries = comeback.tries + 1
    const nextTs = now + this.comebackWait(tries)
    draft.run = { ...run, comeback: { tries, nextTs } }
    look.after.push(() => {
      this.shownApart.clear()
      this.dropVenue(now, null)
      this.startVenue(now)
      // Its first list of positions is asked for at once.
      this.asked.delete("positions")
      this.say(
        "info",
        "exchange_reread",
        `Reading positions, cash and orders from the exchange again, for the ${nth(tries)} time.`,
        run.id
      )
    })
    return false
  }

  /**
   * Compares a list of the exchange with the books and takes its word where two
   * lists in a row say the same: one alone can trail. True when nothing differs
   * and nothing is on its way.
   */
  private agrees(look: Look, run: TradedRun, list: PositionList): boolean {
    const { draft } = look
    const { tickers, isAll } = this.mendable(look, list)
    const apart = differences(draft.account, list.positions, tickers)
    // Two lists in a row: what the one before showed counts only where this one shows a difference too.
    const still = new Set(apart.map(({ ticker }) => ticker))
    for (const ticker of tickers)
      if (!still.has(ticker)) this.shownApart.delete(ticker)
    let isApart = false
    for (const theirs of apart) {
      const { ticker, qty, cost } = theirs
      const seen = this.shownApart.get(ticker)
      const isAgain =
        seen !== undefined &&
        seen.from !== list.from &&
        seen.qty === qty &&
        seen.cost === cost
      if (!isAgain) {
        isApart = true
        // A look whose save failed is done again with the same list, which is no second one.
        if (seen?.from !== list.from)
          this.shownApart.set(ticker, { qty, cost, from: list.from })
        continue
      }
      if (draft.mode === "paper") this.takePosition(look, run, theirs)
      else this.takeByHand(look, theirs)
      look.after.push(() => {
        this.shownApart.delete(ticker)
      })
    }
    return (
      !isApart &&
      isAll &&
      openOrders(draft.ledger).length === 0 &&
      look.held.length === 0
    )
  }

  /**
   * The markets on which the exchange's word can be taken: followed by this bot,
   * with no order on its way and no trade since the list. A market that has closed
   * only while the exchange still shows contracts there: after the payout it shows
   * none, and the books wait for the result. `isAll` is false when a market has to
   * wait for a newer list.
   */
  private mendable(
    { draft, now }: Look,
    { positions, since }: PositionList
  ): { tickers: string[]; isAll: boolean } {
    const busy = new Set(openOrders(draft.ledger).map(({ ticker }) => ticker))
    const theirs = new Map(positions.map(({ ticker, qty }) => [ticker, qty]))
    const all = new Set([...Object.keys(draft.markets), ...theirs.keys()])
    let isAll = true
    const tickers = [...all].filter((ticker) => {
      const spec = draft.markets[ticker] ?? this.specs.get(ticker)
      // A market that this bot does not follow is not its business.
      if (!spec) return false
      if (draft.account.results[ticker] || draft.results[ticker]) return false
      if (spec.closeTs <= now && (theirs.get(ticker) ?? 0) === 0) return false
      const isCurrent =
        !busy.has(ticker) && (this.lastFillAt.get(ticker) ?? 0) <= since
      if (!isCurrent) isAll = false
      return isCurrent
    })
    return { tickers, isAll }
  }

  /** The books take what the exchange holds on one market, and say so. For paper: nobody but the bot trades there, so all of it is the run's. */
  private takePosition(look: Look, run: TradedRun, theirs: Position): void {
    const { draft, now } = look
    const { ticker } = theirs
    const spec = draft.markets[ticker] ?? this.specs.get(ticker)
    if (!spec) return
    const mine = draft.account.positions[ticker]?.qty ?? 0
    draft.account = withPosition(draft.account, theirs)
    draft.markets = { ...draft.markets, [ticker]: spec }
    const position = draft.account.positions[ticker]
    // What is held there counts to the run that has just ended, as it does for books that kept no shares.
    if (position)
      draft.shares = { ...draft.shares, [ticker]: { [run.id]: position } }
    draft.byHand = without(draft.byHand, new Set([ticker]))
    // Nobody knows what these contracts were expected to make, so the market is not measured.
    draft.edge = leaveOut(draft.edge, ticker)
    // Nobody can tell which strategy holds what the exchange holds. It counts to the run as a whole.
    draft.parts = without(draft.parts, new Set([ticker]))
    this.lastFillAt.set(ticker, now)
    this.bookedAt = now
    look.hasNews = true
    const words = `On ${ticker} the exchange holds ${contractsText(theirs.qty)} contracts and the bot's books held ${contractsText(mine)}. The books now hold what the exchange holds, at the cost the exchange names.`
    this.trace(look, "order", ticker, words, "warn", run.id)
    look.after.push(() => {
      this.say("warn", "position_taken", words, run.id)
    })
  }

  /** Puts the books of one mode aside and takes up those of another. Only with nothing open: one set of books is traded at a time. */
  private changeMode(look: Look): void {
    const { draft } = look
    const next = this.control.mode
    if (!isClean(draft, look.held)) {
      this.blocked = `The bot still has positions or orders on ${MODE_WORDS[draft.mode]}. They have to end before it trades on ${MODE_WORDS[next]}.`
      return
    }
    if (sharedMarkets(draft.shares).length > 0) {
      this.blocked = `The bot still waits for a result on ${MODE_WORDS[draft.mode]}. It has to be in before it trades on ${MODE_WORDS[next]}.`
      return
    }
    this.closeRun(look)
    const { account } = draft
    const gone = new Set(Object.keys(account.positions))
    const put = forgetMarkets(account, gone, new Set(account.fillIds))
    const taken =
      draft.shelved[next] ??
      openAccount(next === "paper" ? this.options.paperCash : 0)
    draft.shelved = {
      ...without(draft.shelved, new Set([next])),
      [draft.mode]: put,
    }
    draft.mode = next
    this.takeBooks(look, taken)
    this.say("info", "mode_changed", `Changing to ${MODE_WORDS[next]}.`)
  }

  /**
   * Goes where Kalshi lists what the bot trades next. Kalshi runs several exchanges
   * side by side and keeps the cash, orders and positions of an account apart on
   * each, and it may list new markets on another one than before. A place to trade
   * is on one of them for life. So the bot opens a new one on the other exchange,
   * once nothing of its own is left on the old one. Until then it buys nothing more
   * there: otherwise strategies whose markets stay could hold it back for ever.
   *
   * The run goes on.
   */
  private followMarkets(look: Look): void {
    const { draft, now } = look
    const next = this.nextShard(draft, now)
    this.isLeaving = next !== null && next !== shardOf(draft)
    if (!this.isLeaving || next === null || this.phase !== "holding") return
    if (!hasNothingOpen(draft, look.held)) return
    draft.shard = next
    this.isLeaving = false
    this.openElsewhere(look, "exchange_changed", [
      `Kalshi lists the next contracts on its exchange number ${next}.`,
      "The bot trades there from now on.",
    ])
  }

  /**
   * The books go on at another place at Kalshi, where cash, orders and positions are
   * kept apart from those here. They take the cash that lies there with its first
   * answer, as after a payment, whatever a person holds there. Only once
   * `hasNothingOpen`. What a person holds by hand here is out of their sight.
   */
  private openElsewhere(look: Look, event: LogEvent, words: string[]): void {
    const { draft, now } = look
    for (const { ticker } of openPositions(draft.account))
      draft.account = withPosition(draft.account, flatPosition(ticker))
    draft.byHand = {}
    draft.awaitsCash = true
    look.isMoving = true
    look.after.push(() => {
      this.dropVenue(now, null)
      // What the old place said since this look began is not about the new one. Of its own orders everything counts.
      this.inbox = this.inbox.filter(({ kind }) => OF_THE_BOT.has(kind))
      this.differed.clear()
      this.apartSince = null
      // Which part of each account's cash the bot can use depends on the place.
      this.asked.delete("accounts")
      this.startVenue(now)
      this.say("info", event, words.join(" "))
    })
  }

  /** The account at Kalshi that was picked, while the books are still about another one. Null when there is nothing to change, as when nobody picked one. */
  private accountPicked(draft: Books): number | null {
    const { subaccount: picked } = this.control
    if (draft.mode !== "live" || picked === undefined) return null
    if (picked !== kalshiAccountOf(draft, this.options.switches)) return picked
    // Kept with the books: another setting of the server does not move them any more.
    draft.subaccount = picked
    return null
  }

  /** Goes to the account at Kalshi that was picked, once nothing of the bot's own is left in the one before. */
  private changeAccount(look: Look, next: number): void {
    const { draft } = look
    const before = accountName(kalshiAccountOf(draft, this.options.switches))
    if (!hasNothingOpen(draft, look.held)) {
      this.blocked = `The bot still has orders, or contracts without a result, in ${before}. Once they have ended it goes to ${accountName(next)}.`
      return
    }
    draft.subaccount = next
    this.openElsewhere(look, "kalshi_account_changed", [
      `The bot goes from ${before} at Kalshi to ${accountName(next)} and trades with the cash that lies there.`,
    ])
  }

  /** Where Kalshi lists what the run on duty, or else the chosen plan, trades next. Null on paper, and while nobody can say. */
  private nextShard({ mode, run }: Books, now: number): number | null {
    if (mode === "paper") return null
    const { plan } = this.control
    const legs =
      run?.endedTs === null
        ? this.legsOf(run)
        : plan
          ? legsOf(plan, this.options.series ?? {})
          : []
    return shardToTrade(legs, this.specs.values(), now)
  }

  /** Whether nothing can be bought on a market because of where Kalshi lists it: not where the bot is, or where it is about to leave. */
  private isOutOfReach(books: Books, { shard }: MarketSpec): boolean {
    if (books.mode === "paper") return false
    return (
      this.isLeaving || (shard !== UNKNOWN_SHARD && shard !== shardOf(books))
    )
  }

  /** The same for the status, in words. Null while every strategy can buy. */
  private reachWords(saved: Books, now: number): string | null {
    const { run } = saved
    if (saved.mode === "paper" || run?.endedTs !== null) return null
    if (this.isLeaving)
      return "Kalshi lists the next contracts in another part of your account. The bot goes there once the last results are in."
    const isAway = this.legsOf(run).some((leg) => {
      const shard = shardToTrade([leg], this.specs.values(), now)
      return shard !== null && shard !== shardOf(saved)
    })
    return isAway
      ? "Kalshi lists the contracts of some strategies in another part of your account. The bot trades in one part at a time, the one with the contracts of the first strategy."
      : null
  }

  /** Opens the new paper account that the owner asked for. What the old one still holds has to end first. */
  private openPaper(look: Look, { bankroll, openedTs }: BotMoney): void {
    const { draft, now } = look
    if (!isClean(draft, look.held) || sharedMarkets(draft.shares).length > 0) {
      this.blocked = ACCOUNT_WAITS
      return
    }
    this.closeRun(look)
    draft.endedPaperRuns = withEnded(
      draft.endedPaperRuns,
      draft.paperRecord,
      now
    )
    draft.paperOpenedTs = openedTs
    draft.paperRecord =
      paperRunStart(this.control) === openedTs
        ? openPaperRecord(openedTs)
        : null
    this.takeBooks(look, openAccount(bankroll))
    look.after.push(() => {
      this.say(
        "info",
        "account_opened",
        `A new paper account opens with ${dollarWords(bankroll)}.`
      )
    })
  }

  /** Goes on with other books, and with nothing of what the old ones knew. */
  private takeBooks(look: Look, account: Account): void {
    const { draft, now } = look
    draft.account = account
    draft.lossBase = null
    draft.ledger = {}
    draft.booked = {}
    draft.fills = {}
    draft.rules = {}
    draft.markets = {}
    draft.shares = {}
    draft.byHand = {}
    draft.parts = {}
    draft.signalOf = {}
    // The tallies stay: they are about the strategy, not about the account.
    draft.edge = { ...draft.edge, orders: {}, open: {} }
    draft.signals = { ...draft.signals, refused: {} }
    look.after.push(() => {
      this.dropVenue(now, null)
      this.startVenue(now)
    })
  }

  /**
   * Brings the cash of the account on Kalshi's other exchanges to the one that the
   * bot trades on, as `cash-moves.ts` says. The move is in the saved books before it
   * is asked for, so a process that ends in between asks for the same one again.
   * What arrives is cash like any that was paid in: `takeCash` books it.
   */
  private bringCash(look: Look): void {
    const { draft, now } = look
    // What the old exchange said is not about the one that the books are about from this look on.
    if (!this.venue?.gateway.cashMover || look.isMoving) return
    const { moves } = this
    const before = draft.cashMoves ?? NO_MOVES
    const step = moves.decide(
      before,
      shardOf(draft),
      now,
      this.mayTrade(look) && this.isBringer,
      randomUUID(),
      this.peers.shards
    )
    if (canonicalJson(step.books) !== canonicalJson(before))
      draft.cashMoves = step.books
    const { send, arrived, problem } = step
    look.after.push(() => {
      moves.done(step, now)
      if (problem !== null) this.say("warn", "cash_not_moved", problem)
      if (arrived) {
        this.cash.want(now)
        this.say(
          "info",
          "cash_moved",
          `Moved ${cashWords(arrived.amount)} from ${exchangeName(arrived.from)} to ${exchangeName(arrived.to)}. The bot trades with it from now on.`
        )
      }
      if (send) this.askForCash(send)
    })
  }

  private askForCash(move: OpenMove): void {
    const { moves, venue } = this
    venue?.gateway.cashMover
      ?.bring({ clientId: move.id, from: move.from, amount: move.amount })
      .then(
        (why) => moves.heard(move, why === null ? null : sentence(why)),
        (error: unknown) => moves.unheard(move, sentence(reasonOf(error)))
      )
  }

  /** The account at Kalshi that it trades in, also before its books have been read. */
  private get kalshiAccount(): number {
    return kalshiAccountOf(this.saved ?? {}, this.options.switches)
  }

  /** Whether Kalshi lets a bot move cash where this one trades: `Portfolio.bring`. Known before the first start. */
  private get canMoveCash(): boolean {
    return this.kalshiAccount === 0
  }

  /** Why a bot that may trade brings no cash here. Null when it does. */
  private get whyCashStays(): string | null {
    if (!this.canMoveCash)
      return "Kalshi lets a bot move cash in the main account only, and this one trades in a numbered subaccount."
    if (!movesCash(moneyOf(this.control)))
      return "Moving it is switched off in the trading settings."
    return this.isLeaving || this.closingOnly !== null
      ? "The bot moves it when it opens new trades again."
      : null
  }

  private get peers(): CashPeers {
    return this.options.cashPeers?.(this.kalshiAccount) ?? NO_PEERS
  }

  /** Whether this bot is the one that brings cash. Of several on one account only one does: two would ask for the same cash, or take it from each other. */
  private get isBringer(): boolean {
    const { isUnclear, bringsTo } = this.peers
    return this.whyCashStays === null && !isUnclear && bringsTo === null
  }

  /** What the other bots on the account need to know about this one's cash. Null before its books and its commands have been read. */
  get cashPlace(): { shard: number; bringsCash: boolean } | null {
    const { saved, reading } = this
    if (saved === null || reading === null) return null
    return {
      shard: shardOf(saved),
      bringsCash:
        this.whyCashStays === null &&
        this.mayTrade({ draft: saved, started: false, isMoving: false }),
    }
  }

  /** Why the cash on Kalshi's other exchanges stays there, for the page. */
  private cashStuck(saved: Books, now: number): string | null {
    if (this.whyCashStays !== null) return this.whyCashStays
    if (!this.mayTrade({ draft: saved, started: false, isMoving: false }))
      return "The bot moves it once it trades."
    const { isUnclear, bringsTo, shards } = this.peers
    if (isUnclear)
      return "The bot moves it once it knows where your other bots trade."
    // The other one brings it to the exchange that both trade on.
    if (bringsTo === shardOf(saved)) return null
    if (bringsTo !== null)
      return `Another of your bots brings cash that is free to ${exchangeName(bringsTo)}, where it trades.`
    return this.moves.stuckWords(saved.cashMoves ?? NO_MOVES, now, shards)
  }

  /**
   * The cash that the bot is bringing here and that no order can use yet. Nothing while
   * something keeps it where it is: then nobody knows when it comes. Nothing either while
   * another bot is on: only a part of it will be this one's, and that shows once it is here.
   */
  private coming(books: Books, now: number): Micros {
    if (this.peers.isSharing) return 0
    return this.venue?.gateway.cashMover && this.cashStuck(books, now) === null
      ? this.moves.coming(books.cashMoves ?? NO_MOVES, books.account.cash)
      : 0
  }

  private mayTrade({
    draft,
    started,
    isMoving,
  }: Pick<Look, "draft" | "started" | "isMoving">): boolean {
    return (
      this.phase === "holding" &&
      draft.run?.endedTs === null &&
      this.venueState === "ready" &&
      !this.isResuming &&
      !started &&
      !isMoving &&
      this.blocked === null
    )
  }

  /* Orders */

  /** What a market charges: by the newest list of markets, and by the books for one that is not in it. */
  private feesOf({ markets }: Pick<Books, "markets">): FeesOf {
    return (ticker) => (this.specs.get(ticker) ?? markets[ticker])?.fees
  }

  private contextOf(
    look: Look,
    spec: MarketSpec,
    quoteAgeMs: number
  ): OrderContext {
    const { draft, now, limits, lost } = look
    const sentTimes = Object.values(draft.ledger)
      .map(({ order }) => this.sent.of(order))
      .filter((ts) => ts > now - 60_000 && ts <= now)
    const { account } = draft
    const most = this.cash.most(now)
    return {
      now,
      spec,
      quoteAgeMs: Number.isFinite(quoteAgeMs) ? quoteAgeMs : null,
      // Less than the balance shows, right after the exchange refused an order that the balance pays for.
      account: account.cash > most ? withCash(account, most) : account,
      orders: openOrders(draft.ledger),
      feesOf: this.feesOf(draft),
      sentTimes,
      limits,
      lost,
    }
  }

  /** How the owner has the stakes follow the measured edge. Where the size in the rule counts, the measure is kept the way a new account keeps it. */
  private get following(): EdgeFollowing {
    const money = moneyOf(this.control)
    return money === null ? DEFAULT_EDGE : edgeFollowing(money)
  }

  /**
   * What the settled trades of one strategy say right now. Read at the full hour,
   * so that the stakes and the status go by the same number and the status is not
   * written again for every second that an old trade fades.
   *
   * @param from Where the stake of a part that grows began (`growsFrom`).
   */
  private edgeOf(
    { edge }: Books,
    tally: string,
    now: number,
    from = 1
  ): ReturnType<typeof readEdge> {
    return readEdge(
      edge.tallies[tally],
      now - (now % HOUR_MS),
      this.following,
      from
    )
  }

  /**
   * A signal whose order did not leave for want of money counts in the measure of
   * the edge all the same: as one contract at the price the rule saw, held to the
   * result. A strategy that cannot trade would otherwise never show that its edge
   * is back. Not where the turn's bid has bought: its order is in the measure.
   */
  private countUnbought(
    look: Look,
    view: MarketView,
    side: Side,
    leg: TradedLeg
  ): void {
    const { draft, now } = look
    const { run } = draft
    if (!run) return
    const { rule } = leg
    const { spec } = view
    const state = draft.rules[ruleKey(leg.id, marketKey(rule, spec))]
    if (state !== undefined && hasBidBought(state, view)) return
    const contract = unboughtContract(rule, side, view)
    if (contract === null) return
    draft.edge = noteUnbought(draft.edge, spec.ticker, {
      ...signalName(run, leg, spec, side, now),
      runId: run.id,
      inTurns: rule.every !== undefined,
      side,
      closeTs: spec.closeTs,
      eventTicker: spec.eventTicker,
      ...contract,
    })
  }

  /**
   * What the settled trades say, for the status: of the strategy on duty or else
   * the one that is assigned. Null while there is neither, and for several
   * strategies at once: each of those has its own reading in `legsStatus`, and one
   * number for all of them would hide the one that fades behind the one that pays.
   */
  private edgeStatus(books: Books, now: number): EdgeStatus | null {
    const { run } = books
    const { plan, mode } = this.control
    const tally =
      run?.endedTs === null
        ? run.legs
          ? null
          : tallyKey(run.mode, run.rule)
        : plan?.kind === "rule"
          ? tallyKey(mode, plan.rule)
          : null
    return tally === null ? null : this.edgeWords(books, tally, now)
  }

  private edgeWords(
    books: Books,
    tally: string,
    now: number,
    from = 1
  ): EdgeStatus {
    const money = moneyOf(this.control)
    const { run } = books
    const sizes = run?.endedTs === null ? sizesOf(run) : NEW_RUN_SIZES
    const follows =
      money !== null && followsEdge(money) && sizes.followsEdge === true
    const reading = this.edgeOf(books, tally, now, from)
    const hasLeast = money !== null && hasSmallestTrade(money)
    const sentence = edgeSentence(reading, follows, from, hasLeast)
    return { ...reading, follows, sentence }
  }

  /** For the status: each strategy of the last run with what it made and how much of its edge arrived. */
  private legsStatus(books: Books, run: TradedRun, now: number): LegStatus[] {
    const gains = gainsOfRun(books, run)
    return (run.legs ?? []).map(({ id, rule, markets }) => ({
      id,
      strategy: bodyHash(rule),
      markets,
      ...(gains[id] ?? { pnl: 0, fees: 0 }),
      edge:
        moneyOf(this.control) === null
          ? null
          : this.edgeWords(
              books,
              tallyKey(run.mode, rule, id),
              now,
              // A strategy has one tally and one line: where its parts began at different shares, it tells of the first that grows.
              markets.map(growsFrom).find((from) => from < 1)
            ),
    }))
  }

  /** What a run trades: its strategies, or its one rule on the series that are named for it. */
  private legsOf(run: TradedRun): readonly TradedLeg[] {
    return legsOfRun(run, this.options.series ?? {})
  }

  /** Every market that a run trades, once for each of its strategies. An hour is one market of a ladder rule, and it is there from its last quarter on. */
  private tradedMarkets(run: TradedRun, now: number): TradedMarket[] {
    const specs = [...this.specs.values()]
    return this.legsOf(run).flatMap((leg) => {
      const traded = specs.flatMap((spec) => {
        const market = marketOf(leg, spec)
        return market === null ? [] : [{ leg, spec, market, hour: null }]
      })
      return isLadder(leg.rule) ? hoursOf(leg.rule, traded, now) : traded
    })
  }

  /** Whether the stream lists what the memory of a rule is about: a contract, or an hour by its event. */
  private isListed(market: string): boolean {
    return (
      this.specs.has(market) ||
      [...this.specs.values()].some(({ eventTicker }) => eventTicker === market)
    )
  }

  /**
   * Tells whether a contract is of the same event as this one. The books know every
   * contract with an order or a holding, also one that the stream lists no more because
   * the price has moved away from it.
   */
  private ofSameHour(
    { markets }: Books,
    { eventTicker }: MarketSpec
  ): (ticker: string) => boolean {
    return (ticker) => markets[ticker]?.eventTicker === eventTicker
  }

  /** The tracer of one strategy: each tells its own turns. */
  private tracer(leg: string | null): TurnTracer {
    const name = leg ?? ""
    const known = this.tracers.get(name)
    if (known) return known
    const tracer = new TurnTracer()
    this.tracers.set(name, tracer)
    return tracer
  }

  /**
   * A market as a rule sees it. One strategy of several sees what it bought there
   * itself and its own orders: a rule sells what it finds, so it may only find its
   * own. Without `leg` it is the whole account's. The odds are those that `rule` asks for.
   */
  private viewOf(
    { draft, now }: Look,
    spec: MarketSpec,
    run?: TradedRun,
    leg: string | null = null,
    rule?: Rule
  ): MarketView | null {
    const { engine } = this.options
    const numbers = rule && numbersOf(rule)
    const tails = rule && tailsOf(rule)
    const found =
      numbers === "package" || numbers === "variables"
        ? engine.view(spec.ticker, now)
        : engine.view(spec.ticker, now, numbers, tails)
    if (!found) return null
    if (numbers === "nightly")
      this.nights.set(spec.seriesTicker, found.nightTs ?? null)
    const seen =
      rule && numbers === "package"
        ? withPackageOdds(found, rule, this.options.packageOdds, this.packages)
        : onNight(numbers, found)
    const { ticker } = spec
    const orders = openOrders(draft.ledger).map((one) => this.sent.dated(one))
    if (run && leg !== null)
      return {
        ...seen,
        position: heldByLeg(draft.parts, leg, ticker),
        orders: ordersOfLeg(orders, run, leg, ticker),
      }
    return {
      ...seen,
      // A rule sells what it finds here, so what a person bought by hand is not in it.
      position: heldByBot(draft.shares, ticker),
      orders: orders.filter((one) => one.ticker === ticker),
    }
  }

  /** What a look of a strategy is about: the contract, or of an hour the strike that `lookAtHour` finds. */
  private lookOf(
    look: Look,
    run: TradedRun,
    { leg: { id, rule }, spec, hour }: TradedMarket
  ): MarketLook | null {
    const seen = (one: MarketSpec): MarketView | null =>
      this.viewOf(look, one, run, id, rule)
    if (hour === null) {
      const view = seen(spec)
      return view && { view, isBlind: false, isPartial: false }
    }
    const { draft, limits } = look
    return lookAtHour(
      rule,
      hour,
      this.specs.values(),
      seen,
      ordersOnHour(draft.ledger, run, id, this.ofSameHour(draft, spec)).map(
        (one) => this.sent.dated(one)
      ),
      limits.maxQuoteAgeMs
    )
  }

  /**
   * What the account is worth for the size of an order: its cash, what is open at what
   * it cost, and the cash that is on its way here. That last part only where the order
   * is cut to the cash that is here (`afford`). Anywhere else it would be refused.
   */
  private stakesFrom(
    { draft, coming }: Look,
    run: SavedRun,
    { entry }: Rule
  ): Micros {
    const { cash } = draft.account
    const isCut =
      sizesOf(run).hundredths === true &&
      !(entry.kind === "always" && entry.side === "both")
    return (
      accountValue(cash, openPositions(draft.account)) + (isCut ? coming : 0)
    )
  }

  /**
   * What a strategy may buy on a market: the owner's stake, times the share that it
   * gets there. One result pays or takes everything that the strategies hold on a
   * market. So the stake also counts what the others hold and have on order there.
   * What a person trades there by hand changes no stake. A run that an older bot
   * started goes on as it did: without `ownOnly` the trades by hand count, and without
   * `oneStake` the other strategies do not.
   *
   * A ladder rule has one stake for the hour, so all of that counts on every strike.
   *
   * @param tally What names the measured edge of the strategy.
   * @param view What the strategy sees: its own position.
   * @param held What the account holds there.
   */
  private stakeOf(
    look: Look,
    run: TradedRun,
    {
      leg,
      market,
      tally,
    }: { leg: TradedLeg; market: PlanMarket; tally: string },
    view: MarketView,
    held: Position
  ): EntrySizer | undefined {
    const { draft, now } = look
    const money = moneyOf(this.control)
    const sizes = sizesOf(run)
    if (money === null) return shareSizer(ruleSizer(sizes), market.share)
    const { ticker } = held
    const worth = this.stakesFrom(look, run, leg.rule)
    const from = growsFrom(market)
    const follows = followsEdge(money) && sizes.followsEdge === true
    const { edge, share } = stakeShares(
      market,
      follows ? this.edgeOf(draft, tally, now, from).share : from
    )
    if (isLadder(leg.rule)) {
      const lying = lyingOnHour(
        draft,
        run,
        leg.id,
        sizes,
        this.ofSameHour(draft, view.spec)
      )
      return moneySizer(money, worth, { edge, share, ...lying }, sizes)
    }
    if (leg.id !== null && sizes.oneStake) {
      const others = openOrders(draft.ledger).filter(
        (one) => one.ticker === ticker && legOfOrder(run, one) !== leg.id
      )
      return moneySizer(
        money,
        worth,
        {
          edge,
          share,
          held: atStake(
            sizes.ownOnly ? heldByBot(draft.shares, ticker) : held,
            others
          ),
        },
        sizes
      )
    }
    const stake = moneySizer(money, worth, { edge, share }, sizes)
    if (sizes.ownOnly) return stake
    const byHand = unowned(
      held,
      leg.id === null ? draft.shares : draft.parts,
      ticker
    )
    return byHand.qty === 0
      ? stake
      : sizedWith(stake, together(view.position, byHand))
  }

  /** The book of a market as the next order of this look finds it. Null when there is none. */
  private bookFor({ draft }: Look, view: MarketView): Book | null {
    const book = view.live?.book ?? this.books.get(view.spec.ticker) ?? null
    const left = book === null ? null : (this.venue?.left?.(book) ?? book)
    return bookLeft(view, left, openOrders(draft.ledger))
  }

  private trade(look: Look): void {
    const { draft, now } = look
    const { run } = draft
    if (!run) return
    const money = moneyOf(this.control)
    const sizes = sizesOf(run)
    for (const traded of this.tradedMarkets(run, now)) {
      const { leg, market } = traded
      if (traded.spec.status !== "open") continue
      if (now >= traded.spec.closeTs) continue
      const { rule } = leg
      // Each strategy is measured by itself, so one that loses its edge lowers its own stakes and no others.
      const tally = tallyKey(run.mode, rule, leg.id ?? undefined)
      const seenNow = this.lookOf(look, run, traded)
      if (!seenNow) continue
      const { isBlind, isPartial } = seenNow
      const source = isPaced(rule) ? this.options.live : undefined
      const view = source
        ? pacedView(seenNow.view, source, look.limits.maxQuoteAgeMs)
        : seenNow.view
      const spec = this.specs.get(view.spec.ticker) ?? view.spec
      const window = tradingWindow(rule, spec)
      const { ticker } = spec
      const memory = ruleKey(leg.id, marketKey(rule, spec))
      // The account holds one position on a market for all strategies together, and for a person who trades there by hand.
      const held = draft.account.positions[ticker] ?? flatPosition(ticker)
      const saved = draft.rules[memory] ?? NEW_RULE_STATE
      const before = withoutFuture(rule, saved, view)
      if (before !== saved) draft.rules = { ...draft.rules, [memory]: before }
      const isOld =
        look.limits.maxQuoteAgeMs !== null &&
        view.quoteAgeMs > look.limits.maxQuoteAgeMs
      // What the reason of a look without a decision may go by. Of an hour without known levels it is the view of any contract.
      const known = isOld || isPartial || isBlind ? withoutPrices(view) : view
      // No order can go to that market, or nobody vouches for the price of its coin right now. What is held there can still be sold.
      const hindrance = this.isOutOfReach(draft, spec)
        ? "exchange"
        : (this.options.seriesProblem?.(spec.seriesTicker, now, rule) ??
              null) !== null
          ? "no_odds"
          : isBlind
            ? "no_strike"
            : null
      const mayOpen = this.closingOnly === null && hindrance === null
      const [sent, canceled] = [look.sends.length, look.cancels.length]
      /** The turn that this look tells of, and what it is counted as. */
      let missedTurn: ToldTurn | null = null
      let missedOutcome: TurnOutcome | null = null
      const predict = (
        told: ToldTurn | null,
        outcome: TurnOutcome | null
      ): void => {
        this.predict(look, { leg, view, told, outcome, sent, canceled })
      }
      if (!mayOpen) {
        if (rule.every === undefined)
          this.keepSample(look, {
            ...{ leg, view, before },
            undecided: hindrance ?? "closing_only",
          })
        this.cancelOpening(look, view, rule, held)
        // A rule that buys in turns sells at a stop line only. Its turn stays open until it is too late for it.
        if (hindrance !== null && rule.every !== undefined) {
          const missed =
            this.closingOnly === null
              ? this.tracer(leg.id).look(
                  rule,
                  before,
                  before,
                  view,
                  undefined,
                  { why: hindrance, view: known, whole: view }
                )
              : null
          const outcome = this.tell(look, view, leg, missed)
          this.countTurn(look, memory, leg, window, missed, outcome)
          this.keepTurn(look, leg, missed, outcome)
          this.keepInput(look, { leg, view, before, told: missed, outcome })
          missedTurn = missed
          missedOutcome = outcome
          // What it holds can still go at its line. Whatever else the rule asks for below is not sent.
          if (!leavesAtLine(rule, before, view)) {
            predict(missed, outcome)
            continue
          }
        }
        if (view.position.qty === 0) {
          predict(missedTurn, missedOutcome)
          continue
        }
      }
      const wanted = this.stakeOf(look, run, { leg, market, tally }, view, held)
      // An order that buys at once asks for no more than the book offers at prices that the rule still buys at,
      // without what the orders before it will take. A run that counts keeps the size in its rule.
      const bounded =
        run.counted || !sizes.withinBook
          ? wanted
          : withinBook(wanted, this.bookFor(look, view))
      // A share of a stake or of a book can still end in a part of a contract.
      const sizer = this.wholeOnly.has(ticker)
        ? inWholeContracts(bounded)
        : bounded
      // The strike of an hour that has no new price could be the one to buy. The look waits for it, and then goes by the others.
      const waitsFor =
        isOld || isPartial
          ? view.bid === null && view.ask === null
            ? "no_price"
            : "old_price"
          : (this.venue?.gateway.problem ?? this.positionsProblem) !== null ||
              // An order was refused for lack of money, and the answers that say what is here and what is elsewhere are on their way.
              this.cash.isShort ||
              this.moves.isShort
            ? "exchange"
            : null
      // What the bid of a turn left waits for the same things. Sent now, the order would be refused and the turn used up.
      const bidOver = bidOverTs(rule, before)
      if (
        waitsFor !== null &&
        bidOver !== null &&
        view.orders.length === 0 &&
        now - bidOver < LAST_TRY_MS
      )
        continue
      const turn = turnOf(rule, spec, now)
      // The reading of the index that ends the minute comes a moment after the turn. Only a rule that asks for it waits: the order goes out later.
      // The odds of a package are an answer from a moment ago. At a turn that is one about the minute before, so such a rule always waits for the next, as long as the turn allows: the price of an underlying that is no coin can take a second.
      const isOfPackage = numbersOf(rule) === "package"
      const isMinuteDue =
        turn !== null &&
        rule.entry.kind === "edge" &&
        (isOfPackage || rule.entry.waitsForMinute === true) &&
        waitForMinute(view, turn, isOfPackage ? LAST_TRY_MS : undefined) !==
          null
      const isWaiting =
        isMinuteDue ||
        (waitsFor !== null &&
          turn !== null &&
          // One that buys at every change has the whole turn for it.
          (rule.pace?.entries === "change" || now - turn < LAST_TRY_MS))
      // Without a price the rule leaves its turn open. Decided now, the turn would be used up by an order that cannot go, or by odds without their newest minute.
      // The sale at a stop line waits for none of that: it goes by the bid, and decides no turn.
      const seen =
        isWaiting && !leavesAtLine(rule, before, view)
          ? withoutPrices(view)
          : view
      const step = stepRule(rule, before, seen, sizer)
      if (step.isCapped) this.options.meter?.capped()
      // A run that may only close buys in no turn, so there is no decision to tell.
      const told = mayOpen
        ? this.tracer(leg.id).look(
            rule,
            before,
            step.state,
            seen,
            sizer,
            // In the last second the rule goes by an old price, or by the other strikes. When it buys nothing then, the price is still the reason.
            isWaiting || isOld || isPartial
              ? { why: waitsFor ?? "not_seen", view: known, whole: view }
              : null
          )
        : null
      let outcome = this.tell(look, view, leg, told)
      if (step.state !== before)
        draft.rules = { ...draft.rules, [memory]: step.state }
      const { trade } = step.state
      // The rule has to get out, and without a bid it does not even ask for a sale.
      if (
        trade !== null &&
        trade.leaving !== null &&
        view.position.qty !== 0 &&
        view.orders.length === 0 &&
        bestBid(trade.side, view) === null
      )
        this.keep(look, spec, NOBODY_BIDS)
      // An order of one strategy of several names it: <run>-<strategy>-<market>-<number>.
      const commands = commandsOf(orderPrefix(run.id, leg.id), step, now)
      // Two orders that quote both sides belong together: one that is made smaller alone would be a bet on the other.
      const isAlone = commands.filter(({ kind }) => kind === "place").length < 2
      for (const planned of commands) {
        if (planned.kind === "cancel") {
          this.cancel(look, planned.clientId)
          this.keepDecision(look, leg, before, seen, {
            ...{ clientId: planned.clientId, kind: "cancel" },
            ...{ price: null, qty: null },
            reason: planned.reason,
          })
          continue
        }
        // A buy of a rule that buys in turns is no sale, also when it sets off what the strategy holds.
        const { isSale, isClosing } = roleOf(
          planned.request,
          rule,
          view.position,
          held
        )
        const opensNothing = isSale || isClosing
        if (!mayOpen && !opensNothing) {
          this.freeTurn(look, spec, before, leg)
          continue
        }
        const fitted =
          money !== null && !opensNothing && isAlone
            ? this.fit(look, view, planned, money, leg)
            : planned
        if (fitted === null) {
          if (outcome !== null) outcome = isOld ? "old_price" : "limit"
          this.freeTurn(look, spec, before, leg)
          continue
        }
        const command = isSale ? this.sale(look, spec, fitted) : fitted
        if (command === null) continue
        // Before hundredths, an order that the cash did not cover was refused. A run from then goes on that way.
        const afforded =
          !opensNothing && isAlone && sizes.hundredths
            ? this.afford(look, view, command, this.stepOn(run, ticker))
            : { command, short: null }
        const { request } = afforded.command
        const check = checkOrder(
          request,
          this.contextOf(look, spec, view.quoteAgeMs)
        )
        // The check asks this only of what adds contracts. A buy that sets off what is held adds none.
        const oldPrice = isSale
          ? null
          : oldPriceProblem(view.quoteAgeMs, look.limits)
        const obstacle = request.reduceOnly
          ? null
          : (oldPrice ??
            this.venue?.gateway.problem ??
            (opensNothing ? null : this.positionsProblem) ??
            // It could not leave, and while it waits the rule cannot sell what it holds.
            (this.isLogDown && view.position.qty !== 0 ? NO_LOG : null))
        const refusal = check.ok ? obstacle : check.reason
        if (refusal !== null) {
          if (request.reduceOnly) this.keep(look, spec, refusal, request)
          else
            this.refuse(
              look,
              view,
              request,
              (check.ok ? null : afforded.short) ?? refusal,
              leg,
              !check.ok && check.forMoney,
              isSale
            )
          if (outcome !== null)
            outcome = isOld ? "old_price" : check.ok ? "exchange" : "limit"
          if (!request.reduceOnly) this.freeTurn(look, spec, before, leg)
          continue
        }
        // An id that was used before is never sent again, whatever asks for it.
        const ledger = startOrder(draft.ledger, afforded.command, now, isSale)
        if (ledger === null) continue
        draft.ledger = ledger
        draft.markets = { ...draft.markets, [ticker]: spec }
        // What waits for the log before it leaves has its line there: a sale that waits at the target too.
        if (!request.reduceOnly) this.signal(look, view, request, leg.id)
        // That sale opens nothing, although it goes without `reduceOnly`.
        if (!isSale) {
          // A rule without turns tries again by itself after a short pause.
          if (turn !== null)
            this.tries.set(request.clientId, { memory, before, turn })
          this.count(look, window, leg.id, "ordered")
          // The bid of the turn was refused, and a look later there is money for the turn after all.
          if (turn !== null) {
            const side = request.book === "bid" ? "yes" : "no"
            draft.edge = unnoteUnbought(
              draft.edge,
              ticker,
              signalName(run, leg, spec, side, now)
            )
          }
          // A rule without turns looks all the time, so only its looks that buy are measured.
          if (told === null)
            draft.speed = countSpeed(draft.speed, now, latenessOf(view))
          // What the rule expects of this order, so that its result can be held against it.
          draft.edge = noteOpening(
            draft.edge,
            request.clientId,
            tally,
            expectedEdge(rule, request.book === "bid" ? "yes" : "no", view)
          )
        }
        const order = ledger[request.clientId]?.order
        if (order) this.remember(look, order)
        if (request.reduceOnly) this.unsold.delete(ticker)
        this.options.orderClock?.decided(
          request.clientId,
          coinOf(spec),
          view.indexTs,
          request.reduceOnly ? undefined : now
        )
        look.sends.push(request)
        this.keepDecision(look, leg, before, seen, {
          ...{ clientId: request.clientId, kind: isSale ? "sell" : "buy" },
          ...{ price: request.price, qty: request.qty },
          reason: request.reason,
        })
      }
      // A turn that was given back after a refusal for lack of money is counted already.
      const isAgain = this.againAt.get(memory) === turn
      if (!isAgain) this.countTurn(look, memory, leg, window, told, outcome)
      this.keepTurn(look, leg, told, outcome)
      this.keepInput(look, { leg, view, before, told, outcome })
      predict(told ?? missedTurn, outcome ?? missedOutcome)
      if (rule.every === undefined && mayOpen)
        this.keepSample(look, {
          ...{ leg, view, before, sizer, undecided: waitsFor },
        })
    }
  }

  /**
   * Notes what one strategy decided by on one market in this look. It only keeps what is there already: the rest happens
   * after the orders have left.
   */
  private predict(
    look: Look,
    about: {
      leg: TradedLeg
      view: MarketView
      told: ToldTurn | null
      outcome: TurnOutcome | null
      /** How many orders and cancels the look had before this market. */
      sent: number
      canceled: number
    }
  ): void {
    const { run } = look.draft
    if (!this.options.predictions || !run) return
    const { leg, view, told, outcome, sent, canceled } = about
    const decisionOf = look.sends.slice(sent).map(({ clientId }) => clientId)
    const of = { runId: run.id, leg: leg.id, rule: leg.rule }
    if (told !== null && outcome !== null) {
      const { earlier, reading } = told
      look.predicted.push({
        ...{ ...of, view: earlier ?? view, use: "turn", turn: reading.turn },
        ...{ outcome, decisionOf: earlier ? [] : decisionOf },
      })
      if (!earlier) return
      // The turn was over before this look. What the look itself did goes by what it saw.
    }
    const use =
      decisionOf.length > 0
        ? "order"
        : look.cancels.length > canceled
          ? "cancel"
          : leg.rule.every === undefined &&
              isFirstOfMinute(this.predictedAt, look.now, leg, view)
            ? "sample"
            : null
    if (use === null) return
    look.predicted.push({
      ...{ ...of, view, use, turn: null, outcome: null, decisionOf },
    })
  }

  /** Hands over what the look decided by. It comes after the orders of the look, and nobody waits for it. */
  private tellPredictions({ predicted }: Look): void {
    const { predictions } = this.options
    if (!predictions) return
    for (const seen of predicted) quietly(() => predictions(seen))
  }

  /** What a rule with a pace saw when it did something. Written once it is saved, and nobody waits for it. */
  private keepDecision(
    { draft: { run }, now, after }: Look,
    { id, rule }: TradedLeg,
    state: RuleState,
    view: MarketView,
    made: Pick<DecisionMade, "clientId" | "kind" | "price" | "qty" | "reason">
  ): void {
    const { decisions, live } = this.options
    if (!decisions || !live || !run || !isPaced(rule)) return
    const trigger = triggerWords(live.triggerOf(view.spec.ticker), now)
    const all = { ...made, runId: run.id, leg: id, state, trigger }
    after.push(() => {
      decisions(savedDecision(rule, view, all))
    })
  }

  private keepTurn(
    { draft: { run }, after }: Look,
    { id }: TradedLeg,
    told: ToldTurn | null,
    outcome: TurnOutcome | null
  ): void {
    if (told === null || outcome === null || !run) return
    const { ticker, turn } = told.reading
    const kept = { runId: run.id, leg: id, ticker, turn, outcome }
    after.push(() => this.options.turns?.(kept))
  }

  /** The same turn with what it was decided by, for studies. */
  private keepInput(
    look: Look,
    {
      leg,
      view,
      before,
      told,
      outcome,
    }: Judged & { told: ToldTurn | null; outcome: TurnOutcome | null }
  ): void {
    if (told === null || outcome === null) return
    const { words, reading } = told
    this.study(look, { leg, view, before }, { outcome, words, reading })
  }

  /** A rule without turns decides at every look. One of them a minute is kept, with what the rule says to a purchase at that moment. */
  private keepSample(
    look: Look,
    {
      sizer,
      undecided,
      ...judged
    }: Judged & { sizer?: EntrySizer; undecided: string | null }
  ): void {
    if (!this.options.study) return
    const { leg, view } = judged
    if (!isFirstOfMinute(this.sampled, look.now, leg, view)) return
    quietly(() => {
      const turn = judgeTurn(leg.rule, view, look.now, sizer)
      this.study(look, judged, {
        outcome: null,
        words: undecided,
        reading: turnReading(leg.rule, view, look.now, turn),
      })
    })
  }

  private study(
    { draft: { run }, now, after }: Look,
    { leg, view, before }: Judged,
    decision: Pick<TurnNote, "outcome" | "words" | "reading">
  ): void {
    const { study } = this.options
    if (!study || !run) return
    quietly(() => {
      // Now and not after the save: the past that the view looks up moves on.
      const note: TurnNote = {
        ...{ kind: "turn", ts: now, runId: run.id, leg: leg.id },
        ticker: decision.reading.ticker,
        ...decision,
        input: turnInput(leg.rule, view, before.entries),
      }
      after.push(() => quietly(() => study(note)))
    })
  }

  /** Tells what became of a turn, in the live log and on the page. Gives back what it counts as. */
  private tell(
    look: Look,
    view: MarketView,
    { id, rule, markets }: TradedLeg,
    told: ToldTurn | null
  ): TurnOutcome | null {
    if (told === null) return null
    const { draft, now } = look
    this.trace(look, "minute", view.spec.ticker, told.words)
    look.after.push(() => {
      const turn: BotTurn = {
        ...told.reading,
        ...(id !== null && { leg: id }),
        refused: null,
        ...lateness(view),
      }
      // A look at an hour that is taken again can be about another strike. It is the same look.
      const { eventTicker } = view.spec
      const others = isLadder(rule)
        ? this.decided.filter(
            (one) =>
              (one.leg ?? null) !== id ||
              one.turn !== turn.turn ||
              this.specs.get(one.ticker)?.eventTicker !== eventTicker
          )
        : this.decided
      this.decided = withTurn(others, turn, markets.length)
    })
    if (told.reading.sides.length > 0)
      draft.speed = countSpeed(draft.speed, now, latenessOf(view))
    return told.outcome
  }

  /**
   * A sale of a strategy, as large as the account can make it. The exchange keeps
   * one position for each market. Where another strategy or a person took the
   * other side there is less to sell than this one bought, or nothing, and a sale
   * may never open a position. What does not go is held to the result, and each
   * strategy gets the result of what it bought. Null when nothing can be sold.
   */
  private sale(
    look: Look,
    spec: MarketSpec,
    command: NewOrder
  ): NewOrder | null {
    const { draft } = look
    const { request } = command
    const held = draft.account.positions[spec.ticker]?.qty ?? 0
    const qty = sellable(request, held, openOrders(draft.ledger))
    if (qty >= request.qty) return command
    if (qty > 0) return { ...command, request: { ...request, qty } }
    const isByHand = heldByBot(draft.shares, spec.ticker).qty !== held
    this.keep(look, spec, isByHand ? SOLD_BY_HAND : NETTED, request)
    return null
  }

  /**
   * An order that was not sent bought nothing, so it is none of the buys that the rule
   * may make in the window, and the rule does not pause after it. Its turn is over.
   */
  private freeTurn(
    { draft, now }: Look,
    spec: MarketSpec,
    { entries }: RuleState,
    { id, rule }: TradedLeg
  ): void {
    const { every } = rule
    const memory = ruleKey(id, marketKey(rule, spec))
    const state = draft.rules[memory]
    if (every === undefined || state === undefined) return
    const turn = now - sinceTurn(every * 1_000, spec.closeTs, now)
    draft.rules = {
      ...draft.rules,
      [memory]: { ...state, entries, pausedUntil: turn + every * 1_000 },
    }
  }

  /**
   * The same order, as large as the limits allow. Null when what is left of it
   * would be below the smallest trade: that is written down like any other no.
   * One that does not fit at all comes back as it is, for the gate to refuse.
   */
  private fit(
    look: Look,
    view: MarketView,
    command: NewOrder,
    money: BotMoney,
    leg: TradedLeg
  ): NewOrder | null {
    const { account, run } = look.draft
    const { minTrade } = tradeBounds(
      money,
      run
        ? this.stakesFrom(look, run, leg.rule)
        : accountValue(account.cash, openPositions(account))
    )
    const { spec, quoteAgeMs } = view
    const { request } = command
    const context = this.contextOf(look, spec, quoteAgeMs)
    const fitted = fitTrade(
      request,
      context,
      minTrade,
      this.stepOn(run, spec.ticker)
    )
    const why = (limit: string): string =>
      sentence(limit) +
      (lacksCash(request, context) ? moreWords(look.coming) : "")
    if (!fitted.ok) {
      if (!fitted.isBelowSmallest) return command
      this.refuse(look, view, request, why(fitted.reason), leg, true)
      return null
    }
    const { qty, cut } = fitted
    if (qty === request.qty) return command
    // Without a limit to name, only the room for rounding came off.
    if (cut !== null)
      this.trace(
        look,
        "order",
        spec.ticker,
        `Made smaller to fit your limits: ${contractsText(request.qty)} contracts became ${contractsText(qty)}. ${why(cut)}`
      )
    return { ...command, request: { ...request, qty } }
  }

  /**
   * An order that opens, made to fit the cash that is there: fewer contracts at the
   * same limit. Kalshi's documents do not say which price it holds back for an
   * order, so the bot counts the order's own limit and the fee at that price.
   *
   * `short` says in dollars and cents why nothing can be bought, when the cash that
   * is free does not pay for the smallest order. Orders that are open hold cash too,
   * one of the same look as well.
   *
   * @param step The smallest order there, and what a larger one is made smaller by: `stepOn`.
   */
  private afford(
    look: Look,
    { spec, quoteAgeMs }: MarketView,
    command: NewOrder,
    step: Qty
  ): { command: NewOrder; short: string | null } {
    const { request } = command
    const context = this.contextOf(look, spec, quoteAgeMs)
    // Only the cash is this step's business. What a limit of the owner's refuses stays refused.
    if (!lacksCash(request, context)) return { command, short: null }
    const { account } = context
    const fitted = fitOrder(request, context, step)
    if (fitted.ok)
      return {
        command: { ...command, request: { ...request, qty: fitted.qty } },
        short: null,
      }
    const more = moreWords(look.coming)
    const { cash } = look.draft.account
    if (account.cash < cash)
      return {
        command,
        short: `Kalshi refuses the order for lack of money, and the account shows ${dollarWords(cash)}. An order that someone has waiting holds money back.${more}`,
      }
    // Rounded so that the text never shows enough money for the order.
    const cent = DOLLAR / 100
    const down = (money: Micros): string =>
      dollarWords(Math.max(0, Math.floor(money / cent)) * cent)
    const free = freeCash(
      account,
      totalRisk(openPositions(account), context.orders, this.feesOf(look.draft))
    )
    const there =
      free < cash
        ? `${down(free)} of the ${down(cash)} in cash is free. Open orders hold the rest.`
        : `${down(cash)} is there.`
    const least = stakeOf({ ...request, qty: step }, spec.fees)
    const smallest = step === 1 ? "a hundredth of a contract" : "one contract"
    return {
      command,
      short: `${there} The smallest order, ${smallest}, costs ${dollarWords(Math.ceil(least / cent) * cent)} with its fee.${more}`,
    }
  }

  /** Something held was to be sold and is not. Said once for each reason, and part of the status until a sale goes out. */
  private keep(
    look: Look,
    spec: MarketSpec,
    reason: string,
    request?: OrderRequest
  ): void {
    const { ticker } = spec
    const why = sentence(reason)
    const key = withoutNumbers(why)
    if (this.unsold.get(ticker)?.key === key) return
    this.unsold.set(ticker, {
      key,
      words: `What is held on ${ticker} cannot be sold. ${why}`,
    })
    this.trace(
      look,
      "order",
      ticker,
      request ? refusedWords(spec, request, why) : `Not sold. ${why}`,
      "warn"
    )
  }

  /**
   * Cancels what waits on a market and could open something there, for the
   * strategy or for the account.
   *
   * @param held What the account holds on the market.
   */
  private cancelOpening(
    look: Look,
    { orders, position }: MarketView,
    rule: Rule,
    held: Position
  ): void {
    for (const {
      clientId,
      ticker,
      status,
      book,
      qty,
      filledQty,
      reduceOnly,
    } of orders) {
      const rest = { book, qty: qty - filledQty, reduceOnly }
      // An order on another strike of the hour closes nothing on this one.
      const part = ticker === held.ticker ? position : flatPosition(ticker)
      const { isSale, isClosing } = roleOf(rest, rule, part, held)
      if (
        status === "resting" &&
        !isSale &&
        !isClosing &&
        this.isDue(`cancel:${clientId}`, look.now, AGAIN_MS)
      )
        this.cancel(look, clientId)
    }
  }

  private cancel(look: Look, clientId: string): void {
    const order = look.draft.ledger[clientId]?.order
    if (!order || look.cancels.some((one) => one.clientId === clientId)) return
    // From here on it is not renewed, so it ends within seconds even if the cancel gets lost.
    look.draft.ledger = endOrder(look.draft.ledger, clientId, look.now)
    look.cancels.push(order)
  }

  /** Without a run that may trade: everything that waits has to go, and what is held is sold if the owner asked for that. */
  private windDown(look: Look): void {
    const { draft, now } = look
    for (const order of openOrders(draft.ledger))
      if (
        order.status === "resting" &&
        this.isDue(`cancel:${order.clientId}`, now, AGAIN_MS)
      )
        this.cancel(look, order.clientId)

    const { run } = draft
    const reason = run?.stopReason ?? null
    const isBooksSound =
      reason !== "position_mismatch" && reason !== "unknown_order"
    if (
      !run ||
      run.endedTs === null ||
      !this.control.flattenOnStop ||
      !isBooksSound ||
      this.phase !== "holding" ||
      this.venueState !== "ready" ||
      // It goes on, with another strategy or by itself after an end over something it could not know. That is no stop, so what it holds stays.
      this.mayStart(run, now).ok
    )
      return
    for (const position of openPositions(draft.account)) {
      const { ticker } = position
      // What a person bought there by hand is not the bot's to sell.
      const own = heldByBot(draft.shares, ticker).qty
      const qty =
        position.qty > 0
          ? Math.max(0, Math.min(position.qty, own))
          : Math.min(0, Math.max(position.qty, own))
      if (qty === 0) continue
      // The books know a market that the stream has not listed yet, or no longer lists.
      const spec = this.specs.get(ticker) ?? draft.markets[ticker]
      if (!spec || spec.status !== "open" || now >= spec.closeTs) continue
      if (openOrders(draft.ledger).some((one) => one.ticker === ticker))
        continue
      if (!this.isDue(`flatten:${ticker}`, now, AGAIN_MS)) continue
      const view = this.specs.has(ticker) ? this.viewOf(look, spec) : null
      if (!view) {
        this.keep(look, spec, NO_PRICES)
        continue
      }
      const request = flattenRequest(run.id, view, { ...position, qty })
      if (!request) {
        this.keep(look, spec, NOBODY_BIDS)
        continue
      }
      const check = checkOrder(
        request,
        this.contextOf(look, spec, view.quoteAgeMs)
      )
      if (!check.ok) {
        this.keep(look, spec, check.reason, request)
        continue
      }
      const ledger = startOrder(draft.ledger, { request, until: null }, now)
      if (ledger === null) continue
      draft.ledger = ledger
      const order = ledger[request.clientId]?.order
      if (order) this.remember(look, order)
      this.unsold.delete(ticker)
      look.sends.push(request)
    }
  }

  /**
   * Orders that were saved and could not be sent in time were never sent at all.
   * That is known, so they end here. Where something is held they end at once: no
   * stop and no other sale is decided on a market while an order is on its way.
   */
  private giveUpUnsent(now: number): void {
    const { answerMs } = this.timing
    const held = new Set(
      this.saved
        ? openPositions(this.saved.account).map(({ ticker }) => ticker)
        : []
    )
    this.unsent = this.unsent.filter(({ request, since }) => {
      const last = request.expiresTs ?? since + answerMs
      if (now < last - 1_000 && !held.has(request.ticker)) return true
      this.giveUp(
        request,
        since,
        now,
        request.reduceOnly
          ? "It was never sent: the exchange could not be reached in time."
          : "It was never sent: the signal log could not be written in time.",
        this.isLogDown
      )
      return false
    })
  }

  private giveUp(
    request: OrderRequest,
    since: number,
    now: number,
    error: string,
    isUnsaved = false
  ): void {
    this.neverSent.set(request.clientId, isUnsaved)
    this.inbox.push({
      kind: "order",
      order: {
        ...request,
        orderId: null,
        status: "rejected",
        filledQty: 0,
        avgPrice: null,
        fees: 0,
        createdTs: since,
        updatedTs: now,
        error,
      },
    })
  }

  /** An order that waited while its run ended is not sent for the next one. */
  private giveUpOutlived(saved: Books, now: number): void {
    const { run } = saved
    const active = run?.endedTs === null ? run.id : null
    this.unsent = this.unsent.filter(({ request, since }) => {
      if (request.reduceOnly) return true
      if (this.runOf(saved, request.clientId) === active) return true
      this.giveUp(request, since, now, "It was never sent: its run had ended.")
      return false
    })
  }

  /** Sends what can only make a position or a waiting order smaller. The state is saved, and that is all it needs. */
  private sendClosing(look: Look): void {
    const gateway = this.venue?.gateway
    if (!gateway || this.venueState !== "ready") return
    this.place(gateway, ({ reduceOnly }) => reduceOnly)
    for (const order of look.cancels)
      gateway.cancel(order).catch((error: unknown) => {
        // The order is not renewed any more, and the rule asks again while it is there.
        if (this.isDue(`cancel failed:${order.clientId}`, look.now, HOUR_MS))
          this.say(
            "warn",
            "cancel_unconfirmed",
            `A cancel on ${order.ticker} is not confirmed. ${sentence(reasonOf(error))}`
          )
      })
  }

  /** Sends the orders of this look that match, and those from before that are still waiting. */
  private place(
    gateway: OrderGateway,
    isWanted: (request: OrderRequest) => boolean
  ): void {
    const tell = this.teller()
    const going = this.unsent.filter(({ request }) => isWanted(request))
    this.unsent = this.unsent.filter(({ request }) => !isWanted(request))
    for (const { request, since, savingMs } of going) {
      this.options.meter?.left(request.clientId)
      if (this.options.orderClock)
        this.waited.set(request.clientId, this.savingMs - savingMs)
      this.tellSent(request)
      gateway.place(request).then(tell, (error: unknown) => {
        if (this.isDue("send failed", since, 60_000))
          this.say(
            "error",
            "order_not_sent",
            `An order on ${request.ticker} could not be sent. ${sentence(reasonOf(error))} The exchange is asked whether it arrived.`
          )
        // It may have left or not. Only the exchange can say.
        tell({
          ...request,
          orderId: null,
          status: "unknown",
          filledQty: 0,
          avgPrice: null,
          fees: 0,
          createdTs: since,
          updatedTs: since,
          error: null,
        })
      })
    }
  }

  /** Said when an order leaves, and not when it is decided: until then it may still be given up. */
  private tellSent(request: OrderRequest): void {
    const { saved } = this
    const { clientId, ticker } = request
    const spec = saved?.markets[ticker] ?? this.specs.get(ticker)
    if (!saved || !spec) return
    const reduceOnly = isSaleOrder(saved.ledger[clientId] ?? { order: request })
    const text = sentWords(spec, { ...request, reduceOnly })
    this.options.trace?.(
      { level: "info", kind: "order", ticker, text },
      this.runOf(saved, clientId)
    )
  }

  /** Takes in the answers of the gateway that is in use now, and only while it is. */
  private teller(): (order: Order) => void {
    const { venue } = this
    return (order) => {
      if (this.venue === venue) this.inbox.push({ kind: "order", order })
    }
  }

  /** Sends everything else. It leaves once its signal is in the log, so that nobody can say later that it was made up. */
  private sendOpening(look: Look): void {
    const { saved } = this
    const gateway = this.venue?.gateway
    if (!gateway || !saved || this.venueState !== "ready") return
    this.giveUpOutlived(saved, look.now)
    // A group made while this look was saved is not saved yet. No order goes into it before the next look.
    if ([...this.ownGroups].every((id) => saved.groups.includes(id)))
      this.place(gateway, () => true)
    const tell = this.teller()
    for (const { order, expiresTs } of look.renews)
      gateway.renew(order, expiresTs).then(tell, () => {
        // One that could not be renewed ends on time.
      })
  }

  /* The signal log */

  /** Gives a line its place in the chain. It reaches the log after the state is saved and before any order leaves. */
  private line(look: Look, line: SignalLine): number {
    const { signals } = look.draft
    const entry = chainSignal(signals.head, line)
    look.draft.signals = {
      ...signals,
      head: { seq: entry.seq, hash: entry.hash },
      outbox: [...signals.outbox, entry],
    }
    return entry.seq
  }

  private watch(look: Look, watched: WatchedSignal): void {
    const { signals } = look.draft
    look.draft.signals = {
      ...signals,
      watching: [...signals.watching, watched],
    }
  }

  private signalLine(
    { draft, now, coming }: Look,
    view: MarketView & Pick<LiveView, "nightTs"> & PackageView,
    request: OrderRequest,
    leg: string | null
  ): Extract<SignalLine, { kind: "signal" }> {
    const { spec } = view
    const book = this.books.get(spec.ticker)
    const isKnown = (odds: number | null): odds is number =>
      odds !== null && odds >= 0 && odds <= 1
    // Only the blended odds rest on a trust. Odds with other tails have none, and a package has a trust of its own.
    const through =
      isKnown(view.blended) && !view.isOfPackage
        ? this.options.learnedThrough?.(
            spec.seriesTicker,
            view.nightTs == null ? undefined : "nightly"
          )
        : undefined
    return {
      kind: "signal",
      ts: now,
      runId: draft.run?.id ?? "",
      ...(leg !== null && { leg }),
      ticker: spec.ticker,
      closeTs: spec.closeTs,
      side: request.book === "bid" ? "yes" : "no",
      reason: request.reason,
      quote: {
        ts: Number.isFinite(view.quoteAgeMs) ? now - view.quoteAgeMs : 0,
        bid: view.bid,
        bidQty: view.bidQty,
        ask: view.ask,
        askQty: view.askQty,
      },
      book: book ? seenBook(book) : null,
      model: isKnown(view.model) ? view.model : null,
      blended: isKnown(view.blended) ? view.blended : null,
      index: view.past.index(0),
      ...lateness(view),
      ...(view.nightTs != null && { nightTs: view.nightTs }),
      ...(through !== undefined && { through }),
      worth:
        accountValue(draft.account.cash, openPositions(draft.account)) + coming,
      order: null,
      refused: null,
    }
  }

  private signal(
    look: Look,
    view: MarketView,
    request: OrderRequest,
    leg: string | null
  ): void {
    const { clientId, book, price, qty, expiresTs } = request
    const { ticker, closeTs } = view.spec
    const seq = this.line(look, {
      ...this.signalLine(look, view, request, leg),
      order: { clientId, book, price, qty, expiresTs },
    })
    const { signals } = look.draft
    look.draft.signals = {
      ...signals,
      refused: without(signals.refused, new Set([ticker])),
    }
    look.draft.signalOf = { ...look.draft.signalOf, [clientId]: seq }
    this.watch(look, {
      seq,
      ts: look.now,
      ticker,
      closeTs,
      clientId,
      isOver: false,
      quoted: [],
    })
  }

  /**
   * A signal that the limits turned down is written down once for each reason, not at every try. A rule that buys in turns decides anew in each, so there it is once for each turn.
   *
   * @param forMoney Whether money alone stood in the way. Then the signal still counts in the measure of the edge.
   * @param isSale Whether it is a sale that waits at the target. It buys nothing, whatever stood in the way.
   */
  private refuse(
    look: Look,
    view: MarketView,
    request: OrderRequest,
    reason: string,
    leg: TradedLeg,
    forMoney = false,
    isSale = false
  ): void {
    const { ticker, closeTs } = view.spec
    const side = request.book === "bid" ? "yes" : "no"
    if (forMoney && !isSale) this.countUnbought(look, view, side, leg)
    const { every } = leg.rule
    const turn =
      every === undefined
        ? ""
        : `${look.now - sinceTurn(every * 1_000, closeTs, look.now)} `
    // Each strategy is told no for itself.
    const whose = leg.id === null ? "" : `${leg.id} `
    const key = `${whose}${turn}${side}: ${withoutNumbers(reason)}`
    look.after.push(() => {
      this.decided = refusedTurn(this.decided, ticker, leg, sentence(reason))
    })
    const known = look.draft.signals.refused[ticker] ?? []
    if (known.includes(key)) return
    this.trace(
      look,
      "order",
      ticker,
      refusedWords(
        view.spec,
        { ...request, reduceOnly: isSale },
        sentence(reason)
      ),
      "warn"
    )
    const seq = this.line(look, {
      ...this.signalLine(look, view, request, leg.id),
      refused: reason,
    })
    const { signals } = look.draft
    look.draft.signals = {
      ...signals,
      refused: { ...signals.refused, [ticker]: [...known, key] },
    }
    this.watch(look, {
      seq,
      ts: look.now,
      ticker,
      closeTs,
      clientId: null,
      isOver: true,
      quoted: [],
    })
  }

  /** Writes down the quote 1, 3 and 5 minutes after every signal. */
  private watchSignals(look: Look): void {
    const { now } = look
    const { quoteSlackMs } = this.timing
    for (const watched of look.draft.signals.watching) {
      const quoted = [...watched.quoted]
      for (const afterMs of QUOTE_AFTER_MS) {
        const due = watched.ts + afterMs
        if (quoted.includes(afterMs) || now < due) continue
        const quote = this.quotes.get(watched.ticker)
        const why =
          due >= watched.closeTs
            ? "The market had closed."
            : now - due > quoteSlackMs
              ? "The bot was not looking at that moment."
              : !quote
                ? "There was no price."
                : due - confirmedTs(quote) > quoteSlackMs
                  ? "The newest price was too old."
                  : null
        this.line(look, {
          kind: "quote",
          ts: now,
          signal: watched.seq,
          ticker: watched.ticker,
          afterMs,
          quote:
            why === null && quote
              ? {
                  ts: confirmedTs(quote),
                  bid: quote.bid,
                  bidQty: quote.bidQty,
                  ask: quote.ask,
                  askQty: quote.askQty,
                }
              : null,
          why,
        })
        quoted.push(afterMs)
      }
      if (quoted.length === watched.quoted.length) continue
      const { signals } = look.draft
      look.draft.signals = {
        ...signals,
        watching: signals.watching
          .map((one) => (one.seq === watched.seq ? { ...one, quoted } : one))
          .filter(isWatched),
      }
    }
  }

  /**
   * After the log turned out to hold a line that is not ours: first the break is
   * noted, then the old files are put aside (`flushSignals`), then the lines
   * that wait begin a new log. Each step is saved before the next one, so a
   * restart goes on where this one stopped.
   */
  private mendSignals(look: Look): void {
    const { draft, now } = look
    const { signalBreak } = draft
    if (signalBreak === null) {
      if (this.conflict !== null)
        draft.signalBreak = { ts: now, why: this.conflict }
      return
    }
    this.alarm ??= signalBreak.why
    if (this.asideSince !== signalBreak.ts) return
    draft.signals = newChain(draft.signals)
    // The signals in the old log are not followed any further. Those that begin the new one have a new number.
    draft.signalOf = Object.fromEntries(
      draft.signals.outbox.flatMap(({ seq, line }) =>
        line.kind === "signal" && line.order ? [[line.order.clientId, seq]] : []
      )
    )
    draft.signalBreak = null
    look.after.push(() => {
      this.conflict = null
      this.asideSince = null
      this.say(
        "warn",
        "signal_log_restarted",
        `A new signal log begins. The old one is kept in ${oldSignalsFolder(this.options.viewer, signalBreak.ts)}.`
      )
    })
  }

  private async flushSignals(now: number): Promise<boolean> {
    const { saved } = this
    if (!saved) return true
    const { signalBreak } = saved
    if (signalBreak === null && saved.signals.outbox.length === 0) return true
    const { store, viewer } = this.options
    try {
      if (signalBreak !== null) {
        // The files are moved under the lease only.
        if (saved.lease.leaseUntil === 0) return false
        // It ends at its next file, because of the break.
        if (this.logKeeper.isWorking) return false
        if (this.asideSince !== signalBreak.ts)
          this.putAside(signalBreak.ts, now)
        return false
      }
      // Known to be refused: the next look begins a new log.
      if (this.conflict !== null) return false
      await appendSignals(store, viewer, saved.signals.outbox, this.logTail)
    } catch (error) {
      const why = sentence(reasonOf(error))
      if (error instanceof SignalConflict) {
        this.alarm = why
        this.conflict = why
      }
      this.trouble = `The signal log could not be written. ${why}`
      if (this.isDue("signal log failed", now, 60_000))
        this.say("error", "signal_log_failed", this.trouble)
      return false
    }
    // Still in the saved state until the next save, which is harmless: adding a line twice changes nothing.
    this.saved = { ...saved, signals: { ...saved.signals, outbox: [] } }
    // So that alone is no reason to save again.
    this.savedText = textOf(this.saved)
    return true
  }

  /**
   * Puts the old signal log into a folder of its own, beside the looks. After
   * years the log has many files, and moving them takes minutes. In that time
   * the bot goes on reading its commands, renewing its lease and writing its
   * status. `mendSignals` begins the new log once this is done.
   */
  private putAside(ts: number, now: number): void {
    if (this.asideWork !== null) return
    // After a failure the next try waits a little, so that a store in trouble is not asked at every look.
    if (!this.isDue("signals aside", now, ASIDE_RETRY_MS)) return
    const { store, viewer } = this.options
    const { session } = this
    const isMine = (): boolean => this.session === session && this.isHolding
    this.asideWork = putSignalsAside(store, viewer, ts, isMine)
      .then(
        (isDone) => {
          if (isDone && isMine()) this.asideSince = ts
        },
        (error: unknown) => {
          this.say(
            "error",
            "signal_log_failed",
            `The old signal log could not be put aside. ${sentence(reasonOf(error))} The bot tries again.`
          )
        }
      )
      .finally(() => {
        this.asideWork = null
      })
  }

  /* Housekeeping */

  /** Forgets the markets that are long over, so that the state does not grow for ever. */
  private retire(look: Look): void {
    const { draft, now } = look
    if (!this.isDue("retire", now, 60_000)) return
    const open = new Set(openOrders(draft.ledger).map(({ ticker }) => ticker))
    const gone = new Set<string>()
    const shared = new Set([
      ...sharedMarkets(draft.shares),
      ...sharedMarkets(draft.parts),
    ])
    for (const [ticker, spec] of Object.entries(draft.markets)) {
      if (now < spec.closeTs + this.timing.retireMs) continue
      if ((draft.account.positions[ticker]?.qty ?? 0) !== 0) continue
      if (shared.has(ticker)) continue
      if (draft.results[ticker] || open.has(ticker)) continue
      if (draft.signals.watching.some((one) => one.ticker === ticker)) continue
      const { orders, fills } = draft.unsaved
      if ([...orders, ...fills].some((one) => one.ticker === ticker)) continue
      gone.add(ticker)
    }
    for (const ticker of this.results.keys())
      if (!draft.markets[ticker] && !this.specs.has(ticker))
        this.results.delete(ticker)
    this.forgetUnused(look)
    // A signal without an order waits for its result as long as a traded market does, and while its market is listed.
    // The list alone will not do: it is empty when the bot's program has just started.
    draft.edge = forgetUnbought(
      draft.edge,
      (ticker, closeTs) =>
        now < closeTs + this.timing.retireMs ||
        this.specs.has(ticker) ||
        this.results.has(ticker) ||
        draft.markets[ticker] !== undefined
    )
    if (gone.size === 0) return
    const fillIds = new Set(
      [...gone].flatMap((ticker) => draft.fills[ticker] ?? [])
    )
    draft.account = forgetMarkets(draft.account, gone, fillIds)
    draft.ledger = Object.fromEntries(
      Object.entries(draft.ledger).filter(
        ([, { order }]) => !gone.has(order.ticker)
      )
    )
    draft.booked = Object.fromEntries(
      Object.entries(draft.booked).filter(([id]) => draft.ledger[id])
    )
    draft.signalOf = Object.fromEntries(
      Object.entries(draft.signalOf).filter(([id]) => draft.ledger[id])
    )
    // A market that goes without a result is one where every run got out before the close. What a run made there is known all the same.
    for (const ticker of gone)
      draft.edge = settleEdge(
        draft.edge,
        ticker,
        boughtOn(draft, ticker),
        null,
        now,
        this.following.halfLifeDays
      )
    draft.edge = forgetEdge(
      draft.edge,
      new Set(Object.keys(draft.ledger)),
      new Set(Object.keys(without(draft.markets, gone)))
    )
    draft.shares = without(draft.shares, gone)
    draft.byHand = without(draft.byHand, gone)
    draft.parts = without(draft.parts, gone)
    draft.fills = without(draft.fills, gone)
    // A strategy of several keeps its memory of a market under its own name.
    draft.rules = Object.fromEntries(
      Object.entries(draft.rules).filter(
        ([memory]) => !gone.has(tickerOfRuleKey(memory))
      )
    )
    draft.markets = without(draft.markets, gone)
    draft.pastRuns = usefulRuns(draft)
    draft.signals = {
      ...draft.signals,
      refused: without(draft.signals.refused, gone),
    }
    for (const ticker of gone) {
      this.results.delete(ticker)
      this.lastFillAt.delete(ticker)
    }
  }

  /** The markets on which nothing was ever ordered leave no trace in the books, but the rule and this process remember them too. */
  private forgetUnused({ draft, now }: Look): void {
    const watched = new Set(draft.signals.watching.map(({ ticker }) => ticker))
    // The memory of an hour has the name of its event, and an order there leaves only its contract in the books.
    const events = new Set(
      Object.values(draft.markets).map(({ eventTicker }) => eventTicker)
    )
    const isUnused = (market: string): boolean =>
      !draft.markets[market] &&
      !events.has(market) &&
      !this.isListed(market) &&
      !watched.has(market)
    const rules = Object.entries(draft.rules).flatMap(
      ([memory, { pausedUntil }]) =>
        isUnused(tickerOfRuleKey(memory)) &&
        now >= pausedUntil + this.timing.retireMs
          ? [memory]
          : []
    )
    if (rules.length > 0) draft.rules = without(draft.rules, new Set(rules))
    const refused = Object.keys(draft.signals.refused).filter(isUnused)
    if (refused.length > 0)
      draft.signals = {
        ...draft.signals,
        refused: without(draft.signals.refused, new Set(refused)),
      }
    for (const seen of [this.quotes, this.books, this.unsold, this.wholeOnly])
      for (const ticker of seen.keys())
        if (isUnused(ticker)) seen.delete(ticker)
    for (const clientId of this.tries.keys())
      if (!draft.ledger[clientId]) this.tries.delete(clientId)
    for (const memory of this.againAt.keys())
      if (isUnused(tickerOfRuleKey(memory))) this.againAt.delete(memory)
    // Nothing is asked for less often than once an hour.
    for (const [what, askedAt] of this.asked)
      if (now - askedAt > HOUR_MS) this.asked.delete(what)
  }

  /** Asks what lies on each of Kalshi's exchanges, and then what was moved between them: so every move behind that cash is in the list. */
  private async askForPlaces(
    gateway: OrderGateway,
    moves: CashMoves
  ): Promise<void> {
    let split: CashSplit | null = null
    try {
      split = (await gateway.cashSplit?.()) ?? null
      moves.answered(split, (await gateway.cashMover?.transfers()) ?? null)
    } catch (error) {
      moves.missed(split, sentence(reasonOf(error)), this.lookedAt)
    }
  }

  /** Asks the exchange for what only it knows: the positions, and results that the stream no longer shows. */
  private askAround({ draft, now }: Look): void {
    const venue = this.venue
    const isOpen = this.venueState === "ready" || this.venueState === "watching"
    if (!isOpen || !venue) return
    const { gateway } = venue
    const isCashDue = this.isCashDue(draft, now)
    if (isCashDue) {
      if (this.isAskingPositions) {
        this.cash.miss()
        this.missedPositions("The last question has no answer yet.")
      }
      this.cash.ask(now)
      const ask = ++this.positionAsk
      this.isAskingPositions = true
      // On paper the gateway's books are these books, so there is no other cash to ask for.
      const cash =
        draft.mode === "paper"
          ? Promise.resolve(null)
          : gateway.balance().catch(() => null)
      Promise.all([gateway.positions(), cash]).then(
        ([positions, cash]) => {
          if (this.venue === venue)
            this.inbox.push({
              kind: "positions",
              positions,
              cash,
              askedAt: now,
            })
        },
        (error: unknown) => {
          // Asked again at the next turn.
          const why = sentence(reasonOf(error))
          if (this.venue === venue)
            this.inbox.push({ kind: "positions missed", ask, why })
        }
      )
    }
    const isApart = gateway.cashSplit !== undefined
    const moves = draft.cashMoves ?? NO_MOVES
    if (isApart && this.moves.isDue(now, moves, isCashDue))
      void this.askForPlaces(gateway, this.moves)
    this.askAccounts(venue, now)
    const { findResult } = this.options
    if (!findResult) return
    // Also where two runs, or two strategies of one run, hold opposite sides, so that the account holds nothing: each of them needs the result. So does a signal that no order went out for.
    const waiting = new Set([
      ...openPositions(draft.account).map(({ ticker }) => ticker),
      ...sharedMarkets(draft.shares),
      ...sharedMarkets(draft.parts),
      ...Object.keys(draft.edge.signals),
    ])
    for (const ticker of waiting) {
      const spec = draft.markets[ticker]
      const signals = draft.edge.signals[ticker] ?? []
      // A market where nothing was ordered is not in the books. Its signals name the event.
      const eventTicker =
        spec?.eventTicker ??
        signals.find((one) => one.eventTicker !== undefined)?.eventTicker
      const closeTs =
        spec?.closeTs ?? Math.max(...signals.map((one) => one.closeTs))
      // The stream shows a result for a few minutes. After that somebody has to go and look.
      if (eventTicker === undefined || now < closeTs + 60_000) continue
      if (draft.results[ticker] || this.results.has(ticker)) continue
      if (!this.isDue(`result:${ticker}`, now, this.timing.resultMs)) continue
      findResult({ ticker, eventTicker }).then(
        (payout) => {
          if (payout !== null) this.results.set(ticker, endingAt(payout))
        },
        () => {
          // Asked again at the next turn.
        }
      )
    }
  }

  /** Asks which accounts the key may use, and what lies in each. */
  private askAccounts({ gateway }: Venue, now: number): void {
    if (gateway.mode !== "live" || !gateway.accounts) return
    if (!this.isDue("accounts", now, ACCOUNTS_MS)) return
    gateway.accounts().then(
      (accounts) => {
        this.usableAccounts = accounts
      },
      // The last list stays, and the next question is a minute away.
      () => undefined
    )
  }

  /**
   * Whether the cash and the positions are asked for now. As often as always,
   * and beside that at once after everything that moves the cash, and a moment
   * before each turn of the rules: an order is sized from the cash that is there
   * when it is decided. Not while a question is on its way.
   */
  private isCashDue(draft: Books, now: number): boolean {
    const { positionsMs } = this.timing
    if (this.isDue("positions", now, positionsMs)) return true
    // On paper the books are the bot's own, and nobody else moves their cash.
    if (draft.mode === "paper" || this.isAskingPositions) return false
    const { run } = draft
    const turns = (run ? this.tradedMarkets(run, now) : []).flatMap(
      ({ leg: { rule }, spec }) => {
        const turn = now < spec.closeTs ? turnOf(rule, spec, now) : null
        return turn === null ? [] : [turn + (rule.every ?? 0) * 1_000]
      }
    )
    if (!this.cash.isDue(now, positionsMs, Math.min(...turns))) return false
    this.asked.set("positions", now)
    return true
  }

  /* Saving */

  /** Saves the copy of this look. False when it could not be saved as this process's: then nothing may be sent. */
  private async commit(look: Look, isReleased: boolean): Promise<boolean> {
    const { now, draft } = look
    const text = textOf(draft)
    const isDue = now - this.savedAt >= this.timing.heartbeatMs
    if (text !== this.savedText || isDue || isReleased) {
      const leaseUntil = isReleased ? 0 : now + this.timing.leaseMs
      const next: Books = { ...draft, lease: { ...draft.lease, leaseUntil } }
      let etag: string | null
      try {
        etag = await this.save(next)
      } catch (error) {
        // It may have arrived all the same.
        this.unanswered.add(nameOfSave(next))
        this.keepUnbooked(look)
        throw error
      }
      if (etag === null) {
        this.lose(now)
        return false
      }
      this.unanswered.clear()
      this.saved = next
      this.etag = etag
      this.savedText = text
      this.savedAt = now
    } else this.saved = draft
    this.inbox.splice(0, look.taken)
    this.held = look.held
    return true
  }

  /**
   * Saves `next` over what this process saved last. Null when somebody else has
   * written since.
   *
   * A version in the store that is not the expected one can still be ours: from this
   * very write, whose answer got lost, or from an earlier one that timed out. Nothing
   * was sent after that one, so `next` takes its place.
   */
  private async save(next: Books): Promise<string | null> {
    const { store, viewer } = this.options
    const etag = await replaceBotState(store, viewer, next, this.etag)
    if (etag !== null) return etag
    const stored = await readBotState(store, viewer)
    if (stored.saved === null) return null
    const name = nameOfSave(stored.saved)
    if (name === nameOfSave(next)) return stored.etag
    if (!this.unanswered.has(name)) return null
    this.etag = stored.etag
    return replaceBotState(store, viewer, next, stored.etag)
  }

  /* Status */

  /** Whether the owner's commands let a run start that comes after `last`. */
  private mayStart(last: TradedRun | null, now: number): Permission {
    const { control, options } = this
    return permission(control, options.switches, lastEndOf(last, control), now)
  }

  /** Why what the owner chose cannot be traded: by this code at all, or with real money yet. */
  private planTrouble(): string | null {
    const { plan, mode } = this.control
    return planProblem(plan) ?? planPaceProblem(plan, mode)
  }

  private stateOf(saved: Books, now: number): BotState {
    const { run } = saved
    const isReady = this.venueState === "ready"
    if (run?.endedTs === null) {
      if (!isReady) return "starting"
      return (this.blocked ?? this.closingOnly) === null ? "running" : "halted"
    }
    // An order that nobody can find is not one that is being canceled: it waits for the exchange, or for the owner.
    const isCanceling = openOrders(saved.ledger).some(
      ({ status }) => status !== "unknown"
    )
    if (isCanceling) return "stopping"
    // Armed, and only the place to trade is missing, or `blocked` names what has to end first. It goes on by itself then.
    const wants = this.mayStart(run, now).ok && this.planTrouble() === null
    if (wants) return "starting"
    const byBot =
      run?.stopReason != null && !OWNER_STOPS.includes(run.stopReason)
    return byBot ? "halted" : "off"
  }

  private noteOf(saved: Books, state: BotState, now: number): string {
    const { run } = saved
    switch (state) {
      case "starting":
        return (
          this.blocked ??
          (run?.comeback
            ? this.comebackWords(saved, run, run.comeback)
            : null) ??
          this.venueProblem ??
          "Reading open orders and positions back."
        )
      case "running":
        return this.phase === "leaving"
          ? "The shift is over. Handing over to the next one."
          : run?.legs
            ? `Trading ${run.legs.length} strategies on ${MODE_WORDS[saved.mode]}.`
            : `Trading the rule ${run?.checksum ?? ""} on ${MODE_WORDS[saved.mode]}.`
      case "stopping":
        return "Canceling the orders that still wait."
      case "halted": {
        const words = this.blocked ?? this.closingOnly ?? run?.note ?? ""
        if (!run?.comeback || words !== run.note) return words
        // It would go on by itself. Why it does not says more than the end of the run alone.
        const { switches } = this.options
        const allowed = permission(this.control, switches, 0, now)
        const why = allowed.ok ? this.planTrouble() : allowed.reason
        return why === null ? words : `${sentence(words)} ${why}`
      }
      case "off": {
        const allowed = this.mayStart(run, now)
        if (allowed.ok) return this.planTrouble() ?? "Starting."
        // An arm that is older than the end of the last run: why that run ended says more.
        return (allowed.stop === null && run?.note) || allowed.reason
      }
    }
  }

  /** What the bot does after a run that ended over something it could not know, and when it tries next. The moment, not the seconds until then: a text that counts would be written down again every second. */
  private comebackWords(
    { ledger, signalBreak }: Books,
    run: TradedRun,
    { tries, nextTs }: Comeback
  ): string {
    const at = new Date(nextTs).toISOString().slice(11, 19)
    const lost = openOrders(ledger).find(({ status }) => status === "unknown")
    const parts = [
      `The last run ended: ${sentence(run.note)}`,
      GOES_ON,
      ...(signalBreak === null
        ? [
            // Why the last try did not get there: the exchange could not be read, or it has not said yet what became of an order.
            this.venueProblem ??
              (lost
                ? `The exchange has not said yet what became of an order on ${lost.ticker}.`
                : null),
            `The ${nth(tries + 1)} try comes at ${at} UTC.`,
          ]
        : [
            "Before that it puts the old signal log aside, which can take some minutes.",
          ]),
    ]
    return parts.filter((part) => part !== null).join(" ")
  }

  /** Why something that is held and still trades could not be sold. */
  private unsoldWords(
    { account, markets }: BotSaved,
    now: number
  ): string | null {
    for (const { ticker } of openPositions(account)) {
      const words = this.unsold.get(ticker)?.words
      if (words !== undefined && now < (markets[ticker]?.closeTs ?? 0))
        return words
    }
    return null
  }

  private elsewhereStatus(
    saved: Books,
    now: number
  ): Pick<BotStatusDetails, "cashElsewhere" | "movesCash" | "cashStuck"> {
    const isReal = this.options.viewer.side === "real"
    const cash = this.moves.elsewhere(saved.cashMoves ?? NO_MOVES)
    const stuck = isReal && cash > 0 ? this.cashStuck(saved, now) : null
    return {
      ...(isReal && { movesCash: this.canMoveCash }),
      ...(cash > 0 && { cashElsewhere: cash }),
      ...(stuck !== null && { cashStuck: stuck }),
    }
  }

  /** The accounts at Kalshi. The cash of the one in use is that of the books, which are newer than the list. */
  private accountsStatus(saved: Books): BotAccounts {
    const used = kalshiAccountOf(saved, this.options.switches)
    const allotment = this.options.allotment?.()
    // Books that hold the bot's part alone do not say what the account has: Kalshi's older number does.
    const hasAllCash =
      allotment === undefined ||
      (allotment !== null && allotment.part.of === allotment.part.whole)
    const usable =
      this.usableAccounts?.map((one) =>
        one.subaccount === used && hasAllCash && !saved.awaitsCash
          ? { ...one, cash: saved.account.cash }
          : one
      ) ?? null
    return { used, usable, isBound: !hasNothingOpen(saved, this.held) }
  }

  private statusOf(saved: Books, now: number): BotStatus & BotStatusDetails {
    const { run, account, ledger, signals } = saved
    const clockGapMs = this.options.clockGapMs?.() ?? 0
    const learnerOutOfMemoryTs = this.options.learnerOutOfMemoryTs?.() ?? null
    const allotment = this.options.allotment?.() ?? null
    const engineSpeed = this.options.meter?.report(now) ?? null
    const state = this.stateOf(saved, now)
    const orders = openOrders(ledger)
    const [first] = signals.outbox
    const isActive = run?.endedTs === null
    const { limits, lost, coming } = this.limitsOf(saved, now)
    const nights =
      isActive && this.nights.size > 0 ? Object.fromEntries(this.nights) : null
    const commands =
      this.reading?.problem === "unreachable"
        ? "The commands cannot be read right now."
        : this.reading?.problem === "damaged"
          ? `${UNREAD_COMMANDS} Until then it goes by the last commands it could read, and it still obeys a stop.`
          : null
    const exchange = isActive ? (this.venue?.gateway.problem ?? null) : null
    const problem =
      this.blocked ??
      this.closingOnly ??
      this.alarm ??
      this.unmatched ??
      this.venueProblem ??
      (isActive ? this.positionsProblem : null) ??
      this.trouble ??
      commands ??
      exchange ??
      this.reachWords(saved, now) ??
      (nights && run
        ? nightsProblem(
            this.legsOf(run).map(({ rule }) => rule),
            nights
          )
        : null) ??
      (isActive
        ? this.packages.ofAll(this.legsOf(run).map(({ rule }) => rule))
        : null)
    const made = run ? madeInRun(saved, run) : { pnl: 0, fees: 0 }
    return {
      runId: run?.id ?? null,
      heartbeatTs: now,
      revision: this.control.revision,
      mode: saved.mode,
      state,
      stopReason: isActive ? null : (run?.stopReason ?? null),
      note: this.noteOf(saved, state, now),
      openEnds: true,
      shares: true,
      sets: true,
      grows: true,
      engine: ENGINE_VERSION,
      // The page puts them beside the profit as it was booked.
      limits: limitsBeside(bookedLosses(account, now), limits, lost),
      worth: accountValue(account.cash, openPositions(account)) + coming,
      ...this.elsewhereStatus(saved, now),
      ...(saved.mode === "live" && { accounts: this.accountsStatus(saved) }),
      ...(allotment && {
        capital: { all: allotment.capital, ...allotment.part },
      }),
      listed: true,
      edge: this.edgeStatus(saved, now),
      cash: account.cash,
      atRisk: totalRisk(openPositions(account), orders, this.feesOf(saved)),
      pnlToday: pnlOnDay(account, now),
      pnlTotal: totalPnl(account),
      pnlRun: made.pnl,
      feesRun: made.fees,
      feesTotal: account.fees,
      drawdown: drawdown(account),
      openOrders: orders.map(plain),
      positions: openPositions(account),
      ownPositions: Object.keys(saved.shares)
        .map((ticker) => heldByBot(saved.shares, ticker))
        .filter(({ qty }) => qty !== 0),
      armedUntil: this.control.armedUntil,
      rule: run ? { checksum: run.checksum, counted: run.counted } : null,
      strategy: run ? bodyHash(run.rule) : null,
      ...(run?.legs && { legs: this.legsStatus(saved, run, now) }),
      // A run that counts trades the size in its rule. A number of contracts there is the same in every version, as far as the cash covers it.
      ...(isActive &&
        !(run.counted && run.rule.size.kind === "contracts") &&
        hasOldSizes(sizesOf(run), {
          isSet: run.legs !== undefined,
          isReal: run.mode === "live",
        }) && {
          oldSizes: true,
        }),
      ...(nights && { nights }),
      shift: saved.lease,
      // Only what has reached the log: a check of the log has to arrive here.
      signals: first ? { seq: first.seq - 1, hash: first.prev } : signals.head,
      problem,
      unsold: this.unsoldWords(saved, now),
      money: moneyOf(this.control),
      paperOpenedTs: saved.paperOpenedTs,
      paperRecord: saved.paperRecord && summaryOf(saved.paperRecord),
      endedPaperRuns: saved.endedPaperRuns,
      prices: {
        source: this.options.switches.allowDemo ? "kalshi_demo" : "kalshi",
        lastTs: this.lastPriceTs,
      },
      ...(this.options.indexes && { indexes: this.options.indexes() }),
      positionsCheckedTs: this.positionsCheckedTs,
      quietSinceTs: this.venue?.quietSinceTs?.() ?? null,
      turns: this.decided,
      ...(saved.counts && { counts: turnReport(saved.counts, now) }),
      ...(saved.speed && { speed: speedReport(saved.speed, now) }),
      ...(Math.abs(clockGapMs) >= CLOCK_GAP_MS && { clockGapMs }),
      ...(learnerOutOfMemoryTs !== null && { learnerOutOfMemoryTs }),
      ...(this.options.pings && { pings: this.options.pings() }),
      ...(this.options.lateMessages && {
        lateMessages: this.options.lateMessages(),
      }),
      ...(engineSpeed && { engineSpeed }),
    }
  }

  private async writeStatus(now: number): Promise<void> {
    const { saved } = this
    if (!saved || !this.reading) return
    const status = this.statusOf(saved, now)
    const text = newsOf(status)
    const isDue = now - this.statusAt >= this.timing.heartbeatMs
    if (text === this.statusText && !isDue) return
    const { store, viewer } = this.options
    await writeBotStatus(store, viewer, status)
    this.statusText = text
    this.statusAt = now
    this.lastStatus = status
  }

  /* History */

  private historyRun(saved: BotSaved, run: TradedRun, now: number): RunRow {
    const { rule, counted, checksum, legs } = run
    return {
      id: run.id,
      mode: run.mode,
      plan: legs
        ? {
            kind: "set",
            legs: legs.map((leg) => ({
              id: leg.id,
              rule: leg.rule,
              markets: leg.markets,
            })),
          }
        : { kind: "rule", rule, counted, checksum },
      // A run of an older bot did not note them.
      limits: run.limits ?? this.control.limits,
      limitChanges: run.limitChanges ?? [],
      startedTs: run.startedTs,
      updatedTs: now,
      endedTs: run.endedTs,
      stopReason: run.stopReason,
      ...gainOfRun(saved, run),
    }
  }

  /** Adds a point to the profit curve of the run: one a minute while it trades, and one whenever something happened. */
  private drawPoint(look: Look): void {
    const { draft, now, hasNews } = look
    const { run } = draft
    if (!this.options.saveHistory || !run || isPast(draft, run)) return
    const isDue =
      run.endedTs === null && this.isDue("equity", now, this.timing.equityMs)
    if (!hasNews && !isDue) return
    const { pnl } = gainOfRun(draft, run)
    this.addPoint(look, { runId: run.id, ts: now, pnl })
  }

  /** Puts a point on the list for the history, in place of one that the run has at that moment already. */
  private addPoint(look: Look, point: Books["equity"][number]): void {
    const { draft } = look
    draft.equity = this.newest(look, [
      ...draft.equity.filter((one) => pointId(one) !== pointId(point)),
      point,
    ])
  }

  /**
   * Sends what is new to the history: at once after a fill, a result, and the
   * start or end of a run, and otherwise once in a long while, so that the
   * database can sleep. A row is taken off the list only once it is known to be
   * there. When an ended run is saved and nothing is left, there is nothing to do.
   */
  private saveHistory(now: number): void {
    const { saveHistory } = this.options
    const { saved } = this
    if (!saveHistory || !saved || this.isSavingHistory) return
    if (now < this.historyRetryAt) return
    const { run, unsaved, equity } = saved
    const current =
      run && !isPast(saved, run) ? this.historyRun(saved, run, now) : null
    const isOver = current === null || current.endedTs !== null
    const words = current && wordsOf(current)
    const past = saved.pastRuns.filter(
      ({ row: { id }, isSaved }) =>
        !isSaved ||
        [...unsaved.orders, ...unsaved.fills, ...equity].some(
          ({ runId }) => runId === id
        )
    )
    const hasRows =
      unsaved.orders.length + unsaved.fills.length + equity.length > 0
    const isUrgent =
      past.length > 0 ||
      unsaved.fills.length > 0 ||
      (words !== null && words !== this.savedRow) ||
      (isOver && hasRows)
    const isDue = !isOver && now - this.historyAt >= this.timing.historyMs
    if (!isUrgent && !isDue) return
    this.askDeletedRuns(now)

    const rows = past.map(({ row }) => row)
    if (current) rows.unshift(current)
    const histories = rows.map((row): BotHistory => {
      const isIts = ({ runId }: { runId: string }): boolean => runId === row.id
      return {
        run: row,
        orders: unsaved.orders.filter(isIts).map(withoutRun),
        fills: unsaved.fills.filter(isIts).map(withoutRun),
        equity: equity.filter(isIts).map(withoutRun),
      }
    })
    const ids = new Set(rows.map(({ id }) => id))
    const isSent = ({ runId }: { runId: string }): boolean => ids.has(runId)
    this.isSavingHistory = true
    const { session } = this
    const isMine = (): boolean => this.session === session && this.isHolding
    Promise.all(histories.map(saveHistory))
      .then(() => {
        if (!isMine()) return
        this.historyAt = now
        this.savedRow = words
        if (this.isHistoryDown) {
          this.isHistoryDown = false
          this.asked.delete("history failed")
          this.say("info", "history_saved", "The history is saved again.")
        }
        this.inbox.push({
          kind: "saved history",
          runs: rows.map(wordsOf),
          orders: unsaved.orders
            .filter(isSent)
            .map((order) => JSON.stringify(order)),
          fills: unsaved.fills.filter(isSent).map(({ id }) => id),
          points: equity.filter(isSent).map(pointId),
        })
      })
      .catch((error: unknown) => {
        if (!isMine()) return
        this.isSavingHistory = false
        this.historyRetryAt = now + this.timing.historyRetryMs
        this.isHistoryDown = true
        // It is tried again every few seconds. Said each time, it would push everything else out of the live log.
        if (this.isDue("history failed", now, HOUR_MS))
          this.say(
            "warn",
            "history_failed",
            `The history could not be saved. ${reasonOf(error)}`
          )
      })
  }

  /**
   * Reads which runs were deleted, only while the history is saved: the database
   * is awake then, and is paid for by the hour that it is. Nothing waits for it.
   */
  private askDeletedRuns(now: number): void {
    this.options.deletedRuns?.().then(
      (ids) => {
        this.deletedIds = ids
      },
      (error: unknown) => {
        if (this.isDue("deleted runs failed", now, HOUR_MS))
          this.say(
            "warn",
            "history_failed",
            `Which runs were deleted could not be read, so their trades still count in the stakes. It is tried again with the next save. ${reasonOf(error)}`
          )
      }
    )
  }
}

/** The settings of the paper account. They count for a frozen rule too, which only keeps its own size. */
const accountAsked = ({
  mode,
  money,
}: Pick<BotControl, "mode" | "money">): BotMoney | null =>
  mode === "paper" ? money : null

/**
 * What `permission` compares the date of the arm with: 0 for one that may start a run
 * after `last`, Infinity for one that may not. No new arm is needed after a run that only
 * made room for another strategy, or that ended over something the bot could not know.
 */
const lastEndOf = (
  last: TradedRun | null,
  { armedTs }: Pick<BotControl, "armedTs">
): number =>
  last === null || last.isReplaced || last.comeback || isNewStart(last, armedTs)
    ? 0
    : Infinity

/** "1st", "2nd", "3rd", "4th", "11th", "22nd". */
const nth = (count: number): string => {
  const rest = count % 100
  const end =
    rest >= 11 && rest <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][count % 10] ?? "th")
  return `${count}${end}`
}

/** What the last run made, and its fees. Once its row is put aside, other books may have taken the place of its own. */
const madeInRun = (
  saved: Books,
  run: TradedRun
): Pick<RunRow, "pnl" | "fees"> =>
  saved.pastRuns.find(({ row }) => row.id === run.id)?.row ??
  gainOfRun(saved, run)

/** Whether the row of this run is put aside already. */
const isPast = ({ pastRuns }: Books, { id }: TradedRun): boolean =>
  pastRuns.some(({ row }) => row.id === id)

/** What each strategy of the last run made. Once its row is put aside, the gains are kept with the row. */
const gainsOfRun = (saved: Books, run: TradedRun): LegGains =>
  saved.pastRuns.find(({ row }) => row.id === run.id)?.gains ?? run.gains ?? {}

/** Whether a run trades what the plan asks for. Settings are compared with settings. What the code makes of them is another question. */
const tradesPlan = (run: TradedRun, plan: BotPlan): boolean =>
  plan.kind === "set"
    ? run.legs !== undefined && legsKey(run.legs) === legsKey(plan.legs)
    : run.legs === undefined &&
      ruleHash(plan.rule) === ruleHash(run.rule) &&
      plan.counted === run.counted

/** A plan of several strategies, in a row that a damaged document may have left in any shape. */
const isSetPlan = (plan: unknown): plan is { legs: { id: string }[] } =>
  typeof plan === "object" &&
  plan !== null &&
  (plan as { kind?: unknown }).kind === "set" &&
  Array.isArray((plan as { legs?: unknown }).legs)

/** What was bought on a market and waits for its result: by run, and by strategy for a run that trades several. Each is measured by itself. */
const boughtOn = (
  { shares, parts }: Pick<Books, "shares" | "parts">,
  ticker: string
): Record<string, Position> => ({ ...shares[ticker], ...parts[ticker] })

/** How late the numbers of a market are, without what nobody can tell. */
const lateness = ({
  indexDelayMs,
  minuteAgeMs,
}: MarketView): Pick<BotTurn, "indexDelayMs" | "minuteAgeMs"> => ({
  ...(typeof indexDelayMs === "number" && { indexDelayMs }),
  ...(typeof minuteAgeMs === "number" && { minuteAgeMs }),
})

/** False once a signal's order is over and the prices after it are all written down. */
const isWatched = ({ isOver: over, quoted }: WatchedSignal): boolean =>
  !(over && quoted.length === QUOTE_AFTER_MS.length)

/** Whether no order of the bot can still trade and each of its own contracts has a result. What a person holds by hand does not count. */
const hasNothingOpen = (
  { ledger, shares }: Books,
  held: Look["held"]
): boolean =>
  openOrders(ledger).length === 0 &&
  held.length === 0 &&
  sharedMarkets(shares).length === 0

/** Nothing held, nothing waiting, nothing owed: the books can be put aside. */
function isClean(saved: BotSaved, held: Look["held"]): boolean {
  return (
    openPositions(saved.account).length === 0 &&
    openOrders(saved.ledger).length === 0 &&
    Object.keys(saved.results).length === 0 &&
    held.length === 0
  )
}
