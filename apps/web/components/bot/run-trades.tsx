"use client"

import type { LedgerTrade } from "@ktrader/core/records/run-ledger"
import { Button } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { odds, signedCents } from "@ktrader/ui/lib/format"
import * as React from "react"

import { paidDollars } from "@/app/bot/small-money"
import { momentWords } from "@/app/bot/words"
import { buySpot, endOf, sideWords } from "@/app/bots/trade-words"
import { DataTable } from "@/components/data-table"
import { Money } from "@/components/money"
import { kindOf, tickerName } from "@/lib/records"

import { SideMark } from "./live-view"

/** As many trades as are shown at first, and with each press more. */
const PAGE = 25

const Small = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-xs text-muted-foreground tabular-nums">
    {children}
  </span>
)

/** Where the coin stood when the bot bought, and how far that was from the strike. */
function Spot({ trade }: { trade: LedgerTrade }) {
  const at = buySpot(trade)
  if (at === null)
    return (
      <span className="text-muted-foreground">
        <span aria-hidden="true">–</span>
        <span className="sr-only">Not known</span>
      </span>
    )
  return (
    <>
      <span className="block whitespace-nowrap">{at.spot}</span>
      {at.gap !== null && <Small>{at.gap}</Small>}
    </>
  )
}

/** The same on one line, for a phone, where it has no column. */
function SpotLine({ trade }: { trade: LedgerTrade }) {
  const at = buySpot(trade)
  if (at === null) return null
  return (
    <span className="block">
      Coin at the buy {at.spot}
      {at.gap !== null && <Small>{at.gap}</Small>}
    </span>
  )
}

function End({ trade, now }: { trade: LedgerTrade; now: number }) {
  const { sale, rest, ts } = endOf(trade, now)
  return (
    <>
      {sale !== null && <span className="block">{sale}</span>}
      {rest !== null && <span className="block">{rest}</span>}
      {ts !== null && <Small>{momentWords(ts)}</Small>}
    </>
  )
}

/** Every trade of a run: what was bought and where the coin stood then, what was sold or that it was held to the close, the edge when it was bought, and what it made. */
export function RunTrades({
  trades,
  now,
  knowsEdges,
}: {
  /** Newest first. */
  trades: readonly LedgerTrade[]
  now: number
  /** False when nobody could read what the edges were. */
  knowsEdges: boolean
}) {
  const [shown, setShown] = React.useState(PAGE)
  return (
    <Panel
      title="Trades"
      fact={
        !knowsEdges &&
        "The signal log did not answer, so the edges are missing. Load the page again in a moment."
      }
      explain="One trade is everything that a strategy bought on one side of a market. The edge is what the bot's odds said it was worth when it bought, minus the price and the fee. The coin at the buy is the price that the bot saw then, with how far it was above or below the strike."
    >
      {trades.length === 0 ? (
        <EmptyState
          size="small"
          title="No trade yet"
          description="The first one shows up here once the bot has bought something."
        />
      ) : (
        <>
          <DataTable
            caption="Trades of the run, newest first"
            rows={trades.slice(0, shown)}
            keyOf={({ ticker, side, leg }) => `${ticker} ${side} ${leg}`}
            columns={[
              {
                head: "Contract",
                cell: (trade) => (
                  <span>
                    <span className="block font-medium">
                      <SideMark kind={kindOf(trade.ticker)} side={trade.side} />{" "}
                      {tickerName(trade.ticker)}
                    </span>
                    {/* A phone has no room for these columns. */}
                    <span className="block font-normal text-soft @min-[34rem]/table:hidden">
                      <span className="block">
                        Bought {sideWords(trade.bought)}
                      </span>
                      <SpotLine trade={trade} />
                      <End trade={trade} now={now} />
                    </span>
                  </span>
                ),
              },
              {
                head: "Bought",
                wideOnly: true,
                cell: ({ bought }) => (
                  <>
                    <span className="block whitespace-nowrap">
                      {sideWords(bought)}
                    </span>
                    <Small>{momentWords(bought.fromTs)}</Small>
                  </>
                ),
              },
              {
                head: "Coin at the buy",
                wideOnly: true,
                cell: (trade) => <Spot trade={trade} />,
              },
              {
                head: "Sold",
                wideOnly: true,
                cell: (trade) => <End trade={trade} now={now} />,
              },
              {
                head: "Edge",
                numeric: true,
                cell: ({ edge, odds: chance }) =>
                  edge === null ? (
                    <span className="text-muted-foreground">
                      <span aria-hidden="true">–</span>
                      <span className="sr-only">None</span>
                    </span>
                  ) : (
                    <>
                      <span className="block">{signedCents(edge)}</span>
                      {chance !== null && <Small>{odds(chance)} odds</Small>}
                    </>
                  ),
              },
              {
                head: "Fees",
                numeric: true,
                wideOnly: true,
                cell: ({ fees }) => paidDollars(fees),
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
            ]}
          />
          {trades.length > shown && (
            <Button
              variant="outline"
              onClick={() => setShown(shown + PAGE)}
              className="mt-3 touch-target"
            >
              Show {Math.min(PAGE, trades.length - shown)} more of{" "}
              {trades.length.toLocaleString("en-US")}
            </Button>
          )}
        </>
      )}
    </Panel>
  )
}
