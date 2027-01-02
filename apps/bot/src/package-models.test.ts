/** The process with the packages, without the process: questions in, odds of the sample out. */
import type { Registry } from "@ktrader/contracts/registry"
import { createRegistry } from "@ktrader/contracts/registry"
import { contracts } from "@ktrader/contracts/sample"
import { SAMPLE_MODEL } from "@ktrader/contracts/sample/names"
import type {
  ContractType,
  SignalModel,
} from "@ktrader/core/platform/contract-type"
import { describe, expect, it } from "vitest"

import type { MemoryNews } from "./package-memory"
import {
  GAP_SETTLES_MS,
  NEW_MODEL_MS,
  packageModels,
  WANTS_AGAIN_MS,
} from "./package-models"
import type { PackageAsk } from "./package-odds"
import { market, OPEN } from "./testing/bench"

const NOW = OPEN + 300_000
const HOUR = 3_600_000
/** A real name, because a contract type knows its contracts by theirs. */
const TICKER = "KXBTC15M-26DEC311215-15"
const spec = market({ ticker: TICKER, seriesTicker: "KXBTC15M" })
const askAt = (now: number, changes: Partial<PackageAsk> = {}): PackageAsk => ({
  ...{ kind: "ask", from: "me", now, minuteTs: null, spec },
  quote: {
    ...{ ticker: spec.ticker, ts: now, last: null },
    ...{ bid: 4_000, bidQty: 100, ask: 4_200, askQty: 100 },
  },
  index: [
    { type: "index", tick: { ts: now, value: 50_100, source: "official" } },
  ],
  ...changes,
})

/** The sample with a model that a test changes. */
const withModel = (
  change: (model: SignalModel) => SignalModel,
  underlyings?: string[]
): Registry => {
  const types = contracts.contractTypes.map((type): ContractType => ({
    ...type,
    createModel: (...given) => change(type.createModel(...given)),
    underlyings,
  }))
  return createRegistry([
    { ...contracts, contractTypes: types, strategies: [] },
  ])
}

