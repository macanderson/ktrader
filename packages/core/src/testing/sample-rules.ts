/**
 * Rules for tests: at least one for every kind of signal, order, exit and size, with
 * the numbers a person would choose. They are not strategies. What ktrader trades is
 * in `strategy/catalog.ts`.
 */
import type { Entry, Filters, Rule } from "../rule"

export interface SampleRule {
  id: string
  rule: Rule
}

const FILTERS: Pick<Filters, "maxSpread" | "hours" | "skipNews"> = {
  maxSpread: 3,
  hours: null,
  skipNews: true,
}

/** Buys a side that is nearly given up on while ten minutes are left, and sells a small bounce. */
const earlyDip = (entry: Entry): Rule => ({
  version: 1,
  market: "updown",
  entry,
  filters: {
    ...FILTERS,
    secondsLeft: { min: 600, max: 840 },
    price: { min: 3, max: 10 },
  },
  order: { kind: "take", maxSlippage: 1 },
  exit: {
    target: 6,
    stop: null,
    after: null,
    beforeClose: null,
    onReversal: false,
    targetStyle: "wait",
  },
  size: { kind: "contracts", contracts: 5 },
  maxEntries: 1,
  cooldown: 0,
})

export const SAMPLE_RULES: readonly SampleRule[] = [
  {
    id: "late-favorite",
    rule: {
      version: 1,
      market: "updown",
      entry: { kind: "leader", pick: "leader" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 120, max: 300 },
        price: { min: 70, max: 90 },
      },
      order: { kind: "take", maxSlippage: 1 },
      exit: {
        target: 4,
        stop: 6,
        after: 60,
        beforeClose: null,
        onReversal: false,
        targetStyle: "wait",
      },
      size: { kind: "contracts", contracts: 5 },
      maxEntries: 2,
      cooldown: 30,
    },
  },
  {
    id: "first-to-30",
    rule: {
      version: 1,
      market: "updown",
      entry: { kind: "leader", pick: "trailer" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 60, max: 840 },
        price: { min: 20, max: 30 },
      },
      order: { kind: "take", maxSlippage: 1 },
      exit: {
        target: 10,
        stop: null,
        after: null,
        beforeClose: null,
        onReversal: false,
        targetStyle: "wait",
      },
      size: { kind: "contracts", contracts: 5 },
      maxEntries: 1,
      cooldown: 0,
    },
  },
  {
    id: "snap-back",
    rule: {
      version: 1,
      market: "updown",
      entry: { kind: "price_move", move: 8, seconds: 60, stance: "fade" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 180, max: 780 },
        price: { min: 20, max: 80 },
      },
      order: { kind: "take", maxSlippage: 1 },
      exit: {
        target: 5,
        stop: 5,
        after: 120,
        beforeClose: 60,
        onReversal: false,
        targetStyle: "wait",
      },
      size: { kind: "contracts", contracts: 5 },
      maxEntries: 3,
      cooldown: 60,
    },
  },
  {
    id: "follow-bitcoin",
    rule: {
      version: 1,
      market: "updown",
      entry: { kind: "bitcoin_move", bps: 5, seconds: 10, stance: "follow" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 120, max: 840 },
        price: { min: 20, max: 80 },
      },
      order: { kind: "take", maxSlippage: 1 },
      exit: {
        target: 6,
        stop: 4,
        after: 60,
        beforeClose: 60,
        onReversal: true,
        targetStyle: "take",
      },
      size: { kind: "contracts", contracts: 5 },
      maxEntries: 3,
      cooldown: 30,
    },
  },
  {
    id: "after-a-big-window",
    rule: {
      version: 1,
      market: "updown",
      entry: { kind: "last_window", sd: 1.5, stance: "fade" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 780, max: 870 },
        price: { min: 30, max: 60 },
      },
      order: { kind: "take", maxSlippage: 1 },
      exit: {
        target: 10,
        stop: 10,
        after: null,
        beforeClose: 60,
        onReversal: false,
        targetStyle: "wait",
      },
      size: { kind: "contracts", contracts: 5 },
      maxEntries: 1,
      cooldown: 0,
    },
  },
  {
    id: "big-orders",
    rule: {
      version: 1,
      market: "updown",
      entry: {
        kind: "big_orders",
        dollars: 2_000,
        seconds: 60,
        stance: "follow",
      },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 180, max: 840 },
        price: { min: 20, max: 80 },
      },
      order: { kind: "take", maxSlippage: 1 },
      exit: {
        target: 5,
        stop: 5,
        after: 120,
        beforeClose: 60,
        onReversal: true,
        targetStyle: "wait",
      },
      size: { kind: "contracts", contracts: 5 },
      maxEntries: 2,
      cooldown: 60,
    },
  },
  {
    id: "both-sides",
    rule: {
      version: 1,
      market: "updown",
      entry: { kind: "always", side: "both" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 180, max: 840 },
        price: { min: 25, max: 75 },
      },
      order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: 3 },
      exit: {
        target: 2,
        stop: 4,
        after: 120,
        beforeClose: 60,
        onReversal: false,
        targetStyle: "wait",
      },
      size: { kind: "contracts", contracts: 5 },
      maxEntries: 5,
      cooldown: 10,
    },
  },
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
  {
    id: "early-dip",
    rule: earlyDip({ kind: "leader", pick: "trailer" }),
  },
  {
    id: "early-drop",
    rule: earlyDip({
      kind: "price_move",
      move: 15,
      seconds: 60,
      stance: "fade",
    }),
  },
  {
    id: "long-shot",
    rule: {
      version: 1,
      market: "above",
      entry: { kind: "leader", pick: "trailer" },
      filters: {
        ...FILTERS,
        secondsLeft: { min: 600, max: 2_400 },
        price: { min: 10, max: 30 },
      },
      order: { kind: "wait", offset: 0, cancelAfter: 300, cancelOnMove: 10 },
      exit: {
        target: null,
        stop: null,
        after: null,
        beforeClose: null,
        onReversal: false,
        targetStyle: "wait",
      },
      size: { kind: "dollars", dollars: 2 },
      maxEntries: 1,
      cooldown: 0,
    },
  },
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
  {
    id: "hourly-learned-odds",
    rule: {
      version: 1,
      market: "above",
      entry: { kind: "edge", minEdge: 1, odds: "blended" },
      filters: {
        ...FILTERS,
        // Trust is only learned for this part of the hour.
        secondsLeft: { min: 480, max: 3_360 },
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
]

export function sampleRule(id: string): Rule {
  const sample = SAMPLE_RULES.find((one) => one.id === id)
  if (!sample) throw new Error(`There is no sample rule ${id}.`)
  return sample.rule
}
