/**
 * What a strategy made on the contracts that a user's bot would trade with it: the numbers of the
 * Strategies page, without a sum of any account.
 */
import { planFor, type Rule } from "@ktrader/core"
import type { BacktestStats } from "@ktrader/core/backtest"
import { seriesOfPlan } from "@ktrader/core/plan-legs"
import { howSure, type Made, madeOnTen } from "@ktrader/core/strategy/shared"
import type { OfferResults } from "@ktrader/db/strategy-offers"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import type { StrategyRow } from "../../app/strategies/load"
import { marketName } from "../../app/strategies/markets"
import type { TwoScores } from "../../app/strategies/picked"
import { nightLacks } from "../../components/strategy-results/words"
import type { ToldResult, ToldResults } from "../../lib/sharing/api"

/** The contracts that a bot trades when it is given this rule and nothing else. */
export const seriesFor = (rule: Rule): string =>
  seriesOfPlan(planFor(rule), DEFAULT_SERIES)[0] ?? ""

const madeOf = (stats: BacktestStats | null | undefined): Made | null =>
  stats && stats.trades > 0
    ? {
        ...{ trades: stats.trades, days: stats.days, paid: stats.avgPaid },
        ...{ net: stats.net, margin: stats.margin },
      }
    : null

export function resultsOf(row: StrategyRow, now: number): OfferResults {
  const series = seriesFor(row.rule)
  const line = row.nightly.find((one) => one.series === series)?.line
  const here = row.coins.find((one) => one.series === series)
  const tested =
    (line && "stats" in line ? line.stats : null) ??
    here?.followed?.stats ??
    (row.backtested?.series === series ? row.backtested.stats : null)
  return {
    asOfTs: now,
    contracts: marketName(series, row.rule),
    test: madeOf(tested),
    paper: madeOf(here?.traded.paper?.each),
    real: madeOf(here?.traded.real?.each),
  }
}

/** Both scores there, or why there are none. The nights test no saved rule, so that one has those of its newest backtest. */
export function scoresOf(row: StrategyRow): {
  scores: TwoScores | null
  unscored: string
} {
  const series = seriesFor(row.rule)
  const night = row.nightly.find((one) => one.series === series)
  const line = night?.line ?? null
  const found =
    line && "account" in line
      ? line.account?.kScores
      : row.backtested?.series === series
        ? row.backtested.account?.kScores
        : null
  if (found)
    return {
      scores: { profit: found.profit, safety: found.safety },
      unscored: "",
    }
  return {
    scores: null,
    unscored: night
      ? nightLacks(line, row.neverTested)
      : row.nightly.length > 0
        ? "The nights do not test it on these contracts"
        : "No test has scored it on these contracts",
  }
}

const told = (made: Made | null): ToldResult => ({
  trades: made?.trades ?? 0,
  days: made?.days ?? 0,
  sure: howSure(made),
  onTen: made && madeOnTen(made),
})

export const toldResults = ({
  asOfTs,
  contracts,
  test,
  paper,
  real,
}: OfferResults): ToldResults => ({
  ...{ asOfTs, contracts },
  ...{ test: told(test), paper: told(paper), real: told(real) },
})
