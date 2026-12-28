import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SetupStatus } from "@/components/setup"
import {
  JournalHeader,
  JournalSkeleton,
  JournalView,
} from "@/components/views/journal"

export const metadata: Metadata = { title: "Journal" }

export default function JournalPage() {
  return (
    <>
      <JournalHeader />
      <Suspense fallback={<JournalSkeleton />}>
        <JournalBody />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. Nothing has been written yet. */
async function JournalBody() {
  await connection()
  return (
    <JournalView
      data={null}
      setup={<SetupStatus only={["journal", "jobs"]} />}
    />
  )
}
