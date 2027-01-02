/** Who makes, keeps and brings the memory of a package's model, with made-up packages, clock and past. */
import { gunzipSync, gzipSync } from "node:zlib"

import { createRegistry } from "@ktrader/contracts/registry"
import { contracts } from "@ktrader/contracts/sample"
import type {
  ContractType,
  SignalModel,
} from "@ktrader/core/platform/contract-type"
import type { MadeMemory, MemoryMaker } from "@ktrader/core/platform/memory"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { beforeEach, describe, expect, it } from "vitest"

import { keepMemories, memoryDocument, TRY_AGAIN_MS } from "./package-keeper"
import type { BringsMemory, MemoryNews } from "./package-memory"
import { packageModels } from "./package-models"
import type { PackageAsk, PackageSays } from "./package-odds"
import type { IndexEvent } from "./package-readings"
import { market, OPEN } from "./testing/bench"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A whole hour, so that the first memory is made at a round time. */
const START = Math.ceil(OPEN / HOUR) * HOUR
const [sample] = contracts.contractTypes
const PAIR = "EURUSD"

/** What an underlying costs at the end of a second. */
const priceAt = (ts: number): number => (ts / SECOND) % 1_009
const readingsAfter = (from: number, to: number): IndexEvent[] => {
  const all: IndexEvent[] = []
  for (let ts = from + SECOND; ts <= to; ts += SECOND)
    all.push({
      ...{ type: "index", coin: PAIR },
      tick: { ts, value: priceAt(ts), source: "official" },
    })
  return all
}

/**
 * A model whose odds say all that it knows: the sum of every price since the start, of its
 * memory and of what it has heard since that was made.
 */
function summing(): SignalModel {
  let memory: { sum: number; ts: number } | null = null
  const heard: { ts: number; value: number }[] = []
  const sum = (): number | null =>
    memory &&
    heard
      .filter(({ ts }) => ts > memory!.ts)
      .reduce((all, { value }) => all + value, memory.sum)
  return {
    remember: (newer) => (memory = newer as typeof memory),
    push(event) {
      if (event.type === "index") heard.push(event.tick)
    },
    update: () => undefined,
    read: () =>
      ({
        board: {
          contracts: [
            {
              spec: market(),
              score: { model: memory && ((sum() ?? 0) % 1_000) / 1_000 },
              why: memory ? undefined : "it waits for its memory",
            },
          ],
        },
      }) as never,
  }
}

/** Makes a new one every hour, from the last one and the prices since. */
const hourly: MemoryMaker = {
  make(before, _past, now) {
    const last = before?.memory as { sum: number; ts: number } | undefined
    const ts = Math.floor(now / HOUR) * HOUR
    let { sum } = last ?? { sum: 0 }
    for (const { tick } of readingsAfter(last?.ts ?? START - HOUR, ts))
      sum += tick.value
    return Promise.resolve({
      ...{ memory: { sum, ts }, kept: { times: 1 } },
      ...{ sinceTs: ts, nextTs: ts + HOUR, problem: null },
    })
  },
}

const typeWith = (changes: Partial<ContractType> = {}): ContractType => ({
  ...sample!,
  readTicker: () => ({
    ...{ ticker: "", eventTicker: "", closeTs: 0, kind: "updown" as const },
  }),
  createModel: summing,
  ...{ underlyings: [PAIR], memory: hourly },
  ...changes,
})

let store: DocumentStore
let clock: StepClock
beforeEach(() => {
  store = memoryStore()
  clock = new StepClock(START)
})
const settle = async () => {
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve))
}

