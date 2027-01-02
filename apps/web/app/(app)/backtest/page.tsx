import type { Metadata } from "next"
import { headers } from "next/headers"
import { connection } from "next/server"
import { Suspense } from "react"

import { Bench } from "@/app/backtest/bench"
import { PracticeBench } from "@/app/backtest/practice"
import { SampleNote } from "@/app/journal/sample-note"
import { NoAnswer } from "@/components/no-answer"
import { SetupStatus } from "@/components/setup"
import {
  BacktestHeader,
  BacktestSkeleton,
  BacktestView,
} from "@/components/views/backtest"
import { inRequest, requestIdOf } from "@/server/log"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = { title: "Backtest" }

type Asked = Pick<PageProps<"/backtest">, "searchParams">

export default function BacktestPage({ searchParams }: PageProps<"/backtest">) {
  return (
    <>
      <BacktestHeader />
      <Suspense fallback={<BacktestSkeleton />}>
        <BacktestBody searchParams={searchParams} />
      </Suspense>
    </>
  )
}

/** What there is to test on is read when the page is asked for. Missing storage is said, not thrown. */
async function BacktestBody({ searchParams }: Asked) {
  await connection()
  const { rule: asked, practice } = await searchParams
  const rule = typeof asked === "string" ? asked : null
  const notice = <SetupStatus only={["storage", "journal", "jobs"]} />
  const requestId = requestIdOf(await headers())
  const read = await inRequest(
    { route: "/backtest", method: "GET", requestId },
    () => pageReading("backtest", null)
  )
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value)
    return (
      <BacktestView
        data={null}
        empty={{
          title: "Not for this account",
          description:
            "Only the owner of this deployment runs backtests. Sign in as the owner to use this page.",
        }}
      />
    )
  if (practice !== undefined)
    return (
      <>
        <SampleNote sample="practice" />
        <PracticeBench rule={rule} />
      </>
    )
  return <Bench setup={read.value} notice={notice} rule={rule} />
}
