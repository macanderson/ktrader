import type { Metadata } from "next"
import { Suspense } from "react"

import { LabGaps, LabGapsSkeleton } from "@/components/lab/gaps"

export const metadata: Metadata = { title: "Gaps" }

export default function LabGapsPage({ searchParams }: PageProps<"/lab/gaps">) {
  return (
    <Suspense fallback={<LabGapsSkeleton />}>
      <LabGaps searchParams={searchParams} />
    </Suspense>
  )
}
