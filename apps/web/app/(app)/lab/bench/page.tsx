import type { Metadata } from "next"
import { Suspense } from "react"

import { LabBench, LabBenchSkeleton } from "@/components/lab/bench"

export const metadata: Metadata = { title: "Bench" }

export default function LabBenchPage({
  searchParams,
}: PageProps<"/lab/bench">) {
  return (
    <Suspense fallback={<LabBenchSkeleton />}>
      <LabBench searchParams={searchParams} />
    </Suspense>
  )
}
