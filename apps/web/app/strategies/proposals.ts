/**
 * What the last days propose for one bot, and the command that one press sends. The bar is
 * `proposeSwaps` in `@ktrader/core/strategy/propose`. Nothing here moves a bot: a proposal
 * is read with the page, and only the press of a signed-in person sends its command.
 *
 * A proposal puts another version of the same strategy in one place of the bot's plan.
 * Everything else of the plan stays: the other strategies, the coins, the shares, and
 * the money settings. No markup.
 */
import { defaultPlan } from "@ktrader/core"
import { EVERY_SERIES, legsOf } from "@ktrader/core/plan-legs"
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

import type { BotCommand, BotReading } from "../bot/api"
import { strategyOf } from "../bot/plan-set"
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
  }[]
  /** What the press sends. */
  command: Extract<BotCommand, { kind: "assign" | "assign_set" }>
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
  plan: NonNullable<BotReading["control"]["plan"]>,
  { legId, to }: SwapProposal
): Proposal["command"] {
  const strategy = `version:${to.id}`
  if (plan.kind !== "set") return { kind: "assign", strategy }
  return {
    kind: "assign_set",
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
 */
export function proposalsFor(
  side: BotSide,
  reading: ProposalReading | null,
  evidence: ProposalEvidence
): Proposal[] {
  if (reading === null || isUnknown(reading)) return []
  const plan = reading.control.plan ?? defaultPlan()
  const places = legsOf(plan, DEFAULT_SERIES).flatMap(
    ({ id, rule, markets }) => {
      const hash = hashOf(rule)
      const series = markets
        .map((market) => market.series)
        .filter((one) => one !== EVERY_SERIES)
      return hash === null ? [] : [{ legId: id, hash, series }]
    }
  )
  return proposeSwaps({
    places,
    catalog: STRATEGY_VERSIONS,
    evidence,
    canTrade: (rule) => engineGap(reading.status, rule) === null,
  }).map((proposal) => ({
    key: `${side} ${proposal.legId ?? ""} ${proposal.to.id}`,
    side,
    from: versionName(proposal.from),
    to: versionName(proposal.to),
    coins: proposal.series.map(({ series, from, to }) => ({
      name: marketName(series, proposal.to.rule),
      from,
      to,
    })),
    command: commandOf(plan, proposal),
  }))
}
