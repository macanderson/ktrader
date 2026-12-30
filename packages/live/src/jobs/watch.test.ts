/**
 * The tests of `runWatch`, in these parts:
 *
 * 1. which days it takes: each saved day once, in order, and only when it is over
 * 2. a sign that has not begun, or that cannot be used: nothing of its series is read
 * 3. an alarm: in the report and in the document
 * 4. what is lost or broken: the document, a saved day, the store
 * 5. its time, and other runs: the deadline, a run that dies, the lease
 * 6. after `runHistory`: the job reads the days as the history job saves them
 * 7. `gapDaysLeft`: the rule for which saved days a sign has not taken yet
 *
 * The made-up days and the small sign are in `../testing/gap-days.ts`.
 */
import type { MarketBars } from "@ktrader/core"
import { gapSignRuleProblem } from "@ktrader/core/watch/gap-sign"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset, memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "../bars"
import {
  GAP_SIGNS,
  readGapSigns,
  startSavedGapSign,
  takeGapDay,
} from "../gap-signs"
import type { GapSignPlan } from "../gap-signs"
import { windowAt } from "../testing/fake-past"
import {
  BEGIN,
  DAY,
  dayOf,
  placeAt,
  planOf,
  saveDays,
  sayThrough,
  signAfter,
  steady,
} from "../testing/gap-days"
import { readHistoryState, runHistory } from "./history"
import { takeLease } from "./lease"
import { blobLike } from "./testing/market"
import { clockAt } from "./testing/scores"
import { gapDaysLeft, runWatch, SAVE_EVERY, WATCH_LEASE } from "./watch"

const SECOND = 1_000
const SIGNS_DOCUMENT = "watch/gap-signs.json"
const ETH = planOf("eth-15m")
const SOL = planOf("sol-15m", 0, { seed: 3 })

/** One run of the job with five minutes to go, at a moment long after the made-up days. */
const run = (
  store: DocumentStore,
  signs: readonly GapSignPlan[] = [ETH],
  clock = clockAt(BEGIN + 400 * DAY)
) => runWatch({ store, clock, deadline: clock.now() + 300 * SECOND, signs })

/** The store, and the names of everything that is read from it or listed in it. */
function listening(store: DocumentStore): {
  store: DocumentStore
  asked: string[]
} {
  const asked: string[] = []
  return {
    asked,
    store: {
      ...store,
      read(name) {
        asked.push(name)
        return store.read(name)
      },
      list(prefix, next) {
        asked.push(prefix)
        return store.list(prefix, next)
      },
    },
  }
}

const shardNames = async (
  store: DocumentStore,
  dataset: string
): Promise<string[]> =>
  ((await loadDataset(store, dataset))?.shards ?? []).map(
    ({ name }) => `datasets/shards/${dataset}/${name}`
  )

