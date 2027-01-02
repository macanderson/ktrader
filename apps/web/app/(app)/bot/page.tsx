import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { BotSwitch } from "@/app/bot/bot-switch"
import { Desk } from "@/app/bot/desk"
import { shownBot } from "@/app/bot/side"
import type { Reply } from "@/app/bot/store"
import type { RunLedger } from "@/app/bots/api"
import { SampleNote } from "@/app/journal/sample-note"
import { NoAnswer } from "@/components/no-answer"
import { SetupStatus } from "@/components/setup"
import { BotHeader, BotSkeleton, BotView } from "@/components/views/bot"
import { inRequest, requestIdOf } from "@/server/log"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Bot" }

type Asked = Pick<PageProps<"/bot">, "searchParams">

/** One bot of the list: `bot` in the address names it by its id. Without it, the one with real money, or with `side=paper` the one on paper. */
export default function BotPage({ searchParams }: PageProps<"/bot">) {
  return (
    <>
      <Suspense fallback={<BotHeader />}>
        <WhichBot searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<BotSkeleton />}>
        <Bot searchParams={searchParams} />
      </Suspense>
    </>
  )
}

async function WhichBot({ searchParams }: Asked) {
  await connection()
  const shown = shownBot(await searchParams)
  const read = await pageReading("botSwitch", shown)
  // The page below says why there is nothing.
  if (!read.ok || !read.value) return <BotHeader />
  const { name, bots } = read.value
  return (
    <BotHeader
      name={name ?? undefined}
      action={
        name !== null &&
        bots.length > 1 && <BotSwitch bots={bots} shown={shown} />
      }
    />
  )
}

/** Read when the page is asked for. The page then keeps itself up to date. */
async function Bot({ searchParams }: Asked) {
  await connection()
  const shown = shownBot(await searchParams)
  const requestId = requestIdOf(await headers())
  const asked = { route: "/bot", method: "GET", requestId }
  const read = await inRequest(asked, () => pageReading("bot", shown))
  if (!read.ok) return <NoAnswer why={read.why} />
  if (read.value === "not_on_list") notFound()
  if (!read.value)
    return (
      <EmptyState
        size="page"
        icon={<LockIcon />}
        title="The bot is the owner's"
        description="It trades for the account holder, and only the account holder may look at it or give it a command."
      />
    )
  const reading = read.value
  if (reading.storage === "memory")
    return (
      <BotView
        data={null}
        now={reading.now}
        empty={{
          title: "File storage is not connected",
          description:
            "This page gives its commands to the bot through file storage, and reads the bot's status from there. Without it there is nothing to read and no way to tell the bot anything. Connect a Blob store to the project on Vercel, give the bot the same store, and deploy again.",
        }}
        setup={<SetupStatus only={["storage"]} />}
      />
    )
  // Not waited for: it reads every trade and the tests, and the bot's status comes first.
  const ledger = inRequest(asked, async (): Promise<Reply<RunLedger>> => {
    const newest = await pageReading("newestRun", shown)
    return newest.ok ? newest.value : { ok: false, refusal: "offline" }
  })
  return (
    <>
      <SampleNote sample={reading.sample} />
      {/* Each bot has a desk of its own, so nothing of one is ever shown or sent for another. */}
      <Desk key={shown} initial={reading} ledger={ledger} />
    </>
  )
}
