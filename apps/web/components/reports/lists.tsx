"use client"

import type { Statement } from "@ktrader/core/records/statement"
import type { CashLine } from "@ktrader/core/records/statement-cash"
import { Button } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { cents, contracts, dollars, percent } from "@ktrader/ui/lib/format"
import * as React from "react"

import { paidDollars } from "@/app/bot/small-money"
import { momentWords } from "@/app/bot/words"
import {
  byWords,
  confirmWords,
  lineWords,
  outcomeWord,
  sideWords,
} from "@/app/reports/words"
import { type Column, DataTable } from "@/components/data-table"
import { Money } from "@/components/money"
import { tickerName } from "@/lib/records"

/** As many lines as are shown at first, and with each press more. */
const PAGE = 25

const Small = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-xs font-normal text-muted-foreground tabular-nums">
    {children}
  </span>
)

/** A table of which the newest lines are shown, and more with each press. */
function Paged<Row>({
  caption,
  rows,
  columns,
  keyOf,
  empty,
}: {
  caption: string
  /** The oldest first, as a statement has them. */
  rows: readonly Row[]
  columns: Column<Row>[]
  keyOf: (row: Row) => string
  empty: string
}) {
  const [shown, setShown] = React.useState(PAGE)
  const newest = React.useMemo(() => [...rows].reverse(), [rows])
  if (rows.length === 0)
    return (
      <EmptyState
        size="small"
        title={empty}
        description="Pick a longer time frame to see more."
      />
    )
  return (
    <>
      <DataTable
        caption={caption}
        rows={newest.slice(0, shown)}
        columns={columns}
        keyOf={keyOf}
      />
      {shown < newest.length && (
        <p className="mt-4 flex items-center gap-4">
          <Button
            variant="outline"
            onClick={() => setShown((count) => count + PAGE)}
          >
            Show {Math.min(PAGE, newest.length - shown)} more
          </Button>
          <span className="text-ui text-muted-foreground tabular-nums">
            {shown} of {newest.length}
          </span>
        </p>
      )}
    </>
  )
}

type Trade = Statement["trades"][number]
type Confirm = Statement["confirms"][number]

const tradeColumns = (showsWho: boolean): Column<Trade>[] => [
  {
    head: "Market",
    cell: (trade) => (
      <>
        {tickerName(trade.ticker)}
        <Small>
          {momentWords(trade.ts)}
          <span className="@min-[34rem]/table:hidden">
            {" · "}
            {sideWords(trade)} {contracts(trade.qty)} at {cents(trade.price, 1)}
          </span>
        </Small>
      </>
    ),
  },
  {
    head: "Bought",
    wideOnly: true,
    cell: (trade) => (
      <>
        {contracts(trade.qty)} {sideWords(trade)}
        <Small>at {cents(trade.price, 1)} each</Small>
      </>
    ),
  },
  {
    head: "Paid",
    numeric: true,
    wideOnly: true,
    cell: ({ paid, fees }) => (
      <>
        {dollars(paid)}
        <Small>{paidDollars(fees)} fees</Small>
      </>
    ),
  },
  {
    head: "Ended",
    wideOnly: true,
    cell: (trade) => (
      <>
        {outcomeWord(trade)}
        {showsWho && <Small>{byWords(trade.by)}</Small>}
      </>
    ),
  },
  {
    head: "Profit",
    numeric: true,
    cell: ({ pnl }) =>
      pnl === null ? (
        <span className="text-muted-foreground">Open</span>
      ) : (
        <Money amount={pnl} />
      ),
  },
]

const confirmColumns = (
  showsWho: boolean,
  showsBalance: boolean
): Column<Confirm>[] => [
  {
    head: "Trade",
    cell: (line) => (
      <>
        {confirmWords(line)}{" "}
        <span className="font-normal">at {cents(line.price, 1)}</span>
        <Small>{tickerName(line.ticker)}</Small>
      </>
    ),
  },
  {
    head: "Time",
    wideOnly: true,
    cell: ({ ts, maker }) => (
      <>
        {momentWords(ts)}
        <Small>{maker ? "Maker" : "Taker"}</Small>
      </>
    ),
  },
  {
    head: "Order",
    wideOnly: true,
    cell: ({ orderId, by }) => (
      <>
        <span className="font-mono text-xs">{orderId.slice(0, 8)}</span>
        {showsWho && <Small>{byWords(by)}</Small>}
      </>
    ),
  },
  {
    head: "Fee",
    numeric: true,
    wideOnly: true,
    cell: ({ fee }) => paidDollars(fee),
  },
  {
    head: "Amount",
    numeric: true,
    cell: ({ cash, balance }) => (
      <>
        <Money amount={cash} />
        {showsBalance && balance !== null && (
          <Small>{dollars(balance)} after</Small>
        )}
      </>
    ),
  },
]