describe("runWatch: which days it takes", () => {
  it("takes every saved day that the history job is past, oldest first", async () => {
    const store = blobLike()
    const days = steady(12)
    await saveDays(store, "eth-15m", days)

    const report = await run(store)

    expect(report.job).toBe("watch")
    expect(report.did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": 12 },
      rang: [],
      problem: null,
    })
    expect(report.left).toBeNull()
    expect(report.failed).toBeUndefined()
    expect(await readGapSigns(store)).toEqual({
      signs: { "eth-15m": signAfter(ETH, days) },
    })
  })

  it("writes nothing but its own document and its lease", async () => {
    const inner = blobLike()
    await saveDays(inner, "eth-15m", steady(12))
    const own = [`jobs/leases/${WATCH_LEASE}.json`, SIGNS_DOCUMENT]
    /** Every document with its version, so that one that was written again would show. */
    const everything = async () => {
      const found: { name: string; etag: string }[] = []
      let next: string | null = null
      do {
        const page = await inner.list("", next)
        found.push(...page.documents)
        next = page.next
      } while (next !== null)
      return found
    }
    const before = await everything()
    const changed = new Set<string>()
    const store: DocumentStore = {
      ...inner,
      write: (name, body) => (changed.add(name), inner.write(name, body)),
      compareAndSwap: (name, body, expected) => (
        changed.add(name),
        inner.compareAndSwap(name, body, expected)
      ),
      remove: (names) => (
        names.forEach((name) => changed.add(name)),
        inner.remove(names)
      ),
    }

    expect((await run(store)).did.days).toEqual({ "eth-15m": 12 })

    expect([...changed].sort()).toEqual(own)
    const after = await everything()
    expect(after.filter(({ name }) => !own.includes(name))).toEqual(before)
    expect(after.map(({ name }) => name)).toEqual(expect.arrayContaining(own))
  })

  it("leaves the days that the history job has not passed", async () => {
    const store = blobLike()
    const days = steady(12)
    await saveDays(store, "eth-15m", days, { through: 5 })

    expect((await run(store)).did.days).toEqual({ "eth-15m": 5 })
    expect((await readGapSigns(store))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days.slice(0, 5))
    )

    // A day that is not over is not taken either.
    await store.write(
      "jobs/history.json",
      JSON.stringify({
        through: { "eth-15m": BEGIN + 7 * DAY + 5 * 3_600_000 },
        lockedFrom: {},
      })
    )
    expect((await run(store)).did.days).toEqual({ "eth-15m": 2 })
    expect((await readGapSigns(store))?.signs["eth-15m"]?.state.lastPlace).toBe(
      placeAt(6)
    )
  })

  it("comes to the same signs in one run over all days as in a run for each day", async () => {
    const days = steady(3 * SAVE_EVERY + 7)
    const atOnce = blobLike()
    await saveDays(atOnce, "eth-15m", days)
    await run(atOnce)

    const daily = blobLike()
    await saveDays(daily, "eth-15m", days, { through: 0 })
    for (let day = 1; day <= days.length; day++) {
      await sayThrough(daily, "eth-15m", day)
      const { did } = await run(daily)
      expect(did.days).toEqual({ "eth-15m": 1 })
    }

    expect(await readGapSigns(daily)).toEqual(await readGapSigns(atOnce))
    expect((await readGapSigns(daily))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days)
    )
  })

  it("takes no day twice: a second run reads no saved day", async () => {
    const plain = blobLike()
    await saveDays(plain, "eth-15m", steady(9))
    await run(plain)
    const before = await plain.read(SIGNS_DOCUMENT)

    const { store, asked } = listening(plain)
    const again = await run(store)

    expect(again.did).toEqual({
      state: "up_to_date",
      days: {},
      rang: [],
      problem: null,
    })
    expect(asked.filter((name) => name.startsWith("datasets/"))).toEqual([])
    expect((await plain.read(SIGNS_DOCUMENT))?.etag).toBe(before?.etag)
  })

  it("never takes a day again, also when the store gains a market for it later", async () => {
    const store = blobLike()
    const days = steady(6)
    await saveDays(store, "eth-15m", days)
    await run(store)

    // The fourth day is saved again with one more market, as a late result would do it.
    const later = days.map((markets, at) =>
      at === 3 ? [...markets, ...dayOf(3, 95).slice(1)] : markets
    )
    await saveDays(store, "eth-15m", [...later, dayOf(6, 72)])

    expect((await run(store)).did.days).toEqual({ "eth-15m": 1 })
    expect((await readGapSigns(store))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, [...days, dayOf(6, 72)])
    )
  })

  it("takes a day without a saved market as a day that measured nothing", async () => {
    const store = blobLike()
    const days: MarketBars[][] = [...steady(4), [], [], ...steady(3, 6)]
    await saveDays(store, "eth-15m", days)

    expect((await run(store)).did.days).toEqual({ "eth-15m": 9 })
    const sign = (await readGapSigns(store))?.signs["eth-15m"]
    expect(sign).toEqual(signAfter(ETH, days))
    expect(sign?.lines.map(({ markets }) => markets)).toEqual([
      2, 2, 2, 2, 0, 0, 2, 2, 2,
    ])
    expect(sign?.lines[4]).toMatchObject({ gaps: 0, outcome: "no_reading" })
  })

  it("begins with the first saved day of a series, wherever that is", async () => {
    const store = blobLike()
    const days = steady(5, 30)
    await saveDays(store, "eth-15m", days, { from: 30 })

    expect((await run(store)).did.days).toEqual({ "eth-15m": 5 })
    const sign = (await readGapSigns(store))?.signs["eth-15m"]
    expect(sign).toEqual(signAfter(ETH, days, 30))
    expect(sign?.lines[0]?.place).toBe(placeAt(30))
  })

  it("only fills the past with the days before the first day that scores", async () => {
    const store = blobLike()
    const late = planOf("eth-15m", 8)
    const days = steady(11)
    await saveDays(store, "eth-15m", days)

    await run(store, [late])

    const sign = (await readGapSigns(store))?.signs["eth-15m"]
    expect(sign).toEqual(signAfter(late, days))
    expect(sign?.lines.map(({ outcome }) => outcome)).toEqual([
      ...Array.from({ length: 8 }, () => "before_first"),
      "counted",
      "counted",
      "counted",
    ])
    // The newest three days before the first one filled the past.
    expect(sign?.state.sign.readings).toBe(6)
  })

  it("keeps the signs of several series in one document", async () => {
    const store = blobLike()
    const [first, second] = [steady(7), steady(5, 2)]
    await saveDays(store, "eth-15m", first)
    await saveDays(store, "sol-15m", second, { from: 2 })

    const { did } = await run(store, [ETH, SOL])

    expect(did.days).toEqual({ "eth-15m": 7, "sol-15m": 5 })
    expect(await readGapSigns(store)).toEqual({
      signs: {
        "eth-15m": signAfter(ETH, first),
        "sol-15m": signAfter(SOL, second, 2),
      },
    })
  })

  it("keeps the signs of the other series when it writes one down", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(5))
    await saveDays(store, "sol-15m", steady(5), { through: 0 })
    await run(store, [ETH, SOL])
    await sayThrough(store, "sol-15m", 5)

    await run(store, [ETH, SOL])

    expect(await readGapSigns(store)).toEqual({
      signs: {
        "eth-15m": signAfter(ETH, steady(5)),
        "sol-15m": signAfter(SOL, steady(5)),
      },
    })
  })

  it("leaves a series alone that has no saved day yet", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(4))
    // The history job said how far it is before it has published a day.
    await sayThrough(store, "sol-15m", 4)

    const { did } = await run(store, [SOL, ETH, planOf("xrp-15m")])

    expect(did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": 4 },
      rang: [],
      problem: null,
    })
  })

  it("does nothing before the history job has saved anything", async () => {
    const store = blobLike()

    const report = await run(store)

    expect(report.did).toEqual({
      state: "up_to_date",
      days: {},
      rang: [],
      problem: null,
    })
    expect(await store.read(SIGNS_DOCUMENT)).toBeNull()
  })
})

