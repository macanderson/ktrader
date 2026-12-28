import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SetupStatus } from "@/components/setup"
import {
  BacktestHeader,
  BacktestSkeleton,
  BacktestView,
} from "@/components/views/backtest"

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

/** Read when the page is asked for. No test has been run yet. */
async function BacktestBody() {
  await connection()
  return (
    <BacktestView
      data={null}
      setup={<SetupStatus only={["storage", "jobs"]} />}
    />
  )
}
