"use client"

import { contractsText } from "@ktrader/core/orders"
import { Button } from "@ktrader/ui/components/button"
import { Panel } from "@ktrader/ui/kit/panel"
import { cents, timeOfDay } from "@ktrader/ui/lib/format"

import type { TradeRecord } from "@/app/bot/api"
import type { Waiting } from "@/app/bot/live"
import type { PositionMarks } from "@/app/bot/marks"
import { positionRows } from "@/app/bot/position-rows"
import { tickerName } from "@/lib/records"

import { Amount, SideMark, useLiveView } from "./live-view"
import { PositionTable } from "./position-table"

/**
 * What the bot has in the market right now: a table of what it holds (`PositionTable`), one
 * line for each order that waits, and the newest results.
 */
export function OpenTrades({
  now,
  isKnown,
  marks = null,
  record,
  failed,
  clearOrders,
  onHistory,
}: {
  now: number
  /** Whether a bot has said what it holds. */
  isKnown: boolean
  /** What the server read of the markets that the bot holds. Null until it has answered, and where nobody asks. */
  marks?: PositionMarks | null
  /** Null until it has been read. */
  record: TradeRecord | null
  /** Why it could not be read. */
  failed: string | null
  /** What can be done about orders that nobody can find. */
  clearOrders: React.ReactNode
  onHistory: () => void
}) {
  const { holdings, waiting, nextTs } = useLiveView()
  return (
    <Panel
      title="Open trades"
      details={<HowToReadIt />}
      fact={
        (holdings.length > 0 || waiting.length > 0) &&
        [
          holdings.length > 0 && `${holdings.length} open`,
          waiting.length > 0 &&
            `${waiting.length} ${waiting.length === 1 ? "order" : "orders"} waiting`,
        ]
          .filter(Boolean)
          .join(", ")
      }
      action={
        <Button
          variant="outline"
          size="sm"
          onClick={onHistory}
          className="touch-target"
        >
          All trades
        </Button>
      }
    >
      {holdings.length === 0 && waiting.length === 0 ? (
        <p className="border-y py-3 text-muted-foreground">
          {isKnown ? "Nothing is open." : "No bot has said what it holds."}
          {nextTs !== null && ` The bot decides next at ${timeOfDay(nextTs)}.`}
        </p>
      ) : (
        <div className="grid gap-3">
          {holdings.length > 0 && (
            <PositionTable rows={positionRows(holdings, marks)} now={now} />
          )}
          {holdings.length > 0 &&
            marks?.problems.map((problem) => (
              <p key={problem} className="text-ui text-muted-foreground">
                {problem}
              </p>
            ))}
          {waiting.length > 0 && (
            <ul
              aria-label="Orders that wait"
              className="divide-y rounded-xl border bg-card"
            >
              {waiting.map((each) => (
                <WaitingRow key={each.order.clientId} waiting={each} />
              ))}
            </ul>
          )}
        </div>
      )}
      {clearOrders}
      <LastResults record={record} failed={failed} />
    </Panel>
  )
}

const HowToReadIt = () => (
  <>
    <p>
      Each row is one contract that the bot holds. Every market has two sides,
      and each side has its own prices: the bid is what a buyer pays for it
      right now, the ask is what a seller wants. Beside each stands what waits
      in Kalshi’s order book: how many contracts, and at how many prices.
    </p>
    <p>
      “If sold now” is what the trade makes after fees at the bid of the side
      that the bot holds. “At the close” is what it makes if that side wins, and
      what it loses if the other one does.
    </p>
    <p>
      The coin’s price now is the last trade on Kraken. The price at the buy is
      the index that the bot saw when it bought, averaged over its buys.
    </p>
    <p>
      The strike is the price that decides the contract. The distance is the
      coin’s price minus the strike, in dollars and in percent of the strike:
      above zero means the coin is over it. The mark behind it names the side
      that wins if the coin stays there.
    </p>
  </>
)

function WaitingRow({
  waiting: { order, kind, verb, side, price },
}: {
  waiting: Waiting
}) {
  return (
    <li className="grid gap-0.5 px-4 py-3">
      <p className="font-medium">
        {verb} {contractsText(order.qty)} <SideMark kind={kind} side={side} />{" "}
        at {cents(price)}
        <span className="font-normal text-muted-foreground">, waiting</span>
      </p>
      <p className="text-ui text-muted-foreground tabular-nums">
        {tickerName(order.ticker)}. {contractsText(order.filledQty)} of{" "}
        {contractsText(order.qty)} filled. {order.reason}
      </p>
    </li>
  )
}

const RESULTS_SHOWN = 5

/** The newest results on one line, so that the page stays about now. */
function LastResults({
  record,
  failed,
}: {
  record: TradeRecord | null
  failed: string | null
}) {
  const ready = record?.state === "ready" ? record : null
  const settled = ready?.all.recent.filter(({ pnl }) => pnl !== null) ?? []
  const nothing = ready
    ? "None yet"
    : record === null && failed === null
      ? "On their way"
      : "They could not be read"
  return (
    <section
      aria-label="Last results"
      className="mt-3 flex items-baseline gap-x-4 text-ui"
    >
      <h3 className="shrink-0 text-muted-foreground">Last results</h3>
      {settled.length === 0 ? (
        <p className="text-muted-foreground">{nothing}</p>
      ) : (
        // The newest comes first, and what has no room is cut off. The history has all of them.
        <ul className="flex h-5 flex-wrap gap-x-4 overflow-hidden">
          {settled.slice(0, RESULTS_SHOWN).map(({ ticker, pnl }) => (
            <li key={ticker} title={tickerName(ticker)}>
              <span className="sr-only">{tickerName(ticker)}: </span>
              <Amount amount={pnl ?? 0} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
