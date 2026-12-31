/**
 * What the last days propose for one bot, and the command that one press sends. The bar is
 * `proposeSwaps` in `@ktrader/core/strategy/propose`. Nothing here moves a bot: a proposal
 * is read with the page, and its command goes out when a signed-in person presses, or when
 * an agent asks for the same through a capability (`strategies_list`).
 *
 * A proposal puts another version of the same strategy in one place of the bot's plan.
 * Everything else of the plan stays: the other strategies, the coins, the shares, and
 * the money settings. No markup.
 */
import { defaultPlan } from "@ktrader/core"
import { EVERY_SERIES, legsOf, rulesOf } from "@ktrader/core/plan-legs"
import {
  bodyHash,
  STRATEGY_VERSIONS,
  versionName,
} from "@ktrader/core/strategy/catalog"
import {
  type ProposalEvidence,
  proposeSwaps,
  type SwapProposal,
} from "@ktrader/core/strategy/propose"
import type { RecentEdge } from "@ktrader/core/strategy/recent"
import { engineGap } from "@ktrader/core/strategy/version"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { isOurBest } from "@ktrader/kalshi/setup-parts"

import type { BotCommand, BotReading } from "../bot/api"
import { planKey, strategyOf } from "../bot/plan-set"
import type { BotSide } from "../bot/side"

import { marketName } from "./markets"

export interface Proposal {
  /** Tells it from every other proposal of the page. */
  key: string
  side: BotSide
  /** "Learned odds 10: by the numbers of each night". */
  from: string
  to: string
  /** The coins of the place, each with the test of both versions in the last 7, 28, and 90 days. */
  coins: {
    /** `marketName` of the series. */
    name: string
    from: readonly RecentEdge[]
    to: readonly RecentEdge[]
    /** `RecentPair.held` */
    held: number
  }[]
  /**
   * Whether the proposed version is one of our best on every coin of the place. An agent
   * gives the bot with real money nothing else (`notOurBest` in `bot-runs.ts`), and the
   * owner takes what the owner likes.
   */
  isOurBest: boolean
  /** What the press sends. `onPlan` names the plan that it was made for, and the server refuses it on any other. */
  command: Extract<BotCommand, { kind: "assign" | "assign_set" }> & {
    onPlan: string
  }
}

/** Null for a rule from long ago that this version cannot read. */
function hashOf(rule: Parameters<typeof bodyHash>[0]): string | null {
  try {
    return bodyHash(rule)
  } catch {
    return null
  }
}

/** What a proposal needs to know of a bot. */
export type ProposalReading = Pick<BotReading, "controlProblem" | "lost"> & {
  control: Pick<BotReading["control"], "plan">
  status: { engine?: number } | null
}

/** Whether nobody can tell what the bot trades: then nothing is proposed for it. */
const isUnknown = (reading: ProposalReading): boolean =>
  Boolean(reading.lost?.includes("plan")) ||
  reading.controlProblem === "damaged" ||
  reading.controlProblem === "unreachable"

/**
 * The same plan with the proposed version in its place. A plan of one rule gets the
 * version alone, as "Assign to a bot" would. Every other strategy of a set keeps its
 * name, so the server takes the very rule that the plan holds.
 */
function commandOf(
  held: BotReading["control"]["plan"],
  { legId, to }: SwapProposal
): Proposal["command"] {
  const plan = held ?? defaultPlan()
  const strategy = `version:${to.id}`
  const onPlan = planKey(held)
  if (plan.kind !== "set") return { kind: "assign", strategy, onPlan }
  return {
    kind: "assign_set",
    onPlan,
    legs: plan.legs.map(({ id, rule, markets }) => ({
      id,
      strategy: id === legId ? strategy : strategyOf(rule),
      markets,
    })),
  }
}

/**
 * @param reading The bot as it was read. Null when it could not be.
 * @param evidence The tests of two versions over the same days (`recentPair`).
 * @param gone The strategies that the owner deleted, by `bodyHash`. None of them is proposed.
 */
export function proposalsFor(
  side: BotSide,
  reading: ProposalReading | null,
  evidence: ProposalEvidence,
  gone: ReadonlySet<string> = new Set()
): Proposal[] {
  if (reading === null || isUnknown(reading)) return []
  const { plan } = reading.control
  const places = legsOf(plan ?? defaultPlan(), DEFAULT_SERIES).flatMap(
    ({ id, rule, markets }) => {
      const hash = hashOf(rule)
      const series = markets
        .map((market) => market.series)
        .filter((one) => one !== EVERY_SERIES)
      return hash === null ? [] : [{ legId: id, hash, rule, series }]
    }
  )
  // What such a rule buys, nobody can tell. So nobody can tell what may stand beside it.
  if (places.length < rulesOf(plan ?? defaultPlan()).length) return []
  return proposeSwaps({
    places,
    catalog: STRATEGY_VERSIONS,
    evidence,
    canTrade: (rule) =>
      engineGap(reading.status, rule) === null && !gone.has(hashOf(rule) ?? ""),
  }).map((proposal) => ({
    key: `${side} ${proposal.legId ?? ""} ${proposal.to.id}`,
    side,
    from: versionName(proposal.from),
    to: versionName(proposal.to),
    coins: proposal.series.map(({ series, from, to, held }) => ({
      name: marketName(series, proposal.to.rule),
      from,
      to,
      held,
    })),
    isOurBest: proposal.series.every(({ series }) =>
      isOurBest(proposal.to.rule, series, reading.status)
    ),
    command: commandOf(plan, proposal),
  }))
}
