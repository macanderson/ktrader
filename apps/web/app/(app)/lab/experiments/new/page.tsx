import type { Metadata } from "next"
import { Suspense } from "react"

import {
  LabExperimentSkeleton,
  LabNewExperiment,
} from "@/components/lab/experiments"

export const metadata: Metadata = { title: "New lab experiment" }

/** It takes the place of the page of an experiment with the id "new". */
export default function LabNewExperimentPage({
  searchParams,
}: PageProps<"/lab/experiments/new">) {
  return (
    <Suspense fallback={<LabExperimentSkeleton />}>
      <LabNewExperiment searchParams={searchParams} />
    </Suspense>
  )
}
