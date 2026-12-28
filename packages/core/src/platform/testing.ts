/** Builders for the tests in this folder. Nothing in the app imports this, and all names and numbers are made up. */
import type { Access, Grant } from "./access"
import type { Feature } from "./catalog"

const DAY = 86_400_000

/** 10 AM in New York on a Monday. */
export const NOW = Date.UTC(2026, 11, 28, 15)

export const TYPE = "sample-15m"
export const STRATEGY = "sample-15m-first"

/** One step for the made-up contract type. */
export const access = (
  feature: Feature,
  changes: Partial<Access> = {}
): Access => ({
  feature,
  contractTypeId: TYPE,
  strategyId: feature === "strategy" ? STRATEGY : null,
  ...changes,
})

/** A step that one account holds since yesterday, without an end. */
export const grant = (
  feature: Feature,
  changes: Partial<Grant> = {}
): Grant => ({
  ...access(feature),
  accountId: "account-1",
  fromTs: NOW - DAY,
  untilTs: null,
  source: "subscription",
  ...changes,
})
