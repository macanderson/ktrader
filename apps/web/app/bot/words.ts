/**
 * What the Bot page says, decided in one place and without any markup: the
 * word for the bot's state, the sentences below it, what each action will do,
 * and every line of the signal log and of the list of commands.
 *
 * Numbers arrive in the contract's units and are worded with the formatters of
 * `@ktrader/ui`. Nothing here computes one.
 */
import type {
  BotState,
  BotStatusDetails,
  EdgeStatus,
  OrderStatus,
  OwnChoice,
  RunMode,
  SignalCost,
  SignalEntry,
  StopReason,
} from "@ktrader/core"
import {
  accountName,
  COMES_BACK,
  DAY_PAUSE,
  isBotSilent,
  knowsMoney,
  knowsOpenEnds,
  ruleOf,
  usesMoney,
} from "@ktrader/core"
import { hasDefaultLimits, isSaleSignal, knowsShares } from "@ktrader/core/bot"
import { sharePercent } from "@ktrader/core/edge-track"
import type { EndedPaperRun } from "@ktrader/core/go-live/ended-paper-runs"
import {
  lookAfter,
  PAPER_LINES,
  type PaperTotals,
  type PaperVerdict,
} from "@ktrader/core/go-live/paper-record"
import { PAPER_RUN, paperRunStart } from "@ktrader/core/go-live/paper-run"
import {
  DEFAULT_MONEY,
  edgeFollowing,
  hasSmallestTrade,
  moneyWarnings,
} from "@ktrader/core/money"
import { contractsText } from "@ktrader/core/orders"
import type { LegStatus } from "@ktrader/core/plan-legs"
import {
  bodyHash,
  type CatalogVersion,
  findVersion,
  STRATEGY_VERSIONS,
  versionName,
} from "@ktrader/core/strategy/catalog"
import type { EngineGap } from "@ktrader/core/strategy/version"
import { DOLLAR, opposite, qtyFromContracts } from "@ktrader/core/units"
import type { FeedState } from "@ktrader/ui/lib/contract"
import {
  ago,
  cents,
  dayOfYear,
  decimal,
  dollars,
  signedCents,
  signedDollars,
  timeOfDay,
  timeWithSeconds,
} from "@ktrader/ui/lib/format"
import { sideWord, STOP_WORDS } from "@ktrader/ui/lib/words"

import { tickerName } from "../../lib/records"

import type {
  BotCommand,
  BotReading,
  CommandEntry,
  LogCheck,
  RunView,
} from "./api"
import {
  isLossShare,
  LIMIT_FIELDS,
  type LimitField,
  limitWords,
  type LossShare,
  NO_LIMIT,
  shareWords,
} from "./limits"
import {
  boundsSentence,
  followsSentence,
  hasBounds,
  type MoneySettings,
  moveCashSentence,
  settingsNow,
  sizingSentence,
  worthOf,
} from "./money"
import { withoutNightWords } from "./night-words"
import { paidDollars, signedPaidDollars } from "./small-money"
import {
  coinsOf,
  endsPaperRunWords,
  runsSet,
  sentName,
  setName,
} from "./plan-words"
import { isArmed, type PaperRunReading, paperRunOf } from "./reading"
import { shortCommit } from "./release"
import type { BotSide } from "./side"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const MODE_WORDS: Record<RunMode, string> = {
  paper: "Paper money",
  demo: "Kalshi's demo",
  live: "Real money",
}

/** The same in the middle of a sentence. */
const MODE_MONEY: Record<RunMode, string> = {
  paper: "paper money",
  demo: "play money on Kalshi's demo exchange",
  live: "real money",
}

export const STATE_WORDS: Record<BotState, { word: string; dot: FeedState }> = {
  off: { word: "Off", dot: "connecting" },
  starting: { word: "Starting", dot: "connecting" },
  running: { word: "Running", dot: "live" },
  stopping: { word: "Stopping", dot: "delayed" },
  halted: { word: "Stopped itself", dot: "down" },
}

/** A bot that reached the limit of the day. It goes on by itself. */
const PAUSED = { word: "Paused for today", dot: "delayed" } as const

export const ORDER_WORDS: Record<OrderStatus, string> = {
  pending: "Sending",
  resting: "Waiting",
  filled: "Filled",
  canceled: "Canceled",
  rejected: "Refused by the exchange",
  unknown: "No answer",
}

/** Whose money each of the two bots trades, in a sentence below its buttons. */
export const SIDE_WORDS: Record<BotSide, string> = {
  real: "This bot buys and sells on your Kalshi account. What it loses is your money.",
  paper:
    "This bot has one paper account. No real money is involved here. The switch at the top of the page shows the bot that trades with it.",
}

/** "10 contracts", "1 contract", "2.5 contracts". */
export const contractWords = (qty: number): string =>
  `${contractsText(qty)} ${qty === 100 ? "contract" : "contracts"}`

/** "45 minutes", "4 hours", "1 day": a length of time as it was chosen. */
export function spanWords(ms: number): string {
  const counted = (n: number, unit: string): string =>
    `${n.toLocaleString("en-US")} ${unit}${n === 1 ? "" : "s"}`
  if (ms % DAY === 0) return counted(ms / DAY, "day")
  if (ms % HOUR === 0) return counted(ms / HOUR, "hour")
  return counted(Math.round(ms / MINUTE), "minute")
}

/** "Dec 28, 2:30 PM". */
export const momentWords = (ts: number): string =>
  `${dayOfYear(ts)}, ${timeOfDay(ts)}`

/** "until Dec 29, 1:04 PM", "until you stop it": how long a permission to trade lasts. */
export const untilWords = ({
  armedUntil,
}: Pick<BotReading["control"], "armedUntil">): string =>
  `until ${armedUntil === null ? "you stop it" : momentWords(armedUntil)}`

/** A reading whose bot has reported. */
export type Reported = BotReading & {
  status: NonNullable<BotReading["status"]>
}

/** Whether the bot's last sign of life is too old for it to be running. */
export const isSilent = (
  { silentAfter }: Pick<BotReading, "silentAfter">,
  now: number
): boolean => silentAfter !== null && now > silentAfter

/** Whether a command has been given that the bot has not read yet. */
export const isBehind = ({
  control,
  status,
}: Pick<BotReading, "control" | "status">): boolean =>
  status !== null &&
  control.revision > status.revision &&
  // A control document that was never written has nothing to read.
  control.revision > 0

