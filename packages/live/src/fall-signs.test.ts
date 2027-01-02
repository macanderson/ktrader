import {
  FALSE_ALARM_CHOICES,
  FALSE_ALARMS_KEY,
  watchChoiceOf,
  yearsForEach,
} from "@ktrader/core/watch/false-alarms"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  FALL_FIRST_DAY,
  fallSignsDocument,
  fallSignsOf,
  feedFallSigns,
  readFallSigns,
  takeFallDays,
} from "./fall-signs"
import type { FallSignPlan } from "./fall-signs"
import {
  GAP_SIGNS,
  gapSignsDocument,
  gapSignsOf,
  LINES_KEPT,
} from "./gap-signs"
import { dayOf, placeAt, planOf, signAfter, steady } from "./testing/gap-days"

/** A gap sign from which the fall sign reads: the cut points of its days are fixed after three. */
const GAP = planOf("eth-15m")
/** From the made-up day 20 on, which is 9 January 2027. */
const plan: FallSignPlan = {
  gap: GAP,
  rule: {
    oldDays: 12,
    newDays: 3,
    leastSame: 3,
    firstPlace: placeAt(20),
    line: 0.5,
  },
}
/** Steady days, and from day 40 on days whose gaps spread half as far. */
const faded = (days: number) => [
  ...steady(40),
  ...Array.from({ length: days - 40 }, (_, at) => dayOf(40 + at, 60)),
]

describe("how the signs are set", () => {
  it("gives each series of a gap sign one that begins on 3 January 2027, and none while that one waits", () => {
    const signs = fallSignsOf(GAP_SIGNS, 8)
    expect(signs.map(({ gap }) => gap.dataset)).toEqual(
      GAP_SIGNS.map(({ dataset }) => dataset)
    )
    for (const { gap, rule } of signs) {
      expect(rule.firstPlace).toBe(
        gap.rule.firstPlace === null ? null : FALL_FIRST_DAY / 86_400_000
      )
      // Every day that it needs is among those that the gap sign keeps.
      expect(rule.oldDays + rule.newDays).toBeLessThanOrEqual(LINES_KEPT)
    }
    const until = Date.UTC(2027, 0, 20)
    const [bitcoin] = fallSignsOf(
      gapSignsOf(() => until),
      8
    )
    expect(bitcoin?.rule.firstPlace).toBe(until / 86_400_000)
  })

  it("has a line for each choice of the owner, higher the fewer false alarms he wants, and none that nobody counted", () => {
    const years = FALSE_ALARM_CHOICES.map((choice) =>
      yearsForEach(
        watchChoiceOf({ [FALSE_ALARMS_KEY]: choice }),
        "gaps",
        GAP_SIGNS.length
      )
    ).toSorted((a, b) => a - b)
    const lines = years.map((each) =>
      fallSignsOf(GAP_SIGNS, each).map(({ rule }) => rule.line)
    )
    expect(lines.every((row) => row.length === GAP_SIGNS.length)).toBe(true)
    for (const [at, row] of lines.slice(1).entries())
      for (const [coin, line] of row.entries())
        expect(line).toBeGreaterThan(lines[at]?.[coin] ?? Infinity)
    expect(fallSignsOf(GAP_SIGNS, 17)).toEqual([])
    expect(fallSignsOf([{ ...GAP, coin: "DOGE" }], 8)).toEqual([])
  })
})

describe("takeFallDays", () => {
  it("rings once when the gaps halve, on a day that the gap sign took", () => {
    const sign = takeFallDays(plan, null, signAfter(GAP, faded(60)))
    expect(sign?.alarms).toHaveLength(1)
    const [rang = 0] = sign?.alarms ?? []
    expect([placeAt(41), placeAt(42)]).toContain(rang)
    expect(sign).toMatchObject({
      lastPlace: placeAt(59),
      refused: 0,
      // Blind for the fourteen days after it.
      counted: 40 - 14,
    })
    expect(sign?.lines.find(({ place }) => place === rang)).toEqual({
      place: rang,
      outcome: "counted",
      share: 1,
      alarm: true,
    })
  })

  it("comes to the same sign day by day, in one go and when it reads twice", () => {
    const days = faded(60)
    const whole = takeFallDays(plan, null, signAfter(GAP, days))
    let sign: typeof whole = null
    for (let n = 1; n <= days.length; n++) {
      const gap = signAfter(GAP, days.slice(0, n))
      sign = takeFallDays(plan, sign, gap)
      expect(takeFallDays(plan, sign, gap)).toBe(sign)
    }
    expect(sign).toEqual(whole)
  })

  it("refuses a day without enough readings, and takes none before its first", () => {
    const short = signAfter(GAP, steady(20))
    expect(takeFallDays(plan, null, short)).toBeNull()
    const gone = [...steady(40), [], [], []]
    expect(
      takeFallDays(plan, null, signAfter(GAP, gone))?.lines.slice(-3)
    ).toMatchObject([
      { outcome: "counted" },
      { outcome: "refused" },
      { outcome: "refused" },
    ])
    const waits = { ...plan, rule: { ...plan.rule, firstPlace: null } }
    expect(takeFallDays(waits, null, signAfter(GAP, faded(60)))).toBeNull()
  })
})

describe("watch/fall-signs.json", () => {
  it("is written from the days of the gap signs, and only when there is a new one", async () => {
    const store = memoryStore()
    await feedFallSigns(store, [plan])
    expect(await readFallSigns(store)).toBeNull()
    await gapSignsDocument.save(store, {
      signs: { "eth-15m": signAfter(GAP, faded(60)) },
    })
    await feedFallSigns(store, [plan])
    const { etag, value } = await fallSignsDocument.load(store)
    expect(value?.signs["eth-15m"]?.alarms).toHaveLength(1)
    await feedFallSigns(store, [plan])
    expect((await fallSignsDocument.load(store)).etag).toBe(etag)
  })
})
