/**
 * Reads what the judge of the candidates (`candidates.ts`) needs of one series on
 * one UTC day from the store: its finished markets, and what of them is not at hand.
 *
 * Everything here is decided before a market of the day is replayed, and from what the
 * store holds alone. What a series can lack on a day (`CandidateGapReason`):
 *  - a day that counts for no candidate (`seriesCountsFrom`): nothing of it is read;
 *  - its saved day: the history job is not past it, or it is and the day is gone or
 *    damaged (`seriesDayProblem`);
 *  - the odds of the nightly numbers, for a rule that goes by them;
 *  - the times at which news was due, for a rule that stays out then;
 *  - the trust in our odds at the open of every market, for a rule that reads it.
 * Each comes with whether it can still come, which is what the judge waits on
 * (`candidateDayWaitsFor`).
 *
 * A day is one without markets only when the list of saved days says so
 * (`DatasetManifest.emptyDays`). The history job writes that line for a day for which
 * nothing came back, and for one on which the price of the contracts is not made. It does
 * so once the list holds a day with markets, and no candidate can name a series before
 * (`candidate-door.ts`).
 * So a day that the job is past and that the list does not name is lost.
 */
import type { MarketBars } from "@ktrader/core"
import { isEnding } from "@ktrader/core/market"
import { hasNightlyOdds } from "@ktrader/core/pricing/nightly"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { seriesDayProblem } from "@ktrader/core/watch/candidate-day"
import type { LeftOutFor, SeriesDay } from "@ktrader/core/watch/candidate-day"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset, readShard, unpackBars } from "@ktrader/db"
import { coinOfTicker, upDownOf } from "@ktrader/kalshi/coins"

import { seriesCountsFrom } from "../candidate-door"
import type { CandidateGapReason, LackingPart } from "../candidate-gaps"
import type { QuietTimes } from "../news-days"
import { keptTrustOn, readTrust } from "../trust"
import type { TrustState } from "../trust"
import { DATASETS } from "./history"
import type { HistoryState } from "./history"
import { NIGHTLY_COINS } from "./nights"
import { dayOfClose } from "./saved-days"

const MINUTE = 60_000
const DAY = 86_400_000

/** What the candidates of one day read of one series. */
export interface CandidateWants {
  /** The odds of the nightly numbers. */
  nightly: boolean
  /** The trust in the odds of the fixed numbers, and in those of the nightly ones. */
  fixedTrust: boolean
  nightlyTrust: boolean
  /**
   * `readQuietTimes` of the day, when a rule stays out around news. It is the same for
   * every series, so the judge reads it once. Not there when no rule asks for it.
   */
  quietTimes?: QuietTimes | null
}

export interface CandidateSeriesRead {
  day: SeriesDay
  /** What is not at hand of the series on this day, in the order `LeftOutFor` lists them. */
  lacking: LackingPart[]
}

/**
 * Levels of an hour trade side by side, so `seriesDayProblem` does not fit them. Only the
 * capture ledger asks for them: no candidate can name hourly levels (`candidate-door.ts`).
 */
const isWholeLevel = ({
  openTs,
  closeTs,
  stepMs,
  bid,
  result,
}: MarketBars): boolean =>
  stepMs === MINUTE &&
  bid.length * MINUTE === closeTs - openTs &&
  isEnding(result)

/**
 * The markets of one series that the history job saved for the UTC day `place`
 * (`dayOfClose`), and what of them is not at hand. Read the history state before this is
 * called: the list of saved days that is read here is then at least as far along.
 *
 * @param countsFrom `seriesCountsFrom`, which is what runs. A test gives another.
 */
