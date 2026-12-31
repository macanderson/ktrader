import type { ListedBot } from "@ktrader/core/bots/list"
import { inUse, OLD_BOTS } from "@ktrader/core/bots/list"
import { can, readBotList } from "@ktrader/db"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LockIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense } from "react"

import { readBot } from "@/app/api/bot/service"
import { botTools, onList } from "@/app/api/bot/tools"
import { readRunLedger } from "@/app/api/bots/runs"
import { BotSwitch } from "@/app/bot/bot-switch"
import { Desk } from "@/app/bot/desk"
import { shownBot } from "@/app/bot/side"
import { SampleNote } from "@/app/journal/sample-note"
import { SetupStatus } from "@/components/setup"
import { BotHeader, BotSkeleton, BotView } from "@/components/views/bot"
import { inRequest, logError, requestIdOf } from "@/server/log"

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
  const { store, viewer } = await botTools("paper")
  if (!can(viewer, "practice_bot")) return <BotHeader />
  const list = await readBotList(store, viewer).catch((error: unknown) => {
    logError("reading the list of bots", error)
    return null
  })
  const all: readonly ListedBot[] = list?.bots ?? OLD_BOTS
  // One that was put away is on nobody's switch, except while its own page is open.
  const bots = all.filter((bot) => inUse([bot]).length > 0 || bot.id === shown)
  const bot = bots.find(({ id }) => id === shown)
  return (
    <BotHeader
      name={bot?.name}
      action={
        bot &&
        bots.length > 1 && (
          <BotSwitch
            bots={bots.map(({ id, name, side }) => ({ id, name, side }))}
            shown={shown}
          />
        )
      }
    />
  )
}

/** Read when the page is asked for. The page then keeps itself up to date. */
async function Bot({ searchParams }: Asked) {
  await connection()
  const shown = shownBot(await searchParams)
  const found = await onList(shown, botTools)
  if (!found.ok) notFound()
  const tools = found.value
  const requestId = requestIdOf(await headers())
  const asked = { route: "/bot", method: "GET", requestId }
  const read = await inRequest(asked, () => readBot(tools))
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
  // Not waited for: it reads every trade and the tests, and the bot's status comes first.
  const ledger = inRequest(asked, () => readRunLedger(tools, null))
  return (
    <>
      <SampleNote sample={reading.sample} />
      {/* Each bot has a desk of its own, so nothing of one is ever shown or sent for another. */}
      <Desk key={shown} initial={reading} ledger={ledger} />
    </>
  )
}