describe("runWatch: a sign that has not begun, or that cannot be used", () => {
  it("reads nothing of a series whose sign has not begun", async () => {
    const plain = blobLike()
    await saveDays(plain, "btc-15m", steady(9))
    await saveDays(plain, "eth-15m", steady(9))
    const { store, asked } = listening(plain)

    const { did } = await run(store, [planOf("btc-15m", null), ETH])

    expect(did).toMatchObject({ state: "up_to_date", days: { "eth-15m": 9 } })
    expect(asked.filter((name) => name.includes("btc"))).toEqual([])
    expect(asked.some((name) => name.includes("eth-15m"))).toBe(true)
    expect(Object.keys((await readGapSigns(plain))?.signs ?? {})).toEqual([
      "eth-15m",
    ])
  })

  it("reads nothing of Bitcoin's series as the signs are set", async () => {
    const plain = blobLike()
    await saveDays(plain, "btc-15m", steady(12))
    await saveDays(plain, "eth-15m", steady(12))
    const { store, asked } = listening(plain)

    const { did } = await runWatch({
      store,
      clock: clockAt(BEGIN + 400 * DAY),
      deadline: BEGIN + 400 * DAY + 300 * SECOND,
    })

    expect(GAP_SIGNS[0]?.dataset).toBe("btc-15m")
    expect(did).toMatchObject({ state: "up_to_date", days: { "eth-15m": 12 } })
    expect(asked.filter((name) => name.includes("btc"))).toEqual([])
    expect(Object.keys((await readGapSigns(plain))?.signs ?? {})).toEqual([
      "eth-15m",
    ])
  })

  it("reads nothing for a sign whose rule cannot be used, and says what is wrong with it", async () => {
    const plain = blobLike()
    await saveDays(plain, "eth-15m", steady(4))
    await saveDays(plain, "sol-15m", steady(4))
    const broken = planOf("eth-15m", 0, { fillDays: 2 })
    const problem = gapSignRuleProblem(broken.rule)
    expect(problem).not.toBeNull()
    const { store, asked } = listening(plain)

    const { did } = await run(store, [broken, SOL])

    expect(did).toEqual({
      state: "behind",
      days: { "sol-15m": 4 },
      rang: [],
      problem: `eth-15m: ${problem}`,
    })
    expect(asked.filter((name) => name.includes("eth-15m"))).toEqual([])
    expect(Object.keys((await readGapSigns(plain))?.signs ?? {})).toEqual([
      "sol-15m",
    ])
  })
})