export async function readCandidateSeriesDay(
  store: DocumentStore,
  history: HistoryState,
  series: string,
  place: number,
  wants: CandidateWants,
  countsFrom: typeof seriesCountsFrom = seriesCountsFrom
): Promise<CandidateSeriesRead> {
  const dayStart = place * DAY
  const dayEnd = dayStart + DAY
  const lacking: LackingPart[] = []
  const lack = (
    who: LeftOutFor,
    why: CandidateGapReason,
    canCome: boolean
  ): void => {
    lacking.push({ series, who, why, canCome })
  }
  // 0 for a series that nobody keeps any more: it has no market.
  const lengthMs = (upDownOf(series)?.minutes ?? 0) * MINUTE
  const trusts = new Map<Numbers, TrustState>()
  const read = (markets: readonly MarketBars[]): CandidateSeriesRead => ({
    lacking,
    day: {
      series,
      lengthMs,
      markets,
      leftOut: [...new Set(lacking.map(({ who }) => who))],
      trustIn(numbers, openTs) {
        const trust = trusts.get(numbers)
        const kept = trust ? keptTrustOn(trust, openTs) : null
        // `judgeDay` asks for no candidate that is left out, so this is a bug here.
        if (!kept)
          throw new Error(
            `The judge of the candidates was asked for a trust of ${series} that it had found missing.`
          )
        return kept
      },
      isQuiet(ts) {
        // The same.
        if (!wants.quietTimes)
          throw new Error(
            "The judge of the candidates was asked for the news of a day that it had found missing."
          )
        return wants.quietTimes(ts)
      },
    },
  })

  // No entry counts before that moment (`entryCountsFrom`), so no run asks for such a day.
  // This is the lock: whatever a stored test says, none of its markets is read.
  if (dayStart < countsFrom(series)) {
    lack("every", "set_aside", false)
    return read([])
  }
  const plan = DATASETS.find((one) => one.series === series)
  if (!plan) {
    // The door of the list opens only series that are saved, so this one was dropped since.
    lack("every", "no_days", false)
    return read([])
  }
  if ((history.through[plan.id] ?? 0) < dayEnd) {
    lack("every", "no_days", true)
    return read([])
  }
  const manifest = await loadDataset(store, plan.id)
  const isOfTheDay = ({ to }: { to: number }): boolean =>
    dayOfClose(to) === place
  const shards = manifest?.shards.filter(isOfTheDay) ?? []
  if (
    !manifest ||
    (shards.length === 0 && !manifest.emptyDays?.some(isOfTheDay))
  ) {
    lack("every", "lost_days", true)
    return read([])
  }
  const markets: MarketBars[] = []
  for (const shard of shards) {
    const packed = await readShard(store, manifest, shard)
    if (!packed) {
      // Never a part of a day: a candidate would have a round of half its markets.
      lack("every", "lost_days", true)
      return read([])
    }
    markets.push(...unpackBars(packed))
  }
  if (markets.length === 0) return read(markets)
  const isDamaged =
    plan.kind === "above"
      ? !markets.every(isWholeLevel)
      : seriesDayProblem({ lengthMs, markets }) !== null
  if (
    isDamaged ||
    markets.some(({ closeTs }) => dayOfClose(closeTs) !== place)
  ) {
    lack("every", "lost_days", true)
    return read([])
  }

  // By the code, and not by "jobs/nights.json": without that document, or with one that
  // cannot be read, every coin would look like one that never gets nightly numbers.
  const coin = coinOfTicker(series)?.id
  const hasNights = NIGHTLY_COINS.some(({ id }) => id === coin)
  if (wants.nightly && !markets.every(hasNightlyOdds))
    lack(
      "nightly",
      "no_nightly_odds",
      hasNights && (history.nightly?.[plan.id] ?? 0) < dayEnd
    )
  if (wants.quietTimes === null) lack("skips_news", "no_calendar", false)
  const lastClose = markets.reduce(
    (last, { closeTs }) => Math.max(last, closeTs),
    -Infinity
  )
  const kinds = [
    { numbers: undefined, who: "fixed_trust", isWanted: wants.fixedTrust },
    { numbers: "nightly", who: "nightly_trust", isWanted: wants.nightlyTrust },
  ] as const
  for (const { numbers, who, isWanted } of kinds) {
    if (!isWanted) continue
    // The learner follows every saved series (`jobs/learn.ts`), and the odds of the
    // nightly numbers once the coin has nights (`beginNightlyTrust`).
    const canLearn = numbers === undefined || hasNights
    const trust = await readTrust(store, series, numbers)
    // `advanceStrategies` never replays past the trust either.
    if (!trust || trust.through < lastClose) lack(who, "no_trust", canLearn)
    else if (markets.some(({ openTs }) => !keptTrustOn(trust, openTs)))
      // The trust is past the day and no longer keeps its night: it will not come back.
      lack(who, "no_trust", false)
    else trusts.set(numbers, trust)
  }
  return read(markets)
}
