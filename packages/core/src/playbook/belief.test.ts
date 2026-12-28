import { describe, expect, it } from "vitest"
import { createRandom } from "../testing/random"
import { learn, newBelief, outlook } from "./belief"
import type { Belief, BeliefSettings } from "./belief"

const DAY = 86_400_000
/** One part only, and a memory so long that nothing fades. */
const PLAIN: BeliefSettings = {
  start: [-200],
  spread: [100],
  halfLife: 1e12,
  noise: 1_000,
  noiseWorth: 1e12,
}

/** Results one after the other, `perDay` of them a day. */
function feed(
  set: BeliefSettings,
  results: readonly { net: number; inputs: readonly number[] }[],
  perDay: number
): Belief {
  return results.reduce(
    (belief, result, i) =>
      learn(belief, set, { ts: ((i + 1) * DAY) / perDay, ...result }),
    newBelief(set)
  )
}

describe("learn", () => {
  it("weighs the start against the results like the textbook does", () => {
    const nets = [900, -1_400, 2_300, 150, -600, 1_250]
    const belief = feed(
      PLAIN,
      nets.map((net) => ({ net, inputs: [1] })),
      96
    )
    // Normal prior, known noise: precisions add up.
    const precision = 1 / 100 ** 2 + nets.length / 1_000 ** 2
    const total = nets.reduce((sum, net) => sum + net, 0)
    const mean = (-200 / 100 ** 2 + total / 1_000 ** 2) / precision
    const { edge, doubt } = outlook(belief, PLAIN, belief.ts, [1])
    expect(edge).toBeCloseTo(mean, 6)
    expect(doubt).toBeCloseTo(1 / Math.sqrt(precision), 6)
    expect(belief.results).toBe(6)
  })

  it("learns how much single results swing", () => {
    const random = createRandom(3)
    const set = { ...PLAIN, noise: 4_000, noiseWorth: 20 }
    const results = Array.from({ length: 2_000 }, () => ({
      net: -200 + 1_000 * random.normal(),
      inputs: [1],
    }))
    const { noise } = feed(set, results, 96)
    expect(Math.sqrt(noise)).toBeGreaterThan(950)
    expect(Math.sqrt(noise)).toBeLessThan(1_250)
  })

  it("blames a surprise on its own doubt first, and only then on the swings", () => {
    const set = { ...PLAIN, start: [0], spread: [3_000], noiseWorth: 1 }
    const belief = feed(set, [{ net: 2_000, inputs: [1] }], 96)
    // A variance of 3,000² + 1,000² was expected. The surprise was 0.4 of that.
    expect(belief.noise).toBeCloseTo(1_000 ** 2 * (1 + (0.4 - 1) / 2), 6)
  })
})

describe("fading", () => {
  const set = { ...PLAIN, halfLife: 10 }
  const learned = feed(set, Array(400).fill({ net: 500, inputs: [1] }), 96)

  it("loses half of what was learned in one half-life, and all of it in the end", () => {
    const now = outlook(learned, set, learned.ts, [1])
    const later = outlook(learned, set, learned.ts + 10 * DAY, [1])
    expect(later.edge + 200).toBeCloseTo((now.edge + 200) / 2, 6)
    expect(later.doubt).toBeGreaterThan(now.doubt)
    const forgotten = outlook(learned, set, learned.ts + 1_000 * DAY, [1])
    expect(forgotten.edge).toBeCloseTo(-200, 6)
    expect(forgotten.doubt).toBeCloseTo(100, 6)
  })

  it("does not matter in how many steps time passes", () => {
    const result = { ts: learned.ts + 6 * DAY, inputs: [1], net: 700 }
    const nothing = { ts: learned.ts + 2 * DAY, inputs: [0], net: 0 }
    const direct = learn(learned, set, result)
    const inSteps = learn(learn(learned, set, nothing), set, result)
    expect(inSteps.mean[0]).toBeCloseTo(direct.mean[0] ?? NaN, 6)
    expect(inSteps.cov[0]).toBeCloseTo(direct.cov[0] ?? NaN, 4)
  })
})

describe("conditions", () => {
  it("trusts a rule only in the kind of market where it pays", () => {
    const random = createRandom(11)
    const set = {
      ...PLAIN,
      start: [-200, 0, 0],
      spread: [100, 300, 300],
      noise: 1_200,
    }
    const calm = [1, 1, 0]
    const wild = [1, 0, 1]
    const results = Array.from({ length: 6_000 }, (_, i) => {
      const isWild = i % 4 === 0
      const net = (isWild ? 300 : -200) + 1_200 * random.normal()
      return { net, inputs: isWild ? wild : calm }
    })
    const belief = feed(set, results, 96)
    expect(outlook(belief, set, belief.ts, wild).chance).toBeGreaterThan(0.99)
    expect(outlook(belief, set, belief.ts, calm).chance).toBeLessThan(0.01)
  })
})

describe("the stated chance", () => {
  it("is honest when rules are as good and bad as the start says", () => {
    const random = createRandom(29)
    const set = { ...PLAIN, start: [-100] }
    const groups = [0, 1, 2, 3, 4].map(() => ({ rules: 0, chance: 0, paid: 0 }))
    for (let rule = 0; rule < 4_000; rule++) {
      const edge = -100 + 100 * random.normal()
      const results = Array.from({ length: 100 }, () => ({
        net: edge + 1_000 * random.normal(),
        inputs: [1],
      }))
      const belief = feed(set, results, 96)
      const { chance } = outlook(belief, set, belief.ts, [1])
      const group = groups[Math.min(4, Math.floor(chance * 5))]
      if (!group) continue
      group.rules++
      group.chance += chance
      if (edge > 0) group.paid++
    }
    for (const { rules, chance, paid } of groups) {
      expect(rules).toBeGreaterThan(40)
      // Three standard errors of a share, at its widest.
      expect(Math.abs(paid - chance) / rules).toBeLessThan(1.5 / rules ** 0.5)
    }
  })
})
