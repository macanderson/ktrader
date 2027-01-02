import { SERIES_FACTS } from "@ktrader/kalshi/contract-kinds"
import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SampleNote } from "@/app/journal/sample-note"
import { NOT_TRADED } from "@/app/trading/model"
import { NoAnswer } from "@/components/no-answer"
import { PageHeader } from "@/components/page-header"
import {
  MarketList,
  MarketsSkeleton,
  MarketsView,
} from "@/components/views/markets"
import { pageReading } from "@/server/pages/ask"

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
  const read = await pageReading("trading", null)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value)
    return (
      <MarketList
        contracts={SERIES_FACTS.map((facts) => ({ facts, ...NOT_TRADED }))}
      />
    )
  return (
    <>
      <SampleNote sample={read.value.sample} />
      <MarketsView first={read.value.trading} />
    </>
  )
}