describe("runWatch: an alarm", () => {
  it("says so when a sign rang, in the report and in the document", async () => {
    const store = blobLike()
    // A sign that rings as soon as it has any evidence, on days that spread less and less.
    const jumpy = planOf("eth-15m", 0, { runLength: 1.01, windowDays: 3 })
    const days = Array.from({ length: 30 }, (_, at) => dayOf(at, 95 - at))
    await saveDays(store, "eth-15m", days)

    const { did } = await run(store, [jumpy])

    const sign = (await readGapSigns(store))?.signs["eth-15m"]
    expect(sign).toEqual(signAfter(jumpy, days))
    expect(did.rang.length).toBeGreaterThan(3)
    expect(did.rang).toEqual(
      (sign?.alarms ?? []).map((place) => ({ dataset: "eth-15m", place }))
    )
    expect(did.rang.map(({ place }) => place)).toEqual(
      sign?.lines.filter(({ alarm }) => alarm).map(({ place }) => place)
    )
    // An alarm stops nothing: the days after it were taken too.
    expect(did).toMatchObject({ state: "up_to_date", days: { "eth-15m": 30 } })

    // A day is told once: the next run has nothing to say about it.
    expect((await run(store, [jumpy])).did.rang).toEqual([])
  })

  it("keeps every alarm in the document, also those of a run that died before it could report", async () => {
    const plain = blobLike()
    const jumpy = planOf("eth-15m", 0, { runLength: 1.01, windowDays: 3 })
    const days = Array.from({ length: SAVE_EVERY + 5 }, (_, at) =>
      dayOf(at, 95 - at)
    )
    await saveDays(plain, "eth-15m", days)
    let reads = 0
    let reached = (): void => undefined
    const isGone = new Promise<void>((resolve) => (reached = resolve))
    // The machine is gone while it reads the day after the first write.
    const dying: DocumentStore = {
      ...plain,
      read(name) {
        if (name.startsWith("datasets/shards/") && ++reads > SAVE_EVERY + 1) {
          reached()
          return new Promise(() => undefined)
        }
        return plain.read(name)
      },
    }
    const clock = {
      ...clockAt(BEGIN + 400 * DAY),
      after: () => () => undefined,
    }

    void run(dying, [jumpy], clock)
    await isGone
    const written = (await readGapSigns(plain))?.signs["eth-15m"]?.alarms ?? []
    expect(written.length).toBeGreaterThan(3)

    const later = clockAt(BEGIN + 400 * DAY + 331 * SECOND)
    const { did } = await run(plain, [jumpy], later)

    // The run that carried on names only its own days. So `rang` is no record of the
    // alarms, and whoever tells the owner of one reads the document.
    const named = did.rang.map(({ place }) => place)
    expect(named.filter((place) => written.includes(place))).toEqual([])
    expect((await readGapSigns(plain))?.signs["eth-15m"]?.alarms).toEqual(
      signAfter(jumpy, days).alarms
    )
    expect(signAfter(jumpy, days).alarms).toEqual([...written, ...named])
  })
})

