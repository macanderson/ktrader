import type { ContractType } from "@ktrader/core/platform/contract-type"
import type { StrategyPackage } from "@ktrader/core/platform/strategy"
import { describe, expect, it } from "vitest"

import { packageProblems } from "./package"
import { ContractPackageError, createRegistry } from "./registry"
import { contracts as sample } from "./sample"
import { sampleType } from "./sample/contract-type"
import { sampleStrategy } from "./sample/strategy"

const other: ContractType = {
  ...sampleType,
  id: "other",
  series: ["OTHER"],
  readTicker: () => null,
}
const problemsOf = (
  contractTypes: ContractType[],
  strategies: StrategyPackage[]
): readonly string[] => {
  try {
    createRegistry([{ format: 1, contractTypes, strategies }])
    return []
  } catch (error) {
    if (error instanceof ContractPackageError) return error.problems
    throw error
  }
}

describe("createRegistry", () => {
  it("finds a contract type by its id and by a ticker", () => {
    const registry = createRegistry([
      sample,
      { format: 1, contractTypes: [other], strategies: [] },
    ])
    expect(registry.contractTypes).toEqual([sampleType, other])
    expect(registry.contractType("other")).toBe(other)
    expect(registry.contractType("nothing")).toBeNull()
    expect(registry.contractTypeOf("KXBTC15M-27JAN051530-30")).toBe(sampleType)
    expect(registry.contractTypeOf("KXBTCD-27JAN0515-T50199.99")).toBeNull()
  })

  it("keeps every version of a strategy with its contract type", () => {
    const next = { ...sampleStrategy, version: 2 }
    const registry = createRegistry([
      { ...sample, strategies: [sampleStrategy, next] },
    ])
    expect(registry.strategiesOf(sampleType.id)).toEqual([sampleStrategy, next])
    expect(registry.strategiesOf("other")).toEqual([])
  })

  it("refuses two contract types that claim the same thing", () => {
    expect(
      problemsOf([sampleType, { ...other, id: sampleType.id }], [])
    ).toEqual(["Two contract types have the id sample-btc-15m."])
    expect(
      problemsOf([sampleType, { ...other, series: ["KXBTC15M"] }], [])
    ).toEqual(["Two contract types cover the series KXBTC15M."])
  })

  it("refuses strategies that do not belong here", () => {
    const name = "The strategy sample-edge version 1"
    expect(problemsOf([sampleType], [sampleStrategy, sampleStrategy])).toEqual([
      `${name} is there twice.`,
    ])
    expect(problemsOf([other], [sampleStrategy])).toEqual([
      `${name} is for the contract type sample-btc-15m, which no package has.`,
    ])
    expect(
      problemsOf(
        [sampleType, other],
        [
          sampleStrategy,
          { ...sampleStrategy, version: 2, contractTypeId: "other" },
        ]
      )
    ).toEqual([
      "The strategy sample-edge version 2 is for another contract type than its versions.",
    ])
    expect(
      problemsOf(
        [sampleType],
        [{ ...sampleStrategy, publisher: { kind: "account", accountId: "a" } }]
      )
    ).toEqual([`${name} was not published by ktrader.`])
  })
})

describe("strategies that the contract type cannot run", () => {
  it("are refused before anything starts", () => {
    const name = "The strategy sample-edge version 1 does not work for"
    const hourly: StrategyPackage = {
      ...sampleStrategy,
      rule: { ...sampleStrategy.rule, market: "above" },
    }
    expect(problemsOf([sampleType], [hourly])).toEqual([
      `${name} sample-btc-15m. Its rule is not for 15-minute contracts.`,
    ])
    const old = { ...sampleStrategy, modelVersion: "sample-0" }
    expect(problemsOf([sampleType], [old])).toEqual([
      `${name} sample-btc-15m. Its rule was made for the model sample-0.`,
    ])
  })
})

describe("packageProblems", () => {
  it("finds nothing wrong with the sample", () => {
    expect(packageProblems(sample)).toEqual([])
  })

  it.each([
    ["nothing", undefined, 'It has no export named "contracts".'],
    [
      "a later format",
      { ...sample, format: 2 },
      "It has a format that this version of ktrader does not know.",
    ],
    [
      "an empty package",
      { ...sample, contractTypes: [] },
      "It holds no contract type.",
    ],
    [
      "a package without strategies",
      { ...sample, strategies: undefined },
      "It holds no list of strategies.",
    ],
  ])("refuses %s", (_, value, problem) => {
    expect(packageProblems(value)).toEqual([problem])
  })

  it("lists everything that is wrong", () => {
    const strategy = { ...sampleStrategy, checksum: "changed" }
    const problems = packageProblems({
      format: 1,
      contractTypes: [
        {
          ...sampleType,
          id: "Not An Id",
          sources: ["somewhere"],
          createModel: undefined,
        },
      ],
      strategies: [strategy],
    })
    expect(problems.slice(0, 3)).toEqual([
      "Contract type 1 needs an id of lowercase words with hyphens.",
      "Contract type 1 names no source, or one that ktrader does not know.",
      "Contract type 1 has no createModel().",
    ])
    expect(problems).toHaveLength(4)
    expect(problems[3]).toMatch(/^Strategy 1: /)
  })
})
