"use client"

/**
 * "Our best setup" on the paper side of the Bot page: the setups of `BEST_SETUPS` that
 * the bot can trade, each with one button that starts the bot over on it (`start_over`),
 * with the money and the limits of a first start.
 */
import {
  type BotControl,
  type BotPlan,
  knowsMoney,
  knowsOpenEnds,
  knowsShares,
  type RiskLimits,
} from "@ktrader/core"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { DEFAULT_MONEY, followsEdge, PAPER_LIMITS } from "@ktrader/core/money"
import { legsOf, type PlanLeg } from "@ktrader/core/plan-legs"
import {
  BEST_SETUPS,
  bodyHash,
  type StrategySetup,
  versionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { Button } from "@ktrader/ui/components/button"
import { Panel } from "@ktrader/ui/kit/panel"
import { dollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { ScoresOfVersion } from "@/components/strategy-results/scores-of-version"

import { Problem, type SendCommand, useSend } from "./actions"
import type { BotCommand, BotReading } from "./api"
import { boundsSentence, followsSentence, sizingSentence } from "./money"
import { strategyOf } from "./plan-set"
import { coinsOf, legName, listed, shareWords } from "./plan-words"
import { isArmed } from "./reading"
import { releaseNews } from "./release"
import { planOfSetup } from "./setups"
import { lossWords, NEW_ACCOUNT_OPENS } from "./words"

const START = dollars(DEFAULT_MONEY.bankroll, 0)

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

/** One setup on the card. */
export interface SetupChoice {
  name: string
  note: string
  /** What the bot would trade. */
  legs: PlanLeg[]
  /** Its strategies, a line each. */
  strategies: string[]
  waits: string | null
  /** Whether the bot is on with exactly this, so that there is nothing to start. */
  isOn: boolean
  /** What its button sends. */
  command: Extract<BotCommand, { kind: "start_over" }>
}

export interface SetupWords {
  /** The setups that the bot can trade, our best first. */
  choices: SetupChoice[]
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
    const { legs, plan } = found
    return {
      name,
      note,
      legs,
      strategies: strategyLines(legs),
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
    choices,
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

/** One setup with its button. The scores of several strategies in one account belong below their lines too. */
function Setup({
  choice: { name, note, legs, strategies, waits, isOn },
  isFirst,
  isSending,
  onStart,
}: {
  choice: SetupChoice
  isFirst: boolean
  /** "this" while this very setup is on its way, "other" while another command is. */
  isSending: "this" | "other" | null
  /** Null where the bot cannot read what the button writes. */
  onStart: (() => void) | null
}) {
  const [only, ...others] = legs
  const version = only && others.length === 0 ? versionOf(only.rule) : null
  return (
    <li className="grid gap-3 py-5 first:pt-0">
      <div className="grid max-w-[75ch] gap-1">
        <p className="font-semibold">{name}</p>
        <p className="text-ui text-muted-foreground">{note}</p>
      </div>
      <ul className="grid max-w-[75ch] list-disc gap-1 pl-5 text-ui">
        {strategies.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {version !== null && <ScoresOfVersion version={version} />}
      {waits !== null && <p className="max-w-[75ch] text-ui">{waits}</p>}
      {isOn && <p className="text-ui font-medium">The bot is on with this.</p>}
      {!isOn && onStart !== null && (
        <Button
          variant={isFirst ? "default" : "outline"}
          disabled={isSending !== null}
          aria-label={`Start over with ${START} on ${name}`}
          onClick={onStart}
          className="w-fit touch-target"
        >
          {isSending === "this" ? "Starting over" : `Start over with ${START}`}
        </Button>
      )}
    </li>
  )
}

/**
 * The card stands on top of the page while the bot runs none of the setups. Once it runs
 * one, the card stands under "Setup" instead, where the others stay in reach.
 */
export function BestSetup({
  reading,
  now,
  place,
  onCommand,
}: {
  reading: BotReading
  now: number
  place: "top" | "setup"
  onCommand: SendCommand
}) {
  const [done, setDone] = React.useState<string | null>(null)
  const [pressed, setPressed] = React.useState<string | null>(null)
  const { isSending, problem, send } = useSend(onCommand, (sent) =>
    setDone(sent.text)
  )
  if (reading.side !== "paper") return null
  const words = setupWords(reading, now)
  const runsOne = words?.choices.some(({ isOn }) => isOn) ?? false
  return (
    <>
      <p
        aria-live="polite"
        className={cn("text-ui font-medium", done === null && "sr-only")}
      >
        {done}
      </p>
      {words !== null && runsOne === (place === "setup") && (
        <Panel
          title="Our best setup"
          description="The strategies that did best in our tests, with all of their settings"
        >
          <div className="grid gap-5 rounded-xl border bg-card p-5 md:p-7">
            <ul className="grid divide-y">
              {words.choices.map((choice, at) => (
                <Setup
                  key={choice.name}
                  choice={choice}
                  isFirst={at === 0}
                  isSending={
                    !isSending
                      ? null
                      : pressed === choice.name
                        ? "this"
                        : "other"
                  }
                  onStart={
                    words.canStart
                      ? () => {
                          setDone(null)
                          setPressed(choice.name)
                          void send(choice.command)
                        }
                      : null
                  }
                />
              ))}
            </ul>
            <Problem problem={problem} />
            <div className="grid max-w-[75ch] gap-1 text-ui">
              <p className="font-medium">What a start does</p>
              <ul className="grid list-disc gap-1 pl-5">
                {words.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            {words.newer !== null && (
              <p className="max-w-[75ch] text-ui font-medium">{words.newer}</p>
            )}
          </div>
        </Panel>
      )}
    </>
  )
}
