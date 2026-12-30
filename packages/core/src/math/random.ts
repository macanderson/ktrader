/**
 * Seeded randomness: the same seed always gives the same numbers.
 *
 * This package reads no random source. Where chance is wanted, for made-up data
 * or for drawing days again, the caller passes a seed and gets its numbers from here.
 */
import { normInv } from "./normal"

export interface Random {
  /** Between 0 and 1, both excluded. */
  uniform(): number
  /** Standard normal. */
  normal(): number
  /** How many events happen when `mean` are expected. */
  poisson(mean: number): number
}

export function createRandom(seed: number): Random {
  let state = seed >>> 0
  const uniform = (): number => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0
    let x = state
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return (((x ^ (x >>> 14)) >>> 0) + 0.5) / 4_294_967_296
  }
  return {
    uniform,
    normal: () => normInv(uniform()),
    poisson(mean) {
      const limit = Math.exp(-mean)
      let count = 0
      for (let p = uniform(); p > limit; p *= uniform()) count++
      return count
    },
  }
}
