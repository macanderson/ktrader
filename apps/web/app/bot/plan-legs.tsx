import type { PlanLeg } from "@ktrader/core/plan-legs"

import { legName, seriesName, shareWords } from "./plan-words"

/** The strategies of a plan that names several, each with its coins and their shares of the stake. */
export function PlanLegs({ legs }: { legs: readonly PlanLeg[] }) {
  return (
    <ul className="grid gap-3">
      {legs.map(({ id, rule, markets }) => (
        <li key={id} className="grid gap-2 rounded-xl border bg-card p-4">
          <p className="font-medium">{legName(rule)}</p>
          <dl className="divide-y text-ui">
            {markets.map(({ series, share }) => (
              <div
                key={series}
                className="flex items-baseline justify-between gap-4 py-1.5"
              >
                <dt className="text-muted-foreground">{seriesName(series)}</dt>
                <dd className="figure font-medium">
                  {shareWords(share)} of the stake
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  )
}
