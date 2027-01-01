import type { Metadata } from "next"
import { Suspense } from "react"

import { PRACTICE_IDS } from "@/lib/lab/experiments/practice"
import {
  LabExperiment,
  LabExperimentSkeleton,
} from "@/components/lab/experiments"

/** The build needs an address to make the frame of the page from. Any other experiment is read when it is asked for. */
export const generateStaticParams = () => PRACTICE_IDS.map((id) => ({ id }))

export const metadata: Metadata = { title: "Lab experiment" }

export default function LabExperimentPage(
  props: PageProps<"/lab/experiments/[id]">
) {
  return (
    <Suspense fallback={<LabExperimentSkeleton />}>
      <LabExperiment {...props} />
    </Suspense>
  )
}
