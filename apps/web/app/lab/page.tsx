import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SetupStatus } from "@/components/setup"
import { LabHeader, LabSkeleton, LabView } from "@/components/views/lab"

export const metadata: Metadata = { title: "Lab" }

export default function LabPage() {
  return (
    <>
      <LabHeader />
      <Suspense fallback={<LabSkeleton />}>
        <LabBody />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. Nothing has been scored yet. */
async function LabBody() {
  await connection()
  return (
    <LabView scores={null} setup={<SetupStatus only={["journal", "jobs"]} />} />
  )
}
