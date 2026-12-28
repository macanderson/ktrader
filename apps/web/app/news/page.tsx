import { getDocuments } from "@ktrader/db"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { newsNotice, readNews } from "@/app/news/load"
import { requireOwnerPage } from "@/app/owner"
import { SetupStatus } from "@/components/setup"
import { NewsHeader, NewsSkeleton, NewsView } from "@/components/views/news"
import { missingSettings, type SettingId } from "@/lib/setup"

export const metadata: Metadata = { title: "News" }

/** What the news needs: somewhere to keep it, and the job that collects it. */
const NEEDS: readonly SettingId[] = ["storage", "jobs"]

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

/** Read when the page is asked for, by the owner: the job writes every minute. */
async function NewsBody() {
  await connection()
  await requireOwnerPage()
  const reading = await readNews(getDocuments())
  const setup = <SetupStatus only={NEEDS} />
  if (reading.state === "ready")
    return <NewsView data={reading.page} setup={setup} />
  return (
    <NewsView
      data={null}
      notice={newsNotice(reading.state, missingSettings(process.env, NEEDS))}
      setup={setup}
    />
  )
}
