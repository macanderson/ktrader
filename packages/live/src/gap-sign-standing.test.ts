import { daySignRunLength } from "@ktrader/core/watch/day-sign"
import { addEvidence, startEDetector } from "@ktrader/core/watch/e-detector"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  gapSignStanding,
  gapSignStandings,
  readWatchStanding,
} from "./gap-sign-standing"
import {
  gapSignsDocument,
  gapSignUnreadDays,
  LINES_KEPT,
  startSavedGapSign,
  takeGapDay,
} from "./gap-signs"
import type { SavedGapSign } from "./gap-signs"
import { blobLike } from "./jobs/testing/market"
import { dayOf, placeAt, planOf, signAfter, steady } from "./testing/gap-days"
import { readWatchRecords, signTests } from "./sign-tests"
import { signTestsTold } from "./trial-sign-standing"
import { watchStateDocument } from "./watch-state"

const NOW = Date.UTC(2027, 0, 4, 12)

/** The made-up days begin on 20 December 2026 (`BEGIN` in testing/gap-days.ts). */
const dateAt = (day: number): string =>
  new Date(Date.UTC(2026, 11, 20 + day)).toISOString().slice(0, 10)

/** The same sign with a detector that stands at `level`. */
const atLevel = (saved: SavedGapSign, level: number): SavedGapSign => ({
  ...saved,
  state: {
    ...saved.state,
    sign: {
      ...saved.state.sign,
      detector: addEvidence(startEDetector(1), [level]),
    },
  },
})

