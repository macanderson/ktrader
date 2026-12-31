import type { Rule } from "@ktrader/core"
import { Explain } from "@ktrader/ui/kit/explain"
import { dollars } from "@ktrader/ui/lib/format"

import { exampleWords, type NextTrade, nextTradeWords } from "./money"

/** What the lines after the first one are called. */
const LARGER = ["Ten times that", "A hundred times that"]

/**
 * What the next trade would be by the settings: at the account's size, and at
 * ten and a hundred times that. `nextTrades` works the lines out, and this
 * lists them with the example that they are worked out for.
 *
 * @param first What the first line is called: "The account now", or "An account of" while nobody knows the account.
 */
export function NextTrades({
  trades,
  rule,
  first,
}: {
  trades: readonly NextTrade[]
  rule: Rule
  first: string
}) {
  const names = [first, ...LARGER]
  return (
    <div className="grid gap-2">
      <dl className="grid divide-y rounded-lg border text-ui">
        {trades.map((trade, index) => (
          <div
            key={names[index]}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2"
          >
            <dt className="text-muted-foreground">
              {names[index]},{" "}
              <span className="tabular-nums">{dollars(trade.worth)}</span>
            </dt>
            <dd className="ml-auto text-right">
              <span className="font-medium tabular-nums">
                {nextTradeWords(trade)}
              </span>
              {trade.cut !== null && (
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {trade.cut}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <p>{exampleWords(rule)}</p>
        <Explain about="the example">
          The numbers are made up. They show how these settings size one trade,
          at the account&rsquo;s size and at ten and a hundred times that.
        </Explain>
      </div>
    </div>
  )
}