/**
 * Whether a start has to wait until the bot has read the last command. When an
 * older bot reads a changed plan and a new start at once, the plan ends the run,
 * and the start is then older than that end and starts nothing. A newer one goes
 * on by itself. So does a bot without a run, whenever it reads the start.
 */
export const mustStartWait = (reading: BotReading, now: number): boolean =>
  !knowsOpenEnds(reading.status) &&
  (reading.status?.state === "running" ||
    reading.status?.state === "starting") &&
  isBehind(reading) &&
  !isSilent(reading, now)

/**
 * Whether a start would change anything. Not while the bot may trade, unless its run
 * has ended all the same: an older bot ends one for a new paper account.
 */
export const canStart = (reading: BotReading, now: number): boolean =>
  !isArmed(reading.control, now) ||
  (reading.status?.state === "off" &&
    !isBehind(reading) &&
    !isSilent(reading, now))

/** Whether there is anything to stop. What cannot be read might be on. */
export const canStop = (
  { control, controlProblem, status }: BotReading,
  now: number
): boolean =>
  isArmed(control, now) ||
  controlProblem === "damaged" ||
  controlProblem === "unreachable" ||
  (status !== null && status.state !== "off" && status.state !== "halted")

/** Why the start button is off. */
export const START_WAITS =
  "The bot has not read your last command yet. You can start it once it has, in a few seconds."

/** When a new paper account takes over from the old one. */
export const NEW_ACCOUNT_OPENS =
  "The new account opens within seconds, or once everything the old one holds has its result."

/** What a new paper run does to the paper account there is. */
export const OPENS_PAPER_RUN = `This opens a new paper account with ${dollars(PAPER_RUN.bankroll, 0)} in place of the one there is. The profit and your trading settings go with the old account. The trade record stays.`

export const PAPER_RUN_LIMITS_FIXED =
  "The limits of the paper run are fixed. They can be changed again once the bot is started on a strategy."

/** A number of the Setup tab with its name and a line below it. */
export interface Figure {
  label: string
  value: string
  note: string
  /** The amount behind the value, where its sign says up or down. */
  amount?: number
}

/** What the Setup tab says about the measured edge. */
export interface EdgeWords {
  /** What the trades made, how many there are, and what the stakes are at. Empty while the bot has measured nothing. */
  figures: Figure[]
  /** What it does right now. */
  line: string
  /** How it is set. Null where nothing is measured. */
  about: string | null
}

/** Said in place of the measure by a bot from before there was one. */
export const OLD_FOR_EDGE =
  "The bot on your server is an older version. It does not measure the edge, and stakes do not follow it. Update the bot on its server first."

/**
 * The measured edge in words: what the strategy's own trades made against what
 * it expected of them, the settled orders behind that, and what it does to the
 * stakes. The numbers are the bot's, and nothing is worked out here.
 *
 * Null where the size in the rule trades: there are no stakes to follow anything.
 */
export function edgeWords({
  control,
  status,
}: Pick<BotReading, "control" | "status">): EdgeWords | null {
  if (!usesMoney(control)) return null
  if (!knowsShares(status))
    return { figures: [], line: OLD_FOR_EDGE, about: null }
  const { money } = settingsNow({ control })
  const { follows, priorOrders, halfLifeDays } = edgeFollowing(money)
  const setting =
    money.sizing.kind !== "kelly"
      ? "Only a size by the edge follows the measured edge. Your trades have the size you set."
      : follows
        ? `The strategy's own estimate counts for ${priorOrders.toLocaleString("en-US")} settled ${priorOrders === 1 ? "order" : "orders"}, and a result counts half after ${halfLifeDays.toLocaleString("en-US")} ${halfLifeDays === 1 ? "day" : "days"}.`
        : "Stakes do not follow the measured edge. The bot measures it all the same, so you can see how the strategy does."
  const edge = status?.edge
  if (!edge)
    return {
      figures: [],
      line: "The bot says what it measured once it trades a strategy.",
      about: setting,
    }
  const orders =
    edge.orders > 0 && edge.orders < 0.5
      ? "Less than 1"
      : Math.round(edge.orders).toLocaleString("en-US")
  return {
    figures: [
      {
        label: "Trades made",
        value: signedPaidDollars(edge.made),
        note: `The strategy expected ${paidDollars(edge.expected)}`,
        amount: edge.made,
      },
      {
        label: "Settled orders",
        value: orders,
        note: "Older ones count less",
      },
      stakeFigure(edge, hasSmallestTrade(money)),
    ],
    line: edge.sentence,
    about: setting,
  }
}

/** What the measured edge does to a stake right now, as a figure. Both ends are said as they are, not as a rounded percent. */
function stakeFigure(
  { follows, share }: EdgeStatus,
  hasLeast: boolean
): Figure {
  const label = "Stakes are at"
  if (!follows)
    return {
      label,
      value: "100%",
      note: "They do not follow the measured edge",
    }
  // With none of the edge the bot still buys on a signal, a hundredth of a contract or the smallest trade: it never stops measuring.
  if (share <= 0)
    return {
      label,
      value: hasLeast ? "Your smallest trade" : "0.01 contracts",
      note: "On each signal",
    }
  return {
    label,
    value: share >= 1 ? "100%" : sharePercent(share),
    note: "Of the size by your settings",
  }
}

/**
 * A limit as the Setup tab lists it: what the bot goes by, and a line below it
 * when that is not simply the sum that was asked for.
 *
 * A limit that is a share of the account shows the sum that the share comes to
 * right now, by the bot's last word, with the share below it. Until the bot has
 * read the share, its sum is still the one from before, and the share is what
 * was asked for. While no bot has reported, the share itself is the value.
 */
export function limitLine(
  reading: Pick<BotReading, "control" | "status">,
  field: LimitField
): { value: string; note: string | null } {
  const { control, status } = reading
  const inForce = (status?.limits ?? control.limits)[field.key]
  // A share of the account counts only where the trading settings do.
  const name = usesMoney(control) && isLossShare(field.key) ? field.key : null
  const share =
    name === null ? undefined : settingsNow({ control }).money.shares?.[name]
  if (name !== null && share !== undefined) {
    const words = shareWords(name, share)
    if (status === null) return { value: words, note: null }
    const sum = inForce === null ? NO_LIMIT : limitWords(field, inForce)
    if (isBehind(reading)) return { value: sum, note: `You asked for ${words}` }
    return inForce === null
      ? { value: words, note: null }
      : { value: sum, note: words }
  }
  return {
    value: inForce === null ? NO_LIMIT : limitWords(field, inForce),
    note: askedWords(reading, field),
  }
}

