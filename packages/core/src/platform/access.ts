/**
 * Who may use what. `isAllowed` is the only rule: the web app, the stream and the bots
 * all ask it, at every use and not only at checkout.
 *
 * For each contract type there are three steps, and each needs the one before it:
 * signals, then bot trading, then a bot trading strategy.
 */
import type { Feature } from "./catalog"
import type { BotStrategy } from "./strategy"

/** One thing that can be sold, held or asked for. */
export interface Access {
  feature: Feature
  contractTypeId: string
  /** Set for `strategy`, null for the other two. */
  strategyId: string | null
}

/** Access that an account holds for a time. */
export interface Grant extends Access {
  accountId: string
  fromTs: number
  /** The first moment without access. Null while no end is known. */
  untilTs: number | null
  source: "subscription" | "operator"
}

const BEFORE: Readonly<Record<Feature, readonly Feature[]>> = {
  signals: [],
  bot: ["signals"],
  strategy: ["signals", "bot"],
}

/** Whether it names a strategy exactly when it has to. */
export const isAccess = ({ feature, strategyId }: Access): boolean =>
  (feature === "strategy") === (strategyId !== null)

/** The first step towards `wanted` that is not in `held`, `wanted` itself included. Null when nothing is missing. */
export function missingAccess(
  held: readonly Access[],
  wanted: Access
): Access | null {
  const { feature, contractTypeId } = wanted
  const steps: Access[] = [
    ...BEFORE[feature].map((before) => ({
      feature: before,
      contractTypeId,
      strategyId: null,
    })),
    wanted,
  ]
  return (
    steps.find(
      (step) =>
        !held.some(
          (has) =>
            has.feature === step.feature &&
            has.contractTypeId === step.contractTypeId &&
            has.strategyId === step.strategyId
        )
    ) ?? null
  )
}

/** The grants in force now. They all have to be of one account: together they decide what it may do. */
export function liveGrants(grants: readonly Grant[], now: number): Grant[] {
  if (new Set(grants.map(({ accountId }) => accountId)).size > 1)
    throw new Error("These grants belong to more than one account.")
  return grants.filter(
    ({ fromTs, untilTs }) =>
      fromTs <= now && (untilTs === null || now < untilTs)
  )
}

/** Whether the account that holds these grants may use `wanted` now. */
export const isAllowed = (
  grants: readonly Grant[],
  wanted: Access,
  now: number
): boolean =>
  isAccess(wanted) && missingAccess(liveGrants(grants, now), wanted) === null

/** What an account needs before its bot may trade this. A rule of its own needs no strategy. */
export function accessFor(strategy: BotStrategy): Access {
  const { contractTypeId } = strategy
  return strategy.kind === "strategy"
    ? { feature: "strategy", contractTypeId, strategyId: strategy.strategyId }
    : { feature: "bot", contractTypeId, strategyId: null }
}
