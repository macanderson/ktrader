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
 *
 * It is the real round: every strategy of the catalog on every dataset, and every set. On a year
 * of made-up days for each coin and 84 days of hourly levels all of it takes about a quarter of
 * an hour of one processor (`TEST_MS`, `SET_MS`), so two or three runs. The clock here is as
 * much slower as makes a round last about ten hours.
 */
import { SCORING } from "@ktrader/core/sim/scoring"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { updateDocument } from "@ktrader/db"
import { expect, it } from "vitest"

import { scoresDocument, SET_SCORING, setScoresDocument } from "../scores"
import { seriesOfMarket } from "../strategies"
import { jobsHealth } from "./health"
import { DATASETS } from "./history"
import { saveRun } from "./runs"
import { SCORED_SETS } from "./score-sets"
import { runScoreStrategies } from "./score-strategies"
import { blobLike } from "./testing/market"
import {
  BEGIN,
  clockAt,
  DAY,
  MINUTE,
  OWNER,
  publish,
  SECOND,
  usual,
} from "./testing/scores"

const HOUR = 60 * MINUTE
/** What one strategy takes on one dataset, on average, and one set. */
const TEST_MS = 4 * SECOND
const SET_MS = 18 * SECOND
const TESTS = DATASETS.flatMap(({ series }) =>
  STRATEGY_VERSIONS.filter(({ rule }) =>
    seriesOfMarket(rule.market).includes(series)
  )
).length
/** So many runs of 740 seconds, half an hour apart. A run ends before its time, where the next test may not fit. */
const RUNS = 18
const SLOWER =
  (RUNS * 740 * SECOND) / (TESTS * TEST_MS + SCORED_SETS.length * SET_MS)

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
        if (name.includes("/scores/"))
          clock.pass(SLOWER * (name.endsWith("/sets.json") ? SET_MS : TEST_MS))
        return written
      },
    }
    let known = 0
    /** When the newest day came, and how long it took at most to test everything on one. */
    let cameTs = 0
    let round = 0
    const raisedTs = BEGIN + 4 * DAY + 3 * HOUR + hours * HOUR
    let isRaised = false
    for (
      let ts = clock.now();
      ts < BEGIN + 6 * DAY + 3 * HOUR;
      ts += 30 * MINUTE
    ) {
      const days = Math.floor((ts - BEGIN - 3 * HOUR) / DAY)
      if (days > known) {
        for (const dataset of DATASETS)
          await publish(memory, dataset, usual(days))
        cameTs = ts
      }
      known = days
      if (!isRaised && ts >= raisedTs) {
        await raise(memory)
        isRaised = true
      }
      clock.pass(Math.max(0, ts - clock.now()))
      const { did } = await runScoreStrategies({
        ...{ store, clock, viewer: OWNER },
        openDb: () => Promise.resolve(null),
        deadline: clock.now() + 800 * SECOND,
      })
      if (!isRaised && did.state === "behind")
        round = Math.max(round, ts - cameTs)
      await saveRun(memory, "scores", { ts: clock.now(), failed: null })
      const { late } = await jobsHealth({
        ...{ store: memory, now: clock.now(), viewer: OWNER },
        hasDatabase: true,
      })
      expect(late).not.toContain("scores")
    }
    // The round was long enough to matter, and all of it was tested again.
    expect(round).toBeGreaterThan(8 * HOUR)
    expect(round).toBeLessThan(12 * HOUR)
    let tests = 0
    for (const { id } of DATASETS) {
      const { value } = await scoresDocument(OWNER, id).load(memory)
      const lines = Object.values(value?.strategies ?? {})
      expect(new Set(lines.map(({ scoring }) => scoring))).toEqual(
        new Set([SCORING])
      )
      tests += lines.length
    }
    expect(tests).toBe(TESTS)
    const { value } = await setScoresDocument(OWNER).load(memory)
    expect(
      Object.values(value?.sets ?? {}).map(({ scoring }) => scoring)
    ).toEqual(SCORED_SETS.map(() => SET_SCORING))
  }
)

it("has room for tests that take several times as long, or for a catalog that is several times as large", () => {
  // Below that make the tests faster, or `SCORES_LATE_MS` longer.
  expect(SLOWER).toBeGreaterThan(4)
})
