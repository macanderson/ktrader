import { can } from "@ktrader/db"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { botTools } from "@/app/api/bot/tools"
import { SampleNote } from "@/app/journal/sample-note"
import { readStrategiesPage } from "@/app/strategies/load"
import {
  StrategiesHeader,
  StrategiesSkeleton,
  StrategiesView,
} from "@/components/views/strategies"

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
  const [paper, real] = [await botTools("paper"), await botTools("real")]
  if (!can(paper.viewer, "practice_bot"))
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
      <SampleNote sample={paper.sample} />
      <StrategiesView {...await readStrategiesPage({ paper, real })} />
    </>
  )
}
