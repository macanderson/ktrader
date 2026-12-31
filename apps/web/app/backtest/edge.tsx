import type { Checks } from "@ktrader/core/sim/robust"
import { EdgeChart } from "@ktrader/ui/kit/edge-chart"
import { Panel } from "@ktrader/ui/kit/panel"

import { edgeStory } from "@/lib/backtest/edge"

/** What a contract made as the days went by. Not there for a test that is too short for a line. */
export function EdgePanel({
  checks,
}: {
  /** As `TrustChecks` gets them. */
  checks: Checks | "working" | null
}) {
  if (checks === null || checks === "working") return null
  const { window } = checks
  const story = edgeStory(checks)
  if (!story) return null
  return (
    <Panel
      title="The edge over time"
      explain={
        <>
          <p>
            What a contract made over the {window} days up to each day, after
            fees. On the dashed line it broke even.
          </p>
          {story.fall && <p>{story.fall}</p>}
        </>
      }
    >
      <p className="mb-5 max-w-[70ch] font-medium">{story.sentence}</p>
      <EdgeChart points={story.points} days={window} />
    </Panel>
  )
}