/**
 * What was asked for when the bot goes by something stricter, and what its own
 * server allows. Null when both are the same.
 */
export function askedWords(
  reading: Pick<BotReading, "control" | "status">,
  field: LimitField
): string | null {
  const { control, status } = reading
  const asked = control.limits[field.key]
  // No limit is null, so a missing status is not the same as a limit that is off.
  const inForce = status ? status.limits[field.key] : asked
  if (asked === inForce) return null
  const words = `You asked for ${limitWords(field, asked)}`
  // Until the bot has read the newest limits, the old ones say nothing about its server.
  return isBehind(reading)
    ? words
    : `${words}. The bot's server ${field.key === "minSecondsToClose" ? "needs" : "allows"} ${limitWords(field, inForce)}`
}

/** What to do about a bot from before there were trading settings. */
export const OLD_BOT =
  "The bot on your server is an older version. It ignores trading settings and buys 1 contract each time. Run the command under Trading settings on the bot's server, then set them here."

/** The longest permission that a bot takes which knows no permission without an end. */
export const OLD_LONGEST_ARM_MS = 31 * 24 * 3_600_000

/** The same for a limit that is not set and a permission without an end. */
export const OLD_FOR_OPEN_ENDS =
  "The bot on your server is an older version. It needs every limit and an end to its permission, 31 days ahead at most. Update the bot on its server, then try again."

/** The same for an amount that is a share of the account, and for the setting of the measured edge. */
export const OLD_FOR_SHARES =
  "The bot on your server is an older version. It reads sums in dollars only, and it does not measure the edge. Update the bot on its server, then try again."

/** The same for the setting that keeps cash where it is. */
export const OLD_FOR_MOVE_CASH =
  "The bot on your server is an older version. It moves no cash, so there is nothing to switch. Update the bot on its server, then try again."

/** For the same setting and a bot that knows it, where Kalshi allows no moves. */
export const NO_MOVES_THERE =
  "The bot with real money trades in a numbered subaccount, and Kalshi lets a bot move cash in the main account only. So there is nothing to switch."

export const NO_SUCH_BOT =
  "There is no bot with this id. Look at the list of your bots."

export const PUT_AWAY_BOT =
  "This bot was put away, so it does not trade any more. Make a new bot."

/** The same for any bot but the two from before there was a list. */
export const OLD_FOR_LIST =
  "The bot on your server is an older version that runs two bots only. Move it to the newest version on the Bot page, then try again."

/** The same for the paper run. */
export const OLD_FOR_PAPER_RUN =
  "The bot on your server is an older version that cannot keep a paper run. Update the bot on its server, then start the run here."

/** The same for a strategy that needs a newer engine than the bot has. */
export const oldForStrategy = ({ needed, has }: EngineGap): string =>
  `This strategy needs engine ${needed}, and the bot on your server has engine ${has}. Update the bot first with "Move both bots" on the Bot page, then try again.`

/** Money for one contract, in a formatter's price units. */
const centsEach = (amount: number): number => amount / 100

const count = (value: number): string => decimal(value, 0)

/** What the run is, when it is judged, and what decides that. */
export const PAPER_RUN_TERMS = `The bot buys ${PAPER_RUN.contracts} contracts in every minute that still looks cheap. The run is judged after ${count(lookAfter(0))}, ${count(lookAfter(1))} and ${count(lookAfter(2))} orders, and then after every ${count(lookAfter(2))}. It passes with more than ${cents(centsEach(PAPER_LINES.perContract), 2)} a contract after fees. A fall of ${dollars(PAPER_LINES.fall, 0)} from its best point is written down too. No verdict ends the run.`

export const VERDICT_WORDS: Record<PaperVerdict["result"], string> = {
  passed: "Passed",
  missed: "Missed",
  fell: "Deep fall",
}

/** "+1.42¢ a contract, give or take 3.40¢". */
export const eachWords = ({
  perContract,
  margin,
}: Pick<PaperTotals, "perContract" | "margin">): string =>
  perContract === null
    ? "No contract yet"
    : `${signedCents(centsEach(perContract), 2)} a contract${margin === null ? "" : `, give or take ${cents(centsEach(margin), 2)}`}`

const countedWords = (
  counted: PaperTotals & Pick<PaperVerdict, "fall">
): string =>
  `${count(counted.orders)} orders on ${count(counted.days)} ${counted.days === 1 ? "day" : "days"}. ${eachWords(counted)}. Largest fall ${dollars(counted.fall, 0)}.`

/** What a paper run that is over had shown. */
export const endedRunWords = ({ totals, fall }: EndedPaperRun): string =>
  `${signedDollars(totals.pnl)} after fees. ${countedWords({ ...totals, fall })}`

/**
 * A verdict as it was given: what it saw, and what its newest orders say by themselves.
 * Their number is said against all orders and not against "the verdict before", because
 * that one can be a deep fall, and `since` does not begin there.
 */
export function verdictWords(verdict: PaperVerdict): string[] {
  const { orders, since } = verdict
  const before = orders - since.orders
  return [
    countedWords(verdict),
    ...(before === 0
      ? []
      : [
          `The ${count(since.orders)} orders after the first ${count(before)}: ${eachWords(since)}.`,
        ]),
  ]
}

/** `first`, and how far the run is from its next verdict where that is known. */
const withNextVerdict = (
  first: string,
  { isOpen, record }: PaperRunReading
): string =>
  record !== null
    ? `${first} ${count(record.totals.orders)} of ${count(record.nextLook)} orders for the next verdict.`
    : isOpen === false
      ? `${first} No order has its result yet.`
      : first

/** What the run needs from the owner. A paragraph each. */
export function paperRunWords(
  { isOpen, isOld, profit }: PaperRunReading,
  { permission }: Pick<BotReading, "permission">
): string[] {
  if (isOld)
    return [
      "This run began with the lines of before, and it is not counted. Stop the bot and start the paper run again: that begins a new run in a new paper account.",
    ]
  const left = PAPER_RUN.bankroll + profit
  return [
    ...(isOpen === null
      ? [
          "How the run stands is not known, because there is no status from the bot.",
        ]
      : []),
    ...(permission.ok
      ? isOpen === false
        ? [
            "Its paper account opens once everything the old one holds has its result.",
          ]
        : []
      : [
          isOpen === false
            ? "Its paper account opens when you start the bot."
            : "The bot is stopped. The run goes on when you start it again.",
        ]),
    ...(isOpen && left < PAPER_RUN.contracts * DOLLAR
      ? [
          // The bot makes such an order smaller. A run that an older version began leaves it out.
          `Only ${dollars(left)} is left in its paper account, so an order that costs more can no longer go out in full. For a new account, start the bot on a strategy and then on the paper run again.`,
        ]
      : []),
  ]
}

