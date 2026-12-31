/** The record as a page and as an agent read it. How it is written: `packages/live/src/jobs/track.test.ts`. */
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import type { TrackLine } from "@ktrader/core/strategy/track"
import { sampleDays } from "@ktrader/live/testing/strategies"
import { saveTrack } from "@ktrader/live/testing/track"
import { beforeEach, expect, it, vi } from "vitest"

import { invoke } from "../../server/capabilities/invoke"
import { NOW, OWNER, testTools } from "../../server/testing/tools"
import { readTracks, TRACKS_PROBLEM } from "./tracks"

const [version] = STRATEGY_VERSIONS
if (!version) throw new Error("The catalog is empty.")

/** Ten trades a day at 70¢, `wins` of them won. */
const lines = (
  more: Partial<TrackLine>,
  { days = 6, wins = 8 } = {}
): TrackLine[] =>
  sampleDays(NOW, days, 10, 7_000, () => wins).map((live) => ({
    ...{ side: "paper", strategy: version.hash, series: "KXBTC15M" },
    ...{ runs: ["r1"], live, profit: null },
    test: { trades: 900, days: 60, net: 300, margin: 100 },
    ...more,
  }))

beforeEach(() => {
  vi.spyOn(console, "error").mockReturnValue(undefined)
})

it("names each strategy and what its contracts are, in the browser and for an agent", async () => {
  const tools = testTools()
  await saveTrack(tools.store, OWNER, [
    ...lines({}),
    ...lines({ side: "real", series: "KXEURUSD15M", strategy: "own" }),
  ])
  const { tracks, problem } = await readTracks(await tools.bot("paper"))
  expect(problem).toBeNull()
  expect(
    tracks?.map(({ title, side, facts }) => [title, side, facts.class.name])
  ).toEqual([
    [versionName(version), "paper", "Crypto"],
    ["A rule of your own", "real", "Currencies"],
  ])

  const read = async (input: { money?: "real" }) => {
    const answer = await invoke("strategies_record", input, {
      ...{ viewer: OWNER, tools, via: "mcp", conversation: null },
    })
    if (!answer.ok || answer.value.kind !== "done") throw new Error("No list.")
    return answer.value.value as { strategies: Record<string, unknown>[] }
  }
  expect((await read({})).strategies).toHaveLength(2)
  expect((await read({ money: "real" })).strategies).toEqual([
    expect.objectContaining({
      ...{ bot: "real", asset: "Euro", contracts: "15-minute up or down" },
      ...{ trades: 60, days: 6 },
      // 80 of 100 won at 70¢ with a cent of fees make 9¢ each, and the test had 3¢.
      centsAContractAfterFees: 9,
      test: expect.objectContaining({ centsAContractAfterFees: 3 }) as object,
      against: {
        result: "in_line",
        centsAContractMoreThanTheTest: 6,
        ...{ madeDollars: 5.4, promisedDollars: 1.8 },
      },
    }),
  ])
})

it("says so when the record cannot be read", async () => {
  const tools = await testTools().bot("paper")
  const openDb = () => Promise.reject(new Error("The database is asleep."))
  expect(await readTracks({ ...tools, openDb })).toEqual({
    ...{ tracks: null, problem: TRACKS_PROBLEM },
  })
})
