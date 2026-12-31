import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { Setup } from "@/components/setup"
import {
  FlowHistorySkeleton,
  FlowHistoryView,
  FlowView,
} from "@/components/views/flow"
import { pageReading } from "@/server/pages/ask"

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

/** Read when the page is asked for, once for every quarter of an hour. */
async function History() {
  await connection()
  const read = await pageReading("flow", null)
  if (!read.ok) return <FlowHistoryView reading={{ state: "unreachable" }} />
  if (!read.value)
    return (
      <Panel
        title="By order size"
        explain="What each order size did in finished markets."
      >
        <EmptyState
          icon={<LockIcon />}
          title="History is not part of this account"
          description="It comes with the Journal. Live trades do not depend on it."
        />
      </Panel>
    )
  return <FlowHistoryView reading={read.value} />
}
