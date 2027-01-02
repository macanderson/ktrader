import { statementOf } from "@ktrader/core/records/statement"
import { memoryStore } from "@ktrader/db/blob"
import { writeBotStatus } from "@ktrader/db/bot"
import { ownerOfBot } from "@ktrader/db/bot-owner"
import type { BookedFills } from "@ktrader/db/statement-rows"
import { describe, expect, it } from "vitest"

import { sampleBot } from "../kit/samples"

import { type PaperAccount, paperLedger, readPaperAccounts } from "./paper"

const DOLLAR = 1_000_000
const DAY = 86_400_000
const NOON = Date.UTC(2026, 11, 30, 17)
const NOW = NOON + 3 * DAY

const fill = (
  id: string,
  more: Partial<BookedFills["fills"][number]> = {}
): BookedFills["fills"][number] => ({
  ...{ id, orderId: id, ticker: "TEST-A", book: "bid", price: 4_000 },
  ...{ qty: 1_000, fee: 100_000, maker: false, ts: NOON, subaccount: null },
  ...{ by: "bot", runId: "one", clientId: `one-${id}`, ...more },
})
const ENDS = { "TEST-A": { result: "yes" as const, ts: NOON + 60_000 } }
const account = (more: Partial<PaperAccount> = {}): PaperAccount => ({
  ...{ bot: "one", began: 100 * DOLLAR, openedTs: 0, cash: null, ...more },
})
const byRun = ({ runId }: { runId: string }) => ({
  ...{ bot: runId, strategy: "Sample" },
})
const cashOf = (
  fills: BookedFills["fills"],
  accounts: PaperAccount[],
  days: [from: string, to: string] = ["2026-12-29", "2027-01-02"]
) => {
  const ledger = paperLedger({ fills, ends: ENDS, runs: [] }, accounts, byRun)
  const { cash, trades } = statementOf(ledger, {
    ...{ from: days[0], to: days[1], now: NOW },
    ...{ manual: false, balances: true, bots: null },
    factsOf: () => ({ asset: "Test", kind: "Test" }),
  })
  if (!cash) throw new Error("No cash.")
  return { cash, trades }
}

describe("the ledger of a bot on paper", () => {
  it("goes from the play money over its trades to the cash the bot names", () => {
    // Ten contracts for 40 cents that paid a dollar, and a fee of 10 cents.
    const { cash } = cashOf([fill("a")], [account({ cash: 105_900_000 })])
    expect(cash).toMatchObject({
      ...{ started: 100 * DOLLAR, trading: 5_900_000, fees: 100_000 },
      ...{ closing: 105_900_000 },
    })
    expect(cash.unexplained ?? 0).toBe(0)
  })

  it("shows what its lines do not explain, and hides it nowhere", () => {
    const { cash } = cashOf([fill("a")], [account({ cash: 107 * DOLLAR })])
    expect((cash.unexplained ?? 0) + (cash.unexplainedBefore ?? 0)).toBe(
      1_100_000
    )
  })

  it("never sets off one bot against another in the same market", () => {
    const against = fill("b", { runId: "two", clientId: "two-b", book: "ask" })
    const { cash, trades } = cashOf(
      [fill("a"), against],
      [account(), account({ bot: "two" })]
    )
    expect(trades.map(({ bot, pnl }) => [bot, pnl])).toEqual([
      ["one", 5_900_000],
      ["two", -6_100_000],
    ])
    expect(cash.started).toBe(200 * DOLLAR)
  })

  it("leaves out the fills of a bot that nobody asked for", () => {
    const { trades } = cashOf(
      [fill("a"), fill("b", { runId: "two" })],
      [account()]
    )
    expect(trades).toHaveLength(1)
  })

  it("begins again with the play money when a new account was asked for", () => {
    const { cash } = cashOf(
      [fill("a"), fill("b", { ticker: "TEST-B", ts: NOW - DAY })],
      [account({ openedTs: NOON + DAY, cash: 95_900_000 })]
    )
    // 100 at first, 5.90 won, back to 100, and 4.10 paid for what is open.
    expect(cash.closing).toBe(95_900_000)
    expect(cash.unexplained ?? 0).toBe(0)
  })
})

describe("the play money of a bot", () => {
  it("is never the cash that a bot with real money names", async () => {
    const store = memoryStore()
    const viewer = { userId: "owner", role: "owner" } as const
    const own = ownerOfBot(viewer, { id: "one", side: "paper" })
    for (const [mode, cash] of [
      ["paper", 90 * DOLLAR],
      ["live", null],
    ] as const) {
      await writeBotStatus(store, own, {
        ...sampleBot,
        ...{ mode, cash: 90 * DOLLAR },
      })
      const [read] = await readPaperAccounts(store, viewer, ["one"])
      expect(read).toMatchObject({ bot: "one", cash })
    }
  })
})
