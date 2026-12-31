import { can } from "@ktrader/db"
import { SERIES_FACTS } from "@ktrader/kalshi/contract-kinds"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { botTools } from "@/app/api/bot/tools"
import { SampleNote } from "@/app/journal/sample-note"
import { readTrading } from "@/app/trading/load"
import { NOT_TRADED } from "@/app/trading/model"
import { PageHeader } from "@/components/page-header"
import {
  MarketList,
  MarketsSkeleton,
  MarketsView,
} from "@/components/views/markets"

export const metadata: Metadata = { title: "Markets" }

export default function MarketsPage() {
  return (
    <>
      <PageHeader title="Markets" />
      <Suspense fallback={<MarketsSkeleton />}>
        <Markets />
      </Suspense>
    </>
  )
}

async function Markets() {
  await connection()
  const [paper, real] = [await botTools("paper"), await botTools("real")]
  if (!can(paper.viewer, "practice_bot"))
    return (
      <MarketList
        contracts={SERIES_FACTS.map((facts) => ({ facts, ...NOT_TRADED }))}
      />
    )
  return (
    <>
      <SampleNote sample={paper.sample} />
      <MarketsView first={await readTrading({ paper, real })} />
    </>
  )
}
