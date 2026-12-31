import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { beforeOf, readShepherdPage, requestWakes } from "@/app/shepherd/load"
import { Problems } from "@/components/held-back"
import {
  ShepherdHeader,
  ShepherdSkeleton,
  ShepherdView,
} from "@/components/views/shepherd"
import { logError } from "@/server/log"

export const metadata: Metadata = { title: "Shepherd" }

export default function ShepherdPage({ searchParams }: PageProps<"/shepherd">) {
  return (
    <>
      <ShepherdHeader />
      <Suspense fallback={<ShepherdSkeleton />}>
        <ShepherdBody searchParams={searchParams} />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. */
async function ShepherdBody({
  searchParams,
}: Pick<PageProps<"/shepherd">, "searchParams">) {
  await connection()
  const wakes = await requestWakes()
  if (wakes === null)
    return (
      <EmptyState
        size="page"
        icon={<LockIcon />}
        title="The shepherd is the owner's"
        description="It looks after the owner's bots, so its reports are for the owner only."
      />
    )
  const from = beforeOf((await searchParams).before)
  const reading = await readShepherdPage(from, wakes).catch(
    (error: unknown) => {
      logError("reading the shepherd's reports", error)
      return null
    }
  )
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