describe("gapSignStanding", () => {
  const plan = planOf("eth-15m")

  it("says of a sign that has not begun that it stands nowhere", () => {
    expect(gapSignStanding(planOf("btc-15m", null), null, 30)).toEqual({
      series: "btc-15m",
      coin: "btc-15m",
      contracts: "Bitcoin's 15-minute windows",
      stage: "not_begun",
      firstDay: null,
      lastDay: null,
      pastFilled: null,
      falseAlarmOnceInDays: 100,
      wayToAlarm: 0,
      inDoubt: false,
      daysCounted: 0,
      daysRefused: 0,
      unreadDays: 0,
      alarms: 0,
      rangOn: [],
      days: [],
    })
  })

  it("counts the newest days in a row without a reading, as the health check does", () => {
    // Markets without odds of ours give no gap, and so no reading.
    const unread = (day: number) =>
      dayOf(day, 70, { odds: new Uint16Array(15) })
    const saved = signAfter(plan, [...steady(5), unread(5), [], unread(7)])
    const standing = gapSignStanding(plan, saved, 3)

    expect(standing.unreadDays).toBe(gapSignUnreadDays(plan, saved))
    expect(standing.unreadDays).toBe(3)
    expect(standing.days.map(({ outcome, gaps }) => [outcome, gaps])).toEqual([
      ["no_reading", 0],
      ["no_reading", 0],
      ["no_reading", 0],
    ])
    expect(gapSignStanding(plan, signAfter(plan, steady(5)), 0)).toMatchObject({
      unreadDays: 0,
    })
  })

  it("counts the days that fill the past of a sign that has taken none, or some", () => {
    expect(gapSignStanding(plan, null, 30)).toMatchObject({
      stage: "filling",
      firstDay: dateAt(0),
      lastDay: null,
      pastFilled: { days: 0, of: 3 },
      days: [],
    })
    const two = gapSignStanding(plan, signAfter(plan, steady(2)), 30)
    expect(two).toMatchObject({
      stage: "filling",
      lastDay: dateAt(1),
      pastFilled: { days: 2, of: 3 },
      wayToAlarm: 0,
      daysCounted: 0,
    })
    expect(two.days.map(({ day, outcome }) => [day, outcome])).toEqual([
      [dateAt(0), "filling"],
      [dateAt(1), "filling"],
    ])
  })

  it("fills with the newest days before its first day, and scores none of them", () => {
    const later = planOf("eth-15m", 10)
    const standing = gapSignStanding(later, signAfter(later, steady(7)), 30)
    expect(standing).toMatchObject({
      stage: "filling",
      firstDay: dateAt(10),
      lastDay: dateAt(6),
      pastFilled: { days: 3, of: 3 },
      daysCounted: 0,
      daysRefused: 0,
    })
    expect(new Set(standing.days.map(({ outcome }) => outcome))).toEqual(
      new Set(["before_first"])
    )
  })

  it("watches once the kinds of day are fixed, and says how far the level has come", () => {
    const saved = signAfter(plan, steady(8))
    const standing = gapSignStanding(plan, saved, 30)
    expect(standing).toMatchObject({
      stage: "watching",
      lastDay: dateAt(7),
      pastFilled: null,
      daysCounted: saved.state.sign.counted,
      daysRefused: saved.state.sign.refused,
      alarms: 0,
      rangOn: [],
    })
    expect(standing.daysCounted + standing.daysRefused).toBe(5)

    // A level of 10 with a run length of 100: half the way, counted in doublings.
    const half = gapSignStanding(plan, atLevel(saved, 10), 0)
    expect(half.wayToAlarm).toBeCloseTo(0.5, 12)
    expect(gapSignStanding(plan, atLevel(saved, 0.5), 0).wayToAlarm).toBe(0)
    expect(gapSignStanding(plan, atLevel(saved, 1e9), 0).wayToAlarm).toBe(1)
  })

  it('marks "in doubt" from a tenth of the alarm\'s line on', () => {
    const saved = signAfter(plan, steady(8))
    const marks = [9.9, 10, 99, 100].map(
      (level) => gapSignStanding(plan, atLevel(saved, level), 0).inDoubt
    )
    expect(marks).toEqual([false, true, true, true])
  })

  it("says on which days it rang, and starts again at zero on such a day", () => {
    // A sign that rings as soon as it has any evidence, on days that spread less and less.
    const jumpy = planOf("eth-15m", 0, { runLength: 1.01, windowDays: 3 })
    let saved = startSavedGapSign()
    let day = 0
    while (saved.lines.at(-1)?.alarm !== true) {
      expect(day).toBeLessThan(200)
      const next = takeGapDay(
        jumpy,
        saved,
        placeAt(day),
        dayOf(day, 95 - 0.15 * day)
      )
      if (!next) throw new Error(`The sign refused the made-up day ${day}.`)
      saved = next
      day++
    }
    const standing = gapSignStanding(jumpy, saved, 1)
    expect(standing).toMatchObject({
      stage: "watching",
      lastDay: dateAt(day - 1),
      alarms: 1,
      rangOn: [dateAt(day - 1)],
      // The level that rang is the day's. The sign's own is at zero again.
      wayToAlarm: 0,
      inDoubt: false,
      days: [{ day: dateAt(day - 1), alarm: true, wayToAlarm: 1 }],
    })
  })

  it("tells as many of its newest days as were asked for, oldest first", () => {
    const saved = signAfter(plan, steady(LINES_KEPT + 5))
    const days = (most: number): string[] =>
      gapSignStanding(plan, saved, most).days.map(({ day }) => day)
    expect(days(0)).toEqual([])
    expect(days(3)).toEqual([
      dateAt(LINES_KEPT + 2),
      dateAt(LINES_KEPT + 3),
      dateAt(LINES_KEPT + 4),
    ])
    expect(days(LINES_KEPT + 50)).toHaveLength(LINES_KEPT)
    expect(days(LINES_KEPT + 50)[0]).toBe(dateAt(5))
  })

  it("tells a day by its date, with what it measured and what came of it", () => {
    const [first] = gapSignStanding(plan, signAfter(plan, steady(1)), 5).days
    if (!first) throw new Error("The sign told no day.")
    const { gapSpread, ...rest } = first
    expect(gapSpread).toBeGreaterThan(0.4)
    // Nothing else: the day's count since 1970 and its level stay in the document.
    expect(rest).toEqual({
      day: dateAt(0),
      markets: 2,
      gaps: 26,
      expectedMove: 0.0015,
      kind: null,
      outcome: "filling",
      shareOfLikeDaysAbove: null,
      wayToAlarm: 0,
      alarm: false,
    })
  })

  it("holds nothing that an answer cannot carry", () => {
    const broken = dayOf(1, 70, { expectedMove: 1.7e308 })
    const saved = signAfter(plan, [dayOf(0, 70), broken, ...steady(6, 2)])
    const standing = gapSignStanding(plan, atLevel(saved, 1e300), 30)
    expect(JSON.parse(JSON.stringify(standing))).toEqual(standing)
  })
})

