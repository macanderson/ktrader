import type { BacktestVerdict } from "@ktrader/core"
import type { Checks } from "@ktrader/core/sim/robust"
import { CheckList } from "@ktrader/ui/kit/check-list"
import { Panel } from "@ktrader/ui/kit/panel"

import { checkLines, checksSummary } from "@/lib/backtest/checks"

/**
 * How far a result can be trusted: one answer for each question, in words and in
 * dollars a contract. It asks the same rule on the same days in other ways, so
 * nothing here is a new try.
 */
export function TrustChecks({
  checks,
  verdict,
}: {
  /** "working" while the worker is still at it. Null when it could not work them out. */
  checks: Checks | "working" | null
  /** The answer of the result itself, as the page shows it. */
  verdict: BacktestVerdict
}) {
  const lines =
    checks === null || checks === "working" ? [] : checkLines(checks, verdict)
  // A rule that never traded has nothing to ask about.
  if (checks !== null && checks !== "working" && lines.length === 0) return null
  return (
    <Panel
      title="Can it be trusted?"
      description="The same rule on the same days, asked in other ways. None of it counts as a try."
    >
      {checks === "working" ? (
        <p role="status" className="text-ui text-muted-foreground">
          Working out how far this result can be trusted. The numbers above are
          complete.
        </p>
      ) : checks === null ? (
        <p className="max-w-[70ch] text-ui text-muted-foreground">
          The checks could not be worked out for this result. The result itself
          is complete.
        </p>
      ) : (
        <>
          <p className="mb-5 font-medium">{checksSummary(lines)}</p>
          <CheckList lines={lines} />
        </>
      )}
    </Panel>
  )
}
