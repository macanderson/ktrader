"use client"

import { contractsText } from "@ktrader/core/orders"
import { Button } from "@ktrader/ui/components/button"
import { Explain } from "@ktrader/ui/kit/explain"
import { Panel } from "@ktrader/ui/kit/panel"
import { cents, countdown, timeOfDay } from "@ktrader/ui/lib/format"
import { callWord } from "@ktrader/ui/lib/words"

import type { TradeRecord } from "@/app/bot/api"
import type { Holding, Waiting } from "@/app/bot/live"
import { goalWords } from "@/app/bot/live-words"
import { paidDollars } from "@/app/bot/small-money"
import { tickerName } from "@/lib/records"

import { Amount, SideMark, useLiveView } from "./live-view"

/**
 * What the bot has in the market right now, one line for each position and each order: what
 * it is, what it makes if it is sold now, and what it can still win or lose.
 */
export function OpenTrades({
  now,
  isKnown,
  record,
  failed,
  clearOrders,
  onHistory,
}: {
  now: number
  /** Whether a bot has said what it holds. */
  isKnown: boolean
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
        <ul className="divide-y rounded-xl border bg-card">
          {holdings.map((holding) => (
            <HoldingRow key={holding.ticker} holding={holding} now={now} />
          ))}
          {waiting.map((each) => (
            <WaitingRow key={each.order.clientId} waiting={each} />
          ))}
        </ul>
      )}
      {clearOrders}
      <LastResults record={record} failed={failed} />
    </Panel>
  )
}

function HoldingRow({ holding, now }: { holding: Holding; now: number }) {
  const { ticker, kind, position, worth, closeTs, isOver } = holding
  const { side, qty, entry, exit, ifSold, ifWon, ifLost } = worth
  const other = side === "yes" ? "no" : "yes"
  return (
    <li className="grid gap-1 px-4 py-3">
      <div className="flex items-baseline justify-between gap-4">
        <div className="min-w-0">
          <p className="flex items-center gap-1 font-semibold">
            <span>
              {contractsText(qty)} <SideMark kind={kind} side={side} />
            </span>
            {!isOver && (
              <Explain about="this trade">{goalWords(holding)}</Explain>
            )}
          </p>
          <p className="text-ui text-soft">{tickerName(ticker)}</p>
        </div>
        <p className="shrink-0 text-right">
          {isOver ? (
            <span className="text-ui text-muted-foreground">
              Closed, waiting for the result
            </span>
          ) : ifSold === null ? (
            <>
              <span className="block font-medium tabular-nums">
                {closeTs === null ? "Open" : countdown(closeTs - now)}
              </span>
              <span className="text-xs text-muted-foreground">
                {closeTs === null ? "No price right now" : "to its close"}
              </span>
            </>
          ) : (
            <>
              <span className="text-lg font-semibold">
                <Amount amount={ifSold} />
              </span>
              <span className="block text-xs text-muted-foreground">
                if sold now
              </span>
            </>
          )}
        </p>
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-ui">
        <Fact label="Paid">
          {cents(entry)} each, {paidDollars(position.cost)} in all
        </Fact>
        {exit !== null && !isOver && (
          <Fact label="Sells for">{cents(exit)}</Fact>
        )}
        <Fact label={`${callWord(kind, side)} wins`}>
          <Amount amount={ifWon} />
        </Fact>
        <Fact label={`${callWord(kind, other)} wins`}>
          <Amount amount={ifLost} />
        </Fact>
        {closeTs !== null && !isOver && (
          <Fact label="Closes">{timeOfDay(closeTs)}</Fact>
        )}
      </dl>
    </li>
  )
}

const Fact = ({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) => (
  <div className="flex gap-1.5">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="font-medium tabular-nums">{children}</dd>
  </div>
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
