/**
 * Every strategy and every set is tested again when `SCORING` and `SET_SCORING` are raised.
 * Jobs health calls the tests late when they fall behind the data (`staleScores` and
 * `hasStaleSet` in `health.ts`). This holds the two together: a retest of everything is no
 * reason to ring.
 *
 * A new day makes every test due as well, so a retest is one more round of a night. The
 * oldest test goes first and a line stays until its new one is there, so no line is behind by
 * more than a day and a round. The sets come after the strategies. They wait the longest: a day
 * and a round of the strategies, which may take up to twelve hours before `SCORES_LATE_MS`.
 */
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { updateDocument } from "@ktrader/db"
import { expect, it } from "vitest"

import {
  readScores,
  readSetScores,
  scoresDocument,
  setScoresDocument,
} from "../scores"
import { jobsHealth } from "./health"
import { saveRun } from "./runs"
import { SCORING } from "./score-days"
import { SET_SCORING } from "./score-sets"
import type { ScoredSet } from "./score-sets"
import { runScoreStrategies } from "./score-strategies"
import { blobLike } from "./testing/market"
import {
  BEGIN,
  BTC,
  clockAt,
  DAY,
  ETH,
  MINUTE,
  OWNER,
  publish,
  SECOND,
  usual,
} from "./testing/scores"

const HOUR = 60 * MINUTE
/** So long that a run has time for one test, and a round of them all takes about ten hours. */
const TEST_MS = 7 * MINUTE
const CATALOG = STRATEGY_VERSIONS.filter(
  ({ rule }) => rule.market === "updown"
).slice(0, 8)
const DATASETS = [BTC, ETH]
const SETS = DATASETS.map(({ series }): ScoredSet => {
  const [version] = CATALOG
  if (!version) throw new Error("The catalog is empty.")
  const { hash, rule } = version
  return {
    name: `on ${series}`,
    parts: [{ hash, rule, market: { series, share: 1 } }],
  }
})

/** Every line as it would be had it been tested before the last raise. */
async function raise(store: DocumentStore): Promise<void> {
  const older = <T extends { scoring: number }>(
    lines: Readonly<Record<string, T>> = {}
  ): Record<string, T> =>
    Object.fromEntries(
      Object.entries(lines).map(([key, line]) => [
        key,
        { ...line, scoring: line.scoring - 1 },
      ])
    )
  for (const { id } of DATASETS)
    await updateDocument(store, scoresDocument(OWNER, id), (saved) => ({
      ...saved,
      strategies: older(saved?.strategies),
    }))
  await updateDocument(store, setScoresDocument(OWNER), (saved) => ({
    ...saved,
    sets: older(saved?.sets),
  }))
}

it.each([3, 6, 9, 12, 15, 18, 21])(
  "is never late when everything is tested again from %d hours after a new day on",
  async (hours) => {
    const memory = blobLike()
    const clock = clockAt(BEGIN + 2 * DAY + 3 * HOUR)
    const store: DocumentStore = {
      ...memory,
      // Each test is written down once.
      compareAndSwap: async (name, ...more) => {
        const written = await memory.compareAndSwap(name, ...more)
        if (name.includes("/scores/")) clock.pass(TEST_MS)
        return written
      },
    }
    let known = 0
    let runs = 0
    const raisedTs = BEGIN + 4 * DAY + 3 * HOUR + hours * HOUR
    let isRaised = false
    for (
      let ts = clock.now();
      ts < BEGIN + 6 * DAY + 3 * HOUR;
      ts += 30 * MINUTE
    ) {
      const days = Math.floor((ts - BEGIN - 3 * HOUR) / DAY)
      if (days > known)
        for (const dataset of DATASETS)
          await publish(memory, dataset, usual(days))
      known = days
      if (!isRaised && ts >= raisedTs) {
        await raise(memory)
        isRaised = true
      }
      clock.pass(Math.max(0, ts - clock.now()))
      const { did } = await runScoreStrategies({
        ...{ store, clock, viewer: OWNER, catalog: CATALOG, sets: SETS },
        datasets: DATASETS,
        openDb: () => Promise.resolve(null),
        deadline: clock.now() + 800 * SECOND,
      })
      if (isRaised && did.state === "behind") runs++
      await saveRun(memory, "scores", { ts: clock.now(), failed: null })
      const { late } = await jobsHealth({
        ...{ store: memory, now: clock.now(), viewer: OWNER },
        hasDatabase: true,
      })
      expect(late).not.toContain("scores")
    }
    // It took a run for each test, so the round was long enough to matter. All of it was tested again.
    expect(runs).toBeGreaterThan(DATASETS.length * CATALOG.length)
    for (const { id } of DATASETS) {
      const lines = (await readScores(memory, OWNER, id))?.strategies ?? {}
      expect(Object.values(lines).map(({ scoring }) => scoring)).toEqual(
        CATALOG.map(() => SCORING)
      )
    }
    const sets = (await readSetScores(memory, OWNER))?.sets ?? {}
    expect(Object.values(sets).map(({ scoring }) => scoring)).toEqual(
      SETS.map(() => SET_SCORING)
    )
  }
)
