import { newYorkDay } from "@ktrader/core"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { cookies } from "next/headers"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { SAMPLE_COOKIE, samplesAllowed } from "@/app/journal/sources"
import { requireViewerPage } from "@/app/owner"
import {
  ReportsHeader,
  ReportsSkeleton,
  ReportsView,
} from "@/components/views/reports"

export const metadata: Metadata = { title: "Reports" }

/**
 * The statement of the account at Kalshi. The page comes with today's day alone: the view
 * asks `/api/reports/statement` for each time frame, because reading Kalshi's whole ledger
 * takes longer than a page should wait.
 */
export default function ReportsPage() {
  return (
    <Suspense fallback={<ReportsSkeleton />}>
      <Reports />
    </Suspense>
  )
}

/** The time of the request. A function of its own, because a component may not read the clock while it renders. */
const rightNow = async (): Promise<number> => Promise.resolve(Date.now())

async function Reports() {
  await connection()
  if ((await requireViewerPage("practice_bot")) === null)
    return (
      <>
        <ReportsHeader />
        <EmptyState
          size="page"
          icon={<LockIcon />}
          title="Reports are the account holder's"
          description="They show what the account at Kalshi traded and made, and only the account holder may look at them."
        />
      </>
    )
  const today = newYorkDay(await rightNow())
  const sample = samplesAllowed()
    ? ((await cookies()).get(SAMPLE_COOKIE)?.value ?? null)
    : null
  return (
    <>
      <SampleNote sample={sample?.startsWith("reports-") ? sample : null} />
      <ReportsView today={today} />
    </>
  )
}
