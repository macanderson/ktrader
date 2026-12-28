/**
 * Bad weather between our socket and Kalshi, many times over. Each run is made
 * from its seed, so a failure can be repeated: the message names the seed.
 *
 * The normal run does a few hundred seeds. For more:
 * `KALSHI_STORM_SEEDS=20000 vitest run src/storm.test.ts`. `KALSHI_STORM_FIRST`
 * is the first seed (1 unless set).
 */
import { describe, expect, it } from "vitest"

import { runStorm } from "./testing/storm"

const SEEDS = Number(process.env.KALSHI_STORM_SEEDS ?? 300)
const FIRST = Number(process.env.KALSHI_STORM_FIRST ?? 1)
/** One test for each so many seeds, so that a long run shows how far it is. */
const BATCH = 500

describe("in bad weather", () => {
  for (let from = FIRST; from < FIRST + SEEDS; from += BATCH) {
    const to = Math.min(from + BATCH, FIRST + SEEDS) - 1
    it(
      `never hands out a wrong order book as current (seeds ${from} to ${to})`,
      () => {
        const broken: string[] = []
        for (let seed = from; seed <= to; seed++) {
          const { problem } = runStorm(seed)
          if (problem !== null) broken.push(`seed ${seed}: ${problem}`)
        }
        expect(broken).toEqual([])
      },
      BATCH * 1_000
    )
  }
})
