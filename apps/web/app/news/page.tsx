import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SetupStatus } from "@/components/setup"
import { NewsHeader, NewsSkeleton, NewsView } from "@/components/views/news"

export const metadata: Metadata = { title: "News" }

export default function NewsPage() {
  return (
    <>
      <NewsHeader />
      <Suspense fallback={<NewsSkeleton />}>
        <NewsBody />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. Nothing has been collected yet. */
async function NewsBody() {
  await connection()
  return (
    <NewsView data={null} setup={<SetupStatus only={["storage", "jobs"]} />} />
  )
}
