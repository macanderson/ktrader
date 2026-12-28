import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SetupStatus } from "@/components/setup"
import { BotHeader, BotSkeleton, BotView } from "@/components/views/bot"

export const metadata: Metadata = { title: "Bot" }

export default function BotPage() {
  return (
    <>
      <BotHeader />
      <Suspense fallback={<BotSkeleton />}>
        <BotBody />
      </Suspense>
    </>
  )
}

/** Read when the page is asked for. No bot has reported yet. */
async function BotBody() {
  await connection()
  return <BotView data={null} setup={<SetupStatus only={["storage"]} />} />
}