describe("runWatch: what is lost or broken", () => {
  it("reads the saved days again when its document is lost, and comes to the same signs", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(2 * SAVE_EVERY + 3))
    await saveDays(store, "sol-15m", steady(9))
    await run(store, [ETH, SOL])
    const whole = await readGapSigns(store)
    expect(whole).not.toBeNull()

    await store.remove([SIGNS_DOCUMENT])
    const { did } = await run(store, [ETH, SOL])

    expect(did.days).toEqual({ "eth-15m": 2 * SAVE_EVERY + 3, "sol-15m": 9 })
    expect(await readGapSigns(store)).toEqual(whole)
  })

  it("reads the saved days again when its document is damaged", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(8))
    await run(store)
    const whole = await readGapSigns(store)

    for (const damaged of ["{", JSON.stringify({ signs: { "eth-15m": 7 } })]) {
      await store.write(SIGNS_DOCUMENT, damaged)
      expect(await readGapSigns(store)).toBeNull()
      const { did } = await run(store)
      expect(did).toMatchObject({ state: "up_to_date", days: { "eth-15m": 8 } })
      expect(await readGapSigns(store)).toEqual(whole)
    }
  })

  it("stops a series at a saved day that cannot be read, and never takes it as a day without markets", async () => {
    const store = blobLike()
    const days = steady(8)
    await saveDays(store, "eth-15m", days)
    await saveDays(store, "sol-15m", steady(5))
    const [, , , fourth] = await shardNames(store, "eth-15m")
    if (!fourth) throw new Error("the made-up days have no fourth shard")
    const body = (await store.read(fourth))?.body
    if (!body) throw new Error("the fourth shard is not in the store")

    // Damaged, then gone.
    for (const breakIt of [
      () => store.write(fourth, "not the markets"),
      () => store.remove([fourth]),
    ]) {
      await store.remove([SIGNS_DOCUMENT])
      await breakIt()
      const report = await run(store, [ETH, SOL])

      expect(report.did).toEqual({
        state: "behind",
        days: { "eth-15m": 3, "sol-15m": 5 },
        rang: [],
        problem:
          "eth-15m: A saved day of the data is missing or damaged. The next run reads it again.",
      })
      expect(report.left).toBe(
        "There are days or rounds left to read. The next run carries on."
      )
      // Every sign is what the job is there for: the other series was fed, and the
      // run has failed all the same.
      expect(report.failed).toBe(report.did.problem)
      expect((await readGapSigns(store))?.signs["eth-15m"]).toEqual(
        signAfter(ETH, days.slice(0, 3))
      )
    }

    // Once the day can be read again, the sign goes on as if nothing had happened.
    await store.write(fourth, body)
    expect((await run(store, [ETH, SOL])).did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": 5 },
      rang: [],
      problem: null,
    })
    expect((await readGapSigns(store))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days)
    )
  })

  it("says that it failed when no day could be read at all", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(4))
    await store.remove(await shardNames(store, "eth-15m"))

    const report = await run(store)

    expect(report.did.state).toBe("behind")
    expect(report.did.days).toEqual({})
    // One series that fails alone is named, also when nothing was read.
    expect(report.failed).toBe(
      "Nothing was added to the watch. eth-15m: A saved day of the data is missing or damaged. The next run reads it again."
    )
    expect(await readGapSigns(store)).toBeNull()
  })

  it("fails when the list of saved days is gone for a sign that has taken days, and goes on with a new list", async () => {
    const store = blobLike()
    const days = steady(6)
    await saveDays(store, "eth-15m", days, { through: 4 })
    await saveDays(store, "sol-15m", steady(4))
    expect((await run(store, [ETH, SOL])).did.days).toEqual({
      "eth-15m": 4,
      "sol-15m": 4,
    })
    const list = "datasets/manifests/eth-15m.json"
    const body = (await store.read(list))?.body
    if (!body) throw new Error("the made-up days have no list")
    await sayThrough(store, "eth-15m", 6)
    const waits =
      "eth-15m: The list of its saved days is missing or damaged, so its sign waits. The history job writes a new list with its next day."

    const withoutDays = JSON.stringify({
      ...(JSON.parse(new TextDecoder().decode(body)) as object),
      shards: [],
    })

    // Gone, then damaged, then without a day.
    for (const breakIt of [
      () => store.remove([list]),
      () => store.write(list, "{"),
      () => store.write(list, withoutDays),
    ]) {
      await breakIt()
      const report = await run(store, [ETH, SOL])

      expect(report.did).toEqual({
        state: "behind",
        days: {},
        rang: [],
        problem: waits,
      })
      expect(report.failed).toBe(`Nothing was added to the watch. ${waits}`)
    }
    expect((await readGapSigns(store))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days.slice(0, 4))
    )

    await store.write(list, body)
    expect((await run(store, [ETH, SOL])).did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": 2 },
      rang: [],
      problem: null,
    })
    expect((await readGapSigns(store))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days)
    )
  })

  it("waits without a word for the list of a series whose sign has taken no day", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(4))
    await store.remove(["datasets/manifests/eth-15m.json"])

    const report = await run(store)

    expect(report.did).toEqual({
      state: "up_to_date",
      days: {},
      rang: [],
      problem: null,
    })
    expect(report.failed).toBeUndefined()
  })

  it("says what went wrong when the store does not answer", async () => {
    const plain = blobLike()
    await saveDays(plain, "eth-15m", steady(4))
    const down: DocumentStore = {
      ...plain,
      read: () => Promise.reject(new Error("The file storage did not answer.")),
    }

    const report = await run(down)

    expect(report.did).toEqual({
      state: "behind",
      days: {},
      rang: [],
      problem: "The file storage did not answer.",
    })
    expect(report.failed).toBe(
      "Nothing was added to the watch. The file storage did not answer."
    )
  })

  it("counts no day that it could not write down, and reads it again in the next run", async () => {
    const plain = blobLike()
    const days = steady(5)
    await saveDays(plain, "eth-15m", days)
    await saveDays(plain, "sol-15m", days)
    const full: DocumentStore = {
      ...plain,
      compareAndSwap: (name, body, etag) =>
        name === SIGNS_DOCUMENT
          ? Promise.reject(new Error("The file storage is full."))
          : plain.compareAndSwap(name, body, etag),
    }

    const report = await run(full, [ETH, SOL])

    expect(report.did).toEqual({
      state: "behind",
      days: {},
      rang: [],
      problem: "The file storage is full.",
    })
    expect(report.failed).toBe(
      "Nothing was added to the watch. The file storage is full."
    )
    expect(await readGapSigns(plain)).toBeNull()

    expect((await run(plain, [ETH, SOL])).did.days).toEqual({
      "eth-15m": 5,
      "sol-15m": 5,
    })
    expect((await readGapSigns(plain))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days)
    )
  })

  it("does nothing without file storage, and says so", async () => {
    const store = memoryStore()
    await saveDays(store, "eth-15m", steady(4))

    const report = await run(store)

    expect(report.did).toEqual({
      state: "no_file_storage",
      days: {},
      rang: [],
      problem: null,
    })
    expect(report.missing).toEqual(["file_storage"])
    expect(report.left).toBe("The watch needs file storage. Nothing was read.")
    expect(await readGapSigns(store)).toBeNull()
  })
})

