import { FAVORITES } from "@ktrader/core/rules/favorites"
import { bodyHash, versionOf } from "@ktrader/core/strategy/catalog"
import { addEvidence, runLengthFor } from "@ktrader/core/watch/e-detector"
import { soonest, startResultSign } from "@ktrader/core/watch/result-sign"
import { describe, expect, it } from "vitest"

import { readWatchStanding } from "./gap-sign-standing"
import { LINES_KEPT } from "./gap-signs"
import { blobLike } from "./jobs/testing/market"
import { resultSignStanding, resultSignStandings } from "./result-sign-standing"
import { NO_RESULT_SIGNS, resultSignDocuments, streamKey } from "./result-signs"
import type { SavedResultStream } from "./result-signs"
import { strategyWords } from "./watch-state"

const QUARTER = 15 * 60_000
const CLOSE = Date.UTC(2027, 0, 4, 12)
const YEARS = 10
const NOW = CLOSE + QUARTER
const RUN = runLengthFor(QUARTER, YEARS)

const stream = (
  changes: Partial<SavedResultStream> = {},
  level = 1
): SavedResultStream => ({
  side: "paper",
  series: "KXETH15M",
  hash: bodyHash(FAVORITES),
  version: versionOf(FAVORITES)?.id ?? null,
  has: true,
  seenTs: CLOSE,
  state: {
    detector: addEvidence(
      startResultSign().detector,
      startResultSign().detector.levels.map(() => level)
    ),
    lastTs: CLOSE,
    counted: 2,
    refused: 1,
    alarms: 1,
  },
  rounds: [
    { ts: CLOSE - QUARTER, share: 0.25, counted: true, measure: [0.74, 0.7] },
    { ts: CLOSE, share: 0.25, counted: false, measure: null },
  ],
  rang: [CLOSE - 2 * QUARTER],
  doubted: [],
  runs: ["run-1"],
  ...changes,
})

const stageOf = (changes: Partial<SavedResultStream>, now = NOW) =>
  resultSignStanding("results", stream(changes), YEARS, 0, now).stage