/** The thread that keeps memories, as it is after a start. */
function keeper(
  type: ContractType,
  isDown = () => false,
  send = (): void => undefined
) {
  const sent: BringsMemory[] = []
  const lines: string[] = []
  const asked: number[] = []
  const about = { contractTypeId: type.id, modelVersion: type.modelVersion }
  const { hear, stop } = keepMemories({
    registry: { contractType: (id) => (id === type.id ? type : null) },
    wire: {
      post(news) {
        send()
        if (news.kind === "memory") sent.push(news)
      },
      onNews: () => undefined,
    },
    store,
    source: {
      minutes: () => Promise.resolve([]),
      contracts: () => Promise.resolve([]),
      readings: (_id, from) => {
        asked.push(from)
        if (isDown()) return Promise.reject(new Error("Kalshi is down"))
        return Promise.resolve(readingsAfter(from, clock.now()))
      },
    },
    clock: { now: clock.now, ...clock.timers },
    log: (_level, message) => lines.push(message),
  })
  return {
    ...{ sent, lines, asked, hear, stop, about },
    async say(news: MemoryNews) {
      hear(news)
      await settle()
    },
    wants: async () => {
      hear({ kind: "wants", ...about })
      await settle()
    },
    async wait(ms: number) {
      clock.runUntil(clock.now() + ms)
      await settle()
    },
  }
}

it("does nothing before a model wants its memory", async () => {
  const one = keeper(typeWith())
  await one.wait(3 * HOUR)
  expect(one.sent).toEqual([])
  expect((await store.list("memories/")).documents).toEqual([])
  // Nor for a model that is not here, or for another version of it.
  await one.say({ ...one.about, kind: "wants", contractTypeId: "other" })
  await one.say({ ...one.about, kind: "wants", modelVersion: "sample-0" })
  expect(one.sent).toEqual([])
  expect((await store.list("memories/")).documents).toEqual([])
})

it("makes one, saves it and brings it with the readings since", async () => {
  clock.runUntil(START + 5 * MINUTE)
  const one = keeper(typeWith())
  await one.wants()
  expect(one.sent).toHaveLength(1)
  expect(one.sent[0]).toMatchObject({ ...one.about, memory: { ts: START } })
  expect(one.sent[0]?.readings).toHaveLength(300)
  // It did not go to the model, and the next `make` gets it.
  expect(one.sent[0]).not.toHaveProperty("kept")
  const again = keeper(typeWith({ memory: { make: notNow } }))
  await again.wants()
  expect(again.sent).toEqual(one.sent)
})

const notNow = (): never => {
  throw new Error("It is not due.")
}

it("makes a newer one when it is due, and sends it without readings to a model that runs", async () => {
  const one = keeper(typeWith())
  await one.wants()
  await one.wait(HOUR - 1)
  expect(one.sent).toHaveLength(1)
  await one.wait(1)
  expect(one.sent).toHaveLength(2)
  expect(one.sent[1]).toMatchObject({
    ...{ memory: { ts: START + HOUR }, readings: [] },
  })
  one.stop()
  await one.wait(5 * HOUR)
  expect(one.sent).toHaveLength(2)
})

it("gives the same odds after a restart as without one", async () => {
  const type = typeWith()
  const registry = createRegistry([
    { ...contracts, strategies: [], contractTypes: [type] },
  ])
  /** A thread with the packages and the one that keeps its memory. */
  const begin = () => {
    const keeps = keeper(type)
    const models = packageModels(registry, keeps.hear)
    const heard = { ts: START }
    return {
      async ask(): Promise<PackageSays> {
        const now = clock.now()
        const about = { from: "me", now, minuteTs: null, quote: null }
        const ask = (index: readonly IndexEvent[]): PackageAsk => ({
          ...{ kind: "ask", ...about, spec: market(), index },
        })
        models.answer(ask(readingsAfter(heard.ts, now)))
        heard.ts = now
        await settle()
        for (const news of keeps.sent.splice(0)) models.remember(news)
        return models.answer(ask([]))
      },
      /** It began now, and hears nothing from before. */
      late() {
        heard.ts = clock.now()
        return this
      },
      stop: keeps.stop,
    }
  }
  const first = begin()
  const odds: PackageSays[] = []
  for (const minutes of [1, 30, 29, 1, 150]) {
    clock.runUntil(clock.now() + minutes * MINUTE)
    odds.push(await first.ask())
    const second = begin().late()
    expect(await second.ask()).toEqual(odds.at(-1))
    second.stop()
  }
  first.stop()
  expect(odds.every((says) => "model" in says && says.model !== null)).toBe(
    true
  )
})