describe("runWatch: its time, and other runs", () => {
  it("stops in time, writes down how far it came, and carries on in the next run", async () => {
    const plain = blobLike()
    const days = steady(2 * SAVE_EVERY + 5)
    await saveDays(plain, "eth-15m", days)
    await saveDays(plain, "sol-15m", steady(6))
    const clock = clockAt(BEGIN + 400 * DAY)
    // Every saved day takes ten seconds to read.
    const slow: DocumentStore = {
      ...plain,
      read(name) {
        if (name.startsWith("datasets/shards/")) clock.pass(10 * SECOND)
        return plain.read(name)
      },
    }

    const first = await run(slow, [ETH, SOL], clock)

    // 300 seconds, less the 15 that a run keeps for its end: 29 days were read.
    expect(first.did).toEqual({
      state: "behind",
      days: { "eth-15m": 29 },
      rang: [],
      problem: null,
    })
    expect(first.left).toBe(
      "There are days or rounds left to read. The next run carries on."
    )
    expect(first.failed).toBeUndefined()
    expect((await readGapSigns(plain))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days.slice(0, 29))
    )

    const second = await run(plain, [ETH, SOL])

    expect(second.did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": days.length - 29, "sol-15m": 6 },
      rang: [],
      problem: null,
    })
    expect((await readGapSigns(plain))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days)
    )
  })

  it("stops when its caller says so, and keeps what it read", async () => {
    const plain = blobLike()
    const days = steady(8)
    await saveDays(plain, "eth-15m", days)
    const stop = new AbortController()
    let reads = 0
    const store: DocumentStore = {
      ...plain,
      read(name) {
        if (name.startsWith("datasets/shards/") && ++reads === 3) stop.abort()
        return plain.read(name)
      },
    }
    const clock = clockAt(BEGIN + 400 * DAY)

    const report = await runWatch({
      store,
      clock,
      deadline: clock.now() + 300 * SECOND,
      signs: [ETH],
      signal: stop.signal,
    })

    expect(report.did).toEqual({
      state: "behind",
      days: { "eth-15m": 3 },
      rang: [],
      problem: null,
    })
    expect(report.failed).toBeUndefined()
    expect((await readGapSigns(plain))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days.slice(0, 3))
    )
  })

  it("writes the signs down on the way, so a run that dies loses little", async () => {
    const plain = blobLike()
    const days = steady(2 * SAVE_EVERY + 5)
    await saveDays(plain, "eth-15m", days)
    let reads = 0
    let reached = (): void => undefined
    const isGone = new Promise<void>((resolve) => (reached = resolve))
    // The machine is gone while it reads the second day after the second write.
    const dying: DocumentStore = {
      ...plain,
      read(name) {
        if (
          name.startsWith("datasets/shards/") &&
          ++reads > 2 * SAVE_EVERY + 1
        ) {
          reached()
          return new Promise(() => undefined)
        }
        return plain.read(name)
      },
    }
    // The run never ends, so its clock starts no timer that would outlive the test.
    const clock = {
      ...clockAt(BEGIN + 400 * DAY),
      after: () => () => undefined,
    }

    void run(dying, [ETH], clock)
    await isGone

    expect((await readGapSigns(plain))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days.slice(0, 2 * SAVE_EVERY))
    )
    // The dead run holds the others up until its time is over, and no longer.
    expect((await run(plain)).did.state).toBe("busy")
    const later = clockAt(BEGIN + 400 * DAY + 331 * SECOND)
    // The next run takes the days after those, and none of them twice.
    expect((await run(plain, [ETH], later)).did.days).toEqual({ "eth-15m": 5 })
    expect((await readGapSigns(plain))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days)
    )
  })

  it("leaves a series to a run that is further along, and reports no day of it as its own", async () => {
    const plain = blobLike()
    const days = steady(10)
    await saveDays(plain, "eth-15m", days)
    const ahead = { signs: { "eth-15m": signAfter(ETH, days) } }
    let written = false
    // Another run writes the whole series down just before this one writes.
    const raced: DocumentStore = {
      ...plain,
      async compareAndSwap(name, body, etag) {
        if (name === SIGNS_DOCUMENT && !written) {
          written = true
          await plain.write(SIGNS_DOCUMENT, JSON.stringify(ahead))
        }
        return plain.compareAndSwap(name, body, etag)
      },
    }
    await sayThrough(plain, "eth-15m", 6)

    const { did } = await run(raced)

    expect(did).toEqual({
      state: "up_to_date",
      days: {},
      rang: [],
      problem: null,
    })
    expect(await readGapSigns(plain)).toEqual(ahead)
  })

  it("counts and names nothing that another run took while this one was on its way to the lease", async () => {
    const plain = blobLike()
    const jumpy = planOf("eth-15m", 0, { runLength: 1.01, windowDays: 3 })
    const days = Array.from({ length: 12 }, (_, at) => dayOf(at, 95 - at))
    await saveDays(plain, "eth-15m", days)
    let letGo = (): void => undefined
    const isHeld = new Promise<void>((resolve) => (letGo = resolve))
    let arrived = (): void => undefined
    const isAtList = new Promise<void>((resolve) => (arrived = resolve))
    // This run has read the signs and the history job's word, and is held at the list of days.
    const slow: DocumentStore = {
      ...plain,
      async read(name) {
        if (name.startsWith("datasets/manifests/")) {
          arrived()
          await isHeld
        }
        return plain.read(name)
      },
    }
    const clock = clockAt(BEGIN + 400 * DAY)

    const early = run(slow, [jumpy], clock)
    await isAtList
    const other = await run(plain, [jumpy], clock)
    const after = await readGapSigns(plain)
    letGo()
    const { did } = await early

    expect(other.did.days).toEqual({ "eth-15m": 12 })
    expect(other.did.rang.length).toBeGreaterThan(3)
    expect(did).toEqual({
      state: "up_to_date",
      days: {},
      rang: [],
      problem: null,
    })
    expect(await readGapSigns(plain)).toEqual(after)
  })

  it("counts its days once when the answer to its write was lost", async () => {
    const plain = blobLike()
    const days = steady(5)
    await saveDays(plain, "eth-15m", days)
    let lost = 0
    // The store takes the write, and the answer never arrives.
    const deaf: DocumentStore = {
      ...plain,
      async compareAndSwap(name, body, etag) {
        const answer = await plain.compareAndSwap(name, body, etag)
        if (name !== SIGNS_DOCUMENT || lost > 0) return answer
        lost += 1
        return null
      },
    }

    const { did } = await run(deaf)

    expect(lost).toBe(1)
    expect(did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": 5 },
      rang: [],
      problem: null,
    })
    expect((await readGapSigns(plain))?.signs["eth-15m"]).toEqual(
      signAfter(ETH, days)
    )
  })

  it("leaves the work to a run that is under way", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(4))
    const clock = clockAt(BEGIN + 400 * DAY)
    const other = await takeLease(
      store,
      WATCH_LEASE,
      clock.now(),
      clock.now() + 300 * SECOND
    )
    expect(other).not.toBeNull()

    const report = await run(store, [ETH], clock)

    expect(report.did).toEqual({
      state: "busy",
      days: {},
      rang: [],
      problem: null,
    })
    expect(report.left).toBe("Another run is feeding the watch right now.")
    expect(await readGapSigns(store)).toBeNull()

    await other?.release()
    expect((await run(store, [ETH], clock)).did.days).toEqual({ "eth-15m": 4 })
  })

  it("gives the lease back, so the next run can start at once", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(4), { through: 2 })
    const clock = clockAt(BEGIN + 400 * DAY)

    await run(store, [ETH], clock)
    await sayThrough(store, "eth-15m", 4)

    expect((await run(store, [ETH], clock)).did.days).toEqual({ "eth-15m": 2 })
  })

  it("takes no lease when there is nothing to read", async () => {
    const store = blobLike()
    await saveDays(store, "eth-15m", steady(4))
    await run(store)
    const { store: heard, asked } = listening(store)

    await run(heard)

    expect(asked.filter((name) => name.startsWith("jobs/leases/"))).toEqual([])
  })
})

