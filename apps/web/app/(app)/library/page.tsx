import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { requireViewerPage } from "@/app/owner"
import { LibrarySkeleton, LibraryView } from "@/components/library/library"

export const metadata: Metadata = { title: "Library" }

/** The reports that the agent made. The view asks `/api/artifacts` for them. */
export default function LibraryPage() {
  return (
    <Suspense fallback={<LibrarySkeleton />}>
      <Library />
    </Suspense>
  )
}

async function Library() {
  await connection()
  await requireViewerPage("signed_in")
  return <LibraryView />
}