describe("when making it fails", () => {
  it("the last one is brought, the log says why, and it is tried again", async () => {
    await keeper(typeWith()).wants()
    let isDown = true
    const make: MemoryMaker["make"] = (...given) =>
      isDown
        ? Promise.reject(new Error("Kalshi is down"))
        : hourly.make(...given)
    const one = keeper(typeWith({ memory: { make } }))
    clock.runUntil(START + 2 * HOUR)
    await one.wants()
    expect(one.sent).toMatchObject([{ memory: { ts: START } }])
    expect(one.sent[0]?.readings).toHaveLength(2 * 3_600)
    expect(one.lines.join(" ")).toContain("Kalshi is down.")
    isDown = false
    await one.wait(TRY_AGAIN_MS)
    expect(one.sent.at(-1)).toMatchObject({
      ...{ memory: { ts: START + 2 * HOUR }, readings: [] },
    })
  })

  it("it is tried again after a minute and not before", async () => {
    let times = 0
    const make = () => {
      times++
      return Promise.reject(new Error("Kalshi is down"))
    }
    const one = keeper(typeWith({ memory: { make } }))
    await one.wants()
    expect(times).toBe(1)
    await one.wait(TRY_AGAIN_MS - 1)
    expect(times).toBe(1)
    await one.wait(1)
    expect(times).toBe(2)
  })

  it("one whose readings fail is brought with them a minute later", async () => {
    let isDown = true
    const one = keeper(typeWith(), () => isDown)
    clock.runUntil(START + 2 * MINUTE)
    await one.wants()
    isDown = false
    await one.wait(TRY_AGAIN_MS - 1)
    expect(one.asked).toHaveLength(1)
    await one.wait(1)
    expect(one.sent).toMatchObject([{ memory: { ts: START } }])
    expect(one.sent[0]?.readings).toHaveLength(180)
  })

  it("nothing is saved that could not be read again", async () => {
    const made: MadeMemory = {
      ...{ memory: 1, kept: null, sinceTs: NaN, nextTs: 0, problem: null },
    }
    const one = keeper(
      typeWith({ memory: { make: () => Promise.resolve(made) } })
    )
    await one.wants()
    expect(one.sent).toEqual([])
    expect((await store.list("memories/")).documents).toEqual([])
  })

  it("a damaged one is never written over", async () => {
    const type = typeWith()
    const broken = gzipSync("{}")
    await store.write(memoryDocument(type), broken)
    const one = keeper(type)
    await one.wants()
    await one.say({ kind: "state", ...one.about, memory: 1, saidTs: START })
    expect(one.sent).toEqual([])
    expect(one.lines.join(" ")).toContain("is damaged")
    const found = await store.read(memoryDocument(type))
    expect(Buffer.from(found!.body).equals(broken)).toBe(true)
  })

  it("a memory that is still missing is no memory, and its package says what is", async () => {
    const problem = "The first state is missing"
    const one = keeper(
      typeWith({
        memory: {
          make: (_before, _past, now) =>
            Promise.resolve({
              ...{ memory: null, kept: null, sinceTs: now, problem },
              nextTs: now + HOUR,
            }),
        },
      })
    )
    await one.wants()
    expect(one.sent).toEqual([])
    expect(one.lines.join(" ")).toContain(problem)
  })
})

