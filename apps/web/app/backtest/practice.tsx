"use client"

import dynamic from "next/dynamic"

import { BacktestSkeleton } from "@/components/views/backtest"

/** The page on made-up contracts, for `/backtest?practice`. Only the browser makes them up, and only when asked. */
export const PracticeBench = dynamic(
  async () => {
    const { createPractice } = await import("@/lib/backtest/practice")
    const { Bench } = await import("./bench")
    const { setup, tools } = createPractice(Date.now)
    return function Practice({ rule }: { rule: string | null }) {
      return <Bench setup={setup} notice={null} rule={rule} tools={tools} />
    }
  },
  { ssr: false, loading: () => <BacktestSkeleton /> }
)
