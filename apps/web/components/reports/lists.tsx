"use client"

import type { Statement } from "@ktrader/core/records/statement"
import type {
  CashLine,
  TransferLine,
} from "@ktrader/core/records/statement-cash"
import { Button } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { cents, contracts, dollars } from "@ktrader/ui/lib/format"
import * as React from "react"

import { paidDollars } from "@/app/bot/small-money"
import { momentWords } from "@/app/bot/words"
import type { ReadyStatement, StatementBot } from "@/app/reports/api"
import {
  byWords,
  confirmWords,
  isTransfer,
  lineWords,
  makerWords,
  outcomeWord,
  sideWords,
  sourceWords,
  stateWords,
  transferWords,
} from "@/app/reports/words"
import { type Column, DataTable } from "@/components/data-table"
import { Money } from "@/components/money"
import { SwipeRow } from "@/components/swipe-row"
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

const tradeColumns = (bots: readonly StatementBot[]): Column<Trade>[] => [
  {
    head: "Market",
    cell: (trade) => (
      <>
        {tickerName(trade.ticker)}
        <Small>
          {momentWords(trade.entryTs)}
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
        {trade.exitTs !== null && <Small>{momentWords(trade.exitTs)}</Small>}
      </>
    ),
  },
  {
    head: "Made by",
    wideOnly: true,
    cell: (trade) => makerWords(trade, bots),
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

const paymentColumns = (isPaper: boolean): Column<TransferLine>[] => [
  {
    head: "Payment",
    cell: (line) => {
      const [what, how] = transferWords(line)
      return (
        <>
          {what}
          <Small>{how}</Small>
        </>
      )
    },
  },
  { head: "Time", wideOnly: true, cell: ({ ts }) => momentWords(ts) },
  {
    head: "State",
    cell: (line) => (
      <>
        {stateWords(line)}
        <Small>{sourceWords(line, isPaper)}</Small>
      </>
    ),
  },
  {
    head: "Amount",
    numeric: true,
    cell: ({ amount, fee }) => (
      <>
        {dollars(amount)}
        {fee !== 0 && <Small>{paidDollars(fee)} fee</Small>}
      </>
    ),
  },
  {
    head: "In the balance",
    numeric: true,
    cell: ({ cash }) => <Money amount={cash} />,
  },
]

type List = "trades" | "confirms" | "payments" | "cash"

/** The lists of a statement: each market, each fill, each payment in or out, and each line of the cash. */
export function Lists({
  ready: { statement, bots, money },
}: {
  ready: ReadyStatement
}) {
  const { trades, confirms, ledger, manual, balances, tellsManual } = statement
  const [asked, setAsked] = React.useState<List>("trades")
  const payments = ledger?.filter(isTransfer) ?? []
  const list =
    ledger === null && (asked === "cash" || asked === "payments")
      ? "trades"
      : asked
  const showsWho = manual && tellsManual
  return (
    <Panel
      title="Every trade"
      explain="Trades: one line for each market, with all of its orders together. Confirmations: one line for each fill, as Kalshi reports it. Payments: what was paid in and out, of which only completed ones are in the balance. Cash: every line that moved money, with the balance after it."
    >
      <SwipeRow className="mb-4">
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
              : [
                  {
                    value: "payments" as const,
                    label: `Payments (${payments.length})`,
                  },
                  { value: "cash" as const, label: `Cash (${ledger.length})` },
                ]),
          ]}
        />
      </SwipeRow>
      {list === "trades" && (
        <Paged
          key="trades"
          caption="Trades of the time frame, newest first"
          rows={trades}
          columns={tradeColumns(bots)}
          keyOf={({ ticker, bot, by }) => `${ticker} ${bot} ${by}`}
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
      {list === "payments" && (
        <Paged
          key="payments"
          caption="Payments in and out, newest first"
          rows={payments}
          columns={paymentColumns(money === "paper")}
          keyOf={({ kind, id }) => `${kind} ${id}`}
          empty="No payment in this time frame"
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
