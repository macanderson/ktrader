import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { newsNotice } from "@/app/news/load"
import { SetupStatus } from "@/components/setup"
import { NewsHeader, NewsSkeleton, NewsView } from "@/components/views/news"
import type { SettingId } from "@/lib/setup"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "News" }

/** What the news needs: somewhere to keep it, and the job that collects it. */
const NEEDS: readonly SettingId[] = ["storage", "jobs"]

const NOT_INCLUDED = {
  title: "News is not part of this account",
  description: "It comes with live prices and signals.",
}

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

/** Read when the page is asked for, for an account with live prices: the job writes every minute. */
async function NewsBody() {
  await connection()
  const read = await pageReading("news", null)
  if (read.ok && !read.value)
    return <NewsView data={null} notice={NOT_INCLUDED} />
  const reading = (read.ok && read.value) || { state: "unreachable" as const }
  const setup = <SetupStatus only={NEEDS} />
  if (reading.state === "ready")
    return <NewsView data={reading.page} setup={setup} />
  const missing = await pageReading("missing", NEEDS)
  return (
    <NewsView
      data={null}
      notice={newsNotice(reading.state, missing.ok ? missing.value : [])}
      setup={setup}
    />
  )
}
