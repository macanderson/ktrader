/**
 * What the last days propose for one bot, and the command that one press sends. The bar is
 * `proposeSwaps` in `@ktrader/core/strategy/propose`. Nothing here moves a bot: a proposal
 * is read with the page, and its command goes out when a signed-in person presses, or when
 * an agent asks for the same through a capability (`strategies_list`).
 *
 * A proposal puts another version of the same strategy in one place of the bot's plan.
 * Everything else of the plan stays: the other strategies, the coins, the shares, and
 * the money settings. No markup.
 *
 * What gets no proposal gets a reason: `no-proposal.ts`.
 */
import { type BotPlan, type BotSide, defaultPlan, planFor } from "@ktrader/core"
import { type ListedBot, MAIN_PAPER_BOT } from "@ktrader/core/bots/list"
import { planKey } from "@ktrader/core/plan-key"
import { EVERY_SERIES, legsOf, rulesOf } from "@ktrader/core/plan-legs"
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import {
  type ProposalEvidence,
  type ProposalPlace,
  type ProposalVersion,
  type ProposeInput,
  proposeSwaps,
  type SwapProposal,
} from "@ktrader/core/strategy/propose"
import type { RecentEdge } from "@ktrader/core/strategy/recent"
import { engineGap } from "@ktrader/core/strategy/version"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import type { BotCommand, BotReading } from "../bot/api"
import { strategyOf } from "../bot/plan-set"
import { isPlanUnknown } from "../bot/reading"
import { hashOf } from "./hash"
import { marketName } from "./markets"

/** The bot that a proposal is for. */
export type ProposalBot = Pick<ListedBot, "id" | "name" | "side">

/** Whose proposal it is, or whose strategy has none. */
export interface OfBot {
  side: BotSide
  /** A backend that is some minutes older than the page leaves it out (`docs/web-on-aws.md`, "New versions"). Read it with `botOfProposal`. */
  bot?: ProposalBot
}

/** An older backend proposes for the two bots from before the list alone, whose id is their side. */
export const botOfProposal = ({ bot, side }: OfBot): ProposalBot =>
  bot ?? { id: side, name: side, side }

export interface Proposal extends OfBot {
  /** Tells it from every other proposal of the page. */
  key: string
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
  /** What the press sends. `onPlan` names the plan that it was made for, and the server refuses it on any other. */
  command: Extract<BotCommand, { kind: "assign" | "assign_set" }> & {
    onPlan: string
  }
  /** What the bot trades then. */
  plan: BotPlan
  /**
   * `Held.paperRunEnds` of the bot that it is for. A backend that is some minutes older than the
   * page leaves it out. Read it with `runEndedBy`.
   */
  paperRunEnds?: string | null
}

/** What the move does to the paper run that its bot is on. `ofMain` is the same of the main paper bot, which an older backend tells alone. */
export const runEndedBy = (
  proposal: Pick<Proposal, "paperRunEnds" | "side" | "bot">,
  ofMain: string | null
): string | null =>
  proposal.paperRunEnds === undefined
    ? botOfProposal(proposal).id === MAIN_PAPER_BOT
      ? ofMain
      : null
    : proposal.paperRunEnds

/** What a proposal needs to know of a bot. */
export type ProposalReading = Pick<BotReading, "controlProblem" | "lost"> & {
  control: Pick<BotReading["control"], "plan">
  status: { engine?: number } | null
}

/** Why nobody can tell what may take a place in a bot's plan, so that nothing is proposed for any of them. */
export type NoPlaces = "unreadable" | "plan_lost" | "unknown_rule"

/** The places of the plan that the bot has. */
export function placesOf(
  reading: ProposalReading | null
): ProposalPlace[] | NoPlaces {
  if (reading === null) return "unreadable"
  if (isPlanUnknown(reading))
    // Storage can answer again in a moment. What a damaged document held is gone.
    return reading.controlProblem === "unreachable" ? "unreadable" : "plan_lost"
  const plan = reading.control.plan ?? defaultPlan()
  const places = legsOf(plan, DEFAULT_SERIES).flatMap(
    ({ id, rule, markets }) => {
      const hash = hashOf(rule)
      const series = markets
        .map((market) => market.series)
        .filter((one) => one !== EVERY_SERIES)
      return hash === null ? [] : [{ legId: id, hash, rule, series }]
    }
  )
  // What such a rule buys, nobody can tell. So nobody can tell what may stand beside it.
  return places.length < rulesOf(plan).length ? "unknown_rule" : places
}

/** What `proposeSwaps` and `judgePlaces` go by, for a bot whose places are known. */
export const askFor = (
  places: readonly ProposalPlace[],
  reading: ProposalReading,
  evidence: ProposalEvidence,
  gone: ReadonlySet<string>
): ProposeInput<(typeof STRATEGY_VERSIONS)[number]> => ({
  places,
  catalog: STRATEGY_VERSIONS,
  evidence,
  canTrade: (rule) => engineGap(reading.status, rule) === null,
  isDeleted: ({ hash }: ProposalVersion) => gone.has(hash),
})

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

/** The plan that `commandOf` asks for. */
function planAfter(
  held: BotReading["control"]["plan"],
  { legId, to }: SwapProposal
): BotPlan {
  const plan = held ?? defaultPlan()
  return plan.kind === "set"
    ? {
        ...plan,
        legs: plan.legs.map((leg) =>
          leg.id === legId ? { ...leg, rule: to.rule } : leg
        ),
      }
    : planFor(to.rule)
}

/**
 * @param reading The bot as it was read. Null when it could not be.
 * @param evidence The tests of two versions over the same days (`recentPair`).
 * @param gone The strategies that the owner deleted, by `bodyHash`. None of them is proposed.
 */
export function proposalsFor(
  { id, name, side }: ProposalBot,
  reading: ProposalReading | null,
  evidence: ProposalEvidence,
  gone: ReadonlySet<string> = new Set()
): Proposal[] {
  const places = placesOf(reading)
  if (reading === null || typeof places === "string") return []
  const { plan } = reading.control
  return proposeSwaps(askFor(places, reading, evidence, gone)).map(
    (proposal) => ({
      key: `${id} ${proposal.legId ?? ""} ${proposal.to.id}`,
      ...{ side, bot: { id, name, side } },
      from: versionName(proposal.from),
      to: versionName(proposal.to),
      coins: proposal.series.map(({ series, from, to, held }) => ({
        name: marketName(series, proposal.to.rule),
        from,
        to,
        held,
      })),
      command: commandOf(plan, proposal),
      plan: planAfter(plan, proposal),
    })
  )
}
