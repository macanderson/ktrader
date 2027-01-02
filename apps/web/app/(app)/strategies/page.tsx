import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { NoAnswer } from "@/components/no-answer"
import {
  StrategiesHeader,
  StrategiesSkeleton,
  StrategiesView,
} from "@/components/views/strategies"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Strategies" }

export default function StrategiesPage() {
  return (
    <>
      <StrategiesHeader />
      <Suspense fallback={<StrategiesSkeleton />}>
        <StrategiesBody />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. */
async function StrategiesBody() {
  await connection()
  const read = await pageReading("strategies", null)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value)
    return (
      <EmptyState
        size="page"
        icon={<LockIcon />}
        title="The strategies are the owner's"
        description="Their results rest on Kalshi's prices, which are for the account holder only."
      />
    )
  return (
    <>
      <SampleNote sample={read.value.sample} />
      <StrategiesView {...read.value.page} />
    </>
  )
}
