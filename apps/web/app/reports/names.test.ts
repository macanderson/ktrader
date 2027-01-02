import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import type { BookedRun } from "@ktrader/db/statement-rows"
import { describe, expect, it } from "vitest"

import { botNamer, placedOrders, runInOrder } from "./names"

const version = STRATEGY_VERSIONS[0]
if (!version) throw new Error("No strategy in the catalog.")
const nameOf = (hash: string): string =>
  hash === version.hash ? versionName(version) : "A rule of your own"

describe("who placed an order", () => {
  it("is read from the order's own name, also for a bot of the list", () => {
    expect(runInOrder("m1234abcd-0001")).toBe("m1234abcd")
    expect(runInOrder("m1234abcdbxy12zx-0001")).toBe("m1234abcdbxy12z")
    expect(runInOrder("another-program-1")).toBeNull()
  })

  it("names the strategy of a run that is there, and only the bot of one that was deleted", () => {
    const runs: BookedRun[] = [
      { id: "m1234abcd", plan: { kind: "rule", rule: version.rule } },
    ] as unknown as BookedRun[]
    const who = placedOrders(runs, nameOf)
    expect(
      who({ runId: "m1234abcd", clientId: "m1234abcd-0001", ticker: "T" })
    ).toEqual({ bot: "real", strategy: versionName(version) })
    expect(
      who({
        ...{ runId: "m9999abcdbxy12z", clientId: "m9999abcdbxy12z-0001" },
        ticker: "T",
      })
    ).toEqual({ bot: "bxy12z", strategy: null })
  })

  it("keeps the id of a bot that is on no list any more", () => {
    const named = botNamer([{ id: "real", name: "Real money" }])
    expect([named("real"), named("bxy12z")]).toEqual([
      "Real money",
      "Bot bxy12z",
    ])
  })
})
