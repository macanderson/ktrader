import { DAYS_BEHIND_A_NIGHT, learnNights } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import { createRandom } from "@ktrader/core/testing/random"
import type { DocumentStore } from "@ktrader/db"
import { memoryStore, publishDataset, saveShard } from "@ktrader/db"
import { COINS } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { rememberEarlierDays } from "../earlier-days"
import { listIndexDays, readIndexDays, saveIndexDay } from "../index-days"
import type { IndexDay } from "../index-days"
import { addNights, readNights, readNightsState } from "../nights"
import { windowAt } from "../testing/fake-past"
import { KALSHI_LEASE, takeLease } from "./lease"
import { NIGHTLY_COINS, runNights } from "./nights"
import type { NightsRequest } from "./nights"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Wednesday, two minutes after midnight. */
const NIGHT = Date.UTC(2027, 2, 10)
const NOW = NIGHT + 2 * MINUTE

const coinsOf = (...ids: string[]): Coin[] =>
  ids.map((id) => {
    const coin = COINS.find((one) => one.id === id)
    if (!coin) throw new Error(`no such coin: ${id}`)
    return coin
  })
const [ETHER, SOLANA] = [coinsOf("ETH"), coinsOf("SOL")]

function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return {
    ...systemClock,
    now: () => now,
    pass(ms) {
      now += ms
    },
  }
}

type OpenIndex = NightsRequest["openIndex"]

/** A made-up day: livelier in the afternoon, and another one for every coin and day. */
function dayOf({ id }: Pick<Coin, "id">, to: number, size = 1): IndexDay {
  const random = createRandom(to / DAY + id.charCodeAt(0) * 1_000)
  const moved = Array.from({ length: 1_440 }, (_, minute) => {
    const lively = minute > 780 && minute < 1_200 ? 2 : 1
    return size * 1e-8 * lively * (0.2 + random.uniform() * 2)
  })
  return { to, moved, closes: moved.map(() => 3_000) }
}

/** Kalshi's index of every coin, a day at a time. Every day takes five seconds. */
function index(
  clock: ReturnType<typeof clockAt>,
  answer: (coin: Coin, to: number, isPatient: boolean) => IndexDay | null = (
    coin,
    to
  ) => dayOf(coin, to)
) {
  const asked: { coin: string; to: number }[] = []
  const openIndex: OpenIndex = (coin) => async (to, _now, isPatient) => {
    await Promise.resolve()
    asked.push({ coin: coin.id, to })
    clock.pass(5 * SECOND)
    return answer(coin, to, isPatient)
  }
  return { openIndex, asked }
}

const run = (
  store: DocumentStore,
  clock: Clock,
  openIndex: OpenIndex,
  coins: readonly Coin[] = ETHER,
  seconds = 800
) =>
  runNights({
    store,
    clock,
    openIndex,
    coins,
    deadline: clock.now() + seconds * SECOND,
  })

/** The days of the index that the nights from `first` to `last` rest on. */
async function saveDays(
  store: DocumentStore,
  coin: Coin,
  first: number,
  last: number
): Promise<void> {
  for (let to = first - (DAYS_BEHIND_A_NIGHT - 1) * DAY; to <= last; to += DAY)
    await saveIndexDay(store, coin.id, dayOf(coin, to))
}

/** What `learnNights` says about the days in the store. */
async function nightsFrom(
  store: DocumentStore,
  coin: Coin,
  first: number,
  last: number
) {
  const model = modelOf(coin.id)
  const from = first - DAYS_BEHIND_A_NIGHT * DAY
  const days = await readIndexDays(store, coin.id, from, last)
  if (!model || !days) throw new Error("the test needs all days")
  const moved = days.flatMap((day) => day.moved)
  return learnNights(model, { from: from + MINUTE, moved }, first, last)
}

/** A store in which `coins` had their first night yesterday. */
async function lastNight(coins: readonly Coin[]): Promise<DocumentStore> {
  const store = blobLike()
  const yesterday = NIGHT - DAY
  for (const coin of coins) {
    await saveDays(store, coin, yesterday, yesterday)
    const nights = await nightsFrom(store, coin, yesterday, yesterday)
    await addNights(store, coin.id, nights)
  }
  const clock = clockAt(NOW - DAY)
  const { asked, openIndex } = index(clock)
  await run(store, clock, openIndex, coins)
  expect(asked).toEqual([])
  return store
}

afterEach(() => void vi.useRealTimers())

