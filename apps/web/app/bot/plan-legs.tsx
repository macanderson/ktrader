import type { LegStatus, PlanLeg } from "@ktrader/core/plan-legs"

import { marketName } from "../strategies/markets"

import { legName, madeWords, runningLeg, stakeWords } from "./plan-words"

/**
 * The strategies of a plan that names several, each with its coins and their
 * shares of the stake. Where the bot's run trades a strategy, the list also says
 * what it made since the run started and how much of its edge arrived.
 */
export function PlanLegs({
  legs,
  running = [],
}: {
  legs: readonly PlanLeg[]
  /** What the bot says of each strategy of its run. Empty while it trades none of them. */
  running?: readonly LegStatus[]
}) {
  return (
    <ul className="grid gap-3">
      {legs.map(({ id, rule, markets }) => {
        const told = runningLeg({ id, rule }, running)
        return (
          <li key={id} className="grid gap-2 rounded-xl border bg-card p-4">
            <p className="font-medium">{legName(rule)}</p>
            <dl className="divide-y text-ui">
              {markets.map((market) => (
                <div
                  key={market.series}
                  className="flex items-baseline justify-between gap-4 py-1.5"
                >
                  <dt className="text-muted-foreground">
                    {marketName(market.series, rule)}
                  </dt>
                  <dd className="text-right figure font-medium">
                    {stakeWords(market, told)}
                  </dd>
                </div>
              ))}
              {told && (
                <div className="flex items-baseline justify-between gap-4 py-1.5">
                  <dt className="text-muted-foreground">
                    Since this run began
                  </dt>
                  <dd className="figure font-medium">
                    {madeWords(told.pnl, told.fees)}
                  </dd>
                </div>
              )}
            </dl>
            {told?.edge && (
              <p className="text-ui text-muted-foreground">
                {told.edge.sentence}
              </p>
            )}
          </li>
        )
      })}
    </ul>
  )
}
