import type { TradeStats } from "@ktrader/core/records/bot-trades"

import { paidDollars } from "@/app/bot/small-money"
import { DataTable } from "@/components/data-table"
import { Money } from "@/components/money"

/** `trades` is the count that the tiles beside this table show under the same name. */
type Sums = Pick<TradeStats, "net" | "fees"> & { trades: number }

/** What the chosen contracts made, beside what all of them made. Both are the server's numbers. */
export function ChoiceSums({
  words,
  chosen,
  every,
}: {
  /** What is chosen: `choiceWords`. */
  words: string
  chosen: Sums
  every: Sums
}) {
  return (
    <DataTable
      caption="The chosen contracts beside all contracts"
      rows={[
        { name: words, sums: chosen },
        { name: "All contracts", sums: every },
      ]}
      keyOf={({ name }) => name}
      columns={[
        {
          head: "Contracts",
          cell: ({ name }) => <span className="font-medium">{name}</span>,
        },
        {
          head: "Trades",
          numeric: true,
          cell: ({ sums }) => sums.trades.toLocaleString("en-US"),
        },
        {
          head: "Profit",
          numeric: true,
          cell: ({ sums }) => <Money amount={sums.net} />,
        },
        {
          head: "Fees",
          numeric: true,
          cell: ({ sums }) => paidDollars(sums.fees),
        },
      ]}
    />
  )
}