describe("the models of the packages", () => {
  const sample = createRegistry([contracts])

  it("give the odds of the contract and the version of the model", () => {
    const says = packageModels(sample).answer(askAt(NOW))
    if ("problem" in says) throw new Error(says.problem)
    expect(says.modelVersion).toBe(SAMPLE_MODEL)
    // Above the strike, so more likely than not.
    expect(says.model).toBeGreaterThan(0.5)
    expect(says.blended).toBeCloseTo(0.41, 2)
  })

  it("have none without a reading of the index, and with an old one", () => {
    const { answer } = packageModels(sample)
    expect(answer(askAt(NOW, { index: [] }))).toMatchObject({ model: null })
    expect(answer(askAt(NOW + 250))).toMatchObject({
      model: expect.any(Number) as number,
    })
    expect(answer(askAt(NOW + 20_000, { index: [] }))).toMatchObject({
      model: null,
    })
  })

  it("keep what they heard from one thread for the question of another, whose clock is a little behind", () => {
    const { answer } = packageModels(sample)
    const first = answer(askAt(NOW + 40, { from: "one" }))
    const second = answer(askAt(NOW, { from: "two", index: [] }))
    expect(second).toEqual(first)
    expect(second).toMatchObject({ model: expect.any(Number) as number })
  })

  it("say in words that no package has the contract", () => {
    const other = market({ ticker: "OTHER-1", seriesTicker: "OTHER" })
    expect(packageModels(sample).answer(askAt(NOW, { spec: other }))).toEqual({
      problem: expect.stringContaining(
        "No package on this server has the contracts of OTHER"
      ) as string,
    })
  })

  it.each(["push", "read"] as const)(
    "say in words that one throws in %s, and make a new one a minute later",
    (where) => {
      let made = 0
      const { answer } = packageModels(
        withModel((model) => {
          made++
          return made > 1
            ? model
            : {
                ...model,
                [where]: () => {
                  throw new Error("The state is gone")
                },
              }
        })
      )
      const why = {
        problem: expect.stringContaining(
          "The model of the package failed: The state is gone."
        ) as string,
      }
      expect(answer(askAt(NOW))).toEqual(why)
      expect(answer(askAt(NOW + NEW_MODEL_MS - 1))).toEqual(why)
      expect(made).toBe(1)
      expect(answer(askAt(NOW + NEW_MODEL_MS))).toMatchObject({
        model: expect.any(Number) as number,
      })
    }
  )

  it("pass on why they have none", () => {
    const { answer } = packageModels(
      withModel((model) => ({
        ...model,
        read(now) {
          const seen = model.read(now)
          for (const one of seen.board.contracts) one.why = "the state is old"
          return seen
        },
      }))
    )
    expect(answer(askAt(NOW, { index: [] }))).toMatchObject({
      ...{ model: null, why: "the state is old" },
    })
  })

  it("pass on no reason that is no text", () => {
    const { answer } = packageModels(
      withModel((model) => ({
        ...model,
        read(now) {
          const seen = model.read(now)
          for (const one of seen.board.contracts)
            Object.assign(one, { why: null })
          return seen
        },
      }))
    )
    expect(answer(askAt(NOW))).not.toHaveProperty("why")
  })

  it("take nothing for odds that is none", () => {
    for (const odds of [NaN, -0.1, 1.1]) {
      const { answer } = packageModels(
        withModel((model) => ({
          ...model,
          read(now) {
            const seen = model.read(now)
            for (const { score } of seen.board.contracts)
              Object.assign(score, { model: odds, blended: odds })
            return seen
          },
        }))
      )
      expect(answer(askAt(NOW))).toMatchObject({ model: null, blended: null })
    }
  })

  /** A model that writes down what it is told. */
  const listening = (fails = () => false, underlyings?: string[]) => {
    const told: string[][] = []
    const saved: unknown[] = []
    const wanted: MemoryNews[] = []
    const models = packageModels(
      withModel((model) => {
        const own: string[] = []
        told.push(own)
        return {
          ...model,
          push(event) {
            if (event.type === "index")
              own.push(`${(event.tick.ts - NOW) / 1_000}`)
            model.push(event)
          },
          remember: (memory) => own.push(`memory ${String(memory)}`),
          toSave: () => saved.shift() ?? null,
          read(now) {
            if (fails()) throw new Error("It fell over")
            return model.read(now)
          },
        }
      }, underlyings),
      (news) => wanted.push(news)
    )
    return { ...models, told, saved, wanted }
  }
  const readingAt = (seconds: number) => ({
    type: "index" as const,
    tick: {
      ts: NOW + seconds * 1_000,
      value: 50_000,
      source: "official" as const,
    },
  })
  const { id: contractTypeId } = contracts.contractTypes[0]!
  const about = { contractTypeId, modelVersion: SAMPLE_MODEL }

  it("hear every reading once and in order, also one that another thread was late with, and a missing one stays missing", () => {
    const one = listening()
    one.answer(askAt(NOW, { index: [-3, -2].map(readingAt) }))
    one.answer(askAt(NOW + 1_000, { index: [-2, 0, 1].map(readingAt) }))
    one.hear([-1, 0, 3].map(readingAt), NOW + 3_000)
    expect(one.told).toEqual([["-3", "-2", "0", "1", "-1", "3"]])
  })

  it("hear all of it again when they are made anew", () => {
    let isBroken = false
    const one = listening(() => isBroken)
    one.answer(askAt(NOW, { index: [-2, -1].map(readingAt) }))
    isBroken = true
    one.answer(askAt(NOW + 1_000, { index: [readingAt(1)] }))
    isBroken = false
    one.answer(askAt(NOW + 30_000, { index: [readingAt(30)] }))
    one.answer(askAt(NOW + 1_000 + NEW_MODEL_MS, { index: [] }))
    expect(one.told[1]).toEqual(["-2", "-1", "1", "30"])
  })

  it("ask for their memory until they have it, and hear the readings since it was made before those of now", () => {
    const one = listening()
    const wants = { kind: "wants", ...about }
    one.answer(askAt(NOW, { index: [readingAt(0)] }))
    one.answer(askAt(NOW + 1_000, { index: [] }))
    expect(one.wanted).toEqual([wants])
    one.answer(askAt(NOW + WANTS_AGAIN_MS, { index: [] }))
    expect(one.wanted).toEqual([wants, wants])
    const memory = { kind: "memory", ...about, memory: "old" } as const
    // One for another model is not theirs.
    one.remember({ ...memory, modelVersion: "sample-2", readings: [] })
    one.remember({ ...memory, readings: [-120, -60, 0].map(readingAt) })
    one.answer(askAt(NOW + 2 * WANTS_AGAIN_MS, { index: [] }))
    expect(one.told).toEqual([["0"], ["memory old", "-120", "-60", "0"]])
    expect(one.wanted).toHaveLength(2)
    // A newer one goes to the model that runs.
    one.remember({ ...memory, memory: "new", readings: [] })
    expect(one.told[1]?.at(-1)).toBe("memory new")
  })

  it("ask for their memory once more after a gap, and hear what was said in it", () => {
    const one = listening(undefined, ["BTC"])
    const wants = { kind: "wants", ...about }
    const memory = { kind: "memory", ...about, memory: "old" } as const
    one.answer(askAt(NOW, { index: [readingAt(0)] }))
    one.remember({ ...memory, readings: [] })
    // A minute without a reading loses none at the end of a minute.
    one.answer(askAt(NOW + HOUR, { index: [60, 120].map(readingAt) }))
    expect(one.wanted).toEqual([wants])
    one.answer(askAt(NOW + 2 * HOUR, { index: [7_200, 7_201].map(readingAt) }))
    one.answer(askAt(NOW + 3 * HOUR, { index: [] }))
    expect(one.wanted).toEqual([wants, wants])
    one.remember({ ...memory, readings: [0, 60, 120, 180].map(readingAt) })
    one.answer(askAt(NOW + 3 * HOUR, { index: [] }))
    expect(one.told).toEqual([
      ["0", "memory old", "60", "120", "7200", "7201"],
      ["memory old", "0", "60", "120", "180", "7200", "7201"],
    ])
    // One of another underlying is nothing to them.
    const other = listening(undefined, ["GOLD"])
    other.answer(askAt(NOW, { index: [readingAt(0)] }))
    other.remember({ ...memory, readings: [] })
    other.answer(askAt(NOW + 2 * HOUR, { index: [readingAt(7_200)] }))
    expect(other.wanted).toEqual([wants])
  })

  it("give Kalshi's charts time before they ask for what was said in a gap", () => {
    const one = listening(undefined, ["BTC"])
    const memory = { kind: "memory", ...about, memory: "old" } as const
    one.answer(askAt(NOW, { index: [readingAt(0)] }))
    one.remember({ ...memory, readings: [] })
    const gapTs = NOW + HOUR
    one.answer(askAt(gapTs, { index: [readingAt(3_600)] }))
    one.answer(askAt(gapTs + GAP_SETTLES_MS - 1, { index: [] }))
    expect(one.wanted).toHaveLength(1)
    one.answer(askAt(gapTs + GAP_SETTLES_MS, { index: [] }))
    one.answer(askAt(gapTs + HOUR, { index: [] }))
    expect(one.wanted).toHaveLength(2)
  })

  it("ask for what was said in a gap of the very first readings, once Kalshi's charts have it", () => {
    const one = listening(undefined, ["BTC"])
    const memory = { kind: "memory", ...about, memory: "old" } as const
    one.answer(askAt(NOW, { index: [-90, 0].map(readingAt) }))
    expect(one.wanted).toHaveLength(1)
    one.remember({ ...memory, readings: [] })
    one.answer(askAt(NOW + WANTS_AGAIN_MS, { index: [] }))
    expect(one.wanted).toHaveLength(2)
  })

  it("ask for it too when they began after another model of the process had heard the gap, and only for their own underlying", () => {
    const wanted: string[] = []
    const typeOf = (id: string, underlying: string): ContractType => {
      const type = contracts.contractTypes[0]!
      return {
        ...{ ...type, id, series: [id], underlyings: [underlying] },
        readTicker: (ticker) =>
          ticker.startsWith(`${id}-`) ? type.readTicker(TICKER) : null,
        createModel: (...given) => ({
          ...type.createModel(...given),
          remember: () => undefined,
        }),
      }
    }
    const types = [
      typeOf("FIRST", "ETH"),
      typeOf("SECOND", "BTC"),
      typeOf("THIRD", "ETH"),
    ]
    const { answer, remember } = packageModels(
      createRegistry([{ ...contracts, contractTypes: types, strategies: [] }]),
      (news) => wanted.push(news.contractTypeId)
    )
    const ask = (id: string, now: number, index: PackageAsk["index"] = []) =>
      answer(
        askAt(now, {
          spec: market({ ticker: `${id}-1`, seriesTicker: id }),
          ...{ quote: null, index },
        })
      )
    // The readings of every underlying come with the first question.
    ask("FIRST", NOW, [-90, 0].map(readingAt))
    ask("SECOND", NOW + 5)
    ask("THIRD", NOW + 5)
    expect(wanted).toEqual(["FIRST", "SECOND", "THIRD"])
    for (const { id, modelVersion } of types)
      remember({
        ...{ kind: "memory", contractTypeId: id, modelVersion },
        ...{ memory: "old", readings: [] },
      })
    for (const wait of [1, 2, 10])
      for (const { id } of types) ask(id, NOW + 5 + wait * WANTS_AGAIN_MS)
    expect(wanted.slice(3)).toEqual(["SECOND"])
  })

  it("hand on what is to be saved, and begin anew with it", () => {
    let isBroken = false
    const one = listening(() => isBroken)
    one.answer(askAt(NOW))
    one.saved.push("learned")
    one.answer(askAt(NOW + 1_000, { index: [] }))
    expect(one.wanted.at(-1)).toEqual({
      ...{ kind: "state", ...about, memory: "learned", saidTs: NOW + 1_000 },
    })
    isBroken = true
    one.answer(askAt(NOW + 2_000, { index: [] }))
    isBroken = false
    one.answer(askAt(NOW + 2_000 + NEW_MODEL_MS, { index: [] }))
    expect(one.told[1]?.[0]).toBe("memory learned")
  })

  it("keep what they said after they asked for their memory, when an older one is brought", () => {
    let isBroken = false
    const one = listening(() => isBroken)
    const memory = { kind: "memory", ...about, memory: "old" } as const
    one.answer(askAt(NOW))
    one.saved.push("learned")
    one.answer(askAt(NOW + 1_000, { index: [] }))
    one.remember({ ...memory, readings: [] })
    expect(one.told[0]?.at(-1)).toBe("memory learned")
    isBroken = true
    one.answer(askAt(NOW + 2_000, { index: [] }))
    isBroken = false
    one.answer(askAt(NOW + 2_000 + NEW_MODEL_MS, { index: [] }))
    expect(one.told[1]?.[0]).toBe("memory learned")
    // One that is made after that is newer, also when a state was said before it came.
    one.remember({ ...memory, memory: "new", readings: [] })
    expect(one.told[1]?.at(-1)).toBe("memory new")
    one.saved.push("learned more")
    one.answer(askAt(NOW + 3_000 + NEW_MODEL_MS, { index: [] }))
    one.remember({ ...memory, memory: "newer", readings: [] })
    expect(one.told[1]?.at(-1)).toBe("memory newer")
  })

  describe("when nobody ever answered their ask for a memory, and they said states of their own since", () => {
    const waiting = () => {
      const one = listening()
      one.answer(askAt(NOW))
      one.saved.push("learned", "learned more")
      // Two threads ask at the same moment.
      for (const from of ["one", "two"])
        one.answer(askAt(NOW + 1_000, { from, index: [] }))
      const [first = NaN, second = NaN] = one.wanted.flatMap((news) =>
        news.kind === "state" ? [news.saidTs] : []
      )
      const bring = (memory: string, stateTs?: number) => {
        one.remember({
          ...{ kind: "memory", ...about, memory, readings: [] },
          ...(stateTs !== undefined && { stateTs }),
        })
        return one.told[0]?.at(-1)
      }
      return { ...one, first, second, bring }
    }

    it("take the first memory that was made from the newest of those states", () => {
      const { second, bring } = waiting()
      expect(bring("made from it", second)).toBe("memory made from it")
    })

    it("keep that state when the memory was made without it, and take the one after that, whatever it was made from", () => {
      const made = [() => undefined, ({ first }: { first: number }) => first]
      for (const from of made) {
        const one = waiting()
        expect(one.bring("older", from(one))).toBe("memory learned more")
        // The state can have been lost on its way, and then nothing is ever made from it.
        expect(one.bring("next", from(one))).toBe("memory next")
      }
    })

    it("never say a state again, whatever they are brought: it would be saved over the memory that was just made", () => {
      const made = [() => undefined, ({ first }: { first: number }) => first]
      for (const from of [...made, (one: { second: number }) => one.second]) {
        const one = waiting()
        const said = [...one.wanted]
        expect(said.map(({ kind }) => kind)).toEqual([
          ...["wants", "state", "state"],
        ])
        for (const memory of ["older", "next"]) {
          one.bring(memory, from(one))
          one.answer(askAt(NOW + 2_000, { index: [] }))
          expect(one.wanted).toEqual(said)
        }
      }
    })
  })
})
