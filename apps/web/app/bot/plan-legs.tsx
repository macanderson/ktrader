import type { LegStatus, PlanLeg } from "@ktrader/core/plan-legs"
import { Explain } from "@ktrader/ui/kit/explain"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import Link from "next/link"

import { marketName } from "../strategies/markets"
import { versionPath } from "../strategies/version-path"

import { legName, runningLeg, stakeWords } from "./plan-words"

/**
 * The strategies of a plan, each with its contracts and their shares of the stake. The
 * name leads to all about the strategy. What it made in the run is on the bot's first tab.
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
        const path = versionPath(bodyHash(rule))
        return (
          <li key={id} className="grid gap-2 rounded-xl border bg-card p-4">
            <div className="flex items-start gap-1">
              <p className="font-medium text-pretty">
                {path === null ? (
                  legName(rule)
                ) : (
                  <Link
                    href={path}
                    className="underline underline-offset-4 touch-target"
                  >
                    {legName(rule)}
                  </Link>
                )}
              </p>
              {told?.edge && (
                <Explain about="its measured edge">
                  {told.edge.sentence}
                </Explain>
              )}
            </div>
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
            </dl>
          </li>
        )
      })}
    </ul>
  )
}
