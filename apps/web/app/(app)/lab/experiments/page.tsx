import type { Metadata } from "next"
import { Suspense } from "react"

import {
  LabExperiments,
  LabExperimentsSkeleton,
} from "@/components/lab/experiments"

export const metadata: Metadata = { title: "Lab experiments" }

export default function LabExperimentsPage({
  searchParams,
}: PageProps<"/lab/experiments">) {
  return (
    <Suspense fallback={<LabExperimentsSkeleton />}>
      <LabExperiments searchParams={searchParams} />
    </Suspense>
  )
}