describe("when saving it fails", () => {
  const isSaved = { no: false }
  const saving = () => {
    isSaved.no = true
    const write = store.write.bind(store)
    store.write = (...given) =>
      isSaved.no ? Promise.reject(new Error("No room")) : write(...given)
  }
  /** Counts how often it makes one. */
  const counted = () => {
    const made = { times: 0 }
    const make: MemoryMaker["make"] = (...given) => {
      made.times++
      return hourly.make(...given)
    }
    return { made, type: typeWith({ memory: { make } }) }
  }
  const savedBy = async () => {
    const again = keeper(typeWith({ memory: { make: notNow } }))
    await again.wants()
    again.stop()
    return again.sent[0]?.memory
  }

  it("the new one is brought, the log says that it is not saved, and only the saving is tried again", async () => {
    await keeper(typeWith()).wants()
    clock.runUntil(START + 2 * HOUR)
    saving()
    const { made, type } = counted()
    const one = keeper(type)
    await one.wants()
    const newer = { memory: { ts: START + 2 * HOUR } }
    expect(one.sent).toMatchObject([newer])
    expect(one.lines.join(" ")).toContain("It was not saved. No room.")
    await one.wait(TRY_AGAIN_MS)
    isSaved.no = false
    await one.wait(TRY_AGAIN_MS)
    expect(await savedBy()).toEqual(one.sent[0]?.memory)
    // It was made once, and the model that has it is not told again.
    expect(made.times).toBe(1)
    expect(one.sent).toHaveLength(1)
  })

  it("the next one is made from it", async () => {
    const without = keeper(typeWith())
    await without.wants()
    await without.wait(HOUR)
    const expected = without.sent[1]?.memory
    without.stop()
    store = memoryStore()
    clock = new StepClock(START)
    saving()
    const before: unknown[] = []
    const make: MemoryMaker["make"] = (last, ...given) => {
      before.push(last?.memory ?? null)
      return hourly.make(last, ...given)
    }
    const one = keeper(typeWith({ memory: { make } }))
    await one.wants()
    await one.wait(HOUR)
    expect(before).toEqual([null, one.sent[0]?.memory])
    expect(one.sent[1]?.memory).toEqual(expected)
  })

  it("one that another process saved later is taken in its place", async () => {
    saving()
    const { made, type } = counted()
    const one = keeper(type)
    await one.wants()
    isSaved.no = false
    clock.runUntil(START + SECOND)
    await store.write(
      memoryDocument(type),
      gzipSync(
        JSON.stringify({
          ...{ contractTypeId: type.id, modelVersion: type.modelVersion },
          savedTs: clock.now(),
          made: {
            ...{ memory: { sum: 1, ts: START }, kept: null, problem: null },
            ...{ sinceTs: START, nextTs: START + HOUR },
          },
        })
      )
    )
    await one.wait(TRY_AGAIN_MS)
    expect(one.sent.at(-1)?.memory).toEqual({ sum: 1, ts: START })
    expect(await savedBy()).toEqual({ sum: 1, ts: START })
    expect(made.times).toBe(1)
  })

  it("what a model handed back is saved a minute later", async () => {
    const type = typeWith({ memory: undefined })
    const one = keeper(type)
    saving()
    await one.say({
      kind: "state",
      ...one.about,
      memory: { sum: 7 },
      saidTs: START,
    })
    expect(one.lines.join(" ")).toContain("It was not saved. No room.")
    isSaved.no = false
    await one.wait(TRY_AGAIN_MS)
    const again = keeper(type)
    await again.wants()
    expect(again.sent).toMatchObject([{ memory: { sum: 7 } }])
    expect(one.sent).toEqual([])
  })
})

it("says why one cannot be sent, and sends it later", async () => {
  let isTooLong = true
  const one = keeper(typeWith(), undefined, () => {
    if (isTooLong) throw new Error("A message of 33 characters was not sent")
  })
  await one.wants()
  expect(one.sent).toEqual([])
  expect(one.lines.join(" ")).toContain("A message of 33 characters")
  isTooLong = false
  await one.wait(TRY_AGAIN_MS)
  expect(one.sent).toMatchObject([{ memory: { ts: START } }])
})

