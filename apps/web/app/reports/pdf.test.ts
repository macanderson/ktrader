import { writeFileSync } from "node:fs"

import { statementOf } from "@ktrader/core/records/statement"
import { PDFDocument } from "pdf-lib"
import { describe, expect, it } from "vitest"

import { sampleLedger } from "../../e2e/reports-samples"

import { statementPdf, statementReport } from "./pdf"

const NOW = Date.UTC(2027, 0, 2, 20)
const LEDGER = sampleLedger("reports-account", NOW)

const made = (manual: boolean, balances: boolean) =>
  statementPdf(
    statementOf(LEDGER, {
      ...{ from: "2026-12-01", to: "2027-01-02", manual, balances },
    }),
    NOW
  )

describe("the statement as a PDF", () => {
  it("is a PDF of several pages with the days in its title", async () => {
    const bytes = await made(false, false)
    // For a look at it: KTRADER_PDF_OUT=/some/file.pdf.
    if (process.env.KTRADER_PDF_OUT)
      writeFileSync(process.env.KTRADER_PDF_OUT, await made(true, true))
    expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-")
    const pdf = await PDFDocument.load(bytes)
    expect(pdf.getPageCount()).toBeGreaterThan(1)
    expect(pdf.getTitle()).toBe("ktrader statement, Dec 1, 2026 to Jan 2, 2027")
  })

  it("is longer with the cash than without it", async () => {
    const [plain, full] = await Promise.all([
      made(false, false),
      made(true, true),
    ])
    const pages = async (bytes: Uint8Array): Promise<number> =>
      (await PDFDocument.load(bytes)).getPageCount()
    expect(await pages(full)).toBeGreaterThan(await pages(plain))
  })

  it("is laid out by the template of every report, from the numbers of the statement", () => {
    const statement = statementOf(LEDGER, {
      ...{ from: "2026-12-01", to: "2027-01-02", manual: true, balances: true },
    })
    const report = statementReport(statement, NOW)
    expect(
      report.blocks.flatMap((one) => (one.type === "heading" ? one.text : []))
    ).toEqual([
      ...["Summary", "Cash", "Profit by day", "Profit by kind of contract"],
      ...["Trades", "Trade confirmations", "Cash activity"],
    ])
    const rows = report.blocks.flatMap((one) =>
      one.type === "table" ? [one.rows.length] : []
    )
    expect(rows).toEqual(
      expect.arrayContaining([
        statement.days.length,
        statement.trades.length,
        statement.confirms.length,
      ])
    )
  })
})
