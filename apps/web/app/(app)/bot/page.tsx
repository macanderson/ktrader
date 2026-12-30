import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { connection } from "next/server"
import { Suspense } from "react"

import { readBot } from "@/app/api/bot/service"
import { botTools } from "@/app/api/bot/tools"
import { Desk } from "@/app/bot/desk"
import { readSetupTests } from "@/app/bot/setup-tests"
import { shownSide } from "@/app/bot/side"
import { SideSwitch } from "@/app/bot/side-switch"
import { readBotWatch } from "@/app/bot/watch-signs"
import { SampleNote } from "@/app/journal/sample-note"
import { SetupStatus } from "@/components/setup"
import { BotHeader, BotSkeleton, BotView } from "@/components/views/bot"
import { inRequest, requestIdOf } from "@/server/log"

export const metadata: Metadata = { title: "Bot" }

type Asked = Pick<PageProps<"/bot">, "searchParams">

/** The bot with real money, or with `side=paper` in the address the one on paper. */
export default function BotPage({ searchParams }: PageProps<"/bot">) {
  return (
    <>
      <BotHeader
        action={
          <Suspense fallback={<Skeleton className="h-8 w-44 rounded-lg" />}>
            <WhichBot searchParams={searchParams} />
          </Suspense>
        }
      />
      <Suspense fallback={<BotSkeleton />}>
        <Bot searchParams={searchParams} />
      </Suspense>
    </>
  )
}

async function WhichBot({ searchParams }: Asked) {
  return <SideSwitch side={shownSide((await searchParams).side)} />
}

/** Read when the page is asked for. The page then keeps itself up to date. */
async function Bot({ searchParams }: Asked) {
  await connection()
  const side = shownSide((await searchParams).side)
  const tools = await botTools(side)
  const requestId = requestIdOf(await headers())
  const [read, setupTests, watch] = await inRequest(
    { route: "/bot", method: "GET", requestId },
    () =>
      Promise.all([readBot(tools), readSetupTests(tools), readBotWatch(tools)])
  )
  if (!read.ok)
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
  return (
    <>
      <SampleNote sample={reading.sample} />
      {/* Each bot has a desk of its own, so nothing of one is ever shown or sent for the other. */}
      <Desk
        key={side}
        initial={reading}
        setupTests={setupTests}
        watch={watch}
      />
    </>
  )
}
