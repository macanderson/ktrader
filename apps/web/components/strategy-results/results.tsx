import type { BacktestStats } from "@ktrader/core"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import {
  decimal,
  eachDollars,
  percent,
  signedEachDollars,
  signedPlainDollars,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import type { Route } from "next"

import type { BotSide } from "@/app/bot/side"
import type { StrategyRow, Traded } from "@/app/strategies/load"
import { MoreLink } from "@/components/more-link"

import {
  backtestWords,
  comparedSide,
  compareWords,
  comparisonOf,
  moneyWords,
  testAddress,
  testOf,
  testWords,
  tradingWords,
} from "./words"

/** One column: a test or a bot. Null where there is nothing to say yet. */
interface Column {
  name: string
  stats: BacktestStats | null
  tradesADay: number | null
}

const botColumn = (name: string, traded: Traded | null): Column => ({
  name,
  stats: traded && traded.each.trades > 0 ? traded.each : null,
  tradesADay: traded?.tradesADay ?? null,
})

/** Money with its sign, its mark and its colour. */
function Made({ amount, words }: { amount: number; words: string }) {
  const direction = directionOf(amount)
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 font-medium",
        DIRECTION_TEXT[direction]
      )}
    >
      <DirectionMark direction={direction} className="size-[0.6em]" />
      {words}
    </span>
  )
}

const ROWS: {
  name: string
  cell: (column: Column & { stats: BacktestStats }) => React.ReactNode
}[] = [
  {
    name: "Profit a contract",
    cell: ({ stats: { net } }) => (
      <Made amount={net} words={signedEachDollars(net)} />
    ),
  },
  {
    name: "Profit in all",
    cell: ({ stats: { pnl } }) => (
      <Made amount={pnl} words={signedPlainDollars(pnl)} />
    ),
  },
  {
    name: "Trades",
    cell: ({ stats: { trades } }) => trades.toLocaleString("en-US"),
  },
  {
    name: "Trades a day",
    cell: ({ tradesADay }) =>
      tradesADay === null ? <Unknown /> : decimal(tradesADay, 1),
  },
  { name: "Won", cell: ({ stats: { winRate } }) => percent(winRate) },
  {
    name: "Paid a contract",
    cell: ({ stats: { avgPaid } }) => eachDollars(avgPaid, 2),
  },
]

const Unknown = () => (
  <span className="text-faint">
    <span aria-hidden="true">–</span>
    <span className="sr-only">not known yet</span>
  </span>
)

/**
 * What is known about one strategy, the same on every page: what its tests say, what
 * each bot made with it, whether the two agree, and who trades it.
 */
export function StrategyResults({
  row,
  side,
}: {
  row: StrategyRow
  /** The bot that the comparison is about. The one with more to say when it is left out. */
  side?: BotSide
}) {
  const test = testOf(row)
  const about = side ?? comparedSide(row)
  const backtests = backtestWords(row.backtested)
  const money = moneyWords(row.backtested)
  const columns: Column[] = [
    {
      name: "Test",
      stats: test?.stats ?? null,
      tradesADay: test?.tradesADay ?? null,
    },
    botColumn("Paper bot", row.traded.paper),
    botColumn("Real money", row.traded.real),
  ]
  // A table of nothing but dashes says less than the sentence above it.
  const hasNumbers = columns.some(({ stats }) => stats !== null)
  return (
    <div className="@container/results min-w-0">
      <div
        className={cn(
          "grid gap-x-12 gap-y-4",
          hasNumbers &&
            "@4xl/results:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] @4xl/results:grid-rows-[auto_1fr]"
        )}
      >
        <div className="grid max-w-[75ch] content-start gap-1.5">
          {money !== null && (
            <p>
              <span className="text-lg headline">{money}</span>{" "}
              <span className="text-ui text-muted-foreground">
                in the newest backtest, with the trade size picked there
              </span>
            </p>
          )}
          <p>{testWords(row)}</p>
        </div>
        {hasNumbers && (
          <div className="overflow-x-auto border-y @4xl/results:row-span-2">
            <table className="w-full text-ui">
              <caption className="sr-only">
                What the test says and what each bot made, after fees
              </caption>
              <thead className="text-muted-foreground">
                <tr className="[&>th]:py-2 [&>th]:font-medium">
                  <th scope="col" className="text-left">
                    <span className="sr-only">Result</span>
                  </th>
                  {columns.map(({ name }) => (
                    <th
                      key={name}
                      scope="col"
                      className="w-1/4 pl-3 text-right"
                    >
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y border-t">
                {ROWS.map(({ name, cell }) => (
                  <tr key={name} className="[&>*]:py-2">
                    <th
                      scope="row"
                      className="text-left font-normal text-muted-foreground"
                    >
                      {name}
                    </th>
                    {columns.map((column) => (
                      <td
                        key={column.name}
                        className="pl-3 text-right whitespace-nowrap tabular-nums"
                      >
                        {column.stats === null ? (
                          <Unknown />
                        ) : (
                          cell({ ...column, stats: column.stats })
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="grid max-w-[75ch] content-start gap-1.5 text-ui">
          {hasNumbers && (
            <p className="font-medium">
              {compareWords(comparisonOf(row, about), about)}
            </p>
          )}
          <p>{tradingWords(row)}</p>
          {backtests !== null && test?.kind === "followed" && (
            <p className="text-muted-foreground">{backtests}</p>
          )}
          {test?.kind === "followed" && (
            <p className="text-muted-foreground">
              The test buys one contract at a time. The bots buy the size that
              you set.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

/** The way to the Backtest page with this rule loaded. Nothing for a rule that it cannot find by a name. */
export function TestLink({ strategy }: { strategy: StrategyRow["ref"] }) {
  const address = testAddress(strategy)
  return address === null ? null : (
    <MoreLink href={address as Route}>Test it</MoreLink>
  )
}