describe("resultSignStanding", () => {
  it("tells which bot it is by its id on the list and in words", () => {
    const made = { botId: "b00001", botName: "Alpha" }
    const told = (changes: Partial<SavedResultStream>) => {
      const one = resultSignStanding("odds", stream(changes), YEARS, 0, NOW)
      return [one.bot, one.botName, one.stream.split(" ")[0]]
    }
    expect(told(made)).toEqual(["b00001", "the bot Alpha on paper", "b00001"])
    expect(told({ ...made, side: "real" })[1]).toBe(
      "the bot Alpha with real money"
    )
    expect(told({ side: "real" })).toEqual([
      "real",
      "the bot with real money",
      "real",
    ])
  })

  it("tells a sign in plain words, with how long it takes to see a lost edge", () => {
    expect(resultSignStanding("odds", stream(), YEARS, 1, NOW)).toEqual({
      stream: streamKey(stream()),
      sign: "odds",
      bot: "paper",
      botName: "the paper bot",
      strategy: strategyWords(versionOf(FAVORITES)?.id ?? null),
      version: versionOf(FAVORITES)?.id,
      series: "KXETH15M",
      contracts: "Ethereum's 15-minute windows",
      stage: "watching",
      wayToAlarm: 0,
      inDoubt: false,
      roundsCounted: 2,
      roundsRefused: 1,
      roundMinutes: 15,
      roundsToSee: soonest("odds", [[0.74, 0.7]], RUN),
      daysToSee: null,
      lastRound: "2027-01-04T12:00:00.000Z",
      alarms: 1,
      rangAt: ["2027-01-04T11:30:00.000Z"],
      rounds: [
        {
          closed: "2027-01-04T12:00:00.000Z",
          wayToAlarm: 0.25,
          counted: false,
        },
      ],
    })
    expect(resultSignStanding("odds", stream(), YEARS, 0, NOW).rounds).toEqual(
      []
    )
  })

  it("tells the wait in days at the strategy's own pace, and not before that is known", () => {
    /** `n` rounds, one every `every`, the last at `CLOSE`. Every `refused`-th gave no evidence. */
    const daysToSee = (n: number, every: number, now = CLOSE, refused = n) => {
      const rounds = Array.from({ length: n }, (_, at) => ({
        ts: CLOSE - (n - 1 - at) * every,
        share: 0,
        counted: (at + 1) % refused !== 0 || refused === n,
        measure: [0.74, 0.7] as [number, number],
      }))
      return resultSignStanding("odds", stream({ rounds }), YEARS, 0, now)
        .daysToSee
    }
    const wait = soonest("odds", [[0.74, 0.7]], RUN) ?? 0
    const hour = 4 * QUARTER
    // Not 96 a day, which is what the windows of the series would give.
    expect(daysToSee(49, hour)).toBeCloseTo(wait / 24)
    // Every second round was refused: 24 of the 48 after the first gave evidence.
    expect(daysToSee(49, hour, CLOSE, 2)).toBeCloseTo(wait / 12)
    // It has been silent for as long as it had traded.
    expect(daysToSee(49, hour, CLOSE + 48 * hour)).toBeCloseTo(wait / 12)
    // Less than a day, unless more rounds are not kept.
    expect(daysToSee(24, hour)).toBeNull()
    expect(daysToSee(LINES_KEPT, QUARTER / 3)).toBeCloseTo(wait / (3 * 96))
    expect(daysToSee(1, hour, CLOSE + 48 * hour)).toBeNull()
  })

  it("is in doubt from a tenth of its run length on", () => {
    const at = (level: number) =>
      resultSignStanding("odds", stream({}, level), YEARS, 0, NOW).inDoubt
    expect([at(RUN / 11), at(RUN / 9)]).toEqual([false, true])
  })

  it("says which sign a strategy cannot have, and with which series the watch waits", () => {
    expect(stageOf({ has: false })).toBe("cannot")
    expect(stageOf({ series: "KXBTC15M" })).toBe("waits")
  })

  it("calls a sign idle once its strategy has given no signal there for a month, whatever the sign took", () => {
    const month = 30 * 24 * 60 * 60_000
    // No order ever bought anything, so `results` took no round. The strategy trades all the same.
    const unbought = { state: startResultSign() }
    for (const changes of [
      {},
      unbought,
      { has: false },
      { series: "KXBTC15M" },
    ]) {
      expect(stageOf(changes, CLOSE + month - 1)).not.toBe("idle")
      expect(stageOf(changes, CLOSE + month)).toBe("idle")
    }
    expect(stageOf(unbought)).toBe("watching")
  })

  it("names a rule of the owner's own and a series that is in no list", () => {
    expect(
      resultSignStanding(
        "results",
        stream({ version: null, series: "KXNEW", rounds: [] }),
        YEARS,
        0,
        NOW
      )
    ).toMatchObject({
      strategy: "a rule of your own",
      contracts: "the contracts KXNEW",
      roundMinutes: 15,
      roundsToSee: null,
      daysToSee: null,
    })
  })
})

describe("resultSignStandings", () => {
  it("puts the two signs of a stream beside each other", () => {
    const eth = stream()
    const sol = stream({ series: "KXSOL15M" })
    const record = (...of: SavedResultStream[]) => ({
      ...NO_RESULT_SIGNS,
      streams: Object.fromEntries(of.map((one) => [streamKey(one), one])),
    })
    expect(
      resultSignStandings(
        { results: record(eth), odds: record(sol, eth) },
        YEARS,
        0,
        NOW
      ).map(({ sign, series }) => [sign, series])
    ).toEqual([
      ["results", "KXETH15M"],
      ["odds", "KXETH15M"],
      ["odds", "KXSOL15M"],
    ])
  })
})

it("readWatchStanding says so when a document of these signs cannot be read", async () => {
  const store = blobLike()
  const eth = stream()
  await resultSignDocuments.odds.save(store, {
    ...NO_RESULT_SIGNS,
    streams: { [streamKey(eth)]: eth },
  })
  const well = await readWatchStanding(store, 0, NOW)
  expect(well.problems).toEqual([])
  expect(well.resultSigns.map(({ sign }) => sign)).toEqual(["odds"])
  await store.write("watch/results.json", '{"read":{},"streams":4}')
  const { problems, resultSigns } = await readWatchStanding(store, 0, NOW)
  expect(problems).toHaveLength(1)
  expect(problems[0]).toMatch(/could not be read/)
  expect(resultSigns).toEqual(well.resultSigns)
})