describe("runWatch after runHistory", () => {
  it("reads the days as the history job saves them: each market on the UTC day it opened", async () => {
    const WINDOW = 15 * 60_000
    const NOON = Date.UTC(2026, 10, 20, 12)
    // Our odds differ from window to window, so every day measures something of its own.
    const made = (closeTs: number): MarketBars =>
      windowAt(closeTs, 0.5 + ((closeTs / WINDOW) % 7) * 0.05)
    const load: BarsLoader = ({ from, to }) => {
      const bars: MarketBars[] = []
      const first = Math.ceil(from / WINDOW) * WINDOW
      for (let closeTs = first; closeTs <= to; closeTs += WINDOW)
        bars.push(made(closeTs))
      return Promise.resolve(bars)
    }
    const store = blobLike()
    const clock = clockAt(NOON)
    const history = await runHistory({
      store,
      load,
      clock,
      deadline: clock.now() + 800 * SECOND,
    })
    expect(history.did.state).toBe("up_to_date")
    const { through } = await readHistoryState(store)
    const manifest = await loadDataset(store, "eth-15m")
    const [firstDay, lastDay] = [
      (manifest?.info.from ?? NaN) / DAY,
      (through["eth-15m"] ?? NaN) / DAY - 1,
    ]
    expect(lastDay - firstDay).toBeGreaterThan(30)
    const base = planOf("eth-15m")
    const plan: GapSignPlan = {
      ...base,
      rule: { ...base.rule, firstPlace: firstDay + 5 },
    }

    const { did } = await run(store, [plan], clock)

    // The same markets, put together without the store: the 96 windows that open on a day.
    let expected = startSavedGapSign()
    for (let place = firstDay; place <= lastDay; place++) {
      const markets = Array.from({ length: 96 }, (_, at) =>
        made(place * DAY + (at + 1) * WINDOW)
      )
      const next = takeGapDay(plan, expected, place, markets)
      if (!next) throw new Error(`The sign refused the day ${place}.`)
      expected = next
    }
    expect(did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": lastDay - firstDay + 1 },
      rang: [],
      problem: null,
    })
    const sign = (await readGapSigns(store))?.signs["eth-15m"]
    expect(sign).toEqual(expected)
    expect(sign?.lines.every(({ markets }) => markets === 96)).toBe(true)
    expect(
      sign?.lines.filter(({ outcome }) => outcome === "counted").length
    ).toBeGreaterThan(20)
  })
})

