import { describe, expect, it } from "vitest"

import { CONTRACT } from "../units"
import { activityOf } from "./activity"
import type { LedgerTrade } from "./run-ledger"

const bought = (contracts: number): Pick<LedgerTrade, "bought"> => ({
  bought: {
    ...{ qty: contracts * CONTRACT, price: 5_000, value: 0, fees: 0 },
    ...{ fromTs: 0, toTs: 0 },
  },
})

describe("the four numbers of a run", () => {
  it("keeps minutes checked, minutes cheap enough, orders and contracts apart", () => {
    expect(
      activityOf(
        {
          ...{ fair: 900, small_edge: 50, bought: 40, limit: 3, size: 7 },
          // No order could go out, so nobody asked the rule.
          exchange: 5,
          // The bot was not trading.
          off: 200,
          ...{ ordered: 42, not_sent: 2, filled: 30, unfilled: 10 },
        },
        [bought(600), bought(300)]
      )
    ).toEqual({
      checked: 1_005,
      cheap: 50,
      orders: 40,
      contracts: 900 * CONTRACT,
    })
  })

  it("says that a run was not counted, and not that the bot never looked", () => {
    expect(activityOf(null, [bought(2)])).toEqual({
      ...{ checked: null, cheap: null, orders: null },
      contracts: 2 * CONTRACT,
    })
    expect(activityOf({}, [])).toEqual({
      ...{ checked: 0, cheap: 0, orders: 0, contracts: 0 },
    })
  })
})
