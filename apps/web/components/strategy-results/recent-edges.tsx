/** The table "The last 7, 28, and 90 days" of one strategy: its test on each contract type, and under it what the bots bought. */
import { edgeOf, RECENT_DAYS } from "@ktrader/core/strategy/recent"
import { Explain } from "@ktrader/ui/kit/explain"
import { ScrollBox } from "@ktrader/ui/kit/scroll-box"
import { cn } from "@ktrader/ui/lib/utils"

import type { StrategyRow } from "@/app/strategies/load"

import {
  edgeCell,
  recentGroups,
  type RecentLine,
  whoseWords,
} from "./recent-words"

const TITLE = "The last 7, 28, and 90 days"
/** The name stays in view while a narrow screen scrolls the numbers sideways. */
const NAME_CELL =
  "sticky left-0 z-10 bg-[var(--results-surface,var(--background))] pr-3 text-left"
const NUMBER_CELL = "pl-4 text-right whitespace-nowrap tabular-nums"

export function RecentEdges({ row }: { row: StrategyRow }) {
  const groups = recentGroups(row)
  if (groups.length === 0) return null
  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-1">
        <h3 className="font-medium">{TITLE}</h3>
        <Explain about={TITLE}>
          What one contract made after fees. Below each average is where the
          true average most likely lies.
        </Explain>
      </div>
      <ScrollBox label={TITLE} className="border-y">
        <table className="w-full text-ui">
          <caption className="sr-only">
            What one contract made in the last 7, 28, and 90 days, in the test
            and with each bot
          </caption>
          <thead className="text-muted-foreground">
            <tr className="[&>th]:py-2 [&>th]:align-bottom [&>th]:font-medium">
              <th scope="col" className={NAME_CELL}>
                Contract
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
            {groups.flatMap((group) =>
              group.map((line) => <Line key={line.key} line={line} />)
            )}
          </tbody>
        </table>
      </ScrollBox>
    </div>
  )
}

function Line({ line: { coin, bot, recent } }: { line: RecentLine }) {
  return (
    <tr className="[&>*]:py-2 [&>*]:align-top">
      <th
        scope="row"
        className={cn(
          NAME_CELL,
          "min-w-26 font-normal",
          bot !== null && "text-muted-foreground"
        )}
      >
        {coin}
      </th>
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
