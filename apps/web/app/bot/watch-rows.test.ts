import type { GapSignStanding } from "@ktrader/live/gap-sign-standing"
import type { ResultSignStanding } from "@ktrader/live/result-sign-standing"
import { describe, expect, it } from "vitest"

import { falseAlarmWords, watchRows } from "./watch-rows"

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
  watchRows({ signs, resultSigns: [] }).markets.map(({ state, wayToAlarm }) => [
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
    const [row] = watchRows({ signs: [], resultSigns: [result()] }).bot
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
      signs: [],
      resultSigns: [result({ daysToSee: null })],
    }).bot
    expect(young?.toSee).toBe("about 8,700 rounds")
    const [silent] = watchRows({
      signs: [],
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
      signs: [],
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

it("says the owner's number in words", () => {
  expect([0.5, 1, 2, 12].map(falseAlarmWords)).toEqual([
    "1 false alarm in 2 years",
    "1 false alarm a year",
    "2 false alarms a year",
    "12 false alarms a year",
  ])
})
