/**
 * How much real money may still be lost.
 *
 * The owner accepts a loss budget for one rule at one order size. Every run with real
 * money under that acceptance is booked against it. A loss uses the budget up. A
 * profit gives back what was lost before, and never adds to what was accepted.
 */
import type { Micros } from "../units"
import { copyOf, isId, isMoment, isRuleChecksum, isWhole } from "./values"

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

/** A part of the facts: a sound copy of it, or why there is none. */
export type Part<T> = T | "missing" | "broken"

/** The acceptance, when every field of it makes sense. Its size may still be larger than what is allowed. */
export function readAcceptance(value: unknown): Part<RiskAcceptance> {
  if (value == null) return "missing"
  const { id, acceptedTs, budget, maxOrderContracts, ruleChecksum } = copyOf(
    value,
    ["id", "acceptedTs", "budget", "maxOrderContracts", "ruleChecksum"]
  )
  return isId(id) &&
    isMoment(acceptedTs) &&
    isWhole(budget) &&
    budget > 0 &&
    isWhole(maxOrderContracts) &&
    maxOrderContracts > 0 &&
    isRuleChecksum(ruleChecksum)
    ? { id, acceptedTs, budget, maxOrderContracts, ruleChecksum }
    : "broken"
}

export function readBooks(value: unknown): Part<LiveBooks> {
  if (value == null) return "missing"
  const { acceptanceId, booked } = copyOf(value, ["acceptanceId", "booked"])
  return isId(acceptanceId) && isWhole(booked)
    ? { acceptanceId, booked }
    : "broken"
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
  const accepted = readAcceptance(acceptance)
  const run = readBooks(books)
  if (typeof accepted === "string" || typeof run === "string") return 0
  if (run.acceptanceId !== accepted.id) return 0
  const { budget } = accepted
  return Math.min(budget, Math.max(0, budget + run.booked))
}
