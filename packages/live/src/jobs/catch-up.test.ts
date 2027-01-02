/**
 * The jobs that read the past, together as they run on Vercel, each in a process of its
 * own: learning every minute, the datasets and the archive every quarter of an hour, and the
 * recorder's check once an hour. Kalshi refuses seven of eight requests all the time, and
 * every series still catches up.
 */
import { createRandom } from "@ktrader/core/math/random"
import type { DocumentStore } from "@ktrader/db"
import type { Viewer } from "@ktrader/db/viewer"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createBarsLoader, PAST_SERIES } from "../bars"
import { systemClock } from "../clock"
import { busyKalshi } from "../testing/busy-kalshi"
import type { Request } from "../testing/busy-kalshi"
import { fakePast } from "../testing/fake-past"
import { readTrust } from "../trust"
import {
  ARCHIVE_SERIES,
  readArchiveDay,
  readArchiveState,
  runArchive,
} from "./archive"
import { DATASETS, readHistoryState, runHistory } from "./history"
import { BULK_PACE, bulkRest } from "./kalshi"
import { learn } from "./learn"
import type { NightlySummary, PackSummary } from "./record/pack"
import { runPack } from "./record/pack"
import { sleep } from "./report"
import { withSavedBars } from "./saved-bars"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Until then every job was up to date. */
const BEHIND_SINCE = Date.UTC(2026, 10, 17)
const NOW = BEHIND_SINCE + DAY + 4 * HOUR
const viewer: Viewer = { userId: "owner", role: "owner" }
const system = systemClock

beforeEach(() => {
  vi.useFakeTimers({ now: BEHIND_SINCE + 4 * HOUR })
  // The client waits a random time before it asks again, and that decides who comes to the line
  // first. With the same numbers every run of this test is the same, request by request.
  const random = createRandom(1)
  vi.spyOn(Math, "random").mockImplementation(() => random.uniform())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Everything until `BEHIND_SINCE` is learned from and saved, without asking Kalshi. */
async function upToDate(): Promise<DocumentStore> {
  const store = blobLike()
  const { load } = fakePast({ since: BEHIND_SINCE - 6 * HOUR })
  await runHistory({
    store,
    load,
    clock: system,
    deadline: Date.now() + HOUR,
  })
  vi.setSystemTime(BEHIND_SINCE)
  const until = Date.now() + HOUR
  await learn({ store, load, viewer, clock: system, until })
  const through = Object.fromEntries(
    ARCHIVE_SERIES.map((series) => [series, BEHIND_SINCE])
  )
  const archive = { through, days: {}, cleanedTs: BEHIND_SINCE }
  await store.write("jobs/archive.json", JSON.stringify(archive))
  return store
}

const NOTHING_PACKED: PackSummary = {
  hasSecondCopy: true,
  packed: [],
  removedParts: 0,
  lateParts: 0,
  badParts: 0,
  waiting: [],
  problems: [],
}

/** The jobs on their schedule in `apps/web/jobs.json`. */
function schedule(store: DocumentStore): {
  everyMinute(): void
  /** For each run of the pack job that has asked for a turn, whether it got one. */
  checks: boolean[]
} {
  const checks: boolean[] = []
  /** A check that is due every hour, and reads for three minutes. */
  const nightly = async ({
    turn,
  }: {
    turn: () => Promise<(() => Promise<void>) | null>
  }): Promise<NightlySummary> => {
    const giveBack = await turn()
    checks.push(giveBack !== null)
    if (giveBack) await sleep(system, 3 * MINUTE)
    await giveBack?.()
    return { day: "", ran: true, line: null, posted: null, why: null }
  }
  const packing = {
    second: null,
    oneCopyWhy: null,
    packAfterMs: 0,
    pack: () => Promise.resolve(NOTHING_PACKED),
    nightly,
  }
  const load = () => withSavedBars(() => store, createBarsLoader(bulkRest()))
  const [learning, history, archive] = [load(), load(), bulkRest()]
  return {
    checks,
    everyMinute() {
      const now = Date.now()
      const minute = (now / MINUTE) % 15
      const tools = { store, clock: system, deadline: now + 800 * SECOND }
      const until = now + 280 * SECOND
      void learn({ store, load: learning, viewer, clock: system, until })
      if (minute === 7) void runHistory({ ...tools, load: history })
      if (minute === 13) void runArchive({ ...tools, rest: archive })
      if (now % HOUR === 10 * MINUTE) void runPack({ ...tools, ...packing })
    },
  }
}

/** The most tokens that were asked for within `ms`. */
function mostWithin(requests: readonly Request[], ms: number): number {
  let [most, sum, first] = [0, 0, 0]
  for (const { ts, tokens } of requests) {
    sum += tokens
    for (; ts - (requests[first]?.ts ?? ts) >= ms; first++)
      sum -= requests[first]?.tokens ?? 0
    most = Math.max(most, sum)
  }
  return most
}

it("catches up with every series although Kalshi refuses seven of eight requests, at no more than the pace of one", async () => {
  const store = await upToDate()
  vi.setSystemTime(NOW)
  const kalshi = busyKalshi({ isRefused: (before) => before % 8 !== 7 })
  vi.stubGlobal("fetch", kalshi.fetch)
  const jobs = schedule(store)

  const lastDay = BEHIND_SINCE + DAY
  const learnedOn = new Map<string, number>()
  const isDone = async (): Promise<boolean> => {
    for (const series of PAST_SERIES) {
      const through = (await readTrust(store, series))?.through ?? 0
      if (through >= NOW && !learnedOn.has(series))
        learnedOn.set(series, Date.now() - NOW)
    }
    const { through } = await readHistoryState(store)
    const archive = await readArchiveState(store)
    return (
      learnedOn.size === PAST_SERIES.length &&
      DATASETS.every(({ id }) => (through[id] ?? 0) >= lastDay) &&
      ARCHIVE_SERIES.every((name) => (archive.through[name] ?? 0) >= lastDay)
    )
  }
  while (!(await isDone())) {
    jobs.everyMinute()
    await vi.advanceTimersByTimeAsync(MINUTE)
    if (Date.now() - NOW > DAY) break
  }
  // Slower than that, and it would fall behind by more every day.
  expect(Date.now() - NOW).toBeLessThan(12 * HOUR)
  for (const series of ["KXBTCD", "KXETHD"])
    expect(
      (await readArchiveDay(store, series, "2026-11-17", Date.now(), "person"))
        ?.markets
    ).toHaveLength(48)
  // The recorder's check asks once an hour. Whoever is before it in line comes once before it, and
  // at the next hour it is the first and waits for longer than any piece of work takes.
  expect(jobs.checks.length).toBeGreaterThan(4)
  expect(jobs.checks.join(" ")).not.toContain("false false")
  // One of the three reads at a time. Each starts with what its own process has saved up.
  expect(mostWithin(kalshi.requests, MINUTE)).toBeLessThanOrEqual(
    3 * BULK_PACE.capacity + 60 * BULK_PACE.perSecond
  )
}, 300_000)
