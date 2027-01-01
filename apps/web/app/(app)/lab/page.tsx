import type { Metadata } from "next"
import { Suspense } from "react"

import { LabResults, LabResultsSkeleton } from "@/components/lab/results"

export const metadata: Metadata = { title: "Lab" }

export default function LabPage({ searchParams }: PageProps<"/lab">) {
  return (
    <Suspense fallback={<LabResultsSkeleton />}>
      <LabResults searchParams={searchParams} />
    </Suspense>
  )
}
