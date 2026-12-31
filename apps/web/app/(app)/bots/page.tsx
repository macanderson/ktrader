import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { connection } from "next/server"
import { Suspense } from "react"

import { botTools } from "@/app/api/bot/tools"
import { readBots } from "@/app/api/bots/list"
import { newStrategies } from "@/app/bots/new-bot"
import { SampleNote } from "@/app/journal/sample-note"
import { BotsHeader, BotsSkeleton, BotsView } from "@/components/views/bots"
import { inRequest, requestIdOf } from "@/server/log"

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
  const tools = await botTools("paper")
  const requestId = requestIdOf(await headers())
  const read = await inRequest(
    { route: "/bots", method: "GET", requestId },
    () => readBots(tools)
  )
  if (!read.ok)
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
  return (
    <>
      <SampleNote sample={tools.sample} />
      <BotsView
        first={read.value}
        strategy={newStrategies().find(({ value }) => value === asked)?.value}
      />
    </>
  )
}
