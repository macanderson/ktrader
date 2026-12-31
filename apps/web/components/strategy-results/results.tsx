import { PRICE_ONE } from "@ktrader/core/units"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { Explain } from "@ktrader/ui/kit/explain"
import { ScrollBox } from "@ktrader/ui/kit/scroll-box"
import {
  decimal,
  eachDollars,
  percent,
  rangeEach,
  signedDollars,
  signedEachDollars,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import type { Route } from "next"

import type { BotSide } from "@/app/bot/side"
import type { StrategyRow } from "@/app/strategies/load"
import { MoreLink } from "@/components/more-link"

import { KScoresView } from "./k-scores"

import {
  backtestWords,
  comparisons,
  isFollowed,
  moneyWords,
  newestTest,
  noScoresWords,
  type ResultLine,
  resultLines,
  scoresOf,
  testAddress,
  testWords,
  tradingWords,
} from "./words"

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

const Unknown = () => (
  <span className="text-faint">
    <span aria-hidden="true">–</span>
    <span className="sr-only">not known yet</span>
  </span>
)

/** What every line says, the most telling number first. */
const COLUMNS: {
  name: string
  cell: (line: ResultLine) => React.ReactNode
}[] = [
  {
    name: "Profit a contract",
    cell: ({ stats: { net } }) => (
      <Made amount={net} words={signedEachDollars(net)} />
    ),
  },
  {
    // Where the true average can lie. One day cannot say that, nor can days whose margin reaches the whole dollar.
    name: "Most likely",
    cell: ({ stats: { net, margin, days } }) =>
      days < 2 || margin >= PRICE_ONE ? <Unknown /> : rangeEach(net, margin),
  },
  {
    name: "Profit in all",
    cell: ({ stats: { pnl } }) => (
      <Made amount={pnl} words={signedDollars(pnl)} />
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

/**
 * The first cell of a line stays in view while a narrow screen scrolls the numbers
 * sideways, so every number keeps its name. `--results-surface` is the colour behind
 * the block where that is not the page's own.
 */
const NAME_CELL =
  "sticky left-0 z-10 bg-[var(--results-surface,var(--background))] pr-2"

/**
 * What is known about one strategy, the same on every page: what its tests say on each
 * coin, what each bot made with it there, whether the two agree, and who trades it.
 */
export function StrategyResults({
  row,
  title,
  side,
}: {
  row: StrategyRow
  /** What the strategy is called in the heading above. It names the table for whoever lands on it by keyboard. */
  title: string
  /** The bot that the comparison is about. The one with more to say when it is left out. */
  side?: BotSide
}) {
  const lines = resultLines(row)
  const backtests = backtestWords(row.backtested)
  const money = moneyWords(row)
  const isNightly = newestTest(row)?.kind === "nightly"
  const followed = isFollowed(row)
  const scores = scoresOf(row)
  // A table without a line says less than the sentence above it.
  const hasNumbers = lines.length > 0
  return (
    <div className="@container/results min-w-0">
      <div
        className={cn(
          "grid gap-x-12 gap-y-4",
          hasNumbers &&
            "@5xl/results:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)] @5xl/results:grid-rows-[auto_1fr]"
        )}
      >
        <div className="grid max-w-[75ch] content-start gap-1.5">
          {money !== null && (
            <p>
              <span className="text-lg headline">{money.became}</span>{" "}
              <span className="text-ui text-muted-foreground">
                {money.where}
              </span>
            </p>
          )}
          <div className="flex items-start gap-1">
            <p>{testWords(row)}</p>
            {followed && (
              <Explain about="the test">
                The test buys one contract at a time. The bots buy the size that
                you set.
              </Explain>
            )}
          </div>
          {scores !== null ? (
            <KScoresView scores={scores} />
          ) : (
            <p className="text-ui text-muted-foreground">
              {noScoresWords(row)}
            </p>
          )}
        </div>
        {hasNumbers && (
          <ScrollBox
            label={`Results of ${title}`}
            className="border-y @5xl/results:row-span-2"
          >
            <table className="w-full text-ui">
              <caption className="sr-only">
                What the test says and what each bot made on each coin, after
                fees
              </caption>
              <thead className="text-muted-foreground">
                <tr className="[&>th]:py-2 [&>th]:font-medium">
                  <th scope="col" className={cn(NAME_CELL, "text-left")}>
                    <span className="sr-only">Whose result</span>
                  </th>
                  {COLUMNS.map(({ name }) => (
                    <th
                      key={name}
                      scope="col"
                      className="pl-4 text-right align-bottom"
                    >
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y border-t">
                {lines.map((line) => (
                  <tr key={line.key} className="[&>*]:py-2">
                    <th
                      scope="row"
                      className={cn(
                        NAME_CELL,
                        "min-w-40 text-left font-normal"
                      )}
                    >
                      {line.name}
                    </th>
                    {COLUMNS.map(({ name, cell }) => (
                      <td
                        key={name}
                        className="pl-4 text-right whitespace-nowrap tabular-nums"
                      >
                        {cell(line)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollBox>
        )}
        <div className="grid max-w-[75ch] content-start gap-1.5 text-ui">
          {hasNumbers &&
            comparisons(row, side).map((words) => (
              <p key={words} className="font-medium">
                {words}
              </p>
            ))}
          <p>{tradingWords(row)}</p>
          {row.stakes.map((line) => (
            <p key={line} className="figure">
              {line}
            </p>
          ))}
          {backtests !== null && (followed || isNightly) && (
            <p className="text-muted-foreground">{backtests}</p>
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
