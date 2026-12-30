/**
 * Rules for tests: at least one for every kind of signal, order, exit and size, with
 * the numbers a person would choose. What ktrader trades is in `strategy/catalog.ts`.
 */
import type { Filters, Rule } from "../rule"
import { IDEAS } from "../rules/ideas"

const FILTERS: Pick<Filters, "maxSpread" | "hours" | "skipNews"> = {
  maxSpread: 3,
  hours: null,
  skipNews: true,
}

export interface SampleRule {
  id: string
  rule: Rule
}

export const SAMPLE_RULES: readonly SampleRule[] = [
  { id: "late-favorite", rule: IDEAS["late-favorite"] },
  { id: "first-to-30", rule: IDEAS["first-to-30"] },
  { id: "snap-back", rule: IDEAS["snap-back"] },
  { id: "follow-bitcoin", rule: IDEAS["follow-bitcoin"] },
  { id: "after-a-big-window", rule: IDEAS["after-a-big-window"] },
  { id: "big-orders", rule: IDEAS["big-orders"] },
  { id: "both-sides", rule: IDEAS["both-sides"] },
  {
    id: "learned-odds",
    rule: {
      version: 1,
      market: "updown",
      entry: { kind: "edge", minEdge: 1, odds: "blended" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 120, max: 840 },
        price: { min: 2, max: 98 },
      },
      order: { kind: "take", maxSlippage: 0 },
      exit: {
        target: null,
        stop: null,
        after: null,
        beforeClose: null,
        onReversal: false,
        targetStyle: "take",
      },
      size: { kind: "contracts", contracts: 1 },
      maxEntries: 1,
      cooldown: 60,
    },
  },
  { id: "early-dip", rule: IDEAS["early-dip"] },
  { id: "early-drop", rule: IDEAS["early-drop"] },
  { id: "long-shot", rule: IDEAS["long-shot"] },
  {
    id: "patient-favorite",
    rule: {
      version: 1,
      market: "above",
      entry: { kind: "leader", pick: "leader" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 300, max: 3_300 },
        price: { min: 65, max: 90 },
      },
      order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
      exit: {
        target: null,
        stop: null,
        after: null,
        beforeClose: null,
        onReversal: false,
        targetStyle: "wait",
      },
      size: { kind: "contracts", contracts: 1 },
      maxEntries: 1,
      cooldown: 60,
    },
  },
  { id: "hourly-learned-odds", rule: IDEAS["hourly-learned-odds"] },
]

export function sampleRule(id: string): Rule {
  const sample = SAMPLE_RULES.find((one) => one.id === id)
  if (!sample) throw new Error(`There is no sample rule ${id}.`)
  return sample.rule
}
