import type { GapSignStanding } from "@ktrader/live/gap-sign-standing"
import type { ResultSignStanding } from "@ktrader/live/result-sign-standing"
import { signTests } from "@ktrader/live/sign-tests"
import { signTestsTold } from "@ktrader/live/trial-sign-standing"
import type {
  FallSignStanding,
  SignalDaysStanding,
  SignTestsTold,
} from "@ktrader/live/trial-sign-standing"
import { describe, expect, it } from "vitest"

import { falseAlarmWords, watchRows } from "./watch-rows"

/** What a watch tells of the tests of its signs when none has rung. */
const NO_ALARMS = signTestsTold(
  signTests(
    {
      ...{ gaps: null, falls: null, signals: null, verdicts: [] },
      failed: {},
      streams: { results: null, odds: null },
    },
    0
  )
)
const NOTHING = {
  ...{ signs: [], resultSigns: [], tests: NO_ALARMS },
  onTrial: { fallSigns: [], signalDays: [] },
}

const gap = (changes: Partial<GapSignStanding> = {}): GapSignStanding => ({
  series: "eth-15m",
  coin: "ETH",
  contracts: "Ethereum's 15-minute windows",
  stage: "watching",
  firstDay: "2026-12-30",
  lastDay: "2027-02-01",
  pastFilled: null,
  falseAlarmOnceInDays: 2_922,
  wayToAlarm: 0.42,
  inDoubt: false,
  daysCounted: 1,
  daysRefused: 0,
  unreadDays: 0,
  alarms: 0,
  rangOn: [],
  days: [],
  ...changes,
})
const result = (
  changes: Partial<ResultSignStanding> = {}
): ResultSignStanding => ({
  stream: "paper KXETH15M abc",
  sign: "odds",
  bot: "paper",
  botName: "the paper bot",
  strategy: "Made up",
  version: null,
  series: "KXETH15M",
  contracts: "Ethereum's 15-minute windows",
  stage: "watching",
  wayToAlarm: 0.1,
  inDoubt: false,
  roundsCounted: 1_204,
  roundsRefused: 3,
  roundMinutes: 15,
  roundsToSee: 8_737.2,
  daysToSee: 291.2,
  lastRound: "2027-01-31T12:00:00.000Z",
  alarms: 0,
  rangAt: [],
  rounds: [],
  ...changes,
})
const states = (...signs: GapSignStanding[]) =>
  watchRows({ ...NOTHING, signs }).markets.map(({ state, wayToAlarm }) => [
    state,
    wayToAlarm,
  ])

describe("watchRows", () => {
  it("says of a sign on the markets how far it has come", () => {
    expect(
      states(
        gap({ stage: "not_begun", wayToAlarm: 0 }),
        gap({
          stage: "filling",
          wayToAlarm: 0,
          pastFilled: { days: 12, of: 56 },
        }),
        gap(),
        gap({ inDoubt: true, wayToAlarm: 0.8 }),
        // A sign that reads nothing cannot ring, whatever its level.
        gap({ unreadDays: 3 })
      )
    ).toEqual([
      ["Not begun", null],
      ["Learning, 12 of 56 days", null],
      ["Watching", 0.42],
      ["In doubt", 0.8],
      ["No data for 3 days", 0.42],
    ])
  })

  it("keeps the doubt and the days learned of a sign that lacks data, and tells of the lack from three days on", () => {
    const doubt = { inDoubt: true, wayToAlarm: 0.8 }
    const fills = {
      stage: "filling" as const,
      wayToAlarm: 0,
      pastFilled: { days: 12, of: 56 },
    }
    expect(
      states(
        gap({ ...doubt, unreadDays: 1 }),
        gap({ ...doubt, unreadDays: 2 }),
        gap({ ...doubt, unreadDays: 3 }),
        gap({ ...fills, unreadDays: 2 }),
        gap({ ...fills, unreadDays: 3 }),
        gap({ unreadDays: 2 })
      ).map(([state]) => state)
    ).toEqual([
      "In doubt",
      "In doubt",
      "In doubt, no data for 3 days",
      "Learning, 12 of 56 days",
      "Learning, 12 of 56 days, no data for 3 days",
      "Watching",
    ])
  })

  it("tells beside the level how long a lost edge takes to show, and what was refused", () => {
    const [row] = watchRows({ ...NOTHING, resultSigns: [result()] }).bot
    expect(row).toMatchObject({
      name: "Our odds",
      about: "Made up, Ethereum's 15-minute windows",
      wayToAlarm: 0.1,
      toSee: "about 8,700 rounds, 290 days",
      counted: "1,204 rounds",
      refused: "3 not usable",
      rang: null,
    })
    const [young] = watchRows({
      ...NOTHING,
      resultSigns: [result({ daysToSee: null })],
    }).bot
    expect(young?.toSee).toBe("about 8,700 rounds")
    const [silent] = watchRows({
      ...NOTHING,
      resultSigns: [
        result({
          roundsToSee: null,
          daysToSee: null,
          roundsCounted: 0,
          roundsRefused: 0,
        }),
      ],
    }).bot
    expect(silent).toMatchObject({
      wayToAlarm: null,
      toSee: null,
      refused: null,
    })
  })

  it("puts a sign of the bot that rang first, then the nearest to an alarm", () => {
    const { bot } = watchRows({
      ...NOTHING,
      resultSigns: [
        result({ stream: "low", wayToAlarm: 0.1 }),
        result({ stream: "waits", stage: "waits", wayToAlarm: 0 }),
        result({ stream: "high", wayToAlarm: 0.7 }),
        result({
          stream: "rang",
          wayToAlarm: 0,
          alarms: 2,
          rangAt: ["2027-01-03T12:15:00.000Z", "2027-01-20T12:15:00.000Z"],
        }),
      ],
    })
    expect(bot.map(({ key }) => key)).toEqual([
      "odds rang",
      "odds high",
      "odds low",
      "odds waits",
    ])
    expect(bot[0]?.rang).toBe("Rang 2 times, last Jan 20, 2027")
  })
})

