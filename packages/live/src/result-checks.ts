/**
 * The checks of what a test of a rule made, wherever it is stored: the record of
 * runs (`apps/web/lib/backtest/server/record.ts`) and the nightly tests (`scores.ts`).
 */
import type { BacktestStats, BacktestVerdict } from "@ktrader/core"
import type {
  KScores,
  ReplayEnds,
  RunMoney,
  TestBasis,
} from "@ktrader/core/account"
import {
  isAmount,
  isCount,
  isMoment,
  isNumber,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"

export const isStats = shape<BacktestStats>({
  trades: isCount,
  markets: isCount,
  days: isCount,
  net: isNumber,
  margin: isAmount,
  t: isNumber,
  winRate: isAmount,
  avgPaid: isAmount,
  pnl: isNumber,
  fees: isNumber,
  maxDrawdown: isAmount,
  worstDay: isNumber,
  bestDay: isNumber,
})

export const isVerdict = oneOf<BacktestVerdict>({
  loses: true,
  too_few: true,
  could_be_luck: true,
  promising: true,
})

const ends = {
  low: isAmount,
  middle: isAmount,
  high: isAmount,
  profitable: isAmount,
}
const isEnds = shape<ReplayEnds>(ends)

const isBasis = shape<TestBasis>({
  from: isMoment,
  to: isMoment,
  trades: isCount,
  tradingDays: isCount,
  net: isNumber,
  margin: isAmount,
  tradesADay: isAmount,
  lately: isAmount,
  isUnseen: (value): value is boolean => typeof value === "boolean",
  looks: orNull(isCount),
})

const isKScores = shape<KScores>({
  profit: isAmount,
  safety: isAmount,
  days: isAmount,
  paths: isAmount,
  start: isAmount,
  ...ends,
  dead: isAmount,
  fall: isAmount,
  basis: orMissing(isBasis),
  weaker: orMissing(shape({ half: isEnds, none: isEnds })),
})

export const isRunMoney = shape<RunMoney>({
  start: isAmount,
  end: isAmount,
  days: isAmount,
  kScores: orMissing(orNull(isKScores)),
})
