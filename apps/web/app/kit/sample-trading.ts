/** What the bot of a sample trades against its tests, made up like the rest of the gallery. */
import { type DayTally, summarizeDays } from "@ktrader/core/sim/stats"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import {
  compareTogether,
  compareWithTest,
} from "@ktrader/core/strategy/compare"
import { factsOf } from "@ktrader/kalshi/contract-kinds"

import type { BotReading } from "@/app/bot/api"
import { livePartsOf } from "@/app/bot/live"
import { legName } from "@/app/bot/plan-words"
import { byClass } from "@/app/trading/contracts"
import type { TradedLine } from "@/app/trading/model"
import type { Traded } from "@/components/bot/data"

/** So many days with `trades` trades of one contract each, which made `each` on average. */
const daysOf = (count: number, trades: number, each: number): DayTally[] =>
  Array.from({ length: count }, (_, at) => ({
    day: `2026-11-${String(at + 1).padStart(2, "0")}`,
    trades,
    markets: trades,
    wins: Math.round(trades * 0.6),
    losses: trades - Math.round(trades * 0.6),
    qty: trades * 100,
    // A day is never like the one before, or the average would look certain.
    pnl: Math.round(trades * 100 * (each + (at % 2 === 0 ? 300 : -300))),
    squares: trades * 10_000,
    worstLoss: 5370,
    paid: trades * 100 * 5200,
    fees: trades * 100 * 170,
  }))

const LIVE = daysOf(14, 4, 420)
const TEST = summarizeDays(daysOf(28, 12, 350))

export function sampleTrading(reading: BotReading): Traded {
  const { side } = reading
  const live = summarizeDays(LIVE)
  const lines = livePartsOf(reading).map(({ rule, series }): TradedLine => {
    const hash = bodyHash(rule)
    return {
      key: `${side} ${series} ${hash}`,
      ...{ side, facts: factsOf(series), hash, ref: "version:learned-odds@1" },
      ...{ title: legName(rule), duty: "running", live },
      test: { kind: "followed", stats: TEST },
      comparison: compareWithTest(live, TEST),
    }
  })
  return {
    contracts: [{ lines }],
    gone: [],
    scores: {},
    classes: byClass(lines, ({ facts }) => facts).map(({ of, members }) => {
      const both = compareTogether(
        members.map(() => ({ days: LIVE, test: TEST }))
      )
      return { side, of, ...both, made: both.live?.pnl ?? 0 }
    }),
  }
}