describe("the signs on trial and the tests", () => {
  const fall = (changes: Partial<FallSignStanding> = {}): FallSignStanding => ({
    ...{ series: "eth-15m", contracts: "Ethereum's 15-minute windows" },
    ...{ stage: "watching", falseAlarmOnceInDays: 2_922, wayToAlarm: 0.3 },
    ...{ daysCounted: 4, daysRefused: 1, lastDay: "2027-02-01", rangOn: [] },
    ...changes,
  })
  const signals = (
    changes: Partial<SignalDaysStanding> = {}
  ): SignalDaysStanding => ({
    ...{ stream: "paper KXETH15M abc", bot: "paper", botName: "the paper bot" },
    ...{ strategy: "Made up", version: null, series: "KXETH15M" },
    ...{ contracts: "Ethereum's 15-minute windows", stage: "filling" },
    ...{ pastFilled: { days: 3, of: 56 }, wayToAlarm: null, inDoubt: false },
    ...{ daysCounted: 0, daysRefused: 0, lastDay: "2027-01-05", rangOn: [] },
    ...changes,
  })
  const failed = (...names: (keyof SignTestsTold)[]): SignTestsTold => ({
    ...NO_ALARMS,
    ...Object.fromEntries(
      names.map((name) => [name, { ...NO_ALARMS[name], failed: true }])
    ),
  })
  const all = {
    signs: [gap({ inDoubt: true })],
    resultSigns: [result(), result({ sign: "results", wayToAlarm: 0.05 })],
    onTrial: {
      fallSigns: [fall(), fall({ stage: "blind", wayToAlarm: null })],
      signalDays: [signals(), signals({ stage: "watching", pastFilled: null })],
    },
  }
  const states = (tests: SignTestsTold) => {
    const { markets, bot, trial } = watchRows({ ...all, tests })
    return [markets, bot, trial].map((rows) =>
      rows.map(({ name, state }) => `${name}: ${state}`)
    )
  }

  it("keeps the signs that count for nothing apart from those that do", () => {
    expect(states(NO_ALARMS)).toEqual([
      ["Gap to the price: In doubt"],
      ["Our odds: Watching", "Results: Watching"],
      [
        "Fall of the gap: Watching",
        "Fall of the gap: Silent after an alarm",
        "Signals a day: Learning, 3 of 56 days",
        "Signals a day: Watching",
      ],
    ])
  })

  it("puts the fall of the gap in the place of a gap sign that failed", () => {
    const [markets, , trial] = states(failed("gap"))
    expect(markets).toEqual([
      "Gap to the price: Failed its test",
      "Fall of the gap: Watching",
      "Fall of the gap: Silent after an alarm",
    ])
    expect(trial).toHaveLength(2)
    const both = states(failed("gap", "fall"))
    expect(both[0]).toEqual(["Gap to the price: Failed its test"])
    expect(both[2]?.slice(0, 2)).toEqual([
      "Fall of the gap: Failed its test",
      "Fall of the gap: Failed its test",
    ])
  })

  it("says of one sign on the bots that it failed, and leaves the other", () => {
    expect(states(failed("odds"))[1]).toEqual([
      "Our odds: Failed its test",
      "Results: Watching",
    ])
    const { markets } = watchRows({ ...all, tests: failed("gap") })
    expect(markets[0]?.inDoubt).toBe(false)
  })
})

it("says the owner's number in words", () => {
  expect([0.5, 1, 2, 12].map(falseAlarmWords)).toEqual([
    "1 false alarm in 2 years",
    "1 false alarm a year",
    "2 false alarms a year",
    "12 false alarms a year",
  ])
})
