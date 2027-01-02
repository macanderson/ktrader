import { writeFileSync } from "node:fs"

import { METRICS } from "@ktrader/core/records/statement-performance"
import { memoryStore } from "@ktrader/db/blob"
import { PDFDocument } from "pdf-lib"
import { beforeEach, describe, expect, it } from "vitest"

import { sampleLedger, samplePaperLedger } from "../../e2e/reports-samples"

import type { ReadyStatement, StatementAsk } from "./api"
import { forgetLedger, readStatement } from "./load"
import { fileName, statementPdf } from "./pdf"
import { statementReport } from "./report"
import { PAPER_MARK } from "./words"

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
      ...{ manual: false, balances: false },
      ...ask,
    }
  )
  if (answer.state !== "ready") throw new Error(answer.problem)
  return answer
}
const ALL = { manual: true, balances: true }

beforeEach(forgetLedger)

describe("the statement as a PDF", () => {
  it("is a PDF of several pages with the days in its title", async () => {
    const bytes = await statementPdf(await ready(), NOW)
    // For a look at them: KTRADER_PDF_OUT=/some/folder.
    const out = process.env.KTRADER_PDF_OUT
    if (out)
      for (const money of ["real", "paper"] as const) {
        const one = await ready({ ...ALL, money })
        writeFileSync(
          `${out}/${fileName(one)}.pdf`,
          await statementPdf(one, NOW)
        )
      }
    expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-")
    const pdf = await PDFDocument.load(bytes)
    expect(pdf.getPageCount()).toBeGreaterThan(1)
    expect(pdf.getTitle()).toBe(
      "ktrader account statement, Dec 1, 2026 to Jan 2, 2027"
    )
  })

  it("is longer with the cash than without it", async () => {
    const [plain, full] = await Promise.all([
      statementPdf(await ready(), NOW),
      statementPdf(await ready(ALL), NOW),
    ])
    const pages = async (bytes: Uint8Array): Promise<number> =>
      (await PDFDocument.load(bytes)).getPageCount()
    expect(await pages(full)).toBeGreaterThan(await pages(plain))
  })

  it("says in its name when the money was play money", async () => {
    expect(fileName(await ready())).toBe(
      "ktrader-statement-2026-12-01-to-2027-01-02"
    )
    expect(fileName(await ready({ money: "paper" }))).toBe(
      "ktrader-statement-paper-2026-12-01-to-2027-01-02"
    )
  })
})

const sections = ({ blocks }: ReturnType<typeof statementReport>): string[] =>
  blocks.flatMap((one) =>
    one.type === "heading" && one.level === 1 ? [one.text] : []
  )

describe("the statement in the blocks of a report", () => {
  it("is laid out by the template of every report, from the numbers of the statement", async () => {
    const one = await ready(ALL)
    const { statement } = one
    const report = statementReport(one, { madeTs: NOW })
    expect(sections(report)).toEqual([
      ...["Summary", "Account balance", "Trading performance"],
      ...["Profit by day and by group", "Open at the end of the period"],
      ...["Payments in and out", "Trades", "Trade confirmations"],
      ...["Cash activity", "What the numbers mean"],
    ])
    const rows = report.blocks.flatMap((block) =>
      block.type === "table" ? [block.rows.length] : []
    )
    expect(rows).toEqual(
      expect.arrayContaining([
        statement.days.length,
        statement.trades.length,
        statement.confirms.length,
        statement.ledger?.length,
        METRICS.length,
      ])
    )
  })

  it("shows no amount of cash and no payment unless it was asked for", async () => {
    const report = statementReport(await ready(), { madeTs: NOW })
    expect(sections(report)).not.toEqual(
      expect.arrayContaining(["Account balance"])
    )
    expect(JSON.stringify(report)).not.toMatch(
      /Balance at the|Bank transfer|Withdrawal"/
    )
  })

  it("has a balance whose lines add up to the last one", async () => {
    for (const money of ["real", "paper"] as const) {
      const { statement } = await ready({ ...ALL, money })
      const cash = statement.cash
      if (!cash) throw new Error("No cash.")
      expect(
        (cash.opening ?? 0) +
          (cash.started + cash.deposits - cash.depositFees - cash.withdrawals) +
          (cash.credits + cash.interest + cash.moves + cash.trading) +
          (cash.unexplained ?? 0)
      ).toBe(cash.closing)
    }
  })

  it("says on every page that paper is simulated, and is no document of Kalshi and no tax form", async () => {
    const paper = statementReport(await ready({ ...ALL, money: "paper" }), {
      madeTs: NOW,
    })
    expect(paper.mark).toBe(PAPER_MARK)
    expect(statementReport(await ready(ALL), { madeTs: NOW }).mark).toBe(
      undefined
    )
    for (const money of ["real", "paper"] as const) {
      const { blocks } = statementReport(await ready({ money }), {
        madeTs: NOW,
      })
      expect(blocks.at(-1)).toMatchObject({
        type: "note",
        text: expect.stringMatching(
          /Prepared by ktrader.*no document of Kalshi and no tax form/
        ),
      })
    }
  })

  it("keeps the newest lines of a list and says how many are left", async () => {
    const one = await ready(ALL)
    const { blocks } = statementReport(one, { madeTs: NOW, most: 10 })
    const long = blocks.flatMap((block) =>
      block.type === "table" && block.columns[0]?.label === "Bought, ended"
        ? [[block.rows.length, block.left]]
        : []
    )
    expect(long).toEqual([[10, one.statement.trades.length - 10]])
  })
})
