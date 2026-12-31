/** Made-up nights and days of a coin's index, for tests that need no real ones. */
import { learnedWith } from "@ktrader/core/learning/testing"
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import { createRandom } from "@ktrader/core/testing/random"
import type { DocumentStore } from "@ktrader/db"

import type { IndexDay } from "../index-days"
import { addNights, rememberNights } from "../nights"

const DAY = 86_400_000
const MINUTES_A_DAY = 1_440

/**
 * A coin's fixed numbers as the night of midnight `ts`, so the odds from it are the
 * usual ones. With `lively` it expects moves that are so many times as large.
 */
export function nightOf(ts: number, lively = 1, coin = "BTC"): ModelNight {
  const model = modelOf(coin)
  if (!model) throw new Error(`no numbers for ${coin}`)
  return {
    ts,
    hours: model.hours,
    minutes: model.minutes,
    horizons: model.horizons.map(({ minutes, weights }) => ({
      minutes,
      weights: weights.map((weight, i) =>
        i === 0 ? weight + 2 * Math.log(lively) : weight
      ),
    })),
  }
}

/** Leaves the nights of these midnights the way the nights job does: the nights first, then the note of the newest. With `isStandIn` the way the bot's server does. */
export async function leaveNights(
  store: DocumentStore,
  coin: string,
  midnights: readonly number[],
  isStandIn = false
): Promise<void> {
  const nights = midnights.map((ts) => nightOf(ts, 1, coin))
  await addNights(store, coin, nights)
  const newest = { [coin]: midnights.at(-1) ?? 0 }
  await rememberNights(store, { nights: newest }, isStandIn)
}

/** Leaves what the minute job learns from the odds of the nights: our own odds get half of the say. `through` is as far as it has come. `standInFrom` where the bot's server has learned it last (`TrustState`). */
export async function leaveNightlyTrust(
  store: DocumentStore,
  series: string,
  through: number,
  standInFrom?: number
): Promise<void> {
  const learned = learnedWith(0.5, 0.02, through)
  await store.write(
    `trust/nightly/${series}.json`,
    JSON.stringify({ through, learned, nights: [], standInFrom })
  )
}

/** The day that ends at midnight `to`: a walk around `price` that is another one every day. `size` makes its steps larger. */
export function indexDayOf(to: number, price = 50_000, size = 1): IndexDay {
  const random = createRandom(to / DAY)
  const moved: number[] = []
  const closes: number[] = []
  let close = price
  for (let minute = 0; minute < MINUTES_A_DAY; minute++) {
    let squares = 0
    for (let step = 0; step < 4; step++) {
      // Back towards the price, so that one day never drifts away from the next.
      const pull = (Math.log(price / close) * size) / 500
      const by = pull + (random.uniform() - 0.5) * 5e-4 * size
      close *= Math.exp(by)
      squares += by * by
    }
    moved.push(squares)
    closes.push(close)
  }
  return { to, moved, closes }
}
