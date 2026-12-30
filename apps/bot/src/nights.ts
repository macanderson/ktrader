/**
 * The strategies that go by the nightly numbers (`entry.numbers` of a rule), and the
 * night that their odds rest on: what one sees without a night, and what the status, the
 * log and the check of the server say. The numbers are made by the web app's jobs and
 * read by `createNightlyReader` in `@ktrader/live/nightly-numbers`.
 */
import type { BotStatusDetails, Rule } from "@ktrader/core"
import type { LiveView } from "@ktrader/core/live/engine"
import { numbersOf } from "@ktrader/core/pricing/nightly"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import type { NightlyReading } from "@ktrader/live/nightly-numbers"

import { LEARNING_OLD_MS, oldLearning } from "./inputs"

const DAY_MS = 24 * 3_600_000

type Nights = NonNullable<BotStatusDetails["nights"]>

/**
 * What such a strategy sees. Without a night the engine lets the fixed numbers stand in,
 * which this strategy was never tested on, so here it has no odds. A rule without odds
 * buys nothing and takes back the bids that wait. What it holds it still sells at its
 * prices.
 */
export const onNight = (seen: LiveView): LiveView =>
  seen.nightTs == null ? { ...seen, model: null, blended: null } : seen

export const listed = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`

/** The coins of these series by name, each once. */
const coinsOf = (series: readonly string[]): string =>
  listed([...new Set(series.map((one) => coinOfTicker(one)?.name ?? one))])

const noNights = (series: readonly string[]): string =>
  `There are no nightly numbers for ${coinsOf(series)} yet, and a strategy that goes by them buys nothing without them. The web app's nights job makes them, and its minute job learns how far to trust them. The bot's server does it when they are hours late. Look at the web app's scheduled jobs.`

/** Why nothing at all is bought: every strategy of the run goes by the nightly numbers, and none of its coins has any. Null when that is not so. */
export function nightsProblem(
  rules: readonly Rule[],
  nights: Nights
): string | null {
  const series = Object.keys(nights)
  return series.length > 0 &&
    series.every((one) => nights[one] === null) &&
    rules.every((rule) => numbersOf(rule) === "nightly")
    ? noNights(series)
    : null
}

/**
 * What is wrong with the nightly numbers of the series that a strategy trades by them,
 * for the log and the check of the server. Null when all is well. A night comes minutes
 * after its midnight, so one that is older than a day and a half did not get its
 * successor. It is a report: the bot trades on with the night it has.
 *
 * @param traded Where the odds of a night count only once they have been learned from.
 * @param nightAlone Where the night is all that a strategy needs (`seriesOnNight`).
 */
export function nightNews(
  {
    numbers: { nights, learned },
    through,
  }: Pick<NightlyReading, "numbers" | "through">,
  traded: readonly string[],
  now: number,
  nightAlone: readonly string[] = []
): string | null {
  const nightOf = (series: string): number | null =>
    nights[coinOfTicker(series)?.id ?? ""]?.at(-1)?.ts ?? null
  const hasNight = (series: string): boolean => nightOf(series) !== null
  const withNight = traded.filter(
    (series) => series in learned && hasNight(series)
  )
  const without = [
    ...traded.filter((series) => !withNight.includes(series)),
    ...nightAlone.filter((series) => !hasNight(series)),
  ]
  const old = [...withNight, ...nightAlone.filter(hasNight)].flatMap(
    (series) => {
      const ts = nightOf(series) ?? now
      const age = Math.floor((now - ts) / DAY_MS)
      return now - ts > LEARNING_OLD_MS
        ? [
            `The nightly numbers for ${coinsOf([series])} are ${age === 1 ? "one night" : `${age} nights`} old: the newest are of ${new Date(ts).toISOString().slice(0, 10)}. The bot trades on with them. The web app's nights job makes new ones, and the bot's server does it when that job is hours late. Look at the web app's scheduled jobs.`,
          ]
        : []
    }
  )
  const problems = [
    ...(without.length > 0 ? [noNights(without)] : []),
    // Two series of one coin have the same nights.
    ...new Set(old),
    ...oldLearning(through, withNight, now),
  ]
  return problems.length === 0 ? null : problems.join(" ")
}
