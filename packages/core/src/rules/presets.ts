/**
 * Ready-made rules to start from, at least one for every kind of signal.
 *
 * They are ideas, not advice: each note says what the rule bets on and what speaks
 * against it. Whether one makes money is for the backtest to say. All of them are
 * small enough for the default limits.
 */
import type { Entry, Filters, Rule } from "../rule"

export interface Preset {
  id: string
  name: string
  note: string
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

export const PRESETS: readonly Preset[] = [
  {
    id: "late-favorite",
    name: "Late favorite",
    note: "Wins often and little. A few losses can take back the profit of many wins.",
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
    name: "First to 30¢",
    note: "Buys whichever side falls to 30¢ first and sells it at 40¢. At a fair price that works three times out of four, which only breaks even before the fee.",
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
    name: "Snap back",
    note: "Bets that a sudden move of the contract went too far. If Bitcoin really moved, it does not come back.",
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
    name: "Follow Bitcoin",
    note: "Kalshi's prices follow Bitcoin within a fraction of a second. By hand this is too late.",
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
    name: "After a big window",
    note: "Bets that Bitcoin gives back part of a large move in the next window. The opening price may already allow for that.",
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
    name: "Follow big orders",
    note: "Copies whoever buys large. Nobody can see why they buy, and their own order has already moved the price.",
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
    name: "Quote both sides",
    note: "Earns the spread without a fee when both orders fill. The one that fills first is often the one about to lose.",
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
    name: "Learned odds",
    note: "Trusts our odds only as far as they were right in the weeks before, two weeks at least, and buys what then looks cheap. Kalshi's price alone is hard to beat.",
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
    name: "Early dip under 10¢",
    note: "Buys a side at 10¢ or less in the first five minutes and sells it 6¢ higher. At a fair price that works six times in ten, which does not pay the fee.",
    rule: earlyDip({ kind: "leader", pick: "trailer" }),
  },
  {
    id: "early-drop",
    name: "Early dip after a fast drop",
    note: "The early dip, but only when the side fell by 15¢ or more within a minute. It bets that the fall went too far, and a fast fall often has a reason.",
    rule: earlyDip({
      kind: "price_move",
      move: 15,
      seconds: 60,
      stance: "fade",
    }),
  },
  {
    id: "long-shot",
    name: "Hourly long shot",
    note: "Loses most of the time and pays several times the stake when it wins. Cheap contracts often cost more than they are worth.",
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
    name: "Hourly patient favorite",
    note: "Bids for the likely side of a price level and pays no fee. It tends to fill just when the price turns, which may cost more than it saves.",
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
    name: "Hourly learned odds",
    note: "Learned odds for the price levels. Our odds have been worse than Kalshi's price there, so it hardly ever trades until they earn some trust.",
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
