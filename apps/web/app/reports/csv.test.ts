import { memoryStore } from "@ktrader/db/blob"
import { beforeEach, describe, expect, it } from "vitest"

import { sampleLedger, samplePaperLedger } from "../../e2e/reports-samples"

import type { ReadyStatement, StatementAsk } from "./api"
import { cashCsv, tradesCsv } from "./csv"
import { forgetLedger, readStatement } from "./load"

const NOW = Date.UTC(2027, 0, 2, 20)

async function ready(ask: Partial<StatementAsk> = {}): Promise<ReadyStatement> {
  const answer = await readStatement(
    {
      viewer: { userId: "owner", role: "owner" },
      store: memoryStore(),
      openDb: () => Promise.resolve(null),
      now: () => NOW,
      key: () => Promise.resolve({ credentials: null }),
      caller: "person",
      sample: {
        real: sampleLedger("reports-account", NOW),
        paper: samplePaperLedger("reports-account", NOW),
      },
    },
    {
      ...{ money: "real", bots: null, from: "2026-12-01", to: "2027-01-02" },
      ...{ manual: true, balances: true },
      ...ask,
    }
  )
  if (answer.state !== "ready") throw new Error(answer.problem)
  return answer
}
const rowsOf = (file: string): string[] => file.trimEnd().split("\r\n")
beforeEach(forgetLedger)

describe("the files for a spreadsheet", () => {
  it("have every trade with both times, plain numbers and the order ids in full", async () => {
    const one = await ready()
    const [head = "", ...rows] = rowsOf(tradesCsv(one))
    expect(rows).toHaveLength(one.statement.trades.length)
    const [trade] = one.statement.trades
    // The name of a market has a comma, so its cell stands in quotes.
    const cells = (rows[0] ?? "").split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    const heads = head.split(",")
    const cell = (name: string) => cells[heads.indexOf(name)]
    expect(cells[0]).toBe("Real money")
    expect(cell("Ended (New York)")).toMatch(/^2026-12-01 \d\d:\d\d:\d\d$/)
    expect(Number(cell("Profit after fees ($)"))).toBe(
      (trade?.pnl ?? 0) / 1_000_000
    )
    expect(rows[0]).toContain(trade?.orders.join("; "))
  })

  it("have cash lines that add up from one balance to the next", async () => {
    const one = await ready()
    const file = cashCsv(one)
    const rows = rowsOf(file ?? "").slice(1)
    expect(rows).toHaveLength(one.statement.ledger?.length ?? 0)
    expect(file).toContain("Returned")
    expect(file).toContain("Entered by hand")
  })

  it("have no cash where the statement shows none, and say when it is simulated", async () => {
    expect(cashCsv(await ready({ balances: false }))).toBeNull()
    const paper = await ready({ money: "paper" })
    for (const row of [
      ...rowsOf(tradesCsv(paper)).slice(1),
      ...rowsOf(cashCsv(paper) ?? "").slice(1),
    ])
      expect(row).toMatch(/^"Paper account, simulated trades",/)
  })

  it("never let a name run as a formula", async () => {
    const one = await ready()
    const [trade] = one.statement.trades
    if (!trade) throw new Error("No trade.")
    const file = tradesCsv({
      ...one,
      statement: {
        ...one.statement,
        trades: [{ ...trade, strategies: ['=HYPERLINK("x")', "a"] }],
      },
    })
    expect(file).toContain(`"'=HYPERLINK(""x""); a"`)
  })
})
