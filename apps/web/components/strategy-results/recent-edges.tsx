/** The table "The last 7, 28, and 90 days": the test of each strategy on each coin, and under it what the bots bought. */
"use client"

import { edgeOf, RECENT_DAYS } from "@ktrader/core/strategy/recent"
import { Button } from "@ktrader/ui/components/button"
import { Panel } from "@ktrader/ui/kit/panel"
import { ScrollBox } from "@ktrader/ui/kit/scroll-box"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import {
  edgeCell,
  firstGroups,
  type RecentGroup,
  type RecentLine,
  whoseWords,
} from "./recent-words"

const TITLE = "The last 7, 28, and 90 days"
/** The name stays in view while a narrow screen scrolls the numbers sideways. */
const NAME_CELL = "sticky left-0 z-10 bg-background pr-3 text-left"
const NUMBER_CELL = "pl-4 text-right whitespace-nowrap tabular-nums"

export function RecentEdges({ groups }: { groups: readonly RecentGroup[] }) {
  const [isAll, setIsAll] = React.useState(false)
  const first = firstGroups(groups)
  const shown = isAll ? groups : first
  return (
    <Panel
      title={TITLE}
      description="What one contract made after fees, on Kalshi's real prices. The first line of a strategy is its test, with one contract an order. Under it stands what your bots made with it on the same days. Below each average is where the true average most likely lies. The surest edge of the last 28 days stands first."
    >
      {groups.length === 0 ? (
        <p className="text-ui text-muted-foreground">
          No test has a trade in the last 90 days yet. The scheduled jobs add
          each finished day.
        </p>
      ) : (
        <ScrollBox label={TITLE} className="border-y">
          <table className="w-full text-ui">
            <caption className="sr-only">
              What each strategy made on one contract in the last 7, 28, and 90
              days, in its test and with each bot
            </caption>
            <thead className="text-muted-foreground">
              <tr className="[&>th]:py-2 [&>th]:align-bottom [&>th]:font-medium">
                <th scope="col" className={NAME_CELL}>
                  Strategy
                </th>
                <th scope="col" className="pl-4 text-left">
                  Coin
                </th>
                <th scope="col" className="pl-4 text-left">
                  Whose
                </th>
                {RECENT_DAYS.map((days) => (
                  <th key={days} scope="col" className="pl-4 text-right">
                    Last {days} days
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y border-t">
              {shown.flatMap((group) =>
                group.map((line) => <Line key={line.key} line={line} />)
              )}
            </tbody>
          </table>
        </ScrollBox>
      )}
      {first.length < groups.length && (
        <Button
          variant="outline"
          aria-expanded={isAll}
          onClick={() => setIsAll(!isAll)}
          className="mt-3 touch-target"
        >
          {isAll
            ? `Show the first ${first.length}`
            : `Show all ${groups.length}`}
        </Button>
      )}
    </Panel>
  )
}

function Line({ line: { name, coin, bot, recent } }: { line: RecentLine }) {
  return (
    <tr className="[&>*]:py-2 [&>*]:align-top">
      <th
        scope="row"
        className={cn(
          NAME_CELL,
          "min-w-40 font-normal",
          bot !== null && "text-muted-foreground"
        )}
      >
        {name}
      </th>
      <td className="min-w-26 pl-4">{coin}</td>
      <td className="pl-4 whitespace-nowrap">{whoseWords(bot)}</td>
      {RECENT_DAYS.map((days) => {
        const cell = edgeCell(edgeOf(recent, days))
        return (
          <td key={days} className={NUMBER_CELL}>
            {cell === null ? (
              <span className="text-muted-foreground">No trades</span>
            ) : (
              <>
                {cell.made}
                <span className="block text-muted-foreground">{cell.sure}</span>
              </>
            )}
          </td>
        )
      })}
    </tr>
  )
}
