import type { Metadata } from "next"
import { Suspense } from "react"

import {
  LabExperiments,
  LabExperimentsSkeleton,
} from "@/components/lab/experiments"

export const metadata: Metadata = { title: "Lab" }

export default function LabPage({ searchParams }: PageProps<"/lab">) {
  return (
    <Suspense fallback={<LabExperimentsSkeleton />}>
      <LabExperiments searchParams={searchParams} />
    </Suspense>
  )
}
