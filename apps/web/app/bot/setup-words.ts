/**
 * What a setup is and does, in words: for its card on the Strategies page
 * (`best-setup.tsx`) and for the agent's `bot_status`. On paper a setup starts the bot
 * over. With real money it changes the bot's strategies and nothing else (`commandOfSetup`).
 */
import {
  type BotControl,
  type BotPlan,
  isCounted,
  knowsMoney,
  knowsOpenEnds,
  knowsShares,
  moneyOf,
  type RiskLimits,
  type Rule,
} from "@ktrader/core"
import { byKProfit, type KScores } from "@ktrader/core/account"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { DEFAULT_MONEY, followsEdge, PAPER_LIMITS } from "@ktrader/core/money"
import { legsOf, type PlanLeg } from "@ktrader/core/plan-legs"
import { numbersOf } from "@ktrader/core/pricing/nightly"
import { isLadder } from "@ktrader/core/rules/ladder"
import {
  BEST_SETUPS,
  offeredTo,
  bodyHash,
  type StrategySetup,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { dayWithin, dollars } from "@ktrader/ui/lib/format"

import {
  scoredFromWords,
  unscoredWords,
} from "../../components/strategy-results/words"
import type { BotReading, SetupTest, SetupTests } from "./api"
import {
  boundsSentence,
  followsSentence,
  NO_LIMITS_WORDS,
  sizingSentence,
} from "./money"
import {
  coinsOf,
  legName,
  listed,
  paperRunLeaves,
  planEditLines,
  shareWords,
} from "./plan-words"
import { isArmed } from "./reading"
import { releaseNews } from "./release"
import { commandOfSetup, planOfSetup, type SetupPlan } from "./setups"
import type { BotSide } from "./side"
import { lossWords, NEW_ACCOUNT_OPENS } from "./words"

const START = dollars(DEFAULT_MONEY.bankroll, 0)

export interface SetupButton {
  /** What stands above the list of what it would trade, before its command goes out. */
  asks: string
  text: string
  /** While its command is on the way. */
  sending: string
  /** For a screen reader, which hears the button without the setup above it. It holds `text`, because who steers by voice says what is on the button. */
  label: (setup: string) => string
  /** The title over what it does. */
  does: string
  /** What to do once a newer bot is there. */
  then: string
}

/** The button of a setup, for each of the two bots. */
export const SETUP_BUTTONS: Record<BotSide, SetupButton> = {
  paper: {
    asks: `Start over with ${START} on these strategies?`,
    text: `Start over with ${START}`,
    sending: "Starting over",
    label: (setup) => `Start over with ${START} on ${setup}`,
    does: "What a start does",
    then: "start over",
  },
  real: {
    asks: "Trade these strategies with real money?",
    text: "Trade this setup",
    sending: "Assigning",
    label: (setup) => `Trade this setup with real money: ${setup}`,
    does: "What the button does",
    then: "trade it",
  },
}

/** Whether these settings are those of a first start, which the nightly tests trade with too. What the account is worth is not part of it: every trade changes that. */
function isFirstStart({ money, limits }: BotControl): boolean {
  if (money === null) return false
  const { sizing, minTrade, maxTrade, shares = {} } = money
  const first = DEFAULT_MONEY.sizing
  return (
    sizing.kind === "kelly" &&
    first.kind === "kelly" &&
    sizing.fraction === first.fraction &&
    minTrade === DEFAULT_MONEY.minTrade &&
    maxTrade === DEFAULT_MONEY.maxTrade &&
    Object.keys(shares).length === 0 &&
    followsEdge(money) &&
    Object.entries(PAPER_LIMITS).every(
      ([name, limit]) =>
        limit !== null || limits[name as keyof RiskLimits] === null
    )
  )
}

/** What a plan trades, whatever its strategies are called and in which order they stand. */
const tradesOf = (plan: BotPlan): string =>
  legsOf(plan, DEFAULT_SERIES)
    .flatMap(({ rule, markets }) =>
      markets.map(
        ({ series, share, grows = false }) =>
          `${bodyHash(rule)} ${series} ${share} ${grows}`
      )
    )
    .sort()
    .join()

/**
 * What stands in place of the button, because the bot has all that it would send. Null
 * for every other setup.
 */
function hasWords(
  { side, control, status }: BotReading,
  plan: BotPlan,
  now: number
): string | null {
  const isSame =
    control.plan !== null &&
    !isCounted(control.plan) &&
    tradesOf(control.plan) === tradesOf(plan)
  if (!isSame) return null
  const on = isArmed(control, now) ? "The bot is on with this." : null
  // The strategies are all that its button sends.
  if (side === "real") return on ?? "The next start trades this."
  // A run that keeps the sizes of an older bot is not on with it. One that only waits to
  // make room for a new account is: its status names another account than the commands do.
  const hasOldSizes =
    status?.oldSizes === true &&
    status.paperOpenedTs === control.money?.openedTs
  return isFirstStart(control) && !hasOldSizes ? on : null
}

/** The strategies of a setup, a line each. Those that differ only in their coin share one. */
function strategyLines(legs: readonly PlanLeg[]): string[] {
  const alike = new Map<string, PlanLeg[]>()
  for (const leg of legs) {
    const [market] = leg.markets
    const key = `${bodyHash(leg.rule)} ${market?.share} ${market?.grows}`
    alike.set(key, [...(alike.get(key) ?? []), leg])
  }
  return [...alike.values()].map((group) => {
    const [first] = group
    if (first === undefined) return ""
    const coins = coinsOf(group)
    const share = shareWords(first.markets[0]?.share ?? 1)
    const each = group.length > 1 ? " each" : ""
    const start = first.markets[0]?.grows ? " to start with" : ""
    return `${coins}, ${share} of the stake${each}${start}: ${legName(first.rule)}`
  })
}

/**
 * Whether a bot with these nights has the one that a rule needs on a series. It names a
 * night only with the series that it trades. A ladder rule needs the night of its coin
 * alone (`nightsFor` in `live/engine.ts` of the core), whichever series names it.
 */
const hasNight = (
  rule: Pick<Rule, "market">,
  series: string,
  nights: Record<string, number | null>
): boolean =>
  Object.entries(nights).some(
    ([one, night]) =>
      typeof night === "number" &&
      (one === series ||
        (isLadder(rule) && coinOfTicker(one)?.id === coinOfTicker(series)?.id))
  )

/**
 * What the strategies wait for that go by numbers of each night. Null once every coin of theirs has some.
 *
 * @param isOff Whether the button leaves a bot off that is off. Only its owner starts it then, and no number.
 */
function waitsFor(
  legs: readonly PlanLeg[],
  { nights = {} }: Pick<NonNullable<BotReading["status"]>, "nights">,
  isOff: boolean
): string | null {
  const without = legs.filter(
    ({ rule, markets }) =>
      numbersOf(rule) === "nightly" &&
      markets.some(({ series }) => !hasNight(rule, series, nights))
  )
  if (without.length === 0) return null
  const where =
    without.length === legs.length ? "It" : `On ${coinsOf(without)} it`
  return `${where} buys nothing until the first nightly numbers are there${isOff ? "" : ", and begins by itself then"}.`
}

/** Which contracts of a setup are in its test from a later day on. Null when all are in it from the start. */
function joinedWords(
  legs: readonly PlanLeg[],
  { from, through, joined = [] }: Extract<SetupTest, { days: number }>
): string | null {
  const dayOf = dayWithin(through - from)
  const byDay = new Map<string, PlanLeg[]>()
  for (const [at, leg] of legs.entries()) {
    const since = joined[at] ?? null
    if (since === null) continue
    const day = dayOf(since)
    byDay.set(day, [...(byDay.get(day) ?? []), leg])
  }
  if (byDay.size === 0) return null
  const isOne = (some: readonly PlanLeg[]): boolean =>
    new Set(some.map((leg) => coinsOf([leg]))).size === 1
  const parts = [...byDay].map(
    ([day, some], at) =>
      `${coinsOf(some)}${at > 0 ? "" : isOne(some) ? " is in the test" : " are in the test"} only from ${day} on`
  )
  const data = isOne([...byDay.values()].flat()) ? "Its" : "Their"
  return `${listed(parts)}. ${data} data begins there.`
}

/** The K scores of a setup and the days that they come from, or why it has none. */
function scoresOfSetup(
  tests: SetupTests | null,
  { key, legs }: Pick<SetupPlan, "key" | "legs">
): Pick<SetupChoice, "scores" | "scoresLine"> {
  if (tests === null)
    return {
      scores: null,
      scoresLine:
        "K scores: they could not be read. Load this page again to see them.",
    }
  const test = tests[key]
  if (test === undefined)
    return { scores: null, scoresLine: unscoredWords(null) }
  if ("problem" in test)
    return { scores: null, scoresLine: unscoredWords(null, test.problem) }
  const scores = test.account.kScores ?? null
  if (scores === null)
    return { scores, scoresLine: unscoredWords(test.account) }
  const joined = joinedWords(legs, test)
  return {
    scores,
    scoresLine: `${scoredFromWords(test)}${joined === null ? "" : ` ${joined}`}`,
  }
}

/** The setups by their K Profit Score (`byKProfit`). Null while one of them has no scores: nobody knows its place then. */
function byScores(choices: readonly SetupChoice[]): SetupChoice[] | null {
  const scored = choices.flatMap((choice) =>
    choice.scores === null ? [] : [{ choice, scores: choice.scores }]
  )
  return scored.length < choices.length
    ? null
    : scored
        .sort((a, b) => byKProfit(a.scores, b.scores))
        .map(({ choice }) => choice)
}

/** One setup on the card. */
export interface SetupChoice {
  name: string
  note: string
  /** Its strategies, a line each. */
  strategies: string[]
  /** Of its newest nightly test. They say which setup stands first, and nothing else depends on them. Null when there are none. */
  scores: KScores | null
  /** How many days the scores come from, or why there are none. */
  scoresLine: string
  waits: string | null
  /** What stands in place of its button, because the bot has this one. Null for the others. */
  has: string | null
  /** What the bot trades then. */
  plan: BotPlan
  /** What its button sends. */
  command: ReturnType<typeof commandOfSetup>
}

export interface SetupWords {
  /** The setups that the bot can trade, by their scores (`byScores`). In the order of the list until all of them have some. */
  choices: SetupChoice[]
  /** What stands below the title of the card. */
  description: string
  /** What the button does, a sentence each. The same for every setup. */
  lines: string[]
  /** What the button takes the place of: the one of `lines` that stands beside it. Null when it replaces nothing. */
  replaces: string | null
  /** What a newer bot would do better, and what to press first. Null when there is nothing. */
  newer: string | null
  /** Whether the bot can read what it needs for a setup: what a start writes, or its own settings. */
  canTrade: boolean
}

/** What a setup takes the place of. Null for a bot that has no strategy yet. */
const replacesWords = ({ side, control, status }: BotReading): string | null =>
  side === "real"
    ? control.plan &&
      "The setup takes the place of every strategy that the bot has now."
    : paperRunStart(control) === null
      ? "It takes the place of the paper account on the Bot page. The trade record stays."
      : `It ends the paper run, which cannot be taken up again. ${paperRunLeaves({ control, status })}`

/** What a start on a setup does to the bot on paper, besides `replacesWords`. */
const startLines = ({ status }: BotReading): string[] => [
  `It opens a new paper account with ${START}.`,
  sizingSentence(DEFAULT_MONEY.sizing),
  ...(knowsShares(status) ? [followsSentence(DEFAULT_MONEY)] : []),
  `${boundsSentence(DEFAULT_MONEY)} ${lossWords(DEFAULT_MONEY, PAPER_LIMITS)} It trades until you stop it.`,
  NEW_ACCOUNT_OPENS,
]

/** The same for the bot with real money, in the words of the editor of its strategies. */
const assignLines = (reading: BotReading): string[] => [
  // Commands from before there were settings have none, and then the size in the rule trades until the next start.
  ...(moneyOf(reading.control) === null
    ? []
    : [
        "The bot trades the setup with the trading settings of the Bot page, which stay as they are.",
      ]),
  // The scores say what these strategies make with the settings of the tests. With others it is another amount.
  ...(isFirstStart(reading.control)
    ? []
    : [
        `The K scores come from tests with the settings "No limits": ${NO_LIMITS_WORDS}.`,
      ]),
  ...planEditLines(reading, "It begins when you start the bot."),
]

/**
 * What the card says. Null when it has nothing to offer: on the demo exchange, and while
 * nobody can read what the bot was told.
 */
export function setupWords(
  reading: BotReading,
  now: number,
  /** Null when they could not be read. */
  tests: SetupTests | null,
  setups: readonly StrategySetup[] = BEST_SETUPS
): SetupWords | null {
  const { side, control, controlProblem, status, release } = reading
  if (control.mode !== (side === "real" ? "live" : "paper")) return null
  if (controlProblem === "unreachable") return null
  const plans = setups.map((setup) => ({
    setup,
    found: planOfSetup(setup, status),
  }))
  const able = plans.flatMap(({ setup, found }) =>
    found === null ? [] : { setup, found }
  )
  const choices = offeredTo(able).map(({ setup: { name, note }, found }) => {
    const { legs, plan } = found
    return {
      name,
      note,
      strategies: strategyLines(legs),
      ...scoresOfSetup(tests, found),
      waits: waitsFor(
        legs,
        status ?? {},
        side === "real" && !isArmed(control, now)
      ),
      has: hasWords(reading, plan, now),
      plan,
      command: commandOfSetup(found, side),
    }
  })
  if (choices.length === 0) return null
  const ranked = choices.length > 1 ? byScores(choices) : null
  // Several setups hold the same strategy, and each would name its better version.
  const trades = [
    ...new Set(
      plans.flatMap(({ setup, found }) =>
        found === null ? [setup.name] : found.better.map(versionName)
      )
    ),
  ]
  const gains = [
    ...(trades.length === 0
      ? []
      : [`trades ${listed(trades.map((name) => `"${name}"`))}`]),
    ...(knowsShares(status)
      ? []
      : ["buys parts of a contract and follows what its own trades make"]),
  ]
  const canMove = (releaseNews(release, now)?.button ?? null) !== null
  const canTrade = knowsMoney(status) && knowsOpenEnds(status)
  const news = canTrade
    ? gains.length === 0
      ? null
      : `A newer version of the bot ${gains.join(", and ")}.`
    : "The bot on your server is too old for this setup."
  const first = canMove
    ? `Press "Move both bots" on the Bot page first, and ${SETUP_BUTTONS[side].then} after that.`
    : canTrade
      ? "It is not ready on your server yet."
      : "Update the bot on its server first."
  const replaces = replacesWords(reading)
  return {
    choices: ranked ?? choices,
    description: `The strategies that did best in our tests${
      ranked !== null
        ? ", the highest K Profit Score first"
        : side === "real"
          ? ""
          : ", with all of their settings"
    }`,
    lines: [
      ...(replaces === null ? [] : [replaces]),
      ...(side === "real" ? assignLines(reading) : startLines(reading)),
    ],
    replaces,
    newer: news && `${news} ${first}`,
    canTrade,
  }
}
