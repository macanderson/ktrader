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
  OrderStatus,
  RunMode,
  SignalCost,
  SignalEntry,
  StopReason,
} from "@ktrader/core"
import {
  defaultPlan,
  knowsMoney,
  knowsOpenEnds,
  ruleChecksum,
  usesMoney,
} from "@ktrader/core"
import { hasDefaultLimits } from "@ktrader/core/bot"
import {
  PAPER_RUN,
  type PaperRunState,
  paperRunStart,
} from "@ktrader/core/go-live/paper-run"
import { DEFAULT_MONEY, moneyWarnings } from "@ktrader/core/money"
import { EVERY_MINUTE } from "@ktrader/core/rules/every-minute"
import {
  bodyHash,
  type CatalogVersion,
  STRATEGY_VERSIONS,
  versionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import { CONTRACT, DOLLAR, opposite } from "@ktrader/core/units"
import type { FeedState } from "@ktrader/ui/lib/contract"
import {
  ago,
  cents,
  contracts,
  dayOfYear,
  dollars,
  signedCents,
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
import { LIMIT_FIELDS, type LimitField, limitWords } from "./limits"
import { settingsNow, sizingSentence } from "./money"
import { type PaperRunReading, paperRunOf } from "./reading"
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
    "No real money is involved here. The switch at the top of the page shows the bot that trades with it.",
}

/** "10 contracts", "1 contract", "2.5 contracts". */
export const contractWords = (qty: number): string =>
  `${contracts(qty)} ${qty === 100 ? "contract" : "contracts"}`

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
 * Whether an arm has to wait until the bot has read the last command. When it
 * reads a changed plan and a new arm at once, the plan ends the run, and the arm
 * is then older than that end and starts nothing. A bot without a run, or one
 * that is not running, takes the arm whenever it reads it.
 */
export const mustArmWait = (reading: BotReading, now: number): boolean =>
  (reading.status?.state === "running" ||
    reading.status?.state === "starting") &&
  isBehind(reading) &&
  !isSilent(reading, now)

/** Why the arm button is off. */
export const ARM_WAITS =
  "The bot has not read your last command yet. You can arm it once it has, in a few seconds."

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

/** The same for the 90-day run. */
export const OLD_FOR_PAPER_RUN =
  "The bot on your server is an older version that cannot keep a 90-day run. Run the command under 90-day paper run on the bot's server, then start the run here."

/** Why the bot cannot be armed after the run. */
export const PAPER_RUN_OVER =
  "The 90-day run is over. End it before you arm the bot again."

export const PAPER_RUN_STATES: Record<PaperRunState, string> = {
  running: "Running",
  passed: "Passed",
  missed: "Missed",
  stopped: "Stopped",
}

/** What the run is, what decides it, and what it does not say. */
export const PAPER_RUN_TERMS = `The bot buys ${PAPER_RUN.contracts} contracts in every minute that still looks cheap. The run passes with a profit of ${dollars(PAPER_RUN.passProfit, 0)} or more after ${PAPER_RUN.days} days. It stops when it falls ${dollars(PAPER_RUN.stopFall, 0)} from its best point.`

/** How the 90-day run stands, and what it needs from the owner. A paragraph each. */
export function paperRunWords(
  { isOpen, state, endsTs, toStop }: PaperRunReading,
  { permission, status }: Pick<BotReading, "permission" | "status">
): string[] {
  const stillOpen =
    isOpen && status !== null && status.positions.length > 0
      ? ["The trades that are still open can change this."]
      : []
  switch (state) {
    case "running":
      return [
        PAPER_RUN_TERMS,
        ...(permission.ok
          ? isOpen
            ? []
            : [
                "Its paper account opens once everything the old one holds has its result.",
              ]
          : [
              isOpen
                ? "The bot is not armed. The days go on without a trade until you arm it again."
                : "Its paper account opens when you arm the bot. The days count already.",
            ]),
        ...(isOpen && toStop < PAPER_RUN.contracts * DOLLAR
          ? [
              `Only ${dollars(toStop)} is left above the stop line. An order that could lose more is not sent, so most trades no longer fit.`,
            ]
          : []),
      ]
    case "passed":
      return [
        `It ended ${momentWords(endsTs)} with the profit it needed. End it to trade on paper as before.`,
        ...stillOpen,
      ]
    case "missed":
      return [
        `It ended ${momentWords(endsTs)} without the profit it needed. End it to trade on paper as before.`,
        ...stillOpen,
      ]
    case "stopped":
      return [
        "It fell to its stop line, so the bot switched itself off. End it to trade on paper as before.",
      ]
  }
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
    : `${from}: newest ${ago(Math.max(0, Math.min(now, heartbeatTs) - lastTs))}${now - heartbeatTs > MINUTE ? " when the bot was last heard" : ""}`
}

/** What could not be read of the bot's two documents, and what that means. */
export function readingProblems({
  controlProblem,
  statusUnreachable,
}: Pick<BotReading, "controlProblem" | "statusUnreachable">): string[] {
  const problems: string[] = []
  if (controlProblem === "damaged")
    problems.push(
      "The bot's commands in file storage are damaged. They read as off, so the bot opens nothing. Arm the bot to write them anew."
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

/** The bot's state in a word and a few sentences, by the clock of whoever looks. */
export function headline(reading: Reported, now: number): Headline {
  const { status, permission } = reading
  const { state, note, problem } = status
  const silent = isSilent(reading, now)
  const behind = isBehind(reading)
  const { word, dot } = STATE_WORDS[state]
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
  if (stop === null || note !== STOP_WORDS[stop].detail) say(note)
  if (state === "halted")
    say(
      problem === null
        ? "It trades again only after you have looked into this and armed it again."
        : // It stopped over something it could not read or match, so it could not bring its numbers up to date either.
          "It trades again only after you have looked into this and armed it again. The numbers below are the last ones it knew."
    )
  if (problem !== null && problem !== note)
    say(`It opens nothing new right now. ${problem}`)
  say(status.unsold ?? null)
  if (!permission.ok) say(permission.reason)
  if (behind)
    say(
      "Your last command has not reached the bot yet. It reads its commands every five seconds."
    )
  return {
    word,
    dot,
    trouble: state === "halted",
    silent,
    stop,
    lines,
  }
}

/** "May trade until Dec 29, 1:04 PM", or that it is not armed. */
export const armedWords = ({
  control,
  permission,
}: Pick<BotReading, "control" | "permission">): string =>
  permission.ok ? `May trade ${untilWords(control)}` : "Not armed"

/** The rule and the money that the next arm uses. Null while the bot's commands cannot be read. */
export function nextArmWords(
  reading: Pick<
    BotReading,
    "control" | "controlProblem" | "checksum" | "status" | "now"
  >
): string | null {
  const { control, controlProblem, checksum, now } = reading
  const { mode } = control
  if (controlProblem === "unreachable") return null
  const paperRun = paperRunOf(reading, now)
  if (paperRun !== null)
    return paperRun.state === "running"
      ? `The next arm goes on with the 90-day run, with ${MODE_MONEY[mode]}.`
      : PAPER_RUN_OVER
  const { rule } = control.plan ?? defaultPlan()
  const known = versionOf(rule)
  const name = known ? versionName(known) : (checksum ?? ruleChecksum(rule))
  return `The next arm trades ${name}, with ${MODE_MONEY[mode]}.`
}

/** The strategy version that a bot is told to trade. */
export interface AssignedStrategy {
  name: string
  /** What sets it apart. Null for a rule of the owner's own. */
  note: string | null
  /** False while nothing is chosen. The first arm then takes this one. */
  isChosen: boolean
  /** What the run under way still trades when that is another one. */
  running: string | null
}

const versionWith = (hash: string): CatalogVersion | undefined =>
  STRATEGY_VERSIONS.find((version) => version.hash === hash)

const strategyName = (hash: string): string => {
  const version = versionWith(hash)
  return version ? versionName(version) : "A rule of your own"
}

export function strategyNow({
  control: { plan },
  status,
}: Pick<BotReading, "control" | "status">): AssignedStrategy {
  const wanted = bodyHash((plan ?? defaultPlan()).rule)
  // An older bot does not say which strategy its run trades.
  const running = status?.state === "running" ? status.strategy : null
  return {
    name: strategyName(wanted),
    note: versionWith(wanted)?.note ?? null,
    isChosen: plan !== null,
    running:
      running == null || running === wanted ? null : strategyName(running),
  }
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

/** Where to look before an order is given up for lost. */
const LOOK_FIRST: Record<RunMode, string> = {
  paper: "It was an order on paper, so no real money is in it.",
  demo: "Look at your demo account first: the order should neither wait nor have traded there.",
  live: "Look at your account on Kalshi first: the order should neither wait nor have traded there.",
}

/** What an arm does to the trading settings, and what is wrong with them. Nothing where the size in the rule trades. */
function armMoneyWords({
  control,
  status,
}: Pick<BotReading, "control" | "status">): string[] {
  if (!knowsMoney(status))
    return control.money === null
      ? []
      : [
          "This version of the bot cannot read the trading settings, so this arm removes them. Each trade then has the size in the rule.",
        ]
  if (!usesMoney(control)) return []
  const { money, limits } = settingsNow({ control })
  const { minTrade, maxTrade } = money
  const size =
    maxTrade === null
      ? `at least ${dollars(minTrade)} a trade`
      : `${dollars(minTrade)} to ${dollars(maxTrade)} a trade`
  const first = `There are no trading settings yet, so this arm sets them: ${size}.`
  return [
    ...(control.money !== null
      ? []
      : hasDefaultLimits(control.limits)
        ? [
            `${first} The limits change with them, to a loss of ${upTo(limits.maxMarketLoss)} on one market, ${upTo(limits.maxOpenLoss)} on everything open and ${upTo(limits.maxDailyLoss)} in a day.`,
          ]
        : [`${first} The limits stay as they are.`]),
    ...moneyWarnings(money, limits),
  ]
}

const upTo = (limit: number | null): string =>
  limit === null ? "any amount" : dollars(limit)

/** What each trade puts at stake, and what may be lost before the bot stops itself. Said before real money is armed. */
function stakeWords(control: BotReading["control"]): string {
  const { money, limits } = settingsNow({ control })
  const { maxDailyLoss, maxOrderContracts } = limits
  const size = usesMoney(control) ? `${sizingSentence(money.sizing)} ` : ""
  const order =
    maxOrderContracts === null
      ? "An order has no largest size."
      : `An order is for ${contractWords(maxOrderContracts * CONTRACT)} at most.`
  const day =
    maxDailyLoss === null
      ? "There is no limit on what it may lose in a day."
      : `It stops for the day after losing ${dollars(maxDailyLoss)}.`
  return `${size}${order} ${day}`
}

/** What each action will do, said before it is done. A paragraph each. */
export function actionWords(
  action: BotCommand["kind"],
  reading: BotReading,
  now: number
): string[] {
  const { control } = reading
  const nobody = nobodyThere(reading, now)
  const lines: (string | null)[] = (() => {
    switch (action) {
      case "arm":
        return [
          `Arming lets the bot open positions with ${MODE_MONEY[control.mode]} for the time you choose, inside the limits on this page. ${control.mode === "live" ? "It then buys and sells on your Kalshi account by itself, and you can lose what it pays." : "No real money is involved."}`,
          control.mode === "live" ? stakeWords(control) : null,
          control.plan === null
            ? `No strategy is chosen yet, so it trades the rule ${EVERY_MINUTE.name}, in a run that does not count as proof.`
            : null,
          ...armMoneyWords(reading),
          reading.status === null
            ? "No bot has reported yet. The permission waits in file storage, and a bot that starts while it lasts begins to trade."
            : isSilent(reading, now)
              ? "The bot is not running. The permission waits in file storage, and a bot that starts while it lasts begins to trade."
              : null,
        ]
      case "disarm":
        return [
          "Disarming takes back the permission to trade. The run ends and every waiting order is canceled.",
          positionWords(control.flattenOnStop),
          "The bot stays switched on and trades again when you arm it again.",
          nobody,
        ]
      case "stop":
        return [
          "Stop now switches the bot off. The run ends and every waiting order is canceled.",
          positionWords(control.flattenOnStop),
          "It trades again only after you arm it again.",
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
          control.mode === "live"
            ? "The account is the one at Kalshi. New settings apply from the bot's next look, also to a run that is under way."
            : null,
          knowsOpenEnds(reading.status)
            ? "Leave a limit empty for no limit."
            : null,
          nobody,
        ]
      case "paper_run":
        return paperRunStart(control) === null
          ? [
              `This opens a new paper account with ${dollars(PAPER_RUN.bankroll, 0)} and ends the run under way now. The profit on this page and your trading settings go with the old account. The trade record stays.`,
              PAPER_RUN_TERMS,
              "The rule and the limits are fixed until you end it. No real money is involved.",
              `The 90 days begin now. Arm the bot right after${knowsOpenEnds(reading.status) ? "" : ", and arm it again before each permission runs out: 31 days is the longest"}. Days without a permission count too.`,
              nobody,
            ]
          : [
              `This opens a new paper account with ${dollars(DEFAULT_MONEY.bankroll, 0)} and ends the 90-day run. It cannot be taken up again.`,
              `The bot goes back to the rule ${EVERY_MINUTE.name}, with the trading settings and limits of a first arm. The trade record stays.`,
              nobody,
            ]
      case "clear":
        return [
          "Clearing tells the bot to count this order as over, with nothing more traded. Nothing is sent to the exchange.",
          // The order was sent where the bot trades, whatever was chosen since.
          LOOK_FIRST[reading.status?.mode ?? control.mode],
          "If a trade turns up later all the same, the bot still books it. It trades again only after you arm it again.",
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
      const what = `buy ${sideWord(line.side)} of ${tickerName(line.ticker)}`
      if (line.order === null)
        return {
          title: `Signal held back by a limit: ${what}`,
          detail: `${line.reason}. ${line.refused ?? ""}`.trim(),
        }
      const { book, price, qty } = line.order
      // An offer of YES at 63¢ buys NO at 37¢.
      const paid = book === "bid" ? price : opposite(price)
      return {
        title: `Signal: ${what}`,
        detail: `${line.reason}. Order for ${contractWords(qty)} at ${cents(paid)}.${costWords(cost)}`,
      }
    }
    case "fill":
      return {
        title: `Filled ${contractWords(line.qty)} for the signal in line ${line.signal}`,
        detail: `YES price ${cents(line.price)}, fee ${dollars(line.fee)}, ${line.maker ? "as the order that waited" : "as the order that took"}.`,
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
  detail: string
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
      detail: `${check.problem ?? "The chain does not add up."} Checked ${when}. From there on the log cannot be trusted. Find out what changed it before you arm the bot again.`,
    }
  const lines = check.count.toLocaleString("en-US")
  const since =
    written !== null && written > check.head.seq
      ? ` ${(written - check.head.seq).toLocaleString("en-US")} more ${written - check.head.seq === 1 ? "line was" : "lines were"} written since. Check again to include them.`
      : ""
  if (check.count === 0)
    return {
      ok: true,
      title: "The signal log is empty",
      detail: `Checked ${when}. The first line is written when a run starts.${since}`,
    }
  return {
    ok: true,
    title: "The chain check passed",
    detail: `${check.count === 1 ? "The 1 line was" : `All ${lines} lines were`} read ${when}. Each follows the one before it and none was changed${check.expected ? ", and the log ends where the bot says it ends" : ". There is no status to compare its end with"}.${since}`,
  }
}

/* The list of commands */

export function commandWords({ command, outcome }: CommandEntry): LogWords {
  const title = ((): string => {
    switch (command.kind) {
      case "arm":
        return command.forMs === null
          ? "Arm until you stop it"
          : `Arm for ${spanWords(command.forMs)}`
      case "disarm":
        return "Disarm"
      case "stop":
        return command.sells === true
          ? "Stop now, asked to sell what it holds"
          : "Stop now"
      case "limits":
        return "Change limits"
      case "money":
        return command.newAccount
          ? `Open a new paper account with ${dollars(command.money.bankroll)}`
          : "Change trading settings"
      case "paper_run":
        return command.starts ? "Start the 90-day run" : "End the 90-day run"
      case "size":
        return `Change the order size to ${contractWords(command.contracts * CONTRACT)}`
      case "clear":
        return "Clear a lost order"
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
