/**
 * How much real money may still be lost.
 *
 * The owner accepts a loss budget for one rule at one order size. Every run with real
 * money under that acceptance is booked against it. A loss uses the budget up. A
 * profit gives back what was lost before, and never adds to what was accepted.
 */
import type { Micros } from "../units"
import { isMoment, isName, isRecord, isWhole } from "./values"
import type { Unchecked } from "./values"

/** What the owner accepted: to lose this much in total, with this rule, at this order size. */
export interface RiskAcceptance {
  id: string
  acceptedTs: number
  /** The most that all runs under this acceptance may lose together. */
  budget: Micros
  /** The most contracts in one order. */
  maxOrderContracts: number
  /** `ruleChecksum` of the rule that it was accepted for. */
  ruleChecksum: string
}

/** What the runs under one acceptance have made or lost so far. */
export interface LiveBooks {
  acceptanceId: string
  /** Profit or loss of every real-money run under the acceptance, fees included. A loss is below zero. */
  booked: Micros
}

/** Whether every field makes sense. The size may still be larger than what is allowed. */
export function isSoundAcceptance(value: unknown): value is RiskAcceptance {
  if (!isRecord(value)) return false
  const {
    id,
    acceptedTs,
    budget,
    maxOrderContracts,
    ruleChecksum,
  }: Unchecked<RiskAcceptance> = value
  return (
    isName(id) &&
    isMoment(acceptedTs) &&
    isWhole(budget) &&
    budget > 0 &&
    isWhole(maxOrderContracts) &&
    maxOrderContracts > 0 &&
    isName(ruleChecksum)
  )
}

export function isSoundBooks(value: unknown): value is LiveBooks {
  if (!isRecord(value)) return false
  const { acceptanceId, booked }: Unchecked<LiveBooks> = value
  return isName(acceptanceId) && isWhole(booked)
}

/**
 * What may still be lost: the budget plus what is booked, never below zero and never
 * above the budget. Zero as well when either part is missing or broken, or when the
 * books belong to another acceptance.
 */
export function budgetLeft(
  acceptance: RiskAcceptance | null,
  books: LiveBooks | null
): Micros {
  try {
    if (!isSoundAcceptance(acceptance) || !isSoundBooks(books)) return 0
    if (books.acceptanceId !== acceptance.id) return 0
    const { budget } = acceptance
    return Math.min(budget, Math.max(0, budget + books.booked))
  } catch {
    // Input that cannot even be read leaves nothing to lose.
    return 0
  }
}
