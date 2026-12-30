"use client"

import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { Panel } from "@ktrader/ui/kit/panel"
import { ScrollBox } from "@ktrader/ui/kit/scroll-box"
import { dayOfYear, percent, plainDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import type { Route } from "next"
import * as React from "react"

import { MoreLink } from "@/components/more-link"

import { KScore } from "./k-scores"
import {
  bestFirst,
  K_PROFIT,
  K_SAFETY,
  type RankedLine,
  type ScoreName,
  testAddress,
} from "./words"

const SCORES: readonly [ScoreName, string][] = [
  ["profit", K_PROFIT],
  ["safety", K_SAFETY],
]
/** The name stays in view while a narrow screen scrolls the numbers sideways. */
const NAME_CELL = "sticky left-0 z-10 bg-background pr-3 text-left"
const NUMBER_CELL = "pl-4 text-right whitespace-nowrap tabular-nums"

const NIGHTLY = `ktrader tests every strategy again each night, with ${plainDollars(DEFAULT_ACCOUNT.start)} to start and the newest days.`

/** All strategies in one table. A press on a score's name sorts by that score. */
export function EveryStrategy({
  lines,
  testedTs,
}: {
  lines: readonly RankedLine[]
  /** When the newest nightly test ran. Null while none has. */
  testedTs: number | null
}) {
  const [by, setBy] = React.useState<ScoreName>("profit")
  return (
    <Panel
      title="Every strategy, best first"
      description={`Both scores run from 1 to 100, higher is better. The K Profit Score says how much its test made of the money. The K Safety Score says how surely, and with how small a fall. "In 90 days" runs from the low end with no edge left to the high end with all the edge of the test. ${NIGHTLY} ${testedTs === null ? "No night has tested them yet." : `The newest of these tests ran on ${dayOfYear(testedTs)}.`}`}
    >
      <ScrollBox label="Every strategy, best first" className="border-y">
        <table className="w-full text-ui">
          <caption className="sr-only">
            Every strategy with its K scores, sorted by{" "}
            {by === "profit" ? K_PROFIT : K_SAFETY}
          </caption>
          <thead className="text-muted-foreground">
            <tr className="[&>th]:py-2 [&>th]:align-bottom [&>th]:font-medium">
              <th scope="col" className={NAME_CELL}>
                Strategy
              </th>
              <th scope="col" className="pl-4 text-left">
                Coin
              </th>
              {SCORES.map(([score, name]) => (
                <th
                  key={score}
                  scope="col"
                  aria-sort={by === score ? "descending" : undefined}
                  className="pl-4 text-right"
                >
                  <button
                    type="button"
                    onClick={() => setBy(score)}
                    className={cn(
                      "min-h-6 rounded-md whitespace-nowrap underline underline-offset-4 touch-target hover:text-foreground",
                      by === score && "text-foreground"
                    )}
                  >
                    {name}
                    {by === score && <span aria-hidden="true"> ↓</span>}
                  </button>
                </th>
              ))}
              <th scope="col" className="pl-4 text-right">
                In 90 days
              </th>
              <th scope="col" className="pl-4 text-right">
                Deepest fall
              </th>
              <th scope="col" className="pl-4 text-right">
                Rests on
              </th>
            </tr>
          </thead>
          <tbody className="divide-y border-t">
            {bestFirst(lines, by).map((line, at, all) => (
              <Line
                key={line.key}
                line={line}
                isUnder={all[at - 1]?.ref === line.ref}
              />
            ))}
          </tbody>
        </table>
      </ScrollBox>
    </Panel>
  )
}

function Line({
  line: { ref, name, coin, scored, days, unscored, isBacktest },
  isUnder,
}: {
  line: RankedLine
  /** Whether it stands under a better coin of the same strategy. */
  isUnder: boolean
}) {
  const address = testAddress(ref)
  return (
    <tr className="[&>*]:py-2">
      <th
        scope="row"
        className={cn(
          NAME_CELL,
          "min-w-40 font-normal",
          isUnder && "text-muted-foreground"
        )}
      >
        {name}
      </th>
      <td className="min-w-26 pl-4">
        {coin}
        {isBacktest && (
          <span className="block text-muted-foreground">your backtest</span>
        )}
      </td>
      {scored === null ? (
        <>
          <td colSpan={4} className="pl-4 text-right text-muted-foreground">
            <span className="inline-flex flex-wrap items-center justify-end gap-x-4">
              {unscored}
              {address !== null && (
                <MoreLink href={address as Route}>Test it</MoreLink>
              )}
            </span>
          </td>
          <td className={NUMBER_CELL}>{days !== null && `${days} days`}</td>
        </>
      ) : (
        <>
          {SCORES.map(([score]) => (
            <td key={score} className={NUMBER_CELL}>
              <KScore value={scored.scores[score]} />
            </td>
          ))}
          <td className={NUMBER_CELL}>{scored.ends}</td>
          <td className={NUMBER_CELL}>{percent(scored.scores.fall)}</td>
          <td className={NUMBER_CELL}>
            {scored.scores.basis &&
              `${scored.scores.basis.trades.toLocaleString("en-US")} trades, `}
            {days} days
          </td>
        </>
      )}
    </tr>
  )
}
