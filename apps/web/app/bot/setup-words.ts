/**
 * What "Our best setup" is and does, in words: for its card on the Bot page
 * (`best-setup.tsx`) and for the agent's `bot_status`.
 */
import {
  type BotControl,
  type BotPlan,
  knowsMoney,
  knowsOpenEnds,
  knowsShares,
  type RiskLimits,
} from "@ktrader/core"
import type { KScores } from "@ktrader/core/account"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { DEFAULT_MONEY, followsEdge, PAPER_LIMITS } from "@ktrader/core/money"
import { legsOf, type PlanLeg } from "@ktrader/core/plan-legs"
import {
  BEST_SETUPS,
  bodyHash,
  type StrategySetup,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { dollars } from "@ktrader/ui/lib/format"

import {
  scoredFromWords,
  unscoredWords,
} from "../../components/strategy-results/words"
import type { BotCommand, BotReading, SetupTests } from "./api"
import { boundsSentence, followsSentence, sizingSentence } from "./money"
import { strategyOf } from "./plan-set"
import { coinsOf, legName, listed, shareWords } from "./plan-words"
import { isArmed } from "./reading"
import { releaseNews } from "./release"
import { planOfSetup } from "./setups"
import { lossWords, NEW_ACCOUNT_OPENS } from "./words"

export const START = dollars(DEFAULT_MONEY.bankroll, 0)

/** Whether these settings are those of a first start. What the account is worth is not part of it: every trade changes that. */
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
 * Whether the bot is on with exactly this setup. A run that keeps the sizes of an older
 * bot is not. One that only waits to make room for a new account does not count: its
 * status names another account than the commands do.
 */
const runs = (
  { control, status }: BotReading,
  plan: BotPlan,
  now: number
): boolean =>
  isArmed(control, now) &&
  control.plan !== null &&
  !(control.plan.kind === "rule" && control.plan.counted) &&
  tradesOf(control.plan) === tradesOf(plan) &&
  isFirstStart(control) &&
  !(
    status?.oldSizes === true &&
    status.paperOpenedTs === control.money?.openedTs
  )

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
    const coins = coinsOf(group.flatMap(({ markets }) => markets))
    const share = shareWords(first.markets[0]?.share ?? 1)
    const each = group.length > 1 ? " each" : ""
    const start = first.markets[0]?.grows ? " to start with" : ""
    return `${coins}, ${share} of the stake${each}${start}: ${legName(first.rule)}`
  })
}

/** What the strategies wait for that go by numbers of each night. Null once every coin of theirs has some. */
function waitsFor(
  legs: readonly PlanLeg[],
  { nights = {} }: Pick<NonNullable<BotReading["status"]>, "nights">
): string | null {
  const without = legs.filter(
    ({ rule: { entry }, markets }) =>
      entry.kind === "edge" &&
      entry.numbers !== undefined &&
      // A bot names only the series that it trades. Of any other it is not known.
      markets.some(({ series }) => typeof nights[series] !== "number")
  )
  if (without.length === 0) return null
  const where =
    without.length === legs.length
      ? "It"
      : `On ${coinsOf(without.flatMap(({ markets }) => markets))} it`
  return `${where} buys nothing until the first nightly numbers are there, and begins by itself then.`
}

/** The K scores of a setup and the days that they come from, or why it has none. */
function scoresOfSetup(
  tests: SetupTests | null,
  key: string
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
  return {
    scores,
    scoresLine:
      scores === null ? unscoredWords(test.account) : scoredFromWords(test),
  }
}

/**
 * The setups by their K Profit Score, the highest first, and among equals by their K
 * Safety Score. Null while one of them has no scores: nobody knows its place then.
 */
