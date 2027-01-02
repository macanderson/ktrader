import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LoadingMark } from "@ktrader/ui/kit/brand"
import { Share2Icon } from "lucide-react"
import type { Metadata, Route } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { MoreLink } from "@/components/more-link"
import { NoAnswer } from "@/components/no-answer"
import { SharedView } from "@/components/sharing/shared-view"
import { SHARING_PAGE } from "@/lib/settings/registry"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Strategies for you" }

/** What is shared with whoever asks, and their bot. `docs/shared-strategies.md`. */
export default function SharedPage() {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-label="Loading your strategies"
          className="grid h-64 place-items-center"
        >
          <LoadingMark />
        </div>
      }
    >
      <Shared />
    </Suspense>
  )
}

async function Shared() {
  await connection()
  const read = await pageReading("shared", null)
  if (!read.ok)
    return (
      <>
        <h1 className="sr-only">Strategies for you</h1>
        <NoAnswer why={read.why} />
      </>
    )
  if (!read.value)
    return (
      <>
        <h1 className="sr-only">Strategies for you</h1>
        <EmptyState
          size="page"
          icon={<Share2Icon />}
          title="This page is for the people you share with"
          description="They see the strategies that you share with them here, and start and stop their own bot."
          action={
            <MoreLink href={`/settings/${SHARING_PAGE}` as Route}>
              Choose what you share
            </MoreLink>
          }
        />
      </>
    )
  return <SharedView first={read.value} />
}
