import type { Metadata } from "next"
import { Suspense } from "react"

import { LabChanges, LabChangesSkeleton } from "@/components/lab/change-log"

export const metadata: Metadata = { title: "Lab changes" }

export default function LabChangesPage({
  searchParams,
}: PageProps<"/lab/changes">) {
  return (
    <Suspense fallback={<LabChangesSkeleton />}>
      <LabChanges searchParams={searchParams} />
    </Suspense>
  )
}
