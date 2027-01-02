import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { connection } from "next/server"
import { Suspense } from "react"

import { newStrategies } from "@/app/bots/new-bot"
import { SampleNote } from "@/app/journal/sample-note"
import { NoAnswer } from "@/components/no-answer"
import { BotsHeader, BotsSkeleton, BotsView } from "@/components/views/bots"
import { inRequest, requestIdOf } from "@/server/log"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Bots" }

/** Every bot. `new=version:learned-odds@13` in the address is the strategy that a new one starts with. */
export default function BotsPage({ searchParams }: PageProps<"/bots">) {
  return (
    <Suspense fallback={<BotsSkeleton />}>
      <Bots searchParams={searchParams} />
    </Suspense>
  )
}

async function Bots({
  searchParams,
}: Pick<PageProps<"/bots">, "searchParams">) {
  await connection()
  const asked = (await searchParams).new
  const requestId = requestIdOf(await headers())
  const read = await inRequest(
    { route: "/bots", method: "GET", requestId },
    () => pageReading("bots", null)
  )
  if (!read.ok)
    return (
      <>
        <BotsHeader />
        <NoAnswer why={read.why} />
      </>
    )
  if (!read.value)
    return (
      <>
        <BotsHeader />
        <EmptyState
          size="page"
          icon={<LockIcon />}
          title="The bots are the owner's"
          description="They trade for the account holder, and only the account holder may look at them or give them a command."
        />
      </>
    )
  const { sample, first, gone } = read.value
  return (
    <>
      <SampleNote sample={sample} />
      <BotsView
        first={first}
        strategy={
          newStrategies(gone).find(({ value }) => value === asked)?.value
        }
        gone={gone}
      />
    </>
  )
}
