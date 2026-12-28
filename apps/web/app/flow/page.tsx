import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { currentFlowHistory } from "@/app/flow/kept"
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

/** Read when the page is asked for, once for every quarter of an hour. */
async function History() {
  await connection()
  return <FlowHistoryView reading={await currentFlowHistory()} />
}