/**
 * The whole command that brings the bot to the version of this page. The server
 * takes a full commit of main and nothing shorter. A page that does not know
 * its own commit leaves a gap to fill in.
 */
export const updateCommand = (commit: string | null): string =>
  `sudo ktrader-bot update ${commit ?? "<commit>"}`

/** Where the prices come from, and how new the newest one is. Null when the bot does not say. */
export function priceWords(
  { prices, heartbeatTs }: Reported["status"],
  now: number
): string | null {
  if (prices === undefined) return null
  const { source, lastTs } = prices
  const from =
    source === "kalshi"
      ? "Live prices from Kalshi"
      : "Made-up prices from Kalshi's demo exchange"
  return lastTs === null
    ? `${from}: none yet`
    : `${from}: newest ${agoWhenHeard(lastTs, heartbeatTs, now)}`
}

/** How long before the bot's last sign of life something was. Nobody knows what came after that. */
const agoWhenHeard = (ts: number, heartbeatTs: number, now: number): string =>
  `${ago(Math.max(0, Math.min(now, heartbeatTs) - ts))}${now - heartbeatTs > MINUTE ? " when the bot was last heard" : ""}`

/**
 * When the bot last compared what it holds with the exchange, and when the prices
 * stopped, only while none arrive. An older bot does not say when it compared: the
 * page then says that it is not known. A bot that is off compares nothing.
 */
export function watchWords(
  {
    state,
    positionsCheckedTs,
    quietSinceTs,
    heartbeatTs,
  }: Pick<
    Reported["status"],
    "state" | "positionsCheckedTs" | "quietSinceTs" | "heartbeatTs"
  >,
  now: number
): string[] {
  if (state === "off") return []
  return [
    positionsCheckedTs == null
      ? `Positions checked: ${positionsCheckedTs === null ? "not yet" : "not known"}`
      : `Positions checked ${agoWhenHeard(positionsCheckedTs, heartbeatTs, now)}`,
    ...(quietSinceTs == null
      ? []
      : [`Prices stopped ${agoWhenHeard(quietSinceTs, heartbeatTs, now)}`]),
  ]
}

const CHOICE_WORDS: Record<OwnChoice, string> = {
  plan: "strategy",
  money: "trade size",
  limits: "limits",
}

/** Why the bot does not start after its commands were damaged: what is lost, and how the owner brings it back. */
export function lostWords(
  lost: readonly OwnChoice[],
  damage = "The bot's commands in file storage were damaged."
): string {
  const names = lost.map((choice) => `the ${CHOICE_WORDS[choice]}`)
  const list = [names.slice(0, -1).join(", "), names.at(-1)]
    .filter(Boolean)
    .join(" and ")
  const isOne = lost.length === 1 && lost[0] !== "limits"
  const todo = [
    lost.includes("plan") ? "assign a strategy on the Strategies page" : null,
    lost.some((choice) => choice !== "plan")
      ? "save the trading settings again"
      : null,
  ]
    .filter((step) => step !== null)
    .join(" and ")
  return `${damage} ${capital(list)} that you chose ${isOne ? "is" : "are"} lost. ${capital(todo)}. Then start the bot.`
}

const capital = (words: string): string =>
  words.charAt(0).toUpperCase() + words.slice(1)

/** Kalshi's page on which a person moves cash between the parts of the account. */
export const MOVE_CASH_URL = "https://kalshi.com/account/exchange-indexes"

/** How much of the predictions balance the bot can't trade with yet, and what comes of that. The balance itself is always shown whole (`predictionsBalance`). Null when it is less than a cent. */
export function elsewhereWords({
  cashElsewhere = 0,
  movesCash = false,
  cashStuck,
}: Pick<BotStatusDetails, "cashElsewhere" | "movesCash" | "cashStuck">):
  string | null {
  if (cashElsewhere < DOLLAR / 100) return null
  const part = `${dollars(cashElsewhere)} of your balance`
  if (movesCash && cashStuck === undefined)
    return `The bot is getting ${part} ready for its contracts.`
  return [
    `The bot can't use ${part} yet: Kalshi keeps it ready for other contracts.`,
    cashStuck,
  ]
    .filter(Boolean)
    .join(" ")
}

/** What could not be read of the bot's two documents, and what that means. */
export function readingProblems({
  controlProblem,
  lost = [],
  statusUnreachable,
}: Pick<
  BotReading,
  "controlProblem" | "lost" | "statusUnreachable"
>): string[] {
  const problems: string[] = []
  if (lost.length > 0)
    problems.push(
      controlProblem === "damaged"
        ? lostWords(
            lost,
            "The bot's commands in file storage are damaged. A bot that is running goes on with the last ones it read, until you stop it."
          )
        : lostWords(lost)
    )
  if (controlProblem === "unreachable" || statusUnreachable)
    problems.push(
      "File storage did not answer just now, so what is shown may be incomplete. The page asks again by itself."
    )
  return problems
}

export interface Headline {
  /** The big word. */
  word: string
  dot: FeedState
  /** Something wants the owner's attention: the card gets a marked edge. */
  trouble: boolean
  silent: boolean
  /** Why the last run ended, when it did and the bot is there to say so. */
  stop: StopReason | null
  /** What follows below the word, a paragraph each. */
  lines: string[]
}

/** What a silent bot means for the money. It may have traded since its last sign of life. */
function silenceWords({ mode, state }: Reported["status"]): string {
  if (state === "off")
    return "It was switched off when it was last heard, so nothing was trading."
  if (mode === "paper")
    return "It was trading with paper money, so nothing real is at stake."
  return `Orders that still wait expire within seconds, but whatever it holds stays open until the result. Look at your ${mode === "demo" ? "demo account" : "account on Kalshi"}.`
}

/** Said while a newer bot goes on with a run of the older one. Without it, nobody knows after "Move both bots" why the orders look as before. */
export const OLD_SIZES =
  "This run goes on with the order sizes of the version that started it, and takes the new ones when you stop the bot and start it again."

