import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { HistoryIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { currentFlowHistory } from "@/app/flow/kept"
import { requireViewerPage } from "@/app/owner"
import { Setup } from "@/components/setup"
import {
  FlowHistorySkeleton,
  FlowHistoryView,
  FlowView,
} from "@/components/views/flow"

export const metadata: Metadata = { title: "Flow" }

export default function FlowPage() {
  return (
    <FlowView
      setup={<Setup only={["prices", "journal", "jobs"]} />}
      history={
        <Suspense fallback={<FlowHistorySkeleton />}>
          <History />
        </Suspense>
      }
      historySetup={<Setup only={["journal", "jobs"]} />}
    />
  )
}

/**
 * Read when the page is asked for, once for every quarter of an hour. These are
 * the records that the Journal shows too, so it asks for the same feature.
 */
async function History() {
  await connection()
  const viewer = await requireViewerPage("journal")
  if (!viewer)
    return (
      <Panel
        title="By order size"
        description="What each order size did in finished markets"
      >
        <EmptyState
          icon={<HistoryIcon />}
          title="History is not part of this account"
          description="It comes with the Journal. Live trades do not depend on it."
        />
      </Panel>
    )
  return <FlowHistoryView reading={await currentFlowHistory()} />
}
