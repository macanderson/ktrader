/**
 * The nightly numbers for whoever runs an engine (`EngineInputs.nightly`): the newest
 * nights of every coin, and what was learned from the odds that they give.
 *
 * It only reads. `jobs/nights.ts` makes the nights and `jobs/learn.ts` learns from
 * their odds: `learnNights` takes too long for a process that trades.
 */
import type { ModelNight, NightlyNumbers } from "@ktrader/core/pricing/nightly"
import type { DocumentStore } from "@ktrader/db"

import { PAST_SERIES } from "./bars"
import { readNights, readNightsState } from "./nights"
import { readLearning } from "./trust"
import type { Learning } from "./trust"

/** The night that holds now, and the one before it: the first minutes of a day still look back at that. */
const NIGHTS = 2

export interface NightlyReading {
  /**
   * For `update` of an engine. A night that was handed over before is the same object
   * again, because the engine keeps its answers by it.
   */
  numbers: NightlyNumbers
  /** By series, the moment up to which was learned from what had closed. */
  through: Learning["through"]
  /** By series, the day of the newest market that taught the trust in these odds (`Learning`). */
  taughtDay: Learning["taughtDay"]
  /**
   * What the bot's server made last in place of the web app, and how far that had come
   * before: the trust in these odds by series, and the nights by coin.
   */
  standInFrom: Record<"nightly" | "nights", Record<string, number>>
}

/** Keep the function: it reads the nights of a coin again only when there is a new one, and goes on with those it has when they are lost. */
export function createNightlyReader(
  store: DocumentStore
): () => Promise<NightlyReading> {
  const nights = new Map<string, readonly ModelNight[]>()
  const refresh = async (coin: string, newest: number): Promise<void> => {
    if ((nights.get(coin)?.at(-1)?.ts ?? 0) >= newest) return
    const saved = await readNights(store, coin)
    if (saved) nights.set(coin, saved.nights.slice(-NIGHTS))
  }
  return async () => {
    const [state, { learned, through, taughtDay, standInFrom }] =
      await Promise.all([
        readNightsState(store),
        readLearning(store, PAST_SERIES, "nightly"),
      ])
    await Promise.all(
      Object.entries(state.nights).map(([coin, newest]) =>
        refresh(coin, newest)
      )
    )
    return {
      numbers: { nights: Object.fromEntries(nights), learned },
      through,
      taughtDay,
      standInFrom: { nightly: standInFrom, nights: state.standInFrom ?? {} },
    }
  }
}
