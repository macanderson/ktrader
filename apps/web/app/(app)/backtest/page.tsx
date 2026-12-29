import { can } from "@ktrader/db"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { connection } from "next/server"
import { Suspense } from "react"

import { backtestTools } from "@/app/api/backtest/tools"
import { Bench } from "@/app/backtest/bench"
import { SetupStatus } from "@/components/setup"
import {
  BacktestHeader,
  BacktestSkeleton,
  BacktestView,
} from "@/components/views/backtest"
import { readSetup } from "@/lib/backtest/server/service"
import { inRequest, requestIdOf } from "@/server/log"

export const metadata: Metadata = { title: "Backtest" }

export default function BacktestPage() {
  return (
    <>
      <BacktestHeader />
      <Suspense fallback={<BacktestSkeleton />}>
        <BacktestBody />
      </Suspense>
    </>
  )
}

/** What there is to test on is read when the page is asked for. Missing storage is said, not thrown. */
async function BacktestBody() {
  await connection()
  const notice = <SetupStatus only={["storage", "journal", "jobs"]} />
  const tools = await backtestTools()
  if (!can(tools.viewer, "backtest"))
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
  const requestId = requestIdOf(await headers())
  const setup = await inRequest(
    { route: "/backtest", method: "GET", requestId },
    () => readSetup(tools)
  )
  return <Bench setup={setup} notice={notice} />
}