const CASH_COLUMNS: Column<CashLine>[] = [
  {
    head: "Entry",
    cell: (line) => {
      const [what, about] = lineWords(line)
      return (
        <>
          {what}
          <Small>{about}</Small>
        </>
      )
    },
  },
  { head: "Time", wideOnly: true, cell: ({ ts }) => momentWords(ts) },
  {
    head: "Fee",
    numeric: true,
    wideOnly: true,
    cell: ({ fee }) => (fee === 0 ? "" : paidDollars(fee)),
  },
  {
    head: "Amount",
    numeric: true,
    cell: ({ cash }) => <Money amount={cash} />,
  },
  {
    head: "Balance",
    numeric: true,
    cell: ({ balance }) => (balance === null ? "" : dollars(balance)),
  },
]

const SERIES_COLUMNS: Column<Statement["series"][number]>[] = [
  { head: "Series at Kalshi", cell: ({ series }) => series },
  { head: "Trades", numeric: true, cell: ({ trades }) => String(trades) },
  {
    head: "Won",
    numeric: true,
    wideOnly: true,
    cell: ({ wins, trades }) => (
      <>
        {wins}
        <Small>{trades === 0 ? "" : percent(wins / trades)}</Small>
      </>
    ),
  },
  {
    head: "Paid",
    numeric: true,
    wideOnly: true,
    cell: ({ paid }) => dollars(paid),
  },
  {
    head: "Fees",
    numeric: true,
    wideOnly: true,
    cell: ({ fees }) => paidDollars(fees),
  },
  { head: "Profit", numeric: true, cell: ({ net }) => <Money amount={net} /> },
]

/** Which kinds of contract the profit came from. */
export function BySeries({ series }: Pick<Statement, "series">) {
  return (
    <Panel
      title="By kind of contract"
      explain="The trades with a result, sorted by Kalshi's name for the kind of contract. The kind with the most profit comes first."
    >
      {series.length === 0 ? (
        <EmptyState
          size="small"
          title="No trade with a result"
          description="Pick a longer time frame to see more."
        />
      ) : (
        <DataTable
          caption="Profit by kind of contract"
          rows={series}
          columns={SERIES_COLUMNS}
          keyOf={({ series: name }) => name}
        />
      )}
    </Panel>
  )
}

type List = "trades" | "confirms" | "cash"

/** The three lists of a statement: each market, each fill, and each line of the cash. */
export function Lists({ statement }: { statement: Statement }) {
  const { trades, confirms, ledger, manual, balances, tellsManual } = statement
  const [asked, setAsked] = React.useState<List>("trades")
  const list = asked === "cash" && ledger === null ? "trades" : asked
  const showsWho = manual && tellsManual
  return (
    <Panel
      title="Every trade"
      explain="Trades: one line for each market, with all of its orders together. Confirmations: one line for each fill, as Kalshi reports it. Cash: every line that moved money, with the balance after it."
    >
      <div className="-mx-4 mb-4 overflow-x-auto px-4 md:mx-0 md:px-0">
        <Segmented<List>
          label="Which list"
          className="w-max"
          value={list}
          onChange={setAsked}
          segments={[
            { value: "trades", label: `Trades (${trades.length})` },
            { value: "confirms", label: `Confirmations (${confirms.length})` },
            ...(ledger === null
              ? []
              : [{ value: "cash" as const, label: `Cash (${ledger.length})` }]),
          ]}
        />
      </div>
      {list === "trades" && (
        <Paged
          key="trades"
          caption="Trades of the time frame, newest first"
          rows={trades}
          columns={tradeColumns(showsWho)}
          keyOf={({ ticker }) => ticker}
          empty="No trade in this time frame"
        />
      )}
      {list === "confirms" && (
        <Paged
          key="confirms"
          caption="Trade confirmations of the time frame, newest first"
          rows={confirms}
          columns={confirmColumns(showsWho, balances)}
          keyOf={({ id }) => id}
          empty="No fill in this time frame"
        />
      )}
      {list === "cash" && ledger !== null && (
        <Paged
          key="cash"
          caption="Every line that moved cash, newest first"
          rows={ledger}
          columns={CASH_COLUMNS}
          keyOf={({ kind, id }) => `${kind} ${id}`}
          empty="No line in this time frame"
        />
      )}
    </Panel>
  )
}
