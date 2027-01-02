/** What a shared strategy made, for a user: in tests, with play money and with real money, each with how sure it is. */
import { dayOfYear } from "@ktrader/ui/lib/format"

import type { ToldResults } from "@/lib/sharing/api"
import { madeWords, SIMULATED_NOTICE, sureWords } from "@/lib/sharing/words"

const PARTS = [
  { of: "test", title: "In tests on past days" },
  { of: "paper", title: "Live, with play money" },
  { of: "real", title: "Live, with real money" },
] as const

export function SharedResults({ results }: { results: ToldResults | null }) {
  if (results === null)
    return (
      <p className="text-ui text-soft">
        Nobody has written down yet what it made.
      </p>
    )
  return (
    <div className="grid gap-4">
      <dl className="grid gap-4">
        {PARTS.map(({ of, title }) => (
          <div key={of} className="grid gap-0.5">
            <dt className="text-ui font-medium">{title}</dt>
            <dd className="text-ui tabular-nums">{madeWords(results[of])}</dd>
            <dd className="text-ui text-soft tabular-nums">
              {sureWords(results[of])}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        {results.contracts && `${results.contracts}. `}Counted on{" "}
        {dayOfYear(results.asOfTs)}. In tests and with play money:{" "}
        {SIMULATED_NOTICE}
      </p>
    </div>
  )
}
