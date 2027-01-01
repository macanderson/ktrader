/**
 * The days of a run while it works: packed and compressed, and one of them at a time as
 * markets. A day of hourly levels takes about 2 MB as markets and a tenth of that here, so
 * two years of them fit into a tab and into the server, where a whole run as markets would not.
 */
import type { MarketBars, Rule } from "@ktrader/core"
import { hasNightlyOdds, numbersOf } from "@ktrader/core/pricing/nightly"
import { factsOf, joinFacts } from "@ktrader/core/sim/backtest"
import type { BacktestInput, MarketFacts } from "@ktrader/core/sim/backtest"
import { unpackBars } from "@ktrader/db/bars"

import { addDays, nightlyDaysOf, strikeDaysOf } from "./nights"
import type { ReadyDays } from "./nights"

interface HeldDay {
  /** The last midnight of it. */
  to: number
  packed: Uint8Array
  facts: MarketFacts
  nights: ReadyDays | null
  strikes: ReadyDays | null
}

/** What gets the markets of a run, day by day: `startBacktest` or `startChecks`. */
interface Taker {
  add: (markets: readonly MarketBars[], opensFrom: number) => void
}

async function through(
  bytes: Uint8Array,
  by: CompressionStream | DecompressionStream
): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(by)
  const reader = stream.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer())
}

function unpack(packed: Uint8Array): MarketBars[] {
  try {
    return unpackBars(packed)
  } catch {
    throw new Error("A day of the data arrived damaged. Start the run again.")
  }
}

export class HeldDays {
  private readonly days: HeldDay[] = []
  private readonly side: Pick<BacktestInput, "rule" | "locked" | "dataset">

  constructor(side: Pick<BacktestInput, "rule" | "locked" | "dataset">) {
    this.side = side
  }

  /** Rejects with a sentence for the owner when the day is damaged. */
  async add(to: number, packed: Uint8Array): Promise<void> {
    const { rule, locked, dataset } = this.side
    const all = unpack(packed)
    const isTested = ({ closeTs }: MarketBars): boolean =>
      closeTs > dataset.lockedFrom === locked
    const markets = usable(rule, all)
    const day = {
      to,
      facts: factsOf(this.side, markets),
      nights: nightlyDaysOf(rule, all.filter(isTested)),
      strikes: strikeDaysOf(rule, markets.filter(isTested)),
    }
    const held = await through(packed, new CompressionStream("gzip"))
    this.days.push({ ...day, packed: held })
  }

  /** What is known of all days together. */
  about(): {
    facts: MarketFacts
    nights: ReadyDays | null
    strikes: ReadyDays | null
  } {
    return {
      facts: joinFacts(this.days.map(({ facts }) => facts)),
      nights: addDays(this.days.map(({ nights }) => nights)),
      strikes: addDays(this.days.map(({ strikes }) => strikes)),
    }
  }

  /** Hands every day to `taker`, the first one first, and keeps none of its markets. */
  async giveTo(taker: Taker): Promise<void> {
    const days = this.days.toSorted((a, b) => a.to - b.to)
    /** By day: the first open of all that comes after it. */
    const later: number[] = []
    let first = Infinity
    for (const { facts } of days.toReversed()) {
      later.unshift(first)
      first = Math.min(first, facts.opensFrom)
    }
    for (const [at, { packed }] of days.entries()) {
      const bytes = await through(packed, new DecompressionStream("gzip"))
      taker.add(usable(this.side.rule, unpack(bytes)), later[at] ?? Infinity)
    }
  }
}

/** A rule by the nightly numbers can use only the markets that have them. */
const usable = (rule: Rule, markets: MarketBars[]): MarketBars[] =>
  numbersOf(rule) === "nightly" ? markets.filter(hasNightlyOdds) : markets
