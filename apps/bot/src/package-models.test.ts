/** The thread with the packages, without the thread: questions in, odds of the sample out. */
import type { Registry } from "@ktrader/contracts/registry"
import { createRegistry } from "@ktrader/contracts/registry"
import { contracts } from "@ktrader/contracts/sample"
import { SAMPLE_MODEL } from "@ktrader/contracts/sample/names"
import type {
  ContractType,
  SignalModel,
} from "@ktrader/core/platform/contract-type"
import { describe, expect, it } from "vitest"

import { NEW_MODEL_MS, packageModels } from "./package-models"
import type { PackageAsk } from "./package-odds"
import { market, OPEN } from "./testing/bench"

const NOW = OPEN + 300_000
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
const withModel = (change: (model: SignalModel) => SignalModel): Registry => {
  const types = contracts.contractTypes.map((type): ContractType => ({
    ...type,
    createModel: (...given) => change(type.createModel(...given)),
  }))
  return createRegistry([
    { ...contracts, contractTypes: types, strategies: [] },
  ])
}

describe("the models of the packages", () => {
  const sample = createRegistry([contracts])

  it("give the odds of the contract and the version of the model", () => {
    const says = packageModels(sample)(askAt(NOW))
    if ("problem" in says) throw new Error(says.problem)
    expect(says.modelVersion).toBe(SAMPLE_MODEL)
    // Above the strike, so more likely than not.
    expect(says.model).toBeGreaterThan(0.5)
    expect(says.blended).toBeCloseTo(0.41, 2)
  })

  it("have none without a reading of the index, and with an old one", () => {
    const answer = packageModels(sample)
    expect(answer(askAt(NOW, { index: [] }))).toMatchObject({ model: null })
    expect(answer(askAt(NOW + 250))).toMatchObject({
      model: expect.any(Number) as number,
    })
    expect(answer(askAt(NOW + 20_000, { index: [] }))).toMatchObject({
      model: null,
    })
  })

  it("keep what they heard from one thread for the question of another, whose clock is a little behind", () => {
    const answer = packageModels(sample)
    const first = answer(askAt(NOW + 40, { from: "one" }))
    const second = answer(askAt(NOW, { from: "two", index: [] }))
    expect(second).toEqual(first)
    expect(second).toMatchObject({ model: expect.any(Number) as number })
  })

  it("say in words that no package has the contract", () => {
    const other = market({ ticker: "OTHER-1", seriesTicker: "OTHER" })
    expect(packageModels(sample)(askAt(NOW, { spec: other }))).toEqual({
      problem: expect.stringContaining(
        "No package on this server has the contracts of OTHER"
      ) as string,
    })
  })

  it.each(["push", "read"] as const)(
    "say in words that one throws in %s, and make a new one a minute later",
    (where) => {
      let made = 0
      const answer = packageModels(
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
    const answer = packageModels(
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

  it("take nothing for odds that is none", () => {
    for (const odds of [NaN, -0.1, 1.1]) {
      const answer = packageModels(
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
})
