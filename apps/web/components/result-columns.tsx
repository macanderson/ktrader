import { EdgeVerdict } from "@ktrader/ui/kit/edge-verdict"

import { foundWords, ratioWords } from "@/app/bots/against-words"
import type { RunLine } from "@/app/bots/api"

import type { Column } from "./data-table"
import { Money } from "./money"

const Unknown = ({ words }: { words: string }) => (
  <span className="text-muted-foreground">{words}</span>
)

/** What a run made, in a table of runs, of bots or of strategies: the trades that it found of those that the tests expect, the profit, and how both compare. */
export const resultColumns = <Row,>(
  /** Null for a row without a run. */
  of: (row: Row) => Pick<RunLine, "totals" | "against"> | null
): Column<Row>[] => [
  {
    head: "Trades",
    numeric: true,
    cell: (row) => {
      const run = of(row)
      if (run === null) return <Unknown words="No run" />
      const { totals } = run
      const against = run.against === "no_strategy" ? null : run.against
      return against?.trades ? (
        <>
          <span className="block">{ratioWords(against.trades)}</span>
          <span className="block text-xs text-muted-foreground">
            {foundWords(against.trades)}
          </span>
        </>
      ) : (
        (totals.stats.settled + totals.open.trades).toLocaleString("en-US")
      )
    },
  },
  {
    head: "Profit",
    numeric: true,
    cell: (row) => {
      const run = of(row)
      return run && <Money amount={run.totals.stats.net} />
    },
  },
  {
    head: "Against the tests",
    wideOnly: true,
    numeric: true,
    cell: (row) => {
      const run = of(row)
      if (run === null) return null
      return run.against === null ? (
        <Unknown words="Not known" />
      ) : run.against === "no_strategy" ? (
        <Unknown words="No strategy" />
      ) : (
        <EdgeVerdict kind={run.against.profit.kind} />
      )
    },
  },
]