/** The bot's state in a word and a few sentences, by the clock of whoever looks. */
export function headline(reading: Reported, now: number): Headline {
  const { status, permission } = reading
  const { state, note, problem } = status
  const silent = isSilent(reading, now)
  const behind = isBehind(reading)
  // What a stop says in its reason is no pause, whatever else is wrong.
  const isPaused = state === "halted" && problem === DAY_PAUSE
  const { word, dot } = isPaused ? PAUSED : STATE_WORDS[state]
  const lines: string[] = []
  const say = (line: string | null): void => {
    if (line && !lines.includes(line)) lines.push(line)
  }

  if (silent) {
    say(
      `The bot is not running. Its last sign of life was ${ago(now - status.heartbeatTs)}, and a bot that runs gives one at least every 30 seconds.`
    )
    say(silenceWords(status))
    say(
      behind
        ? "Start its program again. Your last command waits in file storage until a bot reads it."
        : "Start its program again. What you tell it here waits in file storage until a bot reads it."
    )
    return {
      word: "Not running",
      dot: state === "off" ? "connecting" : "down",
      trouble: state !== "off",
      silent,
      stop: null,
      lines,
    }
  }

  const stop = status.stopReason
  say(runningWords(reading))
  // The bot says only what it trades, and the line before this says that better.
  if (
    !/^Trading (the rule|\d+ strategies on) /.test(note) &&
    (stop === null || note !== STOP_WORDS[stop].detail)
  )
    say(note)
  if (state === "halted" && !isPaused)
    say(
      problem !== null
        ? // It stopped over something it could not read or match, so it could not bring its numbers up to date either.
          "It trades again only after you have looked into this and started it again. The numbers below are the last ones it knew."
        : stop !== null && COMES_BACK.includes(stop)
          ? // The run ended over something the bot could not know, and it would have gone on by itself. Only the start is missing.
            "It trades again after you start it. It then reads the exchange again and puts its books right by itself."
          : "It trades again only after you have looked into this and started it again."
    )
  if (problem !== null && problem !== note)
    say(`It opens nothing new right now. ${problem}`)
  // A problem holds up every strategy, so it says more than this.
  if (problem === null) say(withoutNightWords(status))
  say(status.unsold ?? null)
  if (status.oldSizes) say(OLD_SIZES)
  if (!permission.ok) say(permission.reason)
  if (behind)
    say(
      "Your last command has not reached the bot yet. It reads its commands every five seconds."
    )
  return {
    word,
    dot,
    trouble: state === "halted" && !isPaused,
    silent,
    stop,
    lines,
  }
}

/** The strategy version that a bot is told to trade. */
export interface AssignedStrategy {
  name: string
  /** What sets it apart. Null for a rule of the owner's own. */
  note: string | null
  /** False while nothing is chosen. The first start then takes this one. */
  isChosen: boolean
  /** What the run under way still trades when that is another one. */
  running: string | null
}

/** The version of the catalog with this `bodyHash`, as a bot names what it trades. */
export const versionWith = (hash: string): CatalogVersion | undefined =>
  STRATEGY_VERSIONS.find((version) => version.hash === hash)

export const strategyName = (hash: string): string => {
  const version = versionWith(hash)
  return version ? versionName(version) : OWN_RULE
}

const OWN_RULE = "A rule of your own"

/** What a strategy is called that a command names. */
function refName(strategy: string): string {
  const version = findVersion(strategy.replace(/^version:/, ""))
  return version ? versionName(version) : OWN_RULE
}

/** The name of a strategy in the middle of a sentence. */
export const strategyInSentence = (name: string): string =>
  name.startsWith(OWN_RULE)
    ? `a rule of your own${name.slice(OWN_RULE.length)}`
    : name

/** What a run of several strategies trades, in a few words: "3 strategies", or the one with its coins. */
function runSetName(legs: readonly LegStatus[]): string {
  const [only] = legs
  if (only === undefined || legs.length > 1) return `${legs.length} strategies`
  const { strategy, markets } = only
  const rule = versionWith(strategy)?.rule ?? null
  return `${strategyName(strategy)} on ${coinsOf([{ rule, markets }])}`
}

export function strategyNow({
  control: { plan },
  status,
}: Pick<BotReading, "control" | "status">): AssignedStrategy {
  // An older bot does not say which strategy its run trades.
  const run = status?.state === "running" ? status : null
  if (plan?.kind === "set") {
    const isSame = run?.legs !== undefined && runsSet(plan.legs, run.legs)
    return {
      name: setName(plan.legs),
      note: null,
      isChosen: true,
      running:
        run === null || isSame
          ? null
          : run.legs !== undefined
            ? runSetName(run.legs)
            : run.strategy == null
              ? null
              : strategyName(run.strategy),
    }
  }
  const wanted = bodyHash(ruleOf({ plan }))
  return {
    name: strategyName(wanted),
    note: versionWith(wanted)?.note ?? null,
    isChosen: plan !== null,
    running:
      // A run of several strategies is another one, whatever its first rule is.
      run?.legs !== undefined
        ? runSetName(run.legs)
        : run?.strategy == null || run.strategy === wanted
          ? null
          : strategyName(run.strategy),
  }
}

/** "Learned odds 2: every minute", or "3 strategies": what a start trades when it is not the paper run. */
export function startStrategyName({
  control,
}: Pick<BotReading, "control">): string {
  // The plan of the paper run ends with it. What was assigned before is not kept.
  const plan = paperRunStart(control) === null ? control.plan : null
  return plan?.kind === "set"
    ? setName(plan.legs)
    : strategyName(bodyHash(ruleOf({ plan })))
}

/**
 * The one line that says what the bot is doing: what it trades, with whose money and
 * until when. Or what a start would do. Null while its commands cannot be read, or
 * miss something that the owner chose.
 */
export function runningWords(
  reading: Pick<
    BotReading,
    "control" | "controlProblem" | "lost" | "permission" | "status"
  >
): string | null {
  const { control, controlProblem, lost = [], permission, status } = reading
  if (controlProblem !== null && controlProblem !== "missing") return null
  if (lost.length > 0) return null
  const money = MODE_MONEY[control.mode]
  const run = paperRunOf(reading)
  const isPaused = status?.state === "halted" && status.problem === DAY_PAUSE
  // It cannot trade. Its problem says why, and a start alone would not help.
  if (status?.state === "halted" && status.problem !== null && !isPaused)
    return null
  const isOn =
    permission.ok &&
    (isPaused || status?.state === "running" || status?.state === "starting")
  if (run !== null)
    return withNextVerdict(
      isOn
        ? `On the paper run, with ${money}.`
        : "The paper run is waiting until you start the bot.",
      run
    )
  const { name, running } = strategyNow(reading)
  return isOn
    ? `Trades ${strategyInSentence(running ?? name)} with ${money}, ${untilWords(control)}.`
    : `Nothing trades now. A start trades ${strategyInSentence(name)} with ${money}.`
}