describe("gapSignStandings", () => {
  it("tells every sign of the watch in its order, also while no day was taken", () => {
    const all = gapSignStandings(null, 30)
    expect(
      all.map(({ series, stage, firstDay }) => [series, stage, firstDay])
    ).toEqual([
      ["btc-15m", "not_begun", null],
      ["eth-15m", "filling", "2026-12-30"],
      ["sol-15m", "filling", "2026-12-30"],
      ["xrp-15m", "filling", "2026-12-30"],
    ])
    expect(all.map(({ pastFilled }) => pastFilled)).toEqual([
      null,
      { days: 0, of: 56 },
      { days: 0, of: 56 },
      { days: 0, of: 56 },
    ])
    expect(
      new Set(all.map(({ falseAlarmOnceInDays }) => falseAlarmOnceInDays))
    ).toEqual(new Set([daySignRunLength(8, 1)]))
  })

  it("reads each sign from the document by its series, and leaves out what is no sign of the watch", () => {
    const signs = [planOf("btc-15m", null), planOf("eth-15m")]
    const eth = signAfter(signs[1]!, steady(4))
    const all = gapSignStandings(
      { signs: { "eth-15m": eth, "doge-15m": eth } },
      1,
      signs
    )
    expect(all.map(({ series, stage }) => [series, stage])).toEqual([
      ["btc-15m", "not_begun"],
      ["eth-15m", "watching"],
    ])
    expect(all[1]?.days).toHaveLength(1)
    expect(all[1]).toEqual(gapSignStanding(signs[1]!, eth, 1))
  })
})

describe("readWatchStanding", () => {
  const signs = [planOf("btc-15m", null), planOf("eth-15m")]
  const eth = signAfter(planOf("eth-15m"), steady(4))

  it("reads every sign from the store, with nothing wrong", async () => {
    const store = blobLike()
    await gapSignsDocument.save(store, { signs: { "eth-15m": eth } })
    expect(await readWatchStanding(store, 2, NOW, signs)).toEqual({
      falseAlarmsAYear: 1,
      dividedAmong: { gapSigns: 4, resultSigns: 0 },
      signs: gapSignStandings({ signs: { "eth-15m": eth } }, 2, signs),
      resultSigns: [],
      onTrial: { fallSigns: [], signalDays: [] },
      tests: signTestsTold(signTests(await readWatchRecords(store), NOW)),
      problems: [],
    })
  })

  it("goes by the owner's number as the watch job last read it", async () => {
    const store = blobLike()
    await watchStateDocument.save(store, {
      falseAlarmsAYear: 4,
      tellsDoubt: false,
      resultDetectors: 10,
      news: [],
    })
    const told = await readWatchStanding(store, 0, NOW)
    expect(told).toMatchObject({
      falseAlarmsAYear: 4,
      dividedAmong: { gapSigns: 4, resultSigns: 10 },
    })
    expect(new Set(told.signs.map((one) => one.falseAlarmOnceInDays))).toEqual(
      new Set([daySignRunLength(4 / (4 / 2), 1)])
    )
  })

  it("finds nothing wrong with a store that holds no sign yet", async () => {
    const { signs: told, problems } = await readWatchStanding(
      blobLike(),
      2,
      NOW,
      signs
    )
    expect(problems).toEqual([])
    expect(told.map(({ stage }) => stage)).toEqual(["not_begun", "filling"])
  })

  it("says so when the saved signs cannot be read, so that empty signs do not pass for new ones", async () => {
    const store = blobLike()
    await store.write(
      "watch/gap-signs.json",
      '{"signs":{"eth-15m":{"state":3}}}'
    )
    const { signs: told, problems } = await readWatchStanding(
      store,
      2,
      NOW,
      signs
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/could not be read/)
    expect(told.map(({ stage, lastDay }) => [stage, lastDay])).toEqual([
      ["not_begun", null],
      ["filling", null],
    ])
  })

  it.each([
    ["watch/results.json", /on the bots' results could not be read/],
    ["watch/fall-signs.json", /signs on trial could not be read/],
    ["watch/signal-days.json", /signs on trial could not be read/],
    ["watch/verdicts.json", /count as not judged.*watch\/verdicts\.json/],
    ["watch/failed-signs.json", /may send messages again/],
  ])("says so when %s cannot be read", async (name, says) => {
    const store = blobLike()
    await store.write(name, "{")
    const { problems } = await readWatchStanding(store, 2, NOW, signs)
    expect(problems).toEqual([expect.stringMatching(says)])
  })

  it("says that the watch needs file storage where there is none", async () => {
    const store = memoryStore()
    await gapSignsDocument.save(store, { signs: { "eth-15m": eth } })
    const { signs: told, problems } = await readWatchStanding(
      store,
      2,
      NOW,
      signs
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/needs file storage/)
    // What the store holds is told all the same.
    expect(told[1]?.stage).toBe("watching")
  })

  it("reads the signs of the watch when none are named", async () => {
    const { signs: told } = await readWatchStanding(blobLike(), 0, NOW)
    expect(told.map(({ series }) => series)).toEqual([
      "btc-15m",
      "eth-15m",
      "sol-15m",
      "xrp-15m",
    ])
  })
})
