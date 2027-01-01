import type { Metadata } from "next"
import { Suspense } from "react"

import {
  LabStrategies,
  LabStrategiesSkeleton,
} from "@/components/lab/strategies"

export const metadata: Metadata = { title: "Lab strategies" }

export default function LabStrategiesPage({
  searchParams,
}: PageProps<"/lab/strategies">) {
  return (
    <Suspense fallback={<LabStrategiesSkeleton />}>
      <LabStrategies searchParams={searchParams} />
    </Suspense>
  )
}