/** What happens to open positions when a run ends. */
export const positionWords = (flattenOnStop: boolean): string =>
  flattenOnStop
    ? "It then sells what it holds, for up to 5¢ less than the best bid."
    : "What it holds stays open until the result."

const nobodyThere = (reading: BotReading, now: number): string | null =>
  reading.status === null
    ? "No bot has reported yet, so nobody carries this out now. It waits in file storage until a bot starts and reads it."
    : isSilent(reading, now)
      ? "The bot is not running, so nobody carries this out now. It waits in file storage until a bot starts and reads it. Orders that still wait at the exchange expire within seconds by themselves."
      : null

/**
 * Why the bot with real money cannot be started: none is there that would trade
 * now. A start that waits would trade real money later, at a moment nobody chose.
 * Null when one is there, and on paper, where a start may wait.
 */
export function noBotForReal(
  {
    side,
    status,
    statusUnreachable,
  }: Pick<BotReading, "side" | "status" | "statusUnreachable">,
  now: number
): string | null {
  if (side !== "real") return null
  if (statusUnreachable)
    return "File storage does not answer, so nobody can tell whether the bot is running. Real money cannot be started until it does."
  if (status === null)
    return "No bot for real money has reported yet, so it cannot be started. Start or update the bot's program first."
  const { heartbeatTs, shift, runId, problem } = status
  if (isBotSilent(heartbeatTs, now))
    return "The bot's program is not running, so real money cannot be started. Start the program first."
  // It reports, but does not hold the lease: it has just ended, or it cannot read its books.
  if (shift.leaseUntil <= heartbeatTs)
    return `No bot can trade with real money right now, so it cannot be started. ${problem ?? "Wait until the bot's program is back."}`
  // Later on a problem can be what ended the last run, and a start is what clears it.
  if (runId === null && problem !== null)
    return `The bot cannot trade with real money yet, so it cannot be started. ${problem}`
  return null
}

/** What becomes of a start that no bot is there to read. */
const waitsForBot = (reading: BotReading, now: number): string | null =>
  noBotForReal(reading, now) ??
  (reading.status === null
    ? "No bot has reported yet. The start waits in file storage, and a bot that reads it while it lasts begins to trade."
    : isSilent(reading, now)
      ? "The bot's program is not running. The start waits in file storage, and a bot that reads it while it lasts begins to trade."
      : null)

/** Where to look before an order is given up for lost. */
const LOOK_FIRST: Record<RunMode, string> = {
  paper: "It was an order on paper, so no real money is in it.",
  demo: "Look at your demo account first: the order should neither wait nor have traded there.",
  live: "Look at your account on Kalshi first: the order should neither wait nor have traded there.",
}

/** What a start does to the trading settings, and what is wrong with them. Nothing where the size in the rule trades. */
function startMoneyWords({
  side,
  control,
  status,
}: Pick<BotReading, "side" | "control" | "status">): string[] {
  if (!knowsMoney(status))
    return control.money === null
      ? []
      : [
          "This version of the bot cannot read the trading settings, so this start removes them. Each trade then has the size in the rule.",
        ]
  if (!usesMoney(control)) return []
  const { money, limits } = settingsNow({ control })
  const first = `There are no trading settings yet, so this start sets them. ${sizeWords(money)}`
  return [
    ...(control.money !== null
      ? []
      : hasDefaultLimits(control.limits)
        ? [`${first} The limits change with them. ${lossWords(money, limits)}`]
        : [`${first} The limits stay as they are.`]),
    // Held against what the account is worth, where the bot or the settings say what that is.
    ...moneyWarnings(
      money,
      limits,
      worthOf({ side, control, status }) ?? undefined
    ),
  ]
}

/**
 * How the settings size a trade: the way to size, whether the stake follows the
 * measured edge, and the bounds of a trade. A size that is the same each time
 * needs no word about bounds that are not there.
 */
function sizeWords(money: MoneySettings): string {
  const { kind } = money.sizing
  const isSame = kind === "dollars" || kind === "contracts"
  return [
    sizingSentence(money.sizing),
    followsSentence(money),
    isSame && !hasBounds(money) ? "" : boundsSentence(money),
  ]
    .filter((sentence) => sentence !== "")
    .join(" ")
}

/** The loss limits that are amounts of money, with the words that name each within a sentence. */
const LOSSES: readonly [name: LossShare, where: string][] = [
  ["maxMarketLoss", "on one market"],
  ["maxOpenLoss", "on everything open"],
  ["maxDailyLoss", "in a day"],
  ["maxTotalLoss", "in the whole run"],
  ["maxDrawdown", "from the best point"],
]

type Limits = BotReading["control"]["limits"]

/** A loss limit within a sentence: a sum, or a share of the account. Null when it is not set. */
function lossLimit(
  name: LossShare,
  { shares = {} }: Pick<MoneySettings, "shares">,
  limits: Limits
): string | null {
  const share = shares[name]
  if (share !== undefined) return shareWords(name, share)
  const sum = limits[name]
  return sum === null ? null : dollars(sum)
}

/** The loss limits as one sentence: every one that is set, or that none is. */
export function lossWords(money: MoneySettings, limits: Limits): string {
  const set = LOSSES.flatMap(([name, where]) => {
    const limit = lossLimit(name, money, limits)
    return limit === null ? [] : [`${limit} ${where}`]
  })
  if (set.length === 0) return "There is no limit on a loss."
  const last = set[set.length - 1]
  const list =
    set.length === 1
      ? last
      : set.length === 2
        ? `${set[0]} and ${last}`
        : `${set.slice(0, -1).join(", ")}, and ${last}`
  return `The bot may lose ${list}.`
}

/**
 * How each trade is sized, and what ends a day. Said before every start, in the
 * same words on paper and with real money. The sizes are left out where the line
 * about a first start says them, and where the size in the rule trades. Null where
 * the start sets the limits: then the line about that start says them.
 */
