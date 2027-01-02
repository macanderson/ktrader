"use client"

import type { OpenPosition } from "@ktrader/core/records/statement-trades"
import { AgainstTestChart } from "@ktrader/ui/kit/against-test-chart"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Explain } from "@ktrader/ui/kit/explain"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { contracts, dollars, percent } from "@ktrader/ui/lib/format"
import * as React from "react"

import { paidDollars } from "@/app/bot/small-money"
import { momentWords } from "@/app/bot/words"
import type { ReadyStatement } from "@/app/reports/api"
import {
  balanceRows,
  type GroupTable,
  groupTables,
  meaningOf,
  type NumberRow,
  tradingRows,
} from "@/app/reports/numbers"
import { noonOf } from "@/app/reports/words"
import { type Column, DataTable } from "@/components/data-table"
import { Money } from "@/components/money"
import { SwipeRow } from "@/components/swipe-row"
import { sideOn, tickerName } from "@/lib/records"

/** A name, its value and what has to be said about it, with the meaning behind an icon. */
function Numbers({
  rows,
  caption,
  head,
}: {
  rows: readonly NumberRow[]
  caption: string
  head: string
}) {
  return (
    <DataTable
      caption={caption}
      rows={rows}
      keyOf={([name]) => name}
      columns={[
        {
          head,
          cell: ([name, , note]) => {
            const meaning = meaningOf(name)
            return (
              <>
                <span className="inline-flex items-center gap-1">
                  {name}
                  {meaning && <Explain about={name}>{meaning}</Explain>}
                </span>
                {note && (
                  <span className="block text-xs font-normal text-muted-foreground tabular-nums">
                    {note}
                  </span>
                )}
              </>
            )
          },
        },
        { head: "Amount", numeric: true, cell: ([, value]) => value },
      ]}
    />
  )
}

/** The cash of the period, line by line. Only there when the statement shows balances. */
export function Cash({
  ready: { statement, money },
  children,
}: {
  ready: ReadyStatement
  children?: React.ReactNode
}) {
  const { cash, period } = statement
  if (!cash) return null
  const isPaper = money === "paper"
  return (
    <Panel
      title="Cash"
      explain={
        isPaper
          ? "The play money of these bots. It began with what each bot was given, and every fill and every market that paid moved it."
          : "The cash of all your accounts at Kalshi together. Kalshi tells what the account holds now, so earlier balances are worked out backwards from today, line by line. The profit above is after fees. Here the fees have a line of their own."
      }
      fact={
        cash.unexplainedBefore
          ? `The balance at the start holds ${paidDollars(cash.unexplainedBefore)} from before this time frame that no list of the account explains.`
          : undefined
      }
    >
      <Numbers
        rows={balanceRows(cash, period, isPaper)}
        caption="The balance from the start of the time frame to its end"
        head="Cash of the account"
      />
      {children}
    </Panel>
  )
}

/** Every number about the trades, whatever the account held. */
export const TradingNumbers = ({ ready }: { ready: ReadyStatement }) => (
  <Panel
    title="Trading performance"
    explain="How the trades did, whatever the account held and whoever paid in. One trade is one market, with all of its orders together. It counts once its result is known, and on the day of its last fill."
  >
    <Numbers
      rows={tradingRows(ready)}
      caption="Every number about the trades"
      head="Trades with a result"
    />
  </Panel>
)

const groupColumns = (head: string): Column<GroupTable["rows"][number]>[] => [
  { head, cell: ({ label }) => label },
  { head: "Trades", numeric: true, cell: ({ trades }) => String(trades) },
  {
    head: "Won",
    ...{ numeric: true, wideOnly: true },
    cell: ({ wins, trades }) => percent(wins / trades),
  },
  {
    head: "Paid",
    ...{ numeric: true, wideOnly: true },
    cell: ({ paid }) => dollars(paid),
  },
  {
    head: "Fees",
    ...{ numeric: true, wideOnly: true },
    cell: ({ fees }) => paidDollars(fees),
  },
  { head: "Profit", numeric: true, cell: ({ net }) => <Money amount={net} /> },
]

/** Where the profit came from: by strategy, by coin, by hour and so on. */
export function Groups({ ready }: { ready: ReadyStatement }) {
  const tables = groupTables(ready)
  const [asked, setAsked] = React.useState<GroupTable["grouping"]>("strategy")
  const shown = tables.find(({ grouping }) => grouping === asked) ?? tables[0]
  return (
    <Panel
      title="Where the profit came from"
      explain="The trades with a result, sorted into groups. A trade is in the hour of New York in which it was first bought, and in the group of the price that its contracts cost on average."
    >
      {shown ? (
        <>
          <SwipeRow className="mb-4">
            <Segmented
              label="Groups"
              className="w-max"
              value={shown.grouping}
              onChange={setAsked}
              segments={tables.map(({ grouping, title }) => ({
                ...{ value: grouping, label: title },
              }))}
            />
          </SwipeRow>
          <DataTable
            caption={`Profit ${shown.title.toLowerCase()}`}
            rows={shown.rows}
            columns={groupColumns(shown.head)}
            keyOf={({ name }) => name}
          />
        </>
      ) : (
        <EmptyState
          size="small"
          title="No trade with a result"
          description="Pick a longer time frame to see more."
        />
      )}
    </Panel>
  )
}

const OPEN_COLUMNS: Column<OpenPosition>[] = [
  {
    head: "Market",
    cell: ({ ticker, entryTs }) => (
      <>
        {tickerName(ticker)}
        <span className="block text-xs font-normal text-muted-foreground tabular-nums">
          {momentWords(entryTs)}
        </span>
      </>
    ),
  },
  {
    head: "Held",
    cell: ({ ticker, side, qty }) =>
      `${contracts(qty)} ${sideOn(ticker, side)}`,
  },
  { head: "Cost", numeric: true, cell: ({ cost }) => dollars(cost) },
  {
    head: "Worth then",
    numeric: true,
    cell: ({ value }) => (value === null ? "Not known" : dollars(value)),
  },
]

/** What was still held when the time frame ended. Not there when nothing was. */
export const OpenThen = ({ ready }: { ready: ReadyStatement }) =>
  ready.statement.open.length === 0 ? null : (
    <Panel
      title="Open at the end"
      explain="Contracts that were held when the time frame ended, with what they could have been sold for then, before fees. They are in no profit of this page yet."
    >
      <DataTable
        caption="Contracts held at the end of the time frame"
        rows={ready.statement.open}
        columns={OPEN_COLUMNS}
        keyOf={({ ticker, bot, side }) => `${ticker} ${bot} ${side}`}
      />
    </Panel>
  )

/** What the bots made beside what the tests of its strategies had promised. */
export const LiveAgainstTests = ({
  ready: { tests, money },
}: {
  ready: ReadyStatement
}) =>
  tests && (
    <Panel
      title="Live against the tests"
      explain="What the trades made beside what the tests of their strategies had promised before each day, for the same contracts."
    >
      <AgainstTestChart
        label={money === "real" ? "Real money" : "Paper money"}
        points={tests.days.map(({ day, made, promised }) => ({
          ...{ ts: noonOf(day), made, promised },
        }))}
      />
    </Panel>
  )
