/** The words about the nightly numbers behind a bot's odds. Which night each series is on comes from the bot's status. */
import type { BotStatusDetails } from "@ktrader/core"
import { coinOfTicker } from "@ktrader/kalshi/coins"

import { utcDate } from "@/lib/records"

const DAY_MS = 24 * 3_600_000

type Nights = Pick<BotStatusDetails, "nights">

/** The coins of these series by name, each once: "Bitcoin, Ethereum and XRP". */
function coinsOf(series: readonly string[]): string {
  const names = [
    ...new Set(series.map((one) => coinOfTicker(one)?.name ?? one)),
  ]
  const last = names.pop() ?? ""
  return names.length > 0 ? `${names.join(", ")} and ${last}` : last
}

/**
 * One fact for each night in use, the newest first: "Nightly numbers of Dec 30, 2026".
 * The coins are named only where they are not all on the same night. The night is that
 * of a midnight in UTC, and so is its date.
 */
export function nightFacts({ nights = {} }: Nights, now: number): string[] {
  const all = Object.keys(nights)
  const found = [...new Set(Object.values(nights))].filter(
    (night) => night !== null
  )
  return found
    .sort((a, b) => b - a)
    .map((night) => {
      const series = all.filter((one) => nights[one] === night)
      const age = Math.floor((now - night) / DAY_MS)
      return [
        `Nightly numbers of ${utcDate(night)}`,
        series.length < all.length ? ` for ${coinsOf(series)}` : "",
        age < 1 ? "" : age === 1 ? ", one night old" : `, ${age} nights old`,
      ].join("")
    })
}

/** What the bot does where there are none yet. Null while every series has some. */
export function withoutNightWords({ nights = {} }: Nights): string | null {
  const without = Object.keys(nights).filter((one) => nights[one] === null)
  return without.length === 0
    ? null
    : `There are no nightly numbers for ${coinsOf(without)} yet, so a strategy that goes by them buys nothing there.`
}