function stakeWords({
  control,
  status,
}: Pick<BotReading, "control" | "status">): string | null {
  const isFirst = control.money === null && hasDefaultLimits(control.limits)
  const bySettings = usesMoney(control) && knowsMoney(status)
  // `startMoneyWords` says the limits of a first start, `endsPaperRunWords` those after a paper run.
  if ((bySettings && isFirst) || paperRunOf({ control, status }) !== null)
    return null
  // Settings that do not size the trades hold no loss limit either: a share of the account counts only with them.
  const money = bySettings ? control.money : null
  const { maxOrderContracts } = control.limits
  const size = money === null ? "" : `${sizeWords(money)} `
  const order =
    maxOrderContracts === null
      ? ""
      : `An order is for ${contractWords(qtyFromContracts(maxOrderContracts))} at most. `
  const dayLimit = lossLimit("maxDailyLoss", money ?? {}, control.limits)
  const day =
    dayLimit === null
      ? "There is no limit on what it may lose in a day."
      : `It stops for the day after losing ${dayLimit}.`
  return `${size}${order}${day}`
}

/** What each action will do, said before it is done. A paragraph each. */
export function actionWords(
  /** The Strategies page, the editor of the plan, and `setup-words.ts` say themselves what assigning does, `setup-words.ts` what starting over does, `kalshi-account.ts` what another account does, and `release.ts` what a move does. */
  action: Exclude<
    BotCommand["kind"],
    "assign" | "assign_set" | "kalshi_account" | "move" | "start_over"
  >,
  reading: BotReading,
  now: number
): string[] {
  const { control, lost = [] } = reading
  const nobody = nobodyThere(reading, now)
  const lines: (string | null)[] = (() => {
    switch (action) {
      case "arm":
        if (lost.length > 0)
          return [lostWords(lost), noBotForReal(reading, now)]
        return [
          control.mode === "live"
            ? `The bot buys and sells on your Kalshi account by itself, with real money. It trades ${strategyInSentence(startStrategyName(reading))}.`
            : `The bot trades ${strategyInSentence(startStrategyName(reading))} with ${MODE_MONEY[control.mode]}. No real money is involved.`,
          stakeWords(reading),
          control.mode === "live" && reading.status?.movesCash === true
            ? moveCashSentence(settingsNow(reading).money)
            : null,
          endsPaperRunWords(reading),
          ...startMoneyWords(reading),
          reading.side === "real" && reading.status?.runId === null
            ? "Whether the key at Kalshi may trade shows only once the bot starts. If it may not, press Stop before you change the key."
            : null,
          waitsForBot(reading, now),
        ]
      case "paper_run": {
        const run = paperRunOf(reading)
        return [
          ...(run !== null && !run.isOld
            ? [
                withNextVerdict(
                  "The bot goes on with the paper run in the same paper account.",
                  run
                ),
              ]
            : [
                OPENS_PAPER_RUN,
                PAPER_RUN_TERMS,
                "The rule and the trade size are fixed. No real money is involved.",
              ]),
          knowsOpenEnds(reading.status)
            ? null
            : "This version of the bot trades for 31 days at a time. Start it again after that.",
          waitsForBot(reading, now),
        ]
      }
      case "stop":
        return [
          "The bot opens nothing new, and every waiting order is canceled.",
          positionWords(control.flattenOnStop),
          paperRunOf(reading)?.isOld === false
            ? "The next start can go on with the paper run."
            : null,
          nobody,
        ]
      case "limits":
        return [
          "New limits apply from the bot's next look, also to a run that is under way.",
          knowsOpenEnds(reading.status)
            ? "The bot goes by these limits alone. Leave a field empty for no limit."
            : control.mode === "paper" && knowsMoney(reading.status)
              ? "On paper the bot goes by these limits alone."
              : "The bot goes by the stricter of these and the ceilings in its own environment, value by value.",
          nobody,
        ]
      case "money":
        return [
          "The strategy decides what to buy and when. You decide everything about the money, and the bot goes by these settings alone.",
          `${control.mode === "live" ? "The account is the one at Kalshi. " : ""}New settings apply from the bot's next look, also to a run that is under way.`,
          knowsOpenEnds(reading.status)
            ? "Leave a limit empty for no limit."
            : null,
          lost.includes("money")
            ? "What you saved before is lost, so the fields start from the standard settings."
            : null,
          nobody,
        ]
      case "clear":
        return [
          "Clearing tells the bot to count this order as over, with nothing more traded. Nothing is sent to the exchange.",
          // The order was sent where the bot trades, whatever was chosen since.
          LOOK_FIRST[reading.status?.mode ?? control.mode],
          "If a trade turns up later all the same, the bot still books it. Once no order is left without an answer, the bot goes on by itself.",
          nobody,
        ]
    }
  })()
  return lines.filter((line): line is string => line !== null)
}

/* The signal log */

export interface LogWords {
  title: string
  detail: string
}

const AFTER: Record<number, string> = {
  60000: "1 minute",
  180000: "3 minutes",
  300000: "5 minutes",
}

/** What a signal cost, when its order filled: quoted, paid, and what it was worth three minutes on. */
function costWords(cost: SignalCost | undefined): string {
  if (!cost || cost.paidWithFee === null) return ""
  const quoted =
    cost.quoted === null ? "" : ` It saw ${cents(cost.quoted)} on offer.`
  const paid = ` It paid ${cents(cost.paidWithFee, 1)} a contract with the fee.`
  const later = cost.after[180000]
  const worth =
    later === null || cost.gain3m === null
      ? ""
      : ` Three minutes later the contract stood at ${cents(later, 1)}: ${signedCents(cost.gain3m)}.`
  return `${quoted}${paid}${worth}`
}

/** Each change of the limits during a run: when it came, and every limit that is new, with what it was. */
export function limitChangeWords({
  limits,
  limitChanges,
}: Pick<RunView, "limits" | "limitChanges">): { ts: number; words: string }[] {
  return limitChanges.map((change, i) => {
    const before = limitChanges[i - 1]?.limits ?? limits
    const changed = LIMIT_FIELDS.filter(
      ({ key }) => change.limits[key] !== before[key]
    ).map(
      (field) =>
        `${field.label}: ${limitWords(field, change.limits[field.key])}, was ${limitWords(field, before[field.key])}.`
    )
    return { ts: change.ts, words: changed.join(" ") }
  })
}

