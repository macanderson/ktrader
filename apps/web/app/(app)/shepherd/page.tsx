import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { rulesBeforeOf } from "@/app/shepherd/candidates"
import { beforeOf } from "@/app/shepherd/load"
import { Problems } from "@/components/held-back"
import { NoAnswer } from "@/components/no-answer"
import {
  CandidatesSkeleton,
  CandidatesView,
} from "@/components/views/candidates"
import {
  ShepherdHeader,
  ShepherdSkeleton,
  ShepherdView,
} from "@/components/views/shepherd"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Shepherd" }

export default function ShepherdPage({ searchParams }: PageProps<"/shepherd">) {
  return (
    <>
      <ShepherdHeader />
      <div className="grid gap-10">
        <Suspense fallback={<ShepherdSkeleton />}>
          <ShepherdBody searchParams={searchParams} />
        </Suspense>
        <Suspense fallback={<CandidatesSkeleton />}>
          <CandidatesBody searchParams={searchParams} />
        </Suspense>
      </div>
    </>
  )
}

/** Read when the page is asked for. */
async function ShepherdBody({
  searchParams,
}: Pick<PageProps<"/shepherd">, "searchParams">) {
  await connection()
  const from = beforeOf((await searchParams).before)
  const read = await pageReading("wakes", from)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value)
    return (
      <EmptyState
        size="page"
        icon={<LockIcon />}
        title="The shepherd is the owner's"
        description="It looks after the owner's bots, so its reports are for the owner only."
      />
    )
  const { reading } = read.value
  return reading === null ? (
    <Problems
      problems={[
        "File storage did not answer, so the reports are missing. Load the page again in a minute.",
      ]}
    />
  ) : (
    <ShepherdView reading={reading} isOlder={from !== null} />
  )
}

/** Apart from the reports, so that neither waits for the other or fails with it. */
async function CandidatesBody({
  searchParams,
}: Pick<PageProps<"/shepherd">, "searchParams">) {
  await connection()
  const before = rulesBeforeOf((await searchParams).rules)
  const read = await pageReading("candidates", before)
  // The reports above say whose page this is, or that nobody answers.
  if (!read.ok || !read.value) return null
  const { page } = read.value
  return page === null ? (
    <Problems
      problems={[
        "File storage did not answer, so the rules on trial are missing. Load the page again in a minute.",
      ]}
    />
  ) : (
    <CandidatesView page={page} isOlder={before !== null} />
  )
}