describe("gapDaysLeft", () => {
  /** The history job has saved every made-up day before `day`. */
  const reached = (day: number): number => BEGIN + day * DAY
  /** A shard as the history job saves it for the made-up day `day`: its last market closes at the midnight that ends it. */
  const shardOf = (day: number) => ({ to: BEGIN + (day + 1) * DAY })

  it("is every day after the sign's last one that the history job has saved", () => {
    expect(gapDaysLeft(placeAt(2), reached(6), [])).toEqual({
      from: placeAt(3),
      to: placeAt(5),
    })
    expect(gapDaysLeft(placeAt(4), reached(6), [])).toEqual({
      from: placeAt(5),
      to: placeAt(5),
    })
  })

  it("is nothing for a sign that has taken the last saved day, or a later one", () => {
    expect(gapDaysLeft(placeAt(5), reached(6), [])).toBeNull()
    expect(gapDaysLeft(placeAt(9), reached(6), [])).toBeNull()
  })

  it("leaves out the day that is not over, however far into it the history job is", () => {
    const left = { from: placeAt(3), to: placeAt(4) }
    expect(gapDaysLeft(placeAt(2), reached(5), [])).toEqual(left)
    expect(gapDaysLeft(placeAt(2), reached(5) + 1, [])).toEqual(left)
    expect(gapDaysLeft(placeAt(2), reached(6) - 1, [])).toEqual(left)
  })

  it("begins a sign that has taken no day with the first saved one, whatever the order of the shards", () => {
    const shards = [shardOf(4), shardOf(2), shardOf(3)]
    expect(gapDaysLeft(null, reached(6), shards)).toEqual({
      from: placeAt(2),
      to: placeAt(5),
    })
    // A shard whose last market closed a minute into the day holds that day.
    expect(
      gapDaysLeft(null, reached(6), [{ to: BEGIN + 3 * DAY + 60_000 }])
    ).toEqual({ from: placeAt(3), to: placeAt(5) })
  })

  it("is nothing for a sign that has taken no day while no day is saved, or none that is over", () => {
    expect(gapDaysLeft(null, reached(6), [])).toBeNull()
    expect(gapDaysLeft(null, reached(2), [shardOf(2)])).toBeNull()
  })
})