describe("runNights", () => {
  it("learns a night from the day that has just ended", async () => {
    const [ether] = ETHER
    if (!ether) return
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW)
    const { openIndex, asked } = index(clock)
    const report = await run(store, clock, openIndex)

    expect(asked).toEqual([{ coin: "ETH", to: NIGHT }])
    expect(report).toMatchObject({
      job: "nights",
      left: null,
      did: {
        state: "up_to_date",
        days: { ETH: 1 },
        nights: { ETH: 1 },
        problem: null,
      },
    })
    expect(report.failed).toBeUndefined()
    const saved = await readNights(store, "ETH")
    expect(saved?.through).toBe(NIGHT)
    expect(saved?.nights.map(({ ts }) => ts)).toEqual([NIGHT - DAY, NIGHT])
    expect(saved?.nights.at(-1)).toEqual(
      (await nightsFrom(store, ether, NIGHT, NIGHT))[0]
    )
    const state = await readNightsState(store)
    expect(state.nights).toEqual({ ETH: NIGHT })
    // Minutes after midnight, and until then the night before had held.
    const came = state.came?.ETH?.at(-1)
    expect(came?.heldUntil).toBe(NIGHT)
    expect(came?.ts).toBeGreaterThanOrEqual(NOW)
  })

  it("does nothing until the next midnight", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW)
    await run(store, clock, index(clock).openIndex)
    clock.pass(23 * HOUR)
    const { openIndex, asked } = index(clock)
    const reads = vi.spyOn(store, "read")
    const report = await run(store, clock, openIndex)
    expect(report.did).toMatchObject({ state: "up_to_date", nights: {} })
    expect(asked).toEqual([])
    // One look at how far it is, and at how far the datasets are.
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it("goes back as far as the coin's datasets for a coin that is new, and goes on where it stopped", async () => {
    const store = blobLike()
    // The dataset began further back than learning does.
    const begins = NIGHT - 50 * DAY
    const shard = await saveShard(store, "eth-15m", [
      windowAt(begins + 15 * MINUTE),
    ])
    await publishDataset(
      store,
      {
        id: "eth-15m",
        title: "Ethereum, 15 minutes",
        kind: "updown",
        stepMs: MINUTE,
        lockedFrom: NIGHT,
        source: "made up",
      },
      [shard]
    )
    const clock = clockAt(NOW)
    const { openIndex, asked } = index(clock)
    const first = await run(store, clock, openIndex)
    // A turn is less than seven minutes, five seconds a day.
    expect(first.did.state).toBe("behind")
    expect(first.did.days.ETH).toBeGreaterThan(60)
    expect(first.did.days.ETH).toBeLessThan(85)
    expect(first.did.nights).toEqual({})
    expect(first.left).toContain("The next run carries on.")
    // The newest day comes first, and then day by day back.
    expect(asked.slice(0, 3).map(({ to }) => to)).toEqual([
      NIGHT,
      NIGHT - DAY,
      NIGHT - 2 * DAY,
    ])
    expect(await readNights(store, "ETH")).toBeNull()

    clock.pass(15 * MINUTE)
    const second = await run(store, clock, openIndex)
    expect(second.did.state).toBe("up_to_date")
    // One night before the first day, for the window that opens at its midnight.
    const nights = (await readNights(store, "ETH"))?.nights ?? []
    expect(nights[0]?.ts).toBe(begins - DAY)
    expect(nights).toHaveLength(52)
    // No day was asked for twice.
    expect(new Set(asked.map(({ to }) => to)).size).toBe(asked.length)
    expect(asked).toHaveLength(51 + DAYS_BEHIND_A_NIGHT)
  }, 30_000)

  it("gives every coin its night before it goes back for one that is new", async () => {
    const store = await lastNight(SOLANA)
    const clock = clockAt(NOW)
    const { openIndex, asked } = index(clock)
    const report = await run(store, clock, openIndex, [...ETHER, ...SOLANA])
    expect(asked.slice(0, 3)).toEqual([
      { coin: "ETH", to: NIGHT },
      { coin: "SOL", to: NIGHT },
      { coin: "ETH", to: NIGHT - DAY },
    ])
    expect(report.did).toMatchObject({ state: "behind", nights: { SOL: 1 } })
    expect((await readNights(store, "SOL"))?.through).toBe(NIGHT)
  })

  it("leaves the document as it is when a source fails, and tries again", async () => {
    const store = await lastNight([...ETHER, ...SOLANA])
    const clock = clockAt(NOW)
    const failing = index(clock, (coin, to) => {
      if (coin.id === "ETH")
        throw new Error("Kalshi's chart of the Ethereum index did not load.")
      return dayOf(coin, to)
    })
    const coins = [...ETHER, ...SOLANA]
    const report = await run(store, clock, failing.openIndex, coins)
    expect(report.did).toMatchObject({
      state: "behind",
      nights: { SOL: 1 },
      problem: "Ethereum: Kalshi's chart of the Ethereum index did not load.",
    })
    // One coin went well, so the run did part of its work.
    expect(report.failed).toBeUndefined()
    expect((await readNights(store, "ETH"))?.through).toBe(NIGHT - DAY)
    expect((await readNights(store, "SOL"))?.through).toBe(NIGHT)

    clock.pass(15 * MINUTE)
    const again = await run(store, clock, index(clock).openIndex, coins)
    expect(again.did).toMatchObject({
      state: "up_to_date",
      nights: { ETH: 1 },
      problem: null,
    })
    expect((await readNights(store, "ETH"))?.through).toBe(NIGHT)
  })

  it("goes on without a source that has failed for a day", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW)
    const patience: boolean[] = []
    const { openIndex } = index(clock, (coin, to, isPatient) => {
      if (to !== NIGHT) return dayOf(coin, to)
      patience.push(isPatient)
      if (isPatient) throw new Error("Kalshi's chart did not load.")
      return dayOf(coin, to)
    })
    await run(store, clock, openIndex)
    clock.pass(12 * HOUR)
    await run(store, clock, openIndex)
    expect((await readNights(store, "ETH"))?.through).toBe(NIGHT - DAY)
    clock.pass(12 * HOUR)
    // By now the next day is over too. It comes first, and then the one that is stuck.
    const report = await run(store, clock, openIndex)
    expect(patience).toEqual([true, true, false])
    expect(report.did).toMatchObject({ days: { ETH: 2 }, nights: { ETH: 2 } })
    expect((await readNights(store, "ETH"))?.through).toBe(NIGHT + DAY)
  })

  it("leaves no newer day without a source for one short failure, while an earlier day is stuck", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NIGHT + 5 * MINUTE)
    const { openIndex } = index(clock, (coin, to, isPatient) => {
      const isDown = to === NIGHT || clock.now() < NIGHT + DAY + 10 * MINUTE
      if (isDown && isPatient) throw new Error("The chart did not load.")
      // What was read without the source that is down.
      const day = dayOf(coin, to)
      return isDown ? { ...day, closes: day.closes.map(() => null) } : day
    })
    await run(store, clock, openIndex)
    for (const minutes of [5, 20]) {
      clock.pass(NIGHT + DAY + minutes * MINUTE - clock.now())
      await run(store, clock, openIndex)
    }
    const days = await readIndexDays(store, "ETH", NIGHT - DAY, NIGHT + DAY)
    expect(days?.map(({ closes }) => closes[0])).toEqual([null, 3_000])
    expect((await readNights(store, "ETH"))?.through).toBe(NIGHT + DAY)
  })

  it("goes on without a source that stays down, with every night after the first day", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW)
    const { openIndex } = index(clock, (coin, to, isPatient) => {
      if (isPatient) throw new Error("Kalshi's chart did not load.")
      return dayOf(coin, to)
    })
    const lateBy: number[] = []
    // Four runs a day, each at the same time of the day.
    for (let hours = 0; hours < 5 * 24; hours += 6) {
      const at = NOW + hours * HOUR
      clock.pass(at - clock.now())
      await run(store, clock, openIndex)
      const through = (await readNights(store, "ETH"))?.through ?? 0
      lateBy.push(Math.floor((at - through) / DAY))
    }
    expect(Math.max(...lateBy)).toBeLessThanOrEqual(2)
    expect((await readNights(store, "ETH"))?.through).toBeGreaterThanOrEqual(
      NIGHT + 3 * DAY
    )
  })

  it("fails when no coin got its night", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW)
    const { openIndex } = index(clock, () => {
      throw new Error("Kalshi's chart of the Ethereum index did not load.")
    })
    const report = await run(store, clock, openIndex)
    expect(report.failed).toBe(
      "No night was learned. Kalshi's chart of the Ethereum index did not load."
    )
  })

  it("makes up for the nights that it missed", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW + 3 * DAY)
    const report = await run(store, clock, index(clock).openIndex)
    expect(report.did).toMatchObject({ days: { ETH: 4 }, nights: { ETH: 4 } })
    const saved = await readNights(store, "ETH")
    expect(saved?.nights.map(({ ts }) => ts)).toEqual(
      [-1, 0, 1, 2, 3].map((days) => NIGHT + days * DAY)
    )
  })

  it("waits when the end of the day is still on its way", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW)
    const report = await run(store, clock, index(clock, () => null).openIndex)
    expect(report.did).toMatchObject({ state: "waiting", problem: null })
    expect(report.failed).toBeUndefined()
    expect(report.left).toContain("The next run asks again.")
    expect((await readNights(store, "ETH"))?.through).toBe(NIGHT - DAY)
  })

  it("reads a damaged day again", async () => {
    const store = await lastNight(ETHER)
    const damaged = NIGHT - 10 * DAY
    const day = new Date(damaged - DAY).toISOString().slice(0, 10)
    await store.write(`index/ETH/${day}.json`, "{")
    const clock = clockAt(NOW)
    const first = await run(store, clock, index(clock).openIndex)
    expect(first.did.state).toBe("behind")
    const { openIndex, asked } = index(clock)
    clock.pass(15 * MINUTE)
    const report = await run(store, clock, openIndex)
    expect(asked).toEqual([{ coin: "ETH", to: damaged }])
    expect(report.did).toMatchObject({
      state: "up_to_date",
      nights: { ETH: 1 },
    })
  })

  it("keeps eighty days of the index", async () => {
    const store = await lastNight(ETHER)
    const clock = clockAt(NOW)
    for (let night = 0; night < 5; night++) {
      await run(store, clock, index(clock).openIndex)
      clock.pass(DAY)
    }
    const days = await listIndexDays(store, "ETH")
    expect(days).toHaveLength(80)
    expect(days.at(-1)).toBe(NIGHT + 4 * DAY)
  })

  it("keeps the older days that the next earlier day rests on", async () => {
    const [ether] = ETHER
    if (!ether) return
    const store = await lastNight(ETHER)
    // The next one begins here. Its own night needs days up to then, and that of its first window one more behind.
    const begins = NIGHT - 100 * DAY
    const oldest = begins - DAYS_BEHIND_A_NIGHT * DAY
    for (let to = oldest - 2 * DAY; to <= begins + 2 * DAY; to += DAY)
      await saveIndexDay(store, ether.id, dayOf(ether, to))
    const reached = { from: begins + DAY, empty: 0, failures: 0 }
    await rememberEarlierDays(store, "KXETH15M", reached)
    const clock = clockAt(NOW)
    const oldDays = async (): Promise<number[]> => {
      await run(store, clock, index(clock).openIndex)
      const days = await listIndexDays(store, ether.id)
      return days.filter((to) => to < NIGHT - 79 * DAY)
    }
    const kept = await oldDays()
    expect([kept[0], kept.at(-1)]).toEqual([oldest, begins])
    expect(kept).toHaveLength(DAYS_BEHIND_A_NIGHT + 1)

    // From the first day of the series there is nowhere to go on to.
    await rememberEarlierDays(store, "KXETH15M", { ...reached, empty: 7 })
    clock.pass(DAY)
    expect(await oldDays()).toEqual([])
  })

  it("leaves Kalshi to the job that is reading there", async () => {
    vi.useFakeTimers({ now: NOW })
    const store = await lastNight(ETHER)
    vi.setSystemTime(NOW)
    const until = NOW + 20 * MINUTE
    const lease = await takeLease(store, KALSHI_LEASE, NOW, until)
    expect(lease).not.toBeNull()
    const asked: number[] = []
    const job = runNights({
      store,
      clock: systemClock,
      coins: ETHER,
      openIndex: () => (to) => {
        asked.push(to)
        return Promise.resolve(null)
      },
      deadline: NOW + 800 * SECOND,
    })
    const [report] = await Promise.all([
      job,
      vi.advanceTimersByTimeAsync(6 * MINUTE),
    ])
    expect(report.did.state).toBe("busy")
    expect(asked).toEqual([])
  })

  it("waits for as long as it was told in place of the web app, and in a line of its own", async () => {
    vi.useFakeTimers({ now: NOW })
    const store = await lastNight(ETHER)
    vi.setSystemTime(NOW)
    const held = await takeLease(store, KALSHI_LEASE, NOW, NOW + HOUR)
    const asked: number[] = []
    const run = () =>
      runNights({
        store,
        clock: systemClock,
        openIndex: (coin) => (to) => {
          asked.push(to)
          return Promise.resolve(dayOf(coin, to))
        },
        coins: ETHER,
        deadline: Date.now() + 800 * SECOND,
        isStandIn: true,
        waitUntil: Date.now() + 2 * MINUTE,
      })
    const first = run()
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect((await first).did.state).toBe("busy")
    expect(asked).toEqual([])

    // Nobody without a place gets there before it. The nights job, which waits as well, came later.
    const second = run()
    await vi.advanceTimersByTimeAsync(SECOND)
    await held?.release()
    expect(
      await takeLease(store, KALSHI_LEASE, Date.now(), Date.now() + MINUTE)
    ).toBeNull()
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    expect((await second).did).toMatchObject({
      state: "up_to_date",
      nights: { ETH: 1 },
    })
  })

  it("says that it needs file storage", async () => {
    const clock = clockAt(NOW)
    const report = await run(memoryStore(), clock, index(clock).openIndex)
    expect(report.did.state).toBe("no_file_storage")
    expect(report.missing).toEqual(["file_storage"])
  })

  it("learns for every coin that has numbers", () => {
    const ids = NIGHTLY_COINS.map(({ id }) => id)
    expect(ids[0]).toBe("BTC")
    expect(ids).toEqual(
      COINS.filter(({ id }) => modelOf(id) !== null).map(({ id }) => id)
    )
  })
})
