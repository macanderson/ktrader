/** The capture ledger of a day in plain numbers, for `bot_capture`. */
import type { MissCause } from "@ktrader/core/capture/causes"
import { GROWTH_GOAL } from "@ktrader/core/capture/growth"
import type { Growth } from "@ktrader/core/capture/growth"
import type { CaptureSums } from "@ktrader/core/capture/ledger"
import type { DelaySums } from "@ktrader/core/records/order-delay"
import type { CaptureDay } from "@ktrader/live/capture/day"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"

import { strategyName } from "../../app/bot/words"

import { at, inDollars, inPercent } from "./plain"
import { namedDelay, plainDelaySums } from "./timings"

/** JSON knows no infinity. An account that lost everything has none to show, and its percent says it. */
const finite = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null

export const plainGrowth = ({
  log,
  share,
  timesAWeek,
  results,
  unknown,
  pnl,
}: Growth) => ({
  percentADay: inPercent(share),
  timesAWeek,
  log: finite(log),
  results,
  resultsWithoutAccountValue: unknown,
  madeDollars: inDollars(pnl),
})

/** Nothing when no order has times: most strategies sent none. */
const plainDelays = ({ taken, tooSlow }: CaptureSums["delays"]) => {
  const named = (sums: DelaySums) =>
    sums.timed === 0 ? null : plainDelaySums(sums)
  return taken.timed + tooSlow.timed === 0
    ? {}
    : { orderDelays: { taken: named(taken), tooSlow: named(tooSlow) } }
}

const plainSums = (sums: CaptureSums) => ({
  signals: sums.signals,
  taken: sums.taken,
  withoutResultYet: sums.unsettled,
  capturePercent: inPercent(sums.capture),
  takenDollars: inDollars(sums.profit),
  possibleDollars: inDollars(sums.possible),
  largestCause: sums.largest,
  missed: sums.missed
    .filter(({ signals }) => signals > 0)
    .map(({ cause, signals, assumed, cost }) => ({
      ...{ cause, signals, assumed },
      costDollars: inDollars(cost),
    })),
  ...plainDelays(sums.delays),
})

export function plainCapture(
  { day, growth, coverage, ledger, series, ...rest }: CaptureDay,
  { cause, most }: { cause?: MissCause; most: number }
) {
  const { parts, list, ...all } = ledger
  const missedMost = [...parts].sort(
    (a, b) => b.possible - b.profit - (a.possible - a.profit)
  )
  const asked =
    cause === undefined
      ? []
      : list
          .filter((one) => one.cause === cause)
          .sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0))
  return {
    day,
    growth: {
      ...plainGrowth(growth),
      goalPercentADay: inPercent(Math.exp(GROWTH_GOAL) - 1),
      goalLog: GROWTH_GOAL,
      strategies: growth.legs.map(({ leg, ...one }) => ({
        strategy: leg,
        ...plainGrowth(one),
      })),
    },
    coverage: {
      marketsWithTrades: coverage.traded,
      marketsPriced: coverage.priced,
      percent: inPercent(coverage.share),
    },
    capture: plainSums(all),
    parts: missedMost.slice(0, most).map(({ version, series, ...sums }) => ({
      ...{ strategy: strategyName(version), series },
      ...plainSums(sums),
    })),
    partsNotShown: Math.max(0, parts.length - most),
    ...(cause !== undefined && {
      signals: asked.slice(0, most).map((one) => ({
        ...{ strategy: strategyName(one.version), ticker: one.ticker },
        ...{ time: at(one.ts), side: one.side, isAssumed: one.isAssumed },
        madeDollars: inDollars(one.profit),
        // A bid and the order for the rest can both have bought. The last one stands here, and `orderDelays` has both.
        ...one.delays.slice(-1).map(namedDelay)[0],
      })),
      signalsNotShown: Math.max(0, asked.length - most),
    }),
    series: series.map(({ leftOut, why, traded, priced, ...one }) => ({
      ...one,
      marketsWithTrades: traded,
      marketsPriced: priced,
      notReadBecause: why,
      strategiesLeftOut: leftOut.map(({ version, why }) => ({
        strategy: strategyName(version),
        why,
      })),
    })),
    ownTradesElsewhere: rest.ownTrades.map(({ pnl, ...one }) => ({
      ...one,
      madeDollars: inDollars(pnl),
    })),
    ...(rest.sealed.length > 0 && { sealed: SEALED_WORDS }),
    seriesNotShown: rest.shut,
    strategiesNotReplayed: rest.notReplayed.map(strategyName),
    signalsAtRecordedPrices: rest.atRecordedPrice,
  }
}
