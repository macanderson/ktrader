import type { Metadata } from "next"
import { Suspense } from "react"

import { LabSearch, LabSearchSkeleton } from "@/components/lab/search"

export const metadata: Metadata = { title: "Lab search" }

export default function LabSearchPage({
  searchParams,
}: PageProps<"/lab/search">) {
  return (
    <Suspense fallback={<LabSearchSkeleton />}>
      <LabSearch searchParams={searchParams} />
    </Suspense>
  )
}
