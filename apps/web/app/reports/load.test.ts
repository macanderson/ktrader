import type { Viewer } from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import { sampleLedger } from "../../e2e/reports-samples"

import { askedStatement, statementQuery } from "./api"
import { forgetLedger, readStatement, type StatementTools } from "./load"

/** 1 January 2027, 9 PM in New York. */
const NOW = Date.UTC(2027, 0, 2, 2)
const viewer = { userId: "owner" } as Viewer

const tools = (more: Partial<StatementTools> = {}): StatementTools => ({
  viewer,
  openDb: () => Promise.resolve(null),
  now: () => NOW,
  readKey: () => Promise.resolve({ credentials: null }),
  sample: sampleLedger("reports-account", NOW),
  ...more,
})

const DEFAULT = { from: null, to: null, manual: false, balances: false }

beforeEach(forgetLedger)

describe("the statement as the page and the agent read it", () => {
  it("is by default without the trades placed by hand and without any cash", async () => {
    const answer = await readStatement(tools(), DEFAULT)
    if (answer.state !== "ready") throw new Error(answer.state)
    const { statement } = answer
    expect(statement.cash).toBeNull()
    expect(statement.ledger).toBeNull()
    expect(statement.confirms.every(({ balance }) => balance === null)).toBe(
      true
    )
    expect(statement.trades.some(({ by }) => by === "manual")).toBe(false)
    expect(statement.leftOut.trades).toBeGreaterThan(0)
    expect(answer.today).toBe("2027-01-01")
    expect(statement.period.to).toBe("2027-01-01")
  })

  it("shows all of it when both are asked for", async () => {
    const answer = await readStatement(tools(), {
      ...DEFAULT,
      manual: true,
      balances: true,
    })
    if (answer.state !== "ready") throw new Error(answer.state)
    const { statement } = answer
    expect(statement.trades.some(({ by }) => by === "manual")).toBe(true)
    expect(statement.leftOut.trades).toBe(0)
    expect(statement.cash?.deposits).toBeGreaterThan(0)
    expect(statement.ledger?.some(({ kind }) => kind === "withdrawal")).toBe(
      true
    )
  })

  it("never ends after today, and never begins after its end", async () => {
    const answer = await readStatement(tools(), {
      ...DEFAULT,
      from: "2027-02-01",
      to: "2027-03-01",
    })
    if (answer.state !== "ready") throw new Error(answer.state)
    expect(answer.statement.period).toEqual({
      ...{ from: "2027-01-01", to: "2027-01-01" },
    })
  })

  it("says that the key is missing, and asks again the next time", async () => {
    let asked = 0
    const none = tools({
      sample: undefined,
      readKey: () => {
        asked += 1
        return Promise.resolve({ credentials: null })
      },
    })
    expect((await readStatement(none, DEFAULT)).state).toBe("no_key")
    expect((await readStatement(none, DEFAULT)).state).toBe("no_key")
    expect(asked).toBe(2)
  })
})

describe("the address of a statement", () => {
  it("carries a choice there and back", () => {
    const ask = {
      ...{ from: "2026-12-01", to: "2026-12-31" },
      ...{ manual: true, balances: false },
    }
    expect(statementQuery(ask)).toBe("?from=2026-12-01&to=2026-12-31&manual=1")
    expect(
      askedStatement(new URLSearchParams(statementQuery(ask).slice(1)))
    ).toEqual(ask)
  })

  it("is the owner's default when it says nothing", () => {
    expect(statementQuery(DEFAULT)).toBe("")
    expect(askedStatement(new URLSearchParams())).toEqual(DEFAULT)
  })

  it("refuses a day that is none and days the wrong way round", () => {
    expect(askedStatement(new URLSearchParams("from=tomorrow"))).toEqual({
      problem: "There is no day tomorrow.",
    })
    expect(
      askedStatement(new URLSearchParams("from=2026-12-31&to=2026-12-01"))
    ).toHaveProperty("problem")
  })
})
