/** The statement as the bytes of a PDF: the report of `report.ts`, laid out by the template of every report. */
import { paperOf } from "@ktrader/reports/paper/document"
import { pdfOf } from "@ktrader/reports/paper/pdf"

import type { ReadyStatement } from "./api"
import { statementReport } from "./report"

/** @param madeTs When somebody asked for it. */
export const statementPdf = (
  ready: ReadyStatement,
  madeTs: number
): Promise<Uint8Array> => pdfOf(paperOf(statementReport(ready, { madeTs })))

/** "ktrader-statement-2026-12-01-to-2026-12-31", with "paper" where the money was play money. */
export const fileName = ({
  money,
  statement: {
    period: { from, to },
  },
}: Pick<ReadyStatement, "money" | "statement">): string =>
  `ktrader-statement-${money === "paper" ? "paper-" : ""}${from}-to-${to}`