it("is kept also when its package never wants to make another", async () => {
  const once: MemoryMaker = {
    async make(...given) {
      return { ...(await hourly.make(...given)), nextTs: Infinity }
    },
  }
  const one = keeper(typeWith({ memory: once }))
  await one.wants()
  expect(one.sent).toMatchObject([{ memory: { ts: START } }])
  expect(one.lines.join(" ")).not.toContain("MadeMemory")
  // JSON has no Infinity, so it is a week.
  for (let hour = 1; hour < 7 * 24; hour++) await one.wait(HOUR)
  expect(one.sent).toHaveLength(1)
  await one.wait(HOUR)
  expect(one.sent).toHaveLength(2)
})

it("saves what a model hands back, and brings that after a restart", async () => {
  const type = typeWith({ memory: undefined })
  const one = keeper(type)
  await one.wants()
  expect(one.sent).toEqual([])
  await one.say({
    kind: "state",
    ...one.about,
    memory: { sum: 7, ts: START },
    saidTs: START,
  })
  // It has it already.
  expect(one.sent).toEqual([])
  clock.runUntil(START + HOUR)
  const again = keeper(type)
  await again.wants()
  expect(again.sent).toMatchObject([{ memory: { sum: 7 } }])
})

it("says with a memory which state of the model is in it, and saves nothing of that", async () => {
  // It has something to make only when the model has said a state, and then it takes its time.
  let isMade = (): void => undefined
  const slow: MemoryMaker = {
    async make(before, _past, now) {
      if (before?.memory) await new Promise<void>((done) => (isMade = done))
      const last = before?.memory as { sum: number } | undefined
      return {
        ...{ memory: last ? { sum: last.sum + 1 } : null, kept: null },
        ...{ sinceTs: now, nextTs: now + HOUR, problem: null },
      }
    },
  }
  const type = typeWith({ memory: slow })
  const one = keeper(type)
  const state = { kind: "state", ...one.about } as const
  await one.wants()
  await one.say({ ...state, memory: { sum: 7 }, saidTs: START + 1 })
  expect(one.sent).toEqual([])
  await one.wait(HOUR)
  // What is said while one is made is not in it.
  await one.say({ ...state, memory: { sum: 20 }, saidTs: START + 2 })
  isMade()
  await settle()
  expect(one.sent).toMatchObject([{ memory: { sum: 8 }, stateTs: START + 1 }])
  await one.wait(HOUR)
  isMade()
  await settle()
  expect(one.sent[1]).toMatchObject({ memory: { sum: 21 }, stateTs: START + 2 })
  // A bot with an older image reads the same document.
  const { body } = (await store.read(memoryDocument(type)))!
  const saved = JSON.parse(gunzipSync(body).toString("utf8")) as object
  expect(Object.keys(saved).sort()).toEqual([
    ...["contractTypeId", "made", "modelVersion", "savedTs"],
  ])
  // Whoever begins anew has heard no state.
  one.stop()
  const again = keeper(typeWith({ memory: { make: notNow } }))
  await again.wants()
  expect(again.sent[0]).toMatchObject({ memory: { sum: 21 } })
  expect(again.sent[0]).not.toHaveProperty("stateTs")
})

it("never gives the memory of one version to another", async () => {
  await keeper(typeWith()).wants()
  const other = typeWith({
    ...{ modelVersion: "sample-2", memory: undefined },
  })
  const one = keeper(other)
  await one.wants()
  expect(one.sent).toEqual([])
  await one.say({ kind: "state", ...one.about, memory: 2, saidTs: START })
  // Both lie side by side, so the first can go on where it was.
  expect((await store.list("memories/")).documents).toHaveLength(2)
  // One that lies under a wrong name is not taken either.
  const mine = await store.read(memoryDocument(typeWith()))
  await store.write(memoryDocument(other), mine!.body)
  const wrong = keeper(other)
  await wrong.wants()
  expect(wrong.sent).toEqual([])
})
