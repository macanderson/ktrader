import type { ContractView, Verdict } from "@ktrader/core"
import { expect, it } from "vitest"

import { openCalls } from "./calls"

const contract = (ticker: string, verdict: Verdict) =>
  ({ spec: { ticker }, score: { verdict } }) as ContractView

const buy = (edge: number): Verdict => ({
  kind: "trade",
  side: "yes",
  price: 5000,
  maxPrice: 5200,
  edge,
  contracts: 10,
})

it("lists what is worth buying, best edge first, and leaves out the rest", () => {
  const contracts = [
    contract("small", buy(120)),
    contract("waiting", { kind: "wait", reason: "fair_price" }),
    contract("large", buy(780)),
  ]
  expect(openCalls(contracts).map((call) => call.contract.spec.ticker)).toEqual(
    ["large", "small"]
  )
  expect(contracts[0]?.spec.ticker).toBe("small")
})