/** One line of the signal log in words. `cost` is what the signal cost, when the line is a signal whose order went out. */
export function logWords({ line }: SignalEntry, cost?: SignalCost): LogWords {
  switch (line.kind) {
    case "run":
      return {
        title: "A run started",
        detail: `With ${MODE_MONEY[line.mode]}, on the rule ${line.rule.checksum}. ${line.rule.counted ? "It counts as proof." : "It does not count as proof."}`,
      }
    case "signal": {
      const isSale = isSaleSignal(line)
      // The order of a sale is on the other side than the one it sells.
      const side = isSale ? (line.side === "yes" ? "no" : "yes") : line.side
      const what = `${isSale ? "sell" : "buy"} ${sideWord(side)} of ${tickerName(line.ticker)}`
      // The words for a sale end with a full stop.
      const reason = line.reason.replace(/\.$/, "")
      if (line.order === null)
        return {
          title: `Signal held back by a limit: ${what}`,
          detail: `${reason}. ${line.refused ?? ""}`.trim(),
        }
      const { price, qty } = line.order
      // An offer of YES at 63¢ buys NO at 37¢, or sells YES at 63¢.
      const each = side === "yes" ? price : opposite(price)
      return {
        title: `Signal: ${what}`,
        detail: `${reason}. Order for ${contractWords(qty)} at ${cents(each)}.${costWords(cost)}`,
      }
    }
    case "fill":
      return {
        title: `Filled ${contractWords(line.qty)} for the signal in line ${line.signal}`,
        detail: `YES price ${cents(line.price)}, fee ${paidDollars(line.fee)}, ${line.maker ? "as the order that waited" : "as the order that took"}.`,
      }
    case "order":
      return {
        title: `Order of line ${line.signal} is over: ${ORDER_WORDS[line.status].toLowerCase()}`,
        detail: `${contractWords(line.filledQty)} filled.${line.error ? ` ${line.error}` : ""}`,
      }
    case "quote": {
      const after = AFTER[line.afterMs] ?? `${line.afterMs / 1000} seconds`
      const { quote } = line
      return {
        title: `Price ${after} after the signal in line ${line.signal}`,
        detail: quote
          ? `${quote.bid === null ? "No bid" : `Bid ${cents(quote.bid)}`}, ${quote.ask === null ? "no offer" : `offer ${cents(quote.ask)}`} for YES of ${tickerName(line.ticker)}.`
          : (line.why ?? "There was no price to see."),
      }
    }
    case "limits":
      return {
        title: "The limits changed",
        detail: `From here on: ${LIMIT_FIELDS.map(
          (field) =>
            `${field.label.toLowerCase()} ${limitWords(field, line.limits[field.key])}`
        ).join(", ")}.`,
      }
    case "stop":
      return {
        title: `The run ended: ${STOP_WORDS[line.reason].title.toLowerCase()}`,
        detail: line.note,
      }
  }
}

export interface CheckWords {
  ok: boolean
  title: string
  /** What was read and compared. When the log is broken: what is wrong and what to do. */
  detail: string
  /** What a check that passed leaves open: "2 more lines were written since." */
  open: string | null
}

/**
 * The result of the chain check. `written` is how many lines the bot has
 * written by now, so that lines added since the check are not passed off as
 * checked.
 */
export function checkWords(
  check: LogCheck,
  written: number | null
): CheckWords {
  const when = `at ${timeWithSeconds(check.ts)}`
  if (!check.ok)
    return {
      ok: false,
      title:
        check.at === null
          ? "The signal log is broken: lines are missing at the end"
          : `The signal log is broken at line ${check.at}`,
      detail: `${check.problem ?? "The chain does not add up."} Checked ${when}. From there on the log cannot be trusted. Find out what changed it before you start the bot again.${check.notes.map((note) => ` ${note}`).join("")}`,
      open: null,
    }
  const lines = check.count.toLocaleString("en-US")
  const since =
    written !== null && written > check.head.seq
      ? `${(written - check.head.seq).toLocaleString("en-US")} more ${written - check.head.seq === 1 ? "line was" : "lines were"} written since. Check again to include them.`
      : null
  const open =
    [since, ...check.notes].filter((words) => words !== null).join(" ") || null
  if (check.count === 0)
    return {
      ok: true,
      title: "The signal log is empty",
      detail: `Checked ${when}. The first line is written when a run starts.`,
      open,
    }
  const read =
    check.checkpoint !== null
      ? `The newest ${lines} lines were`
      : check.count === 1
        ? "The 1 line was"
        : `All ${lines} lines were`
  const before =
    check.checkpoint === null
      ? ""
      : ` The lines up to ${check.checkpoint.toLocaleString("en-US")} were read by earlier checks.`
  return {
    ok: true,
    title: "The chain check passed",
    detail: `${read} read ${when}. Each follows the one before it and none was changed${check.expected ? ", and the log ends where the bot says it ends" : ". There is no status to compare its end with"}.${before}`,
    open,
  }
}

/* The list of commands */

export function commandWords({ command, outcome }: CommandEntry): LogWords {
  const title = ((): string => {
    switch (command.kind) {
      case "arm":
        return command.forMs === null
          ? "Start until you stop it"
          : `Start for ${spanWords(command.forMs)}`
      case "disarm":
        return "Take the permission to trade back"
      case "assign":
        return `Assign ${strategyInSentence(refName(command.strategy))}`
      case "start_over":
        return `Start over with ${dollars(DEFAULT_MONEY.bankroll, 0)} on ${
          "legs" in command
            ? sentName(command.legs)
            : strategyInSentence(refName(command.strategy))
        }`
      case "assign_set":
        return `Assign ${sentName(command.legs)}`
      case "stop":
        return command.sells === true
          ? "Stop, asked to sell what it holds"
          : "Stop"
      case "limits":
        return "Change limits"
      case "money":
        return command.newAccount
          ? `Open a new paper account with ${dollars(command.money.bankroll)}`
          : "Change trading settings"
      case "paper_run":
        return command.starts ? "Start the paper run" : "End the paper run"
      case "size":
        return `Change the order size to ${contractWords(qtyFromContracts(command.contracts))}`
      case "kalshi_account":
        return `Trade in ${accountName(command.subaccount)} at Kalshi`
      case "clear":
        return "Clear a lost order"
      case "move":
        return `Move both bots to version ${shortCommit(command.commit)}${command.package ? `, package ${command.package}` : ""}`
    }
  })()
  const detail = ((): string => {
    switch (outcome?.kind) {
      case undefined:
        return "What came of it was not written down. It may or may not have reached the bot's commands."
      case "done":
        return "Written to the bot's commands."
      case "refused":
        return `Not carried out. ${outcome.problem}`
      case "failed":
        return "File storage did not take it. It may or may not have arrived."
    }
  })()
  return { title, detail }
}
