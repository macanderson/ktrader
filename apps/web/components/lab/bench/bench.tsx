import { connection } from "next/server"

import { SampleNote } from "@/app/journal/sample-note"
import { Problems } from "@/components/held-back"
import { ExperimentsLocked, LabLoading } from "@/components/lab/states"
import { NoAnswer } from "@/components/no-answer"
import { practiceBench } from "@/lib/lab/bench/practice"
import { isPractice, type Params } from "@/lib/lab/experiments/address"
import { pageReading } from "@/server/pages/ask"

import { StrategyBenchView } from "./view"

/** Every strategy with its state, its evidence and what it needs. An agent gets the same from `bench_read`. */
export async function LabBench({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  await connection()
  const practice = isPractice(await searchParams)
  const read = await pageReading("labBench", null)
  if (!read.ok) return <NoAnswer why={read.why} />
  if (!read.value) return <ExperimentsLocked />
  if (practice)
    return (
      <>
        <SampleNote sample="practice" />
        <StrategyBenchView bench={practiceBench()} isPractice />
      </>
    )
  const { sample, bench } = read.value
  if (!bench.ok) return <Problems problems={[bench.problem]} />
  return (
    <>
      <SampleNote sample={sample} />
      <StrategyBenchView bench={bench.value} />
    </>
  )
}

export const LabBenchSkeleton = () => <LabLoading what="the bench" />
