import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { beforeIn, isPractice } from "@/lib/lab/experiments/address"
import { practiceChanges } from "@/lib/lab/experiments/practice"
import { NoAnswer } from "@/components/no-answer"
import { ChangesView } from "@/components/lab/changes/list-view"
import {
  ResearchHeader,
  ResearchLocked,
  ResearchSkeleton,
} from "@/components/lab/states"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Changes" }

export default function ChangesPage({
  searchParams,
}: PageProps<"/research/changes">) {
  return (
    <Suspense fallback={<ResearchSkeleton what="the changes" />}>
      <Changes searchParams={searchParams} />
    </Suspense>
  )
}

async function Changes({
  searchParams,
}: Pick<PageProps<"/research/changes">, "searchParams">) {
  await connection()
  const params = await searchParams
  const before = beforeIn(params)
  const practice = isPractice(params)
  const read = await pageReading("changes", { before })
  return (
    <>
      <ResearchHeader current="changes" isPractice={practice} />
      {!read.ok ? (
        <NoAnswer />
      ) : !read.value ? (
        <ResearchLocked />
      ) : practice ? (
        <>
          <SampleNote sample="practice" />
          <ChangesView page={practiceChanges} isPractice />
        </>
      ) : (
        <ChangesView page={read.value} isOlder={before !== null} />
      )}
    </>
  )
}
