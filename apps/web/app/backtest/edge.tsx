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
      description={`What a contract made over the ${window} days up to each day, after fees. On the dashed line it broke even.`}
    >
      <div className="mb-5 grid max-w-[70ch] gap-1">
        <p className="font-medium">{story.sentence}</p>
        {story.fall && (
          <p className="text-ui text-muted-foreground">{story.fall}</p>
        )}
      </div>
      <EdgeChart points={story.points} days={window} />
    </Panel>
  )
}
