/**
 * Whether something of a contract type may be sold. Three things have to hold: the
 * launch gates are open, ktrader has the rights to the data, and the recorded live
 * signals have earned money after fees.
 */
import { averageByDay, errorsFor95, tradingDay } from "../learning/margins"
import type { Access } from "./access"
import type { ContractType } from "./contract-type"
import { rightsProblem } from "./rights"
import type { SourceRight } from "./rights"

export type GateId = "signals" | "bots" | "profit_share"

/** A switch for the whole platform. It is shut until its permission is on record. */
export interface LaunchGate {
  gate: GateId
  open: boolean
  /** The document that allows it. An open gate without one counts as shut. */
  evidence: string | null
}

/** What a record has to show. Data, because the owner may change it. */
export interface SaleRule {
  /** Trading days (New York) with at least one result. */
  minDays: number
  /** The low end of the 95% range of the profit per contract has to be above this, in price units (100 = 1¢). */
  profitAbove: number
}

/** The owner's answer of 28 December 2026. */
export const SALE_RULE: SaleRule = { minDays: 30, profitAbove: 0 }

/** How one recorded live signal ended. */
export interface SignalResult {
  /** When its contract closed. */
  closeTs: number
  /** Profit per contract after fees, in price units. A loss is below zero. */
  profit: number
}

/** The recorded live signals of one strategy. Each signal counts once. */
export interface StrategyRecord {
  strategyId: string
  /** The results are those of this version. A changed rule has to earn a record of its own. */
  version: number
  results: readonly SignalResult[]
}

export interface SaleRecord {
  contractType: Pick<ContractType, "name" | "venue" | "sources">
  /** What would be sold. */
  offer: Pick<Access, "feature" | "strategyId"> & {
    /** Whether its price takes a share of the profit. */
    profitShare: boolean
  }
  /** ktrader's own strategies for the contract type, each once, in the version that would be sold. */
  strategies: readonly StrategyRecord[]
  rule: SaleRule
}

/** Every reason why this may not be sold now, one sentence each. Empty when it may. */
export const saleCheck = (
  record: SaleRecord,
  rights: readonly SourceRight[],
  gates: readonly LaunchGate[],
  now: number
): string[] => [
  ...gateReasons(record.offer, gates),
  ...rightsReasons(record.contractType, rights, now),
  ...recordReasons(record, now),
]

const GATE_WORDS: Readonly<Record<GateId, string>> = {
  signals: "signals",
  bots: "bots",
  profit_share: "profit shares",
}

/** Bots trade on signals, so they need both gates. */
function gateReasons(
  { feature, profitShare }: SaleRecord["offer"],
  gates: readonly LaunchGate[]
): string[] {
  const needed: GateId[] = ["signals"]
  if (feature !== "signals") needed.push("bots")
  if (profitShare) needed.push("profit_share")
  return needed
    .filter(
      (id) =>
        !gates.some(
          ({ gate, open, evidence }) =>
            gate === id && open && (evidence ?? "").trim() !== ""
        )
    )
    .map((id) => `The launch gate for ${GATE_WORDS[id]} is shut.`)
}

/**
 * A signal is a number worked out from every source. It also names the price at the
 * venue, so that one has to be allowed on screen. Other data that a page shows is
 * checked when it is sent.
 */
function rightsReasons(
  { name, venue, sources }: SaleRecord["contractType"],
  rights: readonly SourceRight[],
  now: number
): string[] {
  const each = Array.from(new Set([venue, ...sources])).flatMap((source) =>
    (["internal", "derived"] as const).map((use) =>
      rightsProblem({ name, sources: [source] }, rights, use, now)
    )
  )
  const shown = rightsProblem(
    { name, sources: [venue] },
    rights,
    "display",
    now
  )
  return [...each, shown].filter((problem) => problem !== null)
}

/** A strategy goes by its own record. Signals and bot trading need one strategy that has passed. */
function recordReasons(
  { contractType, offer, strategies, rule }: SaleRecord,
  now: number
): string[] {
  const relevant =
    offer.feature === "strategy"
      ? strategies.filter(({ strategyId }) => strategyId === offer.strategyId)
      : strategies
  if (relevant.length === 0)
    return [
      offer.feature === "strategy"
        ? "This strategy has no record of live signals."
        : `${contractType.name} has no strategy with a record of live signals.`,
    ]
  const problems = relevant.map((record) => recordProblem(record, rule, now))
  return problems.some((problem) => problem === null)
    ? []
    : problems.filter((problem) => problem !== null)
}

/**
 * Why a strategy has not passed the rule, in one sentence. Null when it has. Only the
 * signals of strategies that have passed go to customers.
 */
export function recordProblem(
  { strategyId, results }: StrategyRecord,
  { minDays, profitAbove }: SaleRule,
  now: number
): string | null {
  const { average, days, error } = averageByDay(
    results
      .filter(({ closeTs }) => closeTs <= now)
      .map(({ closeTs, profit }) => ({
        day: tradingDay(closeTs),
        value: profit,
      }))
  )
  // Asked this way round, a broken number is a no.
  if (!(days >= minDays))
    return `${strategyId} has live results from ${days} trading days, and it needs ${minDays}.`
  return average - errorsFor95(days) * error > profitAbove
    ? null
    : `${strategyId} has not shown enough profit after fees: the low end of the 95% range is too low.`
}