function byScores(choices: readonly SetupChoice[]): SetupChoice[] | null {
  const scored = choices.flatMap((choice) =>
    choice.scores === null ? [] : [{ choice, ...choice.scores }]
  )
  return scored.length < choices.length
    ? null
    : scored
        .sort((a, b) => b.profit - a.profit || b.safety - a.safety)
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
  /** Whether the bot is on with exactly this, so that there is nothing to start. */
  isOn: boolean
  /** What its button sends. */
  command: Extract<BotCommand, { kind: "start_over" }>
}

export interface SetupWords {
  /** The setups that the bot can trade, by their scores (`byScores`). In the order of the list until all of them have some. */
  choices: SetupChoice[]
  /** What stands below the title of the card. */
  description: string
  /** What the button does, a sentence each. The same for every setup. */
  lines: string[]
  /** What a newer bot would do better, and what to press first. Null when there is nothing. */
  newer: string | null
  /** Whether the bot can read what the button writes. The server refuses it for an older one. */
  canStart: boolean
}

/**
 * What the card says. Null when it has nothing to offer: with real money, away from
 * paper, and while nobody can read what the bot was told.
 */
export function setupWords(
  reading: BotReading,
  now: number,
  /** Null when they could not be read. */
  tests: SetupTests | null,
  setups: readonly StrategySetup[] = BEST_SETUPS
): SetupWords | null {
  const { side, control, controlProblem, status, release } = reading
  if (side !== "paper" || control.mode !== "paper") return null
  if (controlProblem === "unreachable") return null
  const plans = setups.map((setup) => ({
    setup,
    found: planOfSetup(setup, status),
  }))
  const choices = plans.flatMap(({ setup: { name, note }, found }) => {
    if (found === null) return []
    const { legs, plan, key } = found
    return {
      name,
      note,
      strategies: strategyLines(legs),
      ...scoresOfSetup(tests, key),
      waits: waitsFor(legs, status ?? {}),
      isOn: runs(reading, plan, now),
      command: {
        kind: "start_over" as const,
        ...(plan.kind === "rule"
          ? { strategy: strategyOf(plan.rule) }
          : {
              legs: legs.map(({ id, rule, markets }) => ({
                id,
                strategy: strategyOf(rule),
                markets,
              })),
            }),
      },
    }
  })
  if (choices.length === 0) return null
  const ranked = choices.length > 1 ? byScores(choices) : null
  const follows = knowsShares(status)
  const trades = plans.flatMap(({ setup, found }) =>
    found === null ? [setup.name] : found.better.map(versionName)
  )
  const gains = [
    ...(trades.length === 0
      ? []
      : [`trades ${listed(trades.map((name) => `"${name}"`))}`]),
    ...(follows
      ? []
      : ["buys parts of a contract and follows what its own trades make"]),
  ]
  const canMove = (releaseNews(release, now)?.button ?? null) !== null
  const canStart = knowsMoney(status) && knowsOpenEnds(status)
  const news = canStart
    ? gains.length === 0
      ? null
      : `A newer version of the bot ${gains.join(", and ")}.`
    : "The bot on your server is too old for this setup."
  const first = canMove
    ? 'Press "Move both bots" first, and start over after that.'
    : canStart
      ? "It is not ready on your server yet."
      : "Update the bot on its server first."
  return {
    choices: ranked ?? choices,
    description: `The strategies that did best in our tests, ${ranked === null ? "with all of their settings" : "the highest K Profit Score first"}`,
    lines: [
      `It opens a new paper account with ${START}.`,
      sizingSentence(DEFAULT_MONEY.sizing),
      ...(follows ? [followsSentence(DEFAULT_MONEY)] : []),
      `${boundsSentence(DEFAULT_MONEY)} ${lossWords(DEFAULT_MONEY, PAPER_LIMITS)} It trades until you stop it.`,
      paperRunStart(control) === null
        ? "It takes the place of the paper account on this page. The trade record stays."
        : "It ends the paper run, which cannot be taken up again. The trade record stays.",
      NEW_ACCOUNT_OPENS,
    ],
    newer: news && `${news} ${first}`,
    canStart,
  }
}
